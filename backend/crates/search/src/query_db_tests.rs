//! The search over a real PostgreSQL: what matches, in what order, what the trash hides, how the query
//! narrows and refuses, and which blocks arrive with which snippets. The index rows are planted directly
//! — no indexer — except the one test that reads a page through the journal. Every test takes a database
//! of its own from `testkit` and carries `#[ignore = "database"]`; they run under
//! `just test-db -p search query`.

use crate::index;
use crate::query::{self, Ask, PageFound};
use crate::snippet::Part;
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use uuid::Uuid;
use yrs::{Doc, Map, MapPrelim, ReadTxn, StateVector, TextPrelim, Transact};

/// The store that keeps nothing: the page here is one small unsealed edit and the journal must never ask
/// this store for anything.
#[derive(Debug)]
struct RefusingStore;

impl ObjectStore for RefusingStore {
    async fn put(&self, _key: &str, _bytes: Vec<u8>) -> erris::Result<()> {
        Err(erris::report!("the test store refuses to keep anything"))
    }

    async fn get(&self, _key: &str) -> erris::Result<Option<Vec<u8>>> {
        Err(erris::report!("the test store keeps nothing to read"))
    }
}

/// A journal on this pool: sealed runs would need the store, and nothing here ever seals.
fn journal(pool: &PgPool) -> PgJournal<RefusingStore> {
    PgJournal::new(pool.clone(), Arc::new(RefusingStore), SealLimits::default())
}

/// A member to own pages: `pages` demands a `users` row.
async fn member(pool: &PgPool) -> erris::Result<UserId> {
    let author = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(author.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{author}"))
        .bind("A member")
        .execute(pool)
        .await?;
    Ok(author)
}

/// A page of the tree with an explicit title, parent and trash mark; its `position` is its own id as
/// text, which no sibling repeats.
async fn tree_page(
    pool: &PgPool,
    id: PageId,
    title: &str,
    parent: Option<PageId>,
    trashed: bool,
    author: UserId,
) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by, trashed_at, trashed_by)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() ELSE NULL END, CASE WHEN $6 THEN $5 ELSE NULL END)",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(id.to_string())
    .bind(title)
    .bind(author.0)
    .bind(trashed)
    .execute(pool)
    .await?;
    Ok(())
}

/// The page's index mark, with the edit time the recency tie-break reads; none is the epoch's own NULL,
/// and the page's creation stands in for it.
async fn mark_indexed(pool: &PgPool, id: PageId, edited_at_ms: Option<i64>) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO search_pages (page_id, indexed_seq, edited_at)
         VALUES ($1, 1, to_timestamp($2::bigint / 1000.0))",
    )
    .bind(id.0)
    .bind(edited_at_ms)
    .execute(pool)
    .await?;
    Ok(())
}

/// One block row, planted directly: the search reads these, whatever wrote them.
async fn block(pool: &PgPool, page: PageId, block_id: &str, pos: &str, body: &str) -> erris::Result<()> {
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, $2, $3, $4)")
        .bind(page.0)
        .bind(block_id)
        .bind(pos)
        .bind(body)
        .execute(pool)
        .await?;
    Ok(())
}

/// Midnight UTC of a calendar day (`YYYY-MM-DD`), in the epoch milliseconds the window bounds cross.
async fn midnight(pool: &PgPool, day: &str) -> erris::Result<i64> {
    let ms: i64 = sqlx::query_scalar("SELECT floor(extract(epoch FROM $1::timestamptz) * 1000)::bigint")
        .bind(format!("{day}T00:00:00Z"))
        .fetch_one(pool)
        .await?;
    Ok(ms)
}

/// The page's creation moved to a moment of the test's choosing: the creation window reads this.
async fn set_created(pool: &PgPool, id: PageId, created_at_ms: i64) -> erris::Result<()> {
    sqlx::query("UPDATE pages SET created_at = to_timestamp($2::bigint / 1000.0) WHERE id = $1")
        .bind(id.0)
        .bind(created_at_ms)
        .execute(pool)
        .await?;
    Ok(())
}

/// The clock the edit times are set against, in the epoch milliseconds the SQL crosses.
async fn now_ms(pool: &PgPool) -> erris::Result<i64> {
    let ms: i64 = sqlx::query_scalar("SELECT floor(extract(epoch FROM now()) * 1000)::bigint").fetch_one(pool).await?;
    Ok(ms)
}

/// The ids a search answered, in its order, with the total.
async fn search_ids(pool: &PgPool, ask: &Ask<'_>) -> erris::Result<(Vec<PageId>, i64)> {
    let found = query::search(pool, ask).await?;
    Ok((found.pages.iter().map(|hit| hit.page.id).collect(), found.total))
}

/// The first page's found row, or a refusal that the answer is empty.
fn first_page(found: &query::Found) -> erris::Result<&PageFound> {
    be::some!(found.pages.first(), "the answer holds a page")
}

/// A report is the typed refusal `wanted`.
fn refused_as(report: &erris::Report, wanted: impl FnOnce(&query::Error) -> bool) -> bool {
    report.unwrap_ref::<query::Error>().is_some_and(wanted)
}

