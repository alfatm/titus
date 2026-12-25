//! The search indexer over a real PostgreSQL and a store that refuses everything: it reads an edited page
//! into the index while asked, goes past a page it cannot read, and returns when asked to stop. Every test
//! takes a database of its own from `testkit` and carries `#[ignore = "database"]`; they run under
//! `just test-db -p server indexer`.
//!
//! The block documents are pre-encoded: this crate's tests carry no `yrs` dependency, so the bytes of the
//! one-page document — a `blocks` map holding `b1`, a `p` at `pos` `b1` whose `html` says `needle text` —
//! stand here as the v1 update `yrs` encodes for it, applied whole to the empty document. Any later reader
//! can re-derive them from `search`'s `text_tests`; the tests below only ever append them. A document whose block
//! names a member is the same bytes with that one string swapped ([`update_saying`]).

use crate::indexer::{self, Timing};
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use sqlx::types::uuid::Uuid;
use std::sync::Arc;
use testkit::Database;
use tokio::sync::watch;

/// The v1 encoding of the one-block document (see the module doc): a page whose single block says
/// `needle text`. Generated once with `yrs` (the same `encode_state_as_update_v1(&StateVector::default())`
/// the seed and `text_tests` use) and frozen here, since this crate's tests carry no `yrs` dependency.
const NEEDLE_UPDATE: &[u8] = &[
    1, 5, 195, 176, 181, 241, 249, 181, 111, 0, 39, 1, 6, 98, 108, 111, 99, 107, 115, 2, 98, 49, 1, 40, 0, 195, 176,
    181, 241, 249, 181, 111, 0, 4, 116, 121, 112, 101, 1, 119, 1, 112, 40, 0, 195, 176, 181, 241, 249, 181, 111, 0, 3,
    112, 111, 115, 1, 119, 2, 98, 49, 39, 0, 195, 176, 181, 241, 249, 181, 111, 0, 4, 104, 116, 109, 108, 2, 4, 0, 195,
    176, 181, 241, 249, 181, 111, 3, 11, 110, 101, 101, 100, 108, 101, 32, 116, 101, 120, 116, 0,
];

/// The store that keeps nothing: an unsealed page never reaches it, and a test that needed a sealed run
/// would fail loudly here.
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

/// A member to author edits: `edits` demands a `users` row.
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

/// A page of the tree — without its `pages` row the sweep never sees a page.
async fn tree_page(pool: &PgPool, page: PageId, author: UserId) -> erris::Result<()> {
    sqlx::query("INSERT INTO pages (id, position, title, created_by) VALUES ($1, $2, $3, $4)")
        .bind(page.0)
        .bind(page.to_string())
        .bind("A page")
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(())
}

/// A journal on this pool that will never be asked to seal.
fn journal(pool: &PgPool) -> PgJournal<RefusingStore> {
    PgJournal::new(pool.clone(), Arc::new(RefusingStore), SealLimits::default())
}

/// The indexer over this pool and journal, ticking every `every`, telling `told` whose name a read changed, with the
/// sender that stops it.
fn spawn(
    pool: PgPool,
    journal: PgJournal<RefusingStore>,
    timing: Timing,
    told: impl Fn(&[UserId]) + Send + Sync + 'static,
) -> (watch::Sender<bool>, tokio::task::JoinHandle<()>) {
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(indexer::run(pool, Arc::new(journal), timing, stop_rx, told));
    (stop_tx, handle)
}

/// A `told` that hears nothing worth keeping.
fn deaf(_members: &[UserId]) {}

/// The one-block document of [`NEEDLE_UPDATE`] with its text `html` instead of `needle text`. The string is the
/// update's last struct, written as its length (one byte below 128) and its UTF-8, followed by the empty delete set:
/// swapping it changes nothing else, since no later struct counts from its length.
fn update_saying(html: &str) -> erris::Result<Vec<u8>> {
    let len = u8::try_from(html.len()).ok().filter(|len| *len < 128);
    let len = be::some!(len, "a text short enough for one length byte: {html}")?;
    let cut = NEEDLE_UPDATE.len().saturating_sub("needle text".len() + 2);
    let head = be::some!(NEEDLE_UPDATE.get(..cut), "the update before its string")?;
    let mut update = head.to_vec();
    update.push(len);
    update.extend_from_slice(html.as_bytes());
    update.push(0);
    Ok(update)
}

/// The tick the tests run on: fast enough that the two sweeps a fresh page needs arrive well inside the
/// 5 s they wait for.
fn quick() -> Timing {
    Timing {
        every: std::time::Duration::from_millis(50),
        max_lag: std::time::Duration::from_secs(10),
        retry: std::time::Duration::from_secs(10),
    }
}

/// The `search_pages` mark standing for the page, if any.
async fn mark(pool: &PgPool, page: PageId) -> erris::Result<Option<i64>> {
    let mark: Option<i64> = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(page.0)
        .fetch_optional(pool)
        .await?;
    Ok(mark)
}

