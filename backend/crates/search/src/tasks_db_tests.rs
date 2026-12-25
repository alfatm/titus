//! The list of tasks over a real PostgreSQL: pages written through a `PgJournal` with a store that refuses everything
//! and read into the index by `index::reindex`, as the server's indexer reads them. Every database test takes a
//! database of its own from `testkit` and carries `#[ignore = "database"]`; they run under `just test-db -p search`.
//! The helpers are those of `refs_db_tests.rs`, copied here, never edited there.

use crate::index;
use crate::tasks::{self, Ask, LIST, Task};
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use yrs::{Doc, Map, MapPrelim, MapRef, ReadTxn, StateVector, TextPrelim, Transact, TransactionMut};

/// The store that keeps nothing: pages here are small and unsealed, and the journal never asks it for anything.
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

/// A member named `name`: `edits` and `pages` demand a `users` row.
async fn member(pool: &PgPool, name: &str) -> erris::Result<UserId> {
    let author = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(author.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{author}"))
        .bind(name)
        .execute(pool)
        .await?;
    Ok(author)
}

/// A page of the tree under `parent`, or at the top, titled `title`.
async fn tree_page(pool: &PgPool, author: UserId, parent: Option<PageId>, title: &str) -> erris::Result<PageId> {
    let page = PageId::generate();
    sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, $4, $5)")
        .bind(page.0)
        .bind(parent.map(|parent| parent.0))
        .bind(page.to_string())
        .bind(title)
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(page)
}

/// Sends the page to the trash, as `delete` marks it.
async fn trash(pool: &PgPool, page: PageId, author: UserId) -> erris::Result<()> {
    sqlx::query("UPDATE pages SET trashed_at = now(), trashed_by = $2 WHERE id = $1")
        .bind(page.0)
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(())
}

/// The page's last edit as the index read it, set by hand `hours` back: the order ticked ones are listed in.
async fn edited_hours_ago(pool: &PgPool, page: PageId, hours: i32) -> erris::Result<()> {
    sqlx::query("UPDATE search_pages SET edited_at = now() - make_interval(hours => $2) WHERE page_id = $1")
        .bind(page.0)
        .bind(hours)
        .execute(pool)
        .await?;
    Ok(())
}

/// One block as the editor writes it: `pos`, `type` and the shared `html`.
fn block(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, kind: &str, html: &str) -> MapRef {
    let entry = root.insert(txn, id, MapPrelim::default());
    entry.insert(txn, "pos", pos);
    entry.insert(txn, "type", kind);
    entry.insert(txn, "html", TextPrelim::new(html));
    entry
}

/// One block of a test page: id (its position too), type, ticked, deleted, text.
type TestBlock<'a> = (&'a str, &'a str, bool, bool, &'a str);

/// A page document of `blocks`.
fn page_doc(blocks: &[TestBlock<'_>]) -> Doc {
    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        for (id, kind, ticked, deleted, html) in blocks {
            let entry = block(&root, &mut txn, id, id, kind, html);
            if *ticked {
                entry.insert(&mut txn, "checked", true);
            }
            if *deleted {
                entry.insert(&mut txn, "deleted", true);
            }
        }
    }
    doc
}