/// A report is [`pages::Error::NotFound`] for `id`.
fn refused_not_found(report: &erris::Report, id: PageId) -> bool {
    report.unwrap_ref::<pages::Error>().is_some_and(|err| matches!(err, pages::Error::NotFound(one) if *one == id))
}

/// Mutation this catches: any word instead of every word; a page with no index row left out.
#[tokio::test]
#[ignore = "database"]
async fn every_word_must_be_in_the_title_or_a_block() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    // A title holding both words, with no index row of its own: titles are read from the tree.
    let titled = PageId::generate();
    tree_page(pool, titled, "Редактор заметок", None, false, author).await?;
    // A title holding one word and a block holding both.
    let blocked = PageId::generate();
    tree_page(pool, blocked, "Проекты", None, false, author).await?;
    mark_indexed(pool, blocked, None).await?;
    block(pool, blocked, "b1", "p1", "заметки по редактору").await?;
    // A page holding one word only: no match.
    let half = PageId::generate();
    tree_page(pool, half, "Hello", None, false, author).await?;
    mark_indexed(pool, half, None).await?;
    block(pool, half, "b1", "p1", "редактор").await?;

    let ask = Ask { query: "редактор замет", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(ids.as_slice(), [titled, blocked], "the title holding both words leads, the block holding both follows")?;
    be::eq!(total, 2, "and the page with one word answers nothing")?;
    Ok(())
}

/// Mutation this catches: an order by title or id; the text weighted like the title; the recency
/// tie-break dropped or reversed.
#[tokio::test]
#[ignore = "database"]
async fn the_order_is_offidias_score_then_the_latest_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let exact = PageId::generate();
    tree_page(pool, exact, "Notes", None, false, author).await?;
    let starts = PageId::generate();
    tree_page(pool, starts, "Notes 2026", None, false, author).await?;
    let contains = PageId::generate();
    tree_page(pool, contains, "Old notes", None, false, author).await?;
    let texted = PageId::generate();
    tree_page(pool, texted, "Untitled", None, false, author).await?;
    mark_indexed(pool, texted, None).await?;
    block(pool, texted, "b1", "p1", "notes here").await?;

    let ask = Ask { query: "notes", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(
        ids.as_slice(),
        [exact, starts, contains, texted],
        "title equal, title starting, title containing, then a text-only match"
    )?;
    be::eq!(total, 4, "all four matched")?;

    // The tie-break: a second page titled exactly `Notes`, edited a day after the first one was.
    let ms = now_ms(pool).await?;
    mark_indexed(pool, exact, Some(ms - 86_400_000)).await?;
    let later = PageId::generate();
    tree_page(pool, later, "Notes", None, false, author).await?;
    mark_indexed(pool, later, Some(ms)).await?;
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(ids.as_slice(), [later, exact, starts, contains, texted], "of the two equals the later edit leads")?;
    be::eq!(total, 5, "and the new page joined the match")?;
    Ok(())
}

/// Mutation this catches: the visibility walk dropped, or only the page's own mark read.
#[tokio::test]
#[ignore = "database"]
async fn the_trash_and_what_it_hides_are_never_answered() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let parent = PageId::generate();
    tree_page(pool, parent, "alpha", None, true, author).await?;
    let child = PageId::generate();
    tree_page(pool, child, "alpha child", Some(parent), false, author).await?;
    let standing = PageId::generate();
    tree_page(pool, standing, "alpha", None, false, author).await?;

    let ask = Ask { query: "alpha", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(ids.as_slice(), [standing], "the trashed parent and the standing child under it are both hidden")?;
    be::eq!(total, 1, "only the page that stands answers")?;

    sqlx::query("UPDATE pages SET trashed_at = NULL, trashed_by = NULL WHERE id = $1")
        .bind(parent.0)
        .execute(pool)
        .await?;
    let (mut ids, total) = search_ids(pool, &ask).await?;
    ids.sort_by_key(ToString::to_string);
    let mut wanted = vec![parent, child, standing];
    wanted.sort_by_key(ToString::to_string);
    be::eq!(ids.as_slice(), wanted.as_slice(), "the mark cleared, all three are found again")?;
    be::eq!(total, 3, "all three matched")?;
    Ok(())
}