/// Mutation this catches: a `run` that never reindexes, or that does not hear the stop.
#[tokio::test]
#[ignore = "database"]
async fn the_indexer_indexes_an_edited_page_and_a_stop_returns_the_task() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);
    journal.append(page, author, NEEDLE_UPDATE, EditMeta::default()).await?;

    let (stop_tx, handle) = spawn(pool.clone(), journal, quick(), deaf);

    // At most 5 s (100 polls of 50 ms): the block's row appears — first sweep remembers the page, the
    // next finds its head unmoved and reads it.
    let mut rows: Vec<(String, String)> = Vec::new();
    let mut polls = 0u32;
    while rows.is_empty() && polls < 100 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        rows = sqlx::query_as("SELECT block_id, body FROM search_blocks WHERE page_id = $1")
            .bind(page.0)
            .fetch_all(pool)
            .await?;
        polls = polls.saturating_add(1);
    }
    be::eq!(rows, vec![("b1".to_owned(), "needle text".to_owned())], "the indexer indexed the page within 5 s")?;
    let mark = be::some!(mark(pool, page).await?, "the mark stands with the rows")?;
    be::eq!(mark, 1, "the mark names the edit read")?;

    // The stop is heard: the task returns within 5 s.
    let asked = stop_tx.send(true).is_ok();
    be::sure!(asked, "the indexer is still watching for the stop")?;
    let joined = be::ok!(
        tokio::time::timeout(std::time::Duration::from_secs(5), handle).await,
        "the indexer returned within 5 s of the stop"
    )?;
    be::ok!(joined, "and ended on its own answer, not a cancellation")?;
    Ok(())
}

/// Mutation this catches: an error that ends the tick or the task.
#[tokio::test]
#[ignore = "database"]
async fn a_page_that_cannot_be_read_does_not_stop_the_others() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool);

    // Fixed ids so the sweep meets the unreadable page first: its failure must not spare the next.
    let broken = PageId(Uuid::from_u128(1));
    let good = PageId(Uuid::from_u128(2));
    tree_page(pool, broken, author).await?;
    tree_page(pool, good, author).await?;
    journal.append(broken, author, &[0xFF; 4], EditMeta::default()).await?;
    journal.append(good, author, NEEDLE_UPDATE, EditMeta::default()).await?;

    let (stop_tx, handle) = spawn(pool.clone(), journal, quick(), deaf);

    let mut rows: Vec<(String, String)> = Vec::new();
    let mut polls = 0u32;
    while rows.is_empty() && polls < 100 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        rows = sqlx::query_as("SELECT block_id, body FROM search_blocks WHERE page_id = $1")
            .bind(good.0)
            .fetch_all(pool)
            .await?;
        polls = polls.saturating_add(1);
    }
    be::eq!(
        rows,
        vec![("b1".to_owned(), "needle text".to_owned())],
        "the page after the unreadable one was indexed within 5 s"
    )?;
    let broken_mark = mark(pool, broken).await?;
    be::none!(broken_mark, "the unreadable page has no mark: it is left as it was")?;

    stop_tx.send(true).ok();
    let joined = be::ok!(
        tokio::time::timeout(std::time::Duration::from_secs(5), handle).await,
        "the indexer returned within 5 s of the stop"
    )?;
    be::ok!(joined, "and ended on its own answer, not a cancellation")?;
    Ok(())
}

/// A page whose block names Ann is read: the callback hears Ann, once, after the read. The same document appended
/// again is read once more, its mark reaching the new head, and the callback hears nothing more.
///
/// Mutation this catches: `Reindexed.people` never handed on (nothing heard); handed on for every read, an empty one
/// included (a second call); a member heard twice for one read.
#[tokio::test]
#[ignore = "database"]
async fn whose_name_changed_is_told_after_the_read() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let ann = UserId(Uuid::from_u128(0x0a11_0000_0000_4000_8000_0000_0000_0001));
    let named = update_saying(&format!("<span data-person=\"{}\">@Ann</span>", ann.0))?;
    let writer = journal(pool);
    writer.append(page, author, &named, EditMeta::default()).await?;

    let (heard_tx, mut heard_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<UserId>>();
    let told = move |members: &[UserId]| {
        heard_tx.send(members.to_vec()).ok();
    };
    let (stop_tx, handle) = spawn(pool.clone(), journal(pool), quick(), told);

    let first = tokio::time::timeout(std::time::Duration::from_secs(5), heard_rx.recv()).await;
    let first = be::ok!(first, "the callback is called within 5 s")?;
    be::eq!(first, Some(vec![ann]), "with Ann, once")?;
    be::eq!(mark(pool, page).await?, Some(1), "after the read was written")?;

    writer.append(page, author, &named, EditMeta::default()).await?;
    let mut read = mark(pool, page).await?;
    let mut polls = 0u32;
    while read != Some(2) && polls < 100 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        read = mark(pool, page).await?;
        polls = polls.saturating_add(1);
    }
    be::eq!(read, Some(2), "the page is read again within 5 s")?;
    stop_tx.send(true).ok();
    let joined = be::ok!(
        tokio::time::timeout(std::time::Duration::from_secs(5), handle).await,
        "the indexer returned within 5 s of the stop"
    )?;
    be::ok!(joined, "and ended on its own answer")?;
    be::sure!(heard_rx.try_recv().is_err(), "a read that changes no name calls nothing")?;
    Ok(())
}