/// Appends the whole state of `doc` as one edit of `page` and reads the page into the index.
async fn write(pool: &PgPool, page: PageId, author: UserId, doc: &Doc) -> erris::Result<()> {
    let journal = journal(pool);
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    journal.append(page, author, &update, EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;
    Ok(())
}

/// A date as the editor stores it.
fn date(value: &str) -> String {
    format!("<span data-date=\"{value}\">{}</span>", value.replace('T', " "))
}

/// The chip of `member` as the editor stores it.
fn chip(member: UserId) -> String {
    format!("<span data-person=\"{member}\">@Name</span>")
}

/// The open tasks of everybody on every page, at most 5 000.
fn open_all() -> Ask {
    Ask { done: false, mine: None, under: None, limit: tasks::LIMIT_MAX }
}

/// What a list says of each task: the page, the block, its text and its day.
fn listed(found: &[Task]) -> Vec<(PageId, String, String, Option<String>)> {
    found.iter().map(|task| (task.page, task.block.clone(), task.text.clone(), task.due.clone())).collect()
}

/// Open to-dos on two pages, a page under one of them, a page in the trash and one under it: the list holds the live
/// to-dos with text on the standing pages, by day — a day before that day's hours —, those with no day last, then by
/// title and place.
///
/// Mutation this catches: no-day ones first (`NULLS FIRST`); the title read before the day; the trash not followed
/// down to the pages under it; an empty to-do, a deleted one, a ticked one or a paragraph with a date listed.
#[tokio::test]
#[ignore = "database"]
async fn open_tasks_are_listed_by_day_then_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Author").await?;
    let beta = tree_page(pool, author, None, "Beta").await?;
    let alpha = tree_page(pool, author, None, "alpha").await?;
    let child = tree_page(pool, author, Some(alpha), "Child").await?;
    let bin = tree_page(pool, author, None, "Bin").await?;
    let hidden = tree_page(pool, author, Some(bin), "Hidden").await?;

    let hours = format!("Call {}", date("2026-12-26T15:00"));
    let day = format!("Buy {}", date("2026-12-26"));
    let earlier = format!("Send {}", date("2026-12-25"));
    let dated_paragraph = format!("Note {}", date("2026-12-01"));
    let doc = page_doc(&[
        ("b1", "todo", false, false, hours.as_str()),
        ("b2", "todo", false, false, "Plain"),
        ("b3", "todo", false, false, ""),
        ("b4", "todo", true, false, "Done already"),
        ("b5", "todo", false, true, "Deleted"),
        ("b6", "p", false, false, dated_paragraph.as_str()),
    ]);
    write(pool, beta, author, &doc).await?;
    write(
        pool,
        alpha,
        author,
        &page_doc(&[("a1", "todo", false, false, day.as_str()), ("a2", "todo", false, false, "Later")]),
    )
    .await?;
    write(pool, child, author, &page_doc(&[("c1", "todo", false, false, earlier.as_str())])).await?;
    write(pool, bin, author, &page_doc(&[("t1", "todo", false, false, "In the bin")])).await?;
    write(pool, hidden, author, &page_doc(&[("h1", "todo", false, false, "Under the bin")])).await?;
    trash(pool, bin, author).await?;

    let found = tasks::list(pool, open_all()).await?;
    let wanted = vec![
        (child, "c1".to_owned(), "Send 2026-12-25".to_owned(), Some("2026-12-25".to_owned())),
        (alpha, "a1".to_owned(), "Buy 2026-12-26".to_owned(), Some("2026-12-26".to_owned())),
        (beta, "b1".to_owned(), "Call 2026-12-26 15:00".to_owned(), Some("2026-12-26T15:00".to_owned())),
        (alpha, "a2".to_owned(), "Later".to_owned(), None),
        (beta, "b2".to_owned(), "Plain".to_owned(), None),
    ];
    be::eq!(listed(&found.tasks), wanted, "the open tasks, in order")?;
    be::eq!(found.total, 5, "all of them counted")?;
    let first = be::some!(found.tasks.first(), "a first task")?;
    be::eq!(first.page_title.as_str(), "Child", "the page's title as the tree has it")?;
    be::sure!(found.tasks.iter().all(|task| !task.done), "none of them ticked")?;
    Ok(())
}

/// A to-do naming Ann and Ben, one naming Ben, one naming nobody, on a page and the page under it: *mine* for Ann
/// lists hers alone, with both names; under the child lists the child's alone; the limit cuts the list and the total
/// still counts every task; a limit outside 1 to 5 000 and a page that does not exist are refused.
///
/// Mutation this catches: *mine* ignored or read as any name; the people dropped or not joined to their names; the
/// subtree read from the parent instead of the page named; `total` counted after the limit; the limit unchecked, or
/// left at 500.
#[tokio::test]
#[ignore = "database"]
async fn mine_under_and_limit_narrow_the_list() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let top = tree_page(pool, ann, None, "Top").await?;
    let child = tree_page(pool, ann, Some(top), "Child").await?;
    let both = format!("Plan with {} and {}", chip(ben), chip(ann));
    let bens = format!("Review {}", chip(ben));
    write(
        pool,
        top,
        ann,
        &page_doc(&[("t1", "todo", false, false, both.as_str()), ("t2", "todo", false, false, "Nobody")]),
    )
    .await?;
    write(pool, child, ann, &page_doc(&[("c1", "todo", false, false, bens.as_str())])).await?;

    let mine = tasks::list(pool, Ask { mine: Some(ann), ..open_all() }).await?;
    be::eq!(mine.tasks.len(), 1, "Ann's alone")?;
    let task = be::some!(mine.tasks.first(), "her task")?;
    be::eq!(task.block.as_str(), "t1", "the to-do naming her")?;
    let names: Vec<&str> = task.people.iter().map(|person| person.name.as_str()).collect();
    be::eq!(names, vec!["Ann", "Ben"], "both named, by name")?;

    let under = tasks::list(pool, Ask { under: Some(child), ..open_all() }).await?;
    let blocks: Vec<&str> = under.tasks.iter().map(|task| task.block.as_str()).collect();
    be::eq!(blocks, vec!["c1"], "the child's alone")?;
    let whole = tasks::list(pool, Ask { under: Some(top), ..open_all() }).await?;
    be::eq!(whole.total, 3, "the page and the one under it")?;

    let cut = tasks::list(pool, Ask { limit: 1, ..open_all() }).await?;
    be::eq!((cut.tasks.len(), cut.total), (1, 3), "one shown, three counted")?;
    let most = tasks::list(pool, Ask { limit: 5_000, ..open_all() }).await?;
    be::eq!(most.tasks.len(), 3, "a list of 5 000 is asked for")?;

    for limit in [0, 5_001] {
        let refused = tasks::list(pool, Ask { limit, ..open_all() }).await;
        let report = be::err!(refused, "a limit outside 1 to 5 000")?;
        let named = report.unwrap_ref::<tasks::Error>();
        be::sure!(matches!(named, Some(tasks::Error::LimitOutOfRange(asked)) if *asked == limit), "named as such")?;
    }
    let nowhere = PageId::generate();
    let refused = tasks::list(pool, Ask { under: Some(nowhere), ..open_all() }).await;
    let report = be::err!(refused, "a page that does not exist")?;
    let named = report.unwrap_ref::<pages::Error>();
    be::sure!(matches!(named, Some(pages::Error::NotFound(id)) if *id == nowhere), "answered as not found")?;
    Ok(())
}