/// Mutation this catches: either switch ignored; an unknown `under` answered as empty.
#[tokio::test]
#[ignore = "database"]
async fn titles_only_and_under_narrow_the_search() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let root = PageId::generate();
    tree_page(pool, root, "Root", None, false, author).await?;
    let kid = PageId::generate();
    tree_page(pool, kid, "Kid", Some(root), false, author).await?;
    mark_indexed(pool, kid, None).await?;
    block(pool, kid, "b1", "p1", "needle").await?;
    let other = PageId::generate();
    tree_page(pool, other, "Other", None, false, author).await?;
    mark_indexed(pool, other, None).await?;
    block(pool, other, "b1", "p1", "needle").await?;
    let named = PageId::generate();
    tree_page(pool, named, "Needle title", None, false, author).await?;

    let ask = Ask { query: "needle", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(total, 3, "both text matches and the title match are found")?;
    be::eq!(ids.first(), Some(&named), "and the title leads")?;

    let titles = Ask { query: "needle", titles_only: true, ..Ask::default() };
    let (ids, total) = search_ids(pool, &titles).await?;
    be::eq!(ids.as_slice(), [named], "titles alone read the title alone")?;
    be::eq!(total, 1, "and count just it")?;

    let under = Ask { query: "needle", under: Some(root), ..Ask::default() };
    let (ids, total) = search_ids(pool, &under).await?;
    be::eq!(ids.as_slice(), [kid], "under the root: the subtree's page, not the one beside it")?;
    be::eq!(total, 1, "and the walk counted just it")?;

    let gone = PageId::generate();
    let nowhere = Ask { query: "needle", under: Some(gone), ..Ask::default() };
    let outcome = query::search(pool, &nowhere).await.into_std();
    let report = be::err!(outcome, "an id that is no page is refused")?;
    be::sure!(refused_not_found(&report, gone), "as NotFound, naming the id")?;
    Ok(())
}

/// Mutation this catches: the total counting the cut list; the limit unchecked.
#[tokio::test]
#[ignore = "database"]
async fn limit_total_and_refusals() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    for n in 1..=5 {
        let item = PageId::generate();
        tree_page(pool, item, &format!("item {n}"), None, false, author).await?;
    }

    let ask = Ask { query: "item", limit: Some(2), ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(ids.len(), 2, "the limit cuts the list")?;
    be::eq!(total, 5, "and the total counts what matched before the cut")?;

    for bad in [0, 51] {
        let ask = Ask { query: "item", limit: Some(bad), ..Ask::default() };
        let outcome = query::search(pool, &ask).await.into_std();
        let report = be::err!(outcome, "a limit outside 1 to 50 is refused")?;
        let named = refused_as(&report, |err| matches!(err, query::Error::LimitOutOfRange(n) if *n == bad));
        be::sure!(named, "as LimitOutOfRange, naming the number")?;
    }

    let blank = Ask { query: "   ", ..Ask::default() };
    let (ids, total) = search_ids(pool, &blank).await?;
    be::eq!(ids.len(), 5, "a query with no word lists every page")?;
    be::eq!(total, 5, "and counts them all")?;

    let blank_cut = Ask { query: "   ", limit: Some(2), ..Ask::default() };
    let (ids, total) = search_ids(pool, &blank_cut).await?;
    be::eq!(ids.len(), 2, "the limit cuts even the list with no word")?;
    be::eq!(total, 5, "and the total counts all five before the cut")?;

    let over_query = "a".repeat(201);
    let over = Ask { query: &over_query, ..Ask::default() };
    let outcome = query::search(pool, &over).await.into_std();
    let report = be::err!(outcome, "a 201-character query is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, query::Error::QueryTooLong)), "as QueryTooLong")?;
    Ok(())
}

/// Mutation this catches: the list ignored; an empty list read as "nobody".
#[tokio::test]
#[ignore = "database"]
async fn created_by_keeps_the_named_members() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let a = member(pool).await?;
    let b = member(pool).await?;
    let c = member(pool).await?;

    let note_a = PageId::generate();
    tree_page(pool, note_a, "note a", None, false, a).await?;
    let note_b = PageId::generate();
    tree_page(pool, note_b, "note b", None, false, b).await?;
    let note_c = PageId::generate();
    tree_page(pool, note_c, "note c", None, false, c).await?;

    let two = Ask { query: "note", created_by: vec![a, b], ..Ask::default() };
    let (mut ids, total) = search_ids(pool, &two).await?;
    ids.sort_by_key(ToString::to_string);
    let mut wanted = vec![note_a, note_b];
    wanted.sort_by_key(ToString::to_string);
    be::eq!(ids.as_slice(), wanted.as_slice(), "the two named members' pages answer")?;
    be::eq!(total, 2, "and the third member's stands aside")?;

    let anyone = Ask { query: "note", created_by: Vec::new(), ..Ask::default() };
    let (ids, total) = search_ids(pool, &anyone).await?;
    be::eq!(ids.len(), 3, "an empty list is anyone, not nobody")?;
    be::eq!(total, 3, "all three answer")?;

    let stranger = UserId::generate();
    let none = Ask { query: "note", created_by: vec![stranger], ..Ask::default() };
    let (ids, total) = search_ids(pool, &none).await?;
    be::eq!(ids.len(), 0, "an id that is no member answers nothing")?;
    be::eq!(total, 0, "and no total")?;
    Ok(())
}

