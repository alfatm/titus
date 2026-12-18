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
    be::eq!(ids.len(), 0, "a query with no word answers no pages")?;
    be::eq!(total, 0, "and no total")?;

    let over_query = "a".repeat(201);
    let over = Ask { query: &over_query, ..Ask::default() };
    let outcome = query::search(pool, &over).await.into_std();
    let report = be::err!(outcome, "a 201-character query is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, query::Error::QueryTooLong)), "as QueryTooLong")?;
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
    let ids: Vec<&str> = hit.blocks.iter().map(|block| block.block_id.as_str()).collect();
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
    be::eq!(block.block_id.as_str(), "blk-1", "named by its id in the document")?;
    be::sure!(!block.snippet.is_empty(), "with a snippet to show")?;
    Ok(())
}