/// Ticked to-dos on three pages edited at different times: the latest edited page first, its to-dos in page order.
///
/// Mutation this catches: ticked ones ordered by day, or the earliest edited first.
#[tokio::test]
#[ignore = "database"]
async fn ticked_tasks_come_latest_edited_page_first() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Author").await?;
    let old = tree_page(pool, author, None, "A old").await?;
    let new = tree_page(pool, author, None, "B new").await?;
    let early = format!("Early {}", date("2026-01-01"));
    write(pool, old, author, &page_doc(&[("o1", "todo", true, false, early.as_str())])).await?;
    write(pool, new, author, &page_doc(&[("n2", "todo", true, false, "Second"), ("n1", "todo", true, false, "First")]))
        .await?;
    edited_hours_ago(pool, old, 5).await?;
    edited_hours_ago(pool, new, 1).await?;

    let found = tasks::list(pool, Ask { done: true, ..open_all() }).await?;
    let blocks: Vec<(PageId, &str)> = found.tasks.iter().map(|task| (task.page, task.block.as_str())).collect();
    be::eq!(blocks, vec![(new, "n1"), (new, "n2"), (old, "o1")], "the latest edited page first")?;
    be::sure!(found.tasks.iter().all(|task| task.done), "all of them ticked")?;
    Ok(())
}

/// A tick written into the index moves the to-do from the open list to the ticked one at once, and leaves the page's
/// mark where it was; a paragraph's row named by the same call stays no to-do.
///
/// Mutation this catches: the mark moved with the tick (the indexer would skip the page); the tick written into a
/// row that is no to-do.
#[tokio::test]
#[ignore = "database"]
async fn a_tick_in_the_index_shows_at_once_and_keeps_the_mark() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Author").await?;
    let page = tree_page(pool, author, None, "Page").await?;
    write(pool, page, author, &page_doc(&[("b1", "todo", false, false, "Call"), ("b2", "p", false, false, "Text")]))
        .await?;
    let mark_before: i64 = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(page.0)
        .fetch_one(pool)
        .await?;

    tasks::set_done(pool, page, "b1", true).await?;
    tasks::set_done(pool, page, "b2", true).await?;
    let open = tasks::list(pool, open_all()).await?;
    be::sure!(open.tasks.is_empty(), "no longer open")?;
    let done = tasks::list(pool, Ask { done: true, ..open_all() }).await?;
    let blocks: Vec<&str> = done.tasks.iter().map(|task| task.block.as_str()).collect();
    be::eq!(blocks, vec!["b1"], "ticked, and the paragraph still no to-do")?;
    let mark_after: i64 = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(page.0)
        .fetch_one(pool)
        .await?;
    be::eq!(mark_after, mark_before, "the mark stays")?;
    Ok(())
}

/// A few thousand blocks of which a few hundred are to-dos: the list's plan reads the partial index on to-dos, for
/// the open and the ticked list alike.
///
/// Mutation this catches: a condition the partial index cannot answer (the plan falls back to reading every block).
#[tokio::test]
#[ignore = "database"]
async fn the_list_reads_the_partial_index_on_to_dos() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Author").await?;
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by)
         SELECT gen_random_uuid(), NULL, 'p' || lpad(n::text, 5, '0'), 'Page ' || n, $1 FROM generate_series(1, 200) n",
    )
    .bind(author.0)
    .execute(pool)
    .await?;
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq, edited_at) SELECT id, 1, now() FROM pages")
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO search_blocks (page_id, block_id, pos, body, task_done, due)
         SELECT p.id, 'b' || n, lpad(n::text, 4, '0'), 'Text ' || n,
                CASE WHEN n % 25 = 0 THEN n % 50 = 0 END,
                CASE WHEN n % 25 = 0 AND n % 3 = 0 THEN '2026-12-' || lpad((n % 28 + 1)::text, 2, '0') END
         FROM pages p CROSS JOIN generate_series(1, 25) n",
    )
    .execute(pool)
    .await?;
    sqlx::query("ANALYZE").execute(pool).await?;

    for done in [false, true] {
        let explained: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("EXPLAIN {LIST}")))
            .bind(done)
            .bind(None::<uuid::Uuid>)
            .bind(None::<uuid::Uuid>)
            .bind(tasks::LIMIT_MAX)
            .bind(tasks::TEXT_MAX_CHARS)
            .fetch_all(pool)
            .await?;
        let plan = explained.join("\n");
        be::sure!(plan.contains("search_blocks_tasks"), format!("the plan reads the partial index:\n{plan}"))?;
    }
    Ok(())
}