/// Mutation this catches: `since` or `until` inclusive the wrong way; the field ignored; a page with no
/// index row dropped from an "edited" window.
#[tokio::test]
#[ignore = "database"]
async fn a_date_window_reads_the_field_asked() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let jan = midnight(pool, "2026-01-01").await?;
    let feb = midnight(pool, "2026-02-01").await?;
    let mar = midnight(pool, "2026-03-01").await?;
    let dec_05 = midnight(pool, "2026-12-05").await?;
    let dec_10 = midnight(pool, "2026-12-10").await?;

    let doc1 = PageId::generate();
    tree_page(pool, doc1, "doc 1", None, false, author).await?;
    set_created(pool, doc1, jan).await?;
    mark_indexed(pool, doc1, Some(dec_10)).await?;
    // No index row: its own creation is its last edit.
    let doc2 = PageId::generate();
    tree_page(pool, doc2, "doc 2", None, false, author).await?;
    set_created(pool, doc2, feb).await?;
    let doc3 = PageId::generate();
    tree_page(pool, doc3, "doc 3", None, false, author).await?;
    set_created(pool, doc3, mar).await?;
    mark_indexed(pool, doc3, Some(dec_05)).await?;

    let since = Ask { query: "doc", since_ms: Some(dec_05), ..Ask::default() };
    let (ids, total) = search_ids(pool, &since).await?;
    be::eq!(ids.as_slice(), [doc1, doc3], "since reaches its bound: the page standing on it answers")?;
    be::eq!(total, 2, "the February creation is below the window")?;

    let until = Ask { query: "doc", until_ms: Some(dec_05), ..Ask::default() };
    let (ids, total) = search_ids(pool, &until).await?;
    be::eq!(ids.as_slice(), [doc2], "until stops before its bound: doc 3 sits on it and is out")?;
    be::eq!(total, 1, "and the page with no index row reads its creation and stands")?;

    let created = Ask {
        query: "doc",
        date_field: query::DateField::Created,
        since_ms: Some(feb),
        until_ms: Some(mar),
        ..Ask::default()
    };
    let (ids, total) = search_ids(pool, &created).await?;
    be::eq!(ids.as_slice(), [doc2], "the creation window reads `created_at`: February in, March's bound out")?;
    be::eq!(total, 1, "one page stands")?;
    Ok(())
}

/// Mutation this catches: the creation answered for an indexed page; the column read from the wrong CTE.
#[tokio::test]
#[ignore = "database"]
async fn a_hit_tells_its_last_edit_or_its_creation() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    // An indexed page: its `edited_at` stands at this moment, later than the other page's creation.
    let dec_10 = midnight(pool, "2026-12-10").await?;
    let edited = PageId::generate();
    tree_page(pool, edited, "moment one", None, false, author).await?;
    mark_indexed(pool, edited, Some(dec_10)).await?;
    // No index row: its own creation is its last edit, and the hit tells that.
    let jan = midnight(pool, "2026-01-01").await?;
    let born = PageId::generate();
    tree_page(pool, born, "moment two", None, false, author).await?;
    set_created(pool, born, jan).await?;

    let ask = Ask { query: "moment", ..Ask::default() };
    let found = query::search(pool, &ask).await?;
    be::eq!(found.total, 2, "both titled pages answer")?;
    let hit = first_page(&found)?;
    be::eq!(hit.page.id, edited, "the later moment leads")?;
    be::eq!(hit.edited_at_ms, dec_10, "the indexed page tells the moment the index read, not its creation")?;
    let born_hit = be::some!(found.pages.get(1), "the page with no index row answers second")?;
    be::eq!(born_hit.page.id, born, "and it is the page without the index row")?;
    be::eq!(born_hit.edited_at_ms, jan, "its creation stands in as its last edit")?;
    Ok(())
}

/// Mutation this catches: the empty query still answering nothing; a trashed page listed; blocks searched
/// with no word.
#[tokio::test]
#[ignore = "database"]
async fn an_empty_query_lists_what_the_filters_admit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let other = member(pool).await?;
    let dec_01 = midnight(pool, "2026-12-01").await?;
    let dec_10 = midnight(pool, "2026-12-10").await?;

    let alpha = PageId::generate();
    tree_page(pool, alpha, "Alpha", None, false, author).await?;
    mark_indexed(pool, alpha, Some(dec_10)).await?;
    block(pool, alpha, "b1", "p1", "text").await?;
    let beta = PageId::generate();
    tree_page(pool, beta, "Beta", None, false, other).await?;
    mark_indexed(pool, beta, Some(dec_01)).await?;
    block(pool, beta, "b1", "p1", "text").await?;
    let gamma = PageId::generate();
    tree_page(pool, gamma, "Gamma", None, true, author).await?;
    mark_indexed(pool, gamma, Some(dec_10)).await?;
    block(pool, gamma, "b1", "p1", "text").await?;

    let blank = Ask { query: "", ..Ask::default() };
    let found = query::search(pool, &blank).await?;
    let ids: Vec<PageId> = found.pages.iter().map(|hit| hit.page.id).collect();
    be::eq!(ids.as_slice(), [alpha, beta], "the standing pages, latest edit first; the trash hidden")?;
    be::eq!(found.total, 2, "two pages stand")?;
    let alpha_hit = first_page(&found)?;
    let whole = vec![Part { text: "Alpha".to_owned(), hit: false }];
    be::eq!(alpha_hit.title_parts, whole, "the whole title answers unmarked")?;
    be::sure!(alpha_hit.blocks.is_empty(), "no block is searched when there is no word")?;
    let beta_hit = be::some!(found.pages.get(1), "the second page answers")?;
    let whole = vec![Part { text: "Beta".to_owned(), hit: false }];
    be::eq!(beta_hit.title_parts, whole, "its title whole and unmarked too")?;
    be::sure!(beta_hit.blocks.is_empty(), "and no blocks")?;

    let one_member = Ask { query: "", created_by: vec![other], ..Ask::default() };
    let (ids, total) = search_ids(pool, &one_member).await?;
    be::eq!(ids.as_slice(), [beta], "the author filter admits just its member's page")?;
    be::eq!(total, 1, "one page stands")?;
    Ok(())
}

/// Mutation this catches: the order ignored; untitled sorted first; `Created` reading the edit; `ё` or
/// case breaking the title order; `reverse` ignored; untitled reversed to the front; relevance reversed.
#[tokio::test]
#[ignore = "database"]
async fn each_sort_orders_as_named() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let jan = midnight(pool, "2026-01-01").await?;
    let feb = midnight(pool, "2026-02-01").await?;
    let mar = midnight(pool, "2026-03-01").await?;
    let apr = midnight(pool, "2026-04-01").await?;
    let dec_01 = midnight(pool, "2026-12-01").await?;
    let dec_05 = midnight(pool, "2026-12-05").await?;
    let dec_10 = midnight(pool, "2026-12-10").await?;

    let beta = PageId::generate();
    tree_page(pool, beta, "beta", None, false, author).await?;
    set_created(pool, beta, jan).await?;
    mark_indexed(pool, beta, Some(dec_10)).await?;
    block(pool, beta, "b1", "p1", "alpha inside beta").await?;
    let tree = PageId::generate();
    tree_page(pool, tree, "Ёлка", None, false, author).await?;
    set_created(pool, tree, feb).await?;
    mark_indexed(pool, tree, Some(dec_01)).await?;
    // Untitled, with no index row: its creation is its last edit.
    let untitled = PageId::generate();
    tree_page(pool, untitled, "", None, false, author).await?;
    set_created(pool, untitled, mar).await?;
    let alpha = PageId::generate();
    tree_page(pool, alpha, "alpha", None, false, author).await?;
    set_created(pool, alpha, apr).await?;
    mark_indexed(pool, alpha, Some(dec_05)).await?;

    let blank = Ask { query: "", ..Ask::default() };
    let (ids, total) = search_ids(pool, &blank).await?;
    be::eq!(ids.as_slice(), [beta, alpha, tree, untitled], "relevance with no word is the latest edit")?;
    be::eq!(total, 4, "four pages stand")?;

    let edited = Ask { query: "", order: query::Order::Edited, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &edited).await?;
    be::eq!(ids.as_slice(), [beta, alpha, tree, untitled], "edited: the same list, the edit leading")?;

    let edited_back = Ask { query: "", order: query::Order::Edited, reverse: true, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &edited_back).await?;
    be::eq!(ids.as_slice(), [untitled, tree, alpha, beta], "edited reversed: the earliest edit leads")?;

    let created = Ask { query: "", order: query::Order::Created, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &created).await?;
    be::eq!(ids.as_slice(), [alpha, untitled, tree, beta], "created: April first, January last")?;

    let created_back = Ask { query: "", order: query::Order::Created, reverse: true, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &created_back).await?;
    be::eq!(ids.as_slice(), [beta, tree, untitled, alpha], "created reversed: January first, April last")?;

    let title = Ask { query: "", order: query::Order::Title, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &title).await?;
    be::eq!(ids.as_slice(), [alpha, beta, tree, untitled], "title: by code, Latin before Cyrillic, untitled last")?;

    let title_back = Ask { query: "", order: query::Order::Title, reverse: true, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &title_back).await?;
    be::eq!(ids.as_slice(), [tree, beta, alpha, untitled], "title reversed: Z to A, untitled still last")?;

    let word = Ask { query: "alpha", ..Ask::default() };
    let (ids, total) = search_ids(pool, &word).await?;
    be::eq!(ids.as_slice(), [alpha, beta], "relevance: the title equal beats the text match")?;
    be::eq!(total, 2, "two pages hold the word")?;

    let word_back = Ask { query: "alpha", reverse: true, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &word_back).await?;
    be::eq!(ids.as_slice(), [alpha, beta], "relevance ignores the direction: the same list, the same way")?;

    let word_edited = Ask { query: "alpha", order: query::Order::Edited, ..Ask::default() };
    let (ids, _total) = search_ids(pool, &word_edited).await?;
    be::eq!(ids.as_slice(), [beta, alpha], "edited: the later edit leads, score aside")?;
    Ok(())
}

/// Mutation this catches: `%` not escaped; the title not folded.
#[tokio::test]
#[ignore = "database"]
async fn wildcards_and_case_are_plain_text() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let percent = PageId::generate();
    tree_page(pool, percent, "A", None, false, author).await?;
    mark_indexed(pool, percent, None).await?;
    block(pool, percent, "b1", "p1", "100% done").await?;
    let thousand = PageId::generate();
    tree_page(pool, thousand, "B", None, false, author).await?;
    mark_indexed(pool, thousand, None).await?;
    block(pool, thousand, "b1", "p1", "1000 done").await?;
    let urchin = PageId::generate();
    tree_page(pool, urchin, "ЁЖИК", None, false, author).await?;

    let ask = Ask { query: "100%", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(ids.as_slice(), [percent], "the `%` is plain text: only the block that says `100%` matches")?;
    be::eq!(total, 1, "and the `1000` one stands aside")?;

    let ask = Ask { query: "ежик", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::eq!(ids.as_slice(), [urchin], "`ё` is typed `е` and the title is still found")?;
    be::eq!(total, 1, "one page matched")?;
    Ok(())
}

/// Mutation this catches: blocks in page order only; more than three; the snippet unmarked.
#[tokio::test]
#[ignore = "database"]
async fn the_best_blocks_come_with_snippets() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let page = PageId::generate();
    tree_page(pool, page, "Whatever", None, false, author).await?;
    mark_indexed(pool, page, None).await?;
    block(pool, page, "a0", "a0", "alpha").await?;
    block(pool, page, "a1", "a1", "alpha beta").await?;
    block(pool, page, "a2", "a2", "beta").await?;
    block(pool, page, "a3", "a3", "alpha again").await?;
    block(pool, page, "a4", "a4", "gamma").await?;

    let ask = Ask { query: "alpha beta", ..Ask::default() };
    let found = query::search(pool, &ask).await?;
    let hit = first_page(&found)?;
    be::eq!(hit.page.id, page, "the page is found")?;
    let ids: Vec<&str> = hit.blocks.iter().map(|block| block.block_id.as_deref().unwrap_or_default()).collect();
    be::eq!(ids.as_slice(), ["a1", "a0", "a2"], "most words first, then page order, cut at three")?;
    let best = be::some!(hit.blocks.first(), "the block holding both words leads")?;
    let expected = vec![
        Part { text: "alpha".to_owned(), hit: true },
        Part { text: " ".to_owned(), hit: false },
        Part { text: "beta".to_owned(), hit: true },
    ];
    be::eq!(best.snippet, expected, "with both words marked in its snippet")?;
    Ok(())
}

/// Mutation this catches: the query and the index disagreeing on a column or the fold.
#[tokio::test]
#[ignore = "database"]
async fn an_indexed_page_is_found_by_its_words() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let page = PageId::generate();
    tree_page(pool, page, "A page", None, false, author).await?;
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        let entry = root.insert(&mut txn, "blk-1", MapPrelim::default());
        entry.insert(&mut txn, "type", "p");
        entry.insert(&mut txn, "pos", "blk-1");
        entry.insert(&mut txn, "html", TextPrelim::new("<b>Needle</b> in a haystack"));
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let journal = journal(pool);
    journal.append(page, author, &update, EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;

    let ask = Ask { query: "needle hay", ..Ask::default() };
    let found = query::search(pool, &ask).await?;
    be::eq!(found.total, 1, "the page the index holds is found")?;
    let hit = first_page(&found)?;
    be::eq!(hit.page.id, page, "and it is the page that was edited")?;
    let block = be::some!(hit.blocks.first(), "the block that holds the words answers")?;
    be::eq!(block.block_id.as_deref(), Some("blk-1"), "named by its id in the document")?;
    be::sure!(!block.snippet.is_empty(), "with a snippet to show")?;
    Ok(())
}

/// A block that shows no text stands in the index with an empty body (D-034), and is never a hit.
///
/// Mutation this catches: an empty body counted a hit (a page of blank rows answered for any word, or its total
/// counted); an empty row listed among a page's best blocks.
#[tokio::test]
#[ignore = "database"]
async fn rows_without_text_are_never_hits() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let plain = PageId::generate();
    tree_page(pool, plain, "Plain", None, false, author).await?;
    mark_indexed(pool, plain, None).await?;
    block(pool, plain, "a0", "a0", "").await?;
    block(pool, plain, "a1", "a1", "").await?;
    block(pool, plain, "a2", "a2", "alpha").await?;
    let nothing = PageId::generate();
    tree_page(pool, nothing, "Nothing", None, false, author).await?;
    mark_indexed(pool, nothing, None).await?;
    block(pool, nothing, "b0", "b0", "").await?;
    block(pool, nothing, "b1", "b1", "").await?;

    let ask = Ask { query: "alpha", ..Ask::default() };
    let found = query::search(pool, &ask).await?;
    be::eq!(found.total, 1, "one page holds the word")?;
    let hit = first_page(&found)?;
    be::eq!(hit.page.id, plain, "and it is the page whose block holds it")?;
    let ids: Vec<&str> = hit.blocks.iter().map(|block| block.block_id.as_deref().unwrap_or_default()).collect();
    be::eq!(ids.as_slice(), ["a2"], "its empty rows are none of its best blocks")?;

    let ask = Ask { query: "zzz", ..Ask::default() };
    let (ids, total) = search_ids(pool, &ask).await?;
    be::sure!(ids.is_empty(), "a word nothing holds answers no page")?;
    be::eq!(total, 0, "and counts none")?;
    Ok(())
}

/// A thread on `page`, on `block` or on the page itself, resolved or open, begun at `at_ms`.
async fn thread(
    pool: &PgPool,
    page: PageId,
    block: Option<&str>,
    resolved_by: Option<UserId>,
    at_ms: i64,
) -> erris::Result<Uuid> {
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO comment_threads (id, page_id, block_id, created_at, resolved_at, resolved_by)
         VALUES ($1, $2, $3, to_timestamp($4::bigint / 1000.0),
                 CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END, $5)",
    )
    .bind(id)
    .bind(page.0)
    .bind(block)
    .bind(at_ms)
    .bind(resolved_by.map(|by| by.0))
    .execute(pool)
    .await?;
    Ok(id)
}

/// A comment of `thread` by `author`, deleted or standing.
async fn comment(pool: &PgPool, thread: Uuid, author: UserId, body: &str, deleted: bool) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO comments (id, thread_id, author, body, created_at, deleted_at)
         VALUES ($1, $2, $3, $4, now(), CASE WHEN $5 THEN now() ELSE NULL END)",
    )
    .bind(Uuid::new_v4())
    .bind(thread)
    .bind(author.0)
    .bind(body)
    .bind(deleted)
    .execute(pool)
    .await?;
    Ok(())
}

/// A member named `name`, as a mention shows them.
async fn named(pool: &PgPool, name: &str) -> erris::Result<UserId> {
    let id = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(id.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{id}"))
        .bind(name)
        .execute(pool)
        .await?;
    Ok(id)
}

/// A page whose block says one word and whose comments say others (D-035): the words count as found across the two; a
/// comment on a block answers that block and its thread, one of the page's discussion its thread alone, its mention
/// shown by the member's name; a resolved thread's comment is found, a deleted comment never, nor the id a mention
/// holds; titles alone leave comments out.
///
/// Mutation this catches: comments not read by the match or by the hits; a deleted comment read; a resolved thread
/// left out; the mention's id left in the text compared; the mention shown as its id; `thread_id` or `block_id` of a
/// comment's hit dropped; *Titles only* reading comments.
#[tokio::test]
#[ignore = "database"]
async fn comments_are_found_as_text_is() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let ann = named(pool, "Ann").await?;

    let page = PageId::generate();
    tree_page(pool, page, "Plan", None, false, author).await?;
    mark_indexed(pool, page, None).await?;
    block(pool, page, "b1", "a0", "alpha").await?;
    let on_block = thread(pool, page, Some("b1"), None, 1_000).await?;
    comment(pool, on_block, author, "beta here", false).await?;
    comment(pool, on_block, author, "zeta gone", true).await?;
    let discussion = thread(pool, page, None, None, 2_000).await?;
    comment(pool, discussion, author, &format!("ask @[{ann}] about delta"), false).await?;
    let resolved = thread(pool, page, Some("b1"), Some(author), 3_000).await?;
    comment(pool, resolved, author, "omega settled", false).await?;

    let (ids, _total) = search_ids(pool, &Ask { query: "alpha beta", ..Ask::default() }).await?;
    be::eq!(ids.as_slice(), [page], "a word of the block and one of a comment find the page")?;

    let found = query::search(pool, &Ask { query: "beta", ..Ask::default() }).await?;
    let hit = first_page(&found)?;
    let first = be::some!(hit.blocks.first(), "the comment answers")?;
    be::eq!(first.block_id.as_deref(), Some("b1"), "with the block its thread stands on")?;
    be::eq!(first.thread_id.map(|id| id.0), Some(on_block), "and its thread")?;
    be::eq!(
        first.snippet,
        vec![Part { text: "beta".to_owned(), hit: true }, Part { text: " here".to_owned(), hit: false }],
        "its words marked"
    )?;

    let found = query::search(pool, &Ask { query: "delta", ..Ask::default() }).await?;
    let hit = first_page(&found)?;
    let first = be::some!(hit.blocks.first(), "the discussion's comment answers")?;
    be::eq!((first.block_id.as_deref(), first.thread_id.map(|id| id.0)), (None, Some(discussion)), "its thread alone")?;
    let shown: String = first.snippet.iter().map(|part| part.text.as_str()).collect();
    be::eq!(shown.as_str(), "ask @Ann about delta", "the mention shown by the member's name")?;

    let (ids, _total) = search_ids(pool, &Ask { query: "omega", ..Ask::default() }).await?;
    be::eq!(ids.as_slice(), [page], "a resolved thread's comment is found")?;
    let (ids, _total) = search_ids(pool, &Ask { query: "zeta", ..Ask::default() }).await?;
    be::sure!(ids.is_empty(), "a deleted comment never is")?;
    let id_text = ann.to_string();
    let piece = be::some!(id_text.get(..8), "the start of the member's id")?;
    let (ids, _total) = search_ids(pool, &Ask { query: piece, ..Ask::default() }).await?;
    be::sure!(ids.is_empty(), "nor the id a mention holds")?;
    let (ids, _total) = search_ids(pool, &Ask { query: "beta", titles_only: true, ..Ask::default() }).await?;
    be::sure!(ids.is_empty(), "titles alone leave comments out")?;
    Ok(())
}

/// A word in a comment scores as one in a block: of two pages, one holding it in a block and one in a comment, the more
/// recently edited leads. A page's hits are three at most, blocks and comments together, the blocks first among
/// equals, then the comments in the order the page's comments list them.
///
/// Mutation this catches: a comment's word left out of the `+10` a word in the text adds; comments ranked before
/// blocks, or by their block's id; comments past the three a page carries.
#[tokio::test]
#[ignore = "database"]
async fn comments_score_and_rank_as_text() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let now = now_ms(pool).await?;

    let in_block = PageId::generate();
    tree_page(pool, in_block, "One", None, false, author).await?;
    mark_indexed(pool, in_block, Some(now.saturating_sub(60_000))).await?;
    block(pool, in_block, "b1", "a0", "kappa").await?;
    let in_comment = PageId::generate();
    tree_page(pool, in_comment, "Two", None, false, author).await?;
    mark_indexed(pool, in_comment, Some(now)).await?;
    let talk = thread(pool, in_comment, None, None, 1_000).await?;
    comment(pool, talk, author, "kappa", false).await?;
    let (ids, _total) = search_ids(pool, &Ask { query: "kappa", ..Ask::default() }).await?;
    be::eq!(ids.as_slice(), [in_comment, in_block], "equal scores: the later edit first")?;

    let many = PageId::generate();
    tree_page(pool, many, "Many", None, false, author).await?;
    mark_indexed(pool, many, None).await?;
    block(pool, many, "z9", "a1", "lambda").await?;
    let later = thread(pool, many, Some("a"), None, 9_000).await?;
    comment(pool, later, author, "lambda later", false).await?;
    let earlier = thread(pool, many, Some("z"), None, 1_000).await?;
    comment(pool, earlier, author, "lambda earlier", false).await?;
    comment(pool, earlier, author, "lambda reply", false).await?;
    let found = query::search(pool, &Ask { query: "lambda", ..Ask::default() }).await?;
    let hit = first_page(&found)?;
    let threads: Vec<Option<Uuid>> = hit.blocks.iter().map(|one| one.thread_id.map(|id| id.0)).collect();
    be::eq!(
        threads,
        vec![None, Some(earlier), Some(earlier)],
        "the block, then the earliest thread's comments, three"
    )?;
    Ok(())
}

/// A row read through the journal is found by the text of its values (D-052): the entry stands first in the page
/// under `=values`, the hit names no block to jump to, and a reference to that entry lands nowhere.
///
/// Mutation this catches: the values left out of the reindex; their entry written after the blocks; its id answered
/// as a block to jump to; a reference resolved onto it as if it were a block.
#[tokio::test]
#[ignore = "database"]
async fn a_row_is_found_by_its_values_and_the_hit_names_no_block() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;

    let row = PageId::generate();
    tree_page(pool, row, "A row", None, false, author).await?;
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let values = doc.get_or_insert_map("values");
    {
        let mut txn = doc.transact_mut();
        let entry = root.insert(&mut txn, "blk-1", MapPrelim::default());
        entry.insert(&mut txn, "type", "p");
        entry.insert(&mut txn, "pos", "a0");
        entry.insert(&mut txn, "html", TextPrelim::new("Body text"));
        let value: std::collections::HashMap<String, yrs::Any> =
            std::collections::HashMap::from([("text".to_owned(), yrs::Any::from("Call the supplier"))]);
        values.insert(&mut txn, "p1", yrs::Any::from(value));
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let journal = journal(pool);
    journal.append(row, author, &update, EditMeta::default()).await?;
    let reindexed = index::reindex(pool, &journal, row).await?;
    be::eq!(reindexed.blocks, 2, "the block and the values' entry")?;
    let first: String = sqlx::query_scalar(
        "SELECT block_id FROM search_blocks WHERE page_id = $1 ORDER BY pos COLLATE \"C\", block_id LIMIT 1",
    )
    .bind(row.0)
    .fetch_one(pool)
    .await?;
    be::eq!(first.as_str(), crate::text::VALUES_ID, "the values stand first in the page")?;

    let ask = Ask { query: "supplier", ..Ask::default() };
    let found = query::search(pool, &ask).await?;
    be::eq!(found.total, 1, "the row is found by its value")?;
    let hit = first_page(&found)?;
    be::eq!(hit.page.id, row, "and it is the row")?;
    let block = be::some!(hit.blocks.first(), "the values answer as a hit")?;
    be::none!(&block.block_id, "naming no block to jump to")?;
    be::none!(&block.thread_id, "nor a thread")?;
    be::sure!(!block.snippet.is_empty(), "with a snippet of the value")?;

    let asked = crate::refs::BlockRef { page: row, block: crate::text::VALUES_ID.to_owned() };
    let resolved = crate::refs::resolve(pool, &[asked]).await?;
    let landed = be::some!(resolved.first(), "one answer")?;
    be::eq!(landed.state, crate::refs::State::Gone, "a reference never lands on the values")?;
    Ok(())
}
