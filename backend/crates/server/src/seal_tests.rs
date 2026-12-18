//! The seal scheduler over a real PostgreSQL and a small in-memory [`journal::ObjectStore`]: it seals
//! what is due, goes past a page whose seal fails, survives a store that refuses everything, and
//! returns when asked to stop. Every test
//! takes a database of its own from `testkit` and carries `#[ignore = "database"]`; they run under
//! `just test-db -p server`.

use crate::seal;
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use testkit::Database;
use tokio::sync::{Mutex, watch};

/// The store the tests control: objects in a map, every put refused on command, and every put counted
/// through a watch so a test learns a seal attempt reached the store without sleeping. It honours the
/// trait's write-once contract: the same bytes under a standing key are the seal retrying its own
/// write and answer `Ok`; other bytes are refused.
#[derive(Default)]
struct MemStore {
    objects: Mutex<HashMap<String, Vec<u8>>>,
    /// The puts that reached the store, counted before any refusal; the test's view of the scheduler's
    /// attempts.
    put_arrivals: watch::Sender<usize>,
    /// Set once: from then on every put is refused.
    fail_puts: AtomicBool,
    /// Set once: from then on every put whose key holds this text is refused.
    fail_keys_holding: OnceLock<String>,
}

impl MemStore {
    fn new() -> Self {
        Self::default()
    }

    fn fail_every_put(&self) {
        self.fail_puts.store(true, Ordering::Release);
    }

    fn fail_puts_of(&self, page: PageId) {
        self.fail_keys_holding.set(page.to_string()).ok();
    }

    fn put_arrivals(&self) -> watch::Receiver<usize> {
        self.put_arrivals.subscribe()
    }
}

impl ObjectStore for MemStore {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> erris::Result<()> {
        self.put_arrivals.send_modify(|count| *count += 1);
        let refused_key = self.fail_keys_holding.get().is_some_and(|text| key.contains(text.as_str()));
        let refusing = self.fail_puts.load(Ordering::Acquire) || refused_key;
        if refusing {
            return Err(erris::report!("the test store refuses every put"));
        }
        let mut objects = self.objects.lock().await;
        let standing = objects.get(key);
        let retry = standing.is_some_and(|kept| *kept == bytes);
        let taken = standing.is_none();
        let keeps = taken || retry;
        if !keeps {
            return Err(erris::report!("the test store refuses to overwrite a standing object"));
        }
        objects.insert(key.to_owned(), bytes);
        Ok(())
    }

    async fn get(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        Ok(self.objects.lock().await.get(key).cloned())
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

/// A page is due past 3 unsealed edits; the byte limits stay generous so only the count ever bites.
const DUE_ABOVE_THREE: SealLimits = SealLimits { due_edits: 3, due_bytes: 1_048_576, max_segment_bytes: 65_536 };

/// A payload of `len` bytes, distinct for distinct seeds.
fn blob(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| seed.saturating_add(i as u8)).collect()
}

/// The scheduler over this journal, ticking every `every`, with the sender that stops it.
fn spawn(journal: Arc<PgJournal<MemStore>>, every: Duration) -> (watch::Sender<bool>, tokio::task::JoinHandle<()>) {
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(async move {
        seal::run(journal, every, stop_rx).await;
    });
    (stop_tx, handle)
}

/// Four 12-byte edits: past 3, so the page is due the moment it stands.
async fn append_a_due_page(journal: &PgJournal<MemStore>, author: UserId) -> erris::Result<PageId> {
    let page = PageId::generate();
    for n in 1..=4u8 {
        be::ok!(journal.append(page, author, &blob(n, 12), EditMeta::default()).await, "an append answers")?;
    }
    Ok(page)
}

/// The scheduler seals the page that is due, and a stop returns the task. The interval is an hour: the
/// first tick fires at once and seals, then the task waits in its `select!`, so only the stop arm can
/// end it within 5 s. Mutation: a `run` that never calls `seal` (the page stays due) or whose `select!`
/// does not hear the stop (the join times out).
#[tokio::test]
#[ignore = "database"]
async fn the_scheduler_seals_a_due_page_and_a_stop_returns_the_task() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = Arc::new(PgJournal::new(pool.clone(), Arc::new(MemStore::new()), DUE_ABOVE_THREE));
    let page = append_a_due_page(&journal, author).await?;
    let mut due = be::ok!(journal.due().await, "the due sweep answers")?;
    be::sure!(due.contains(&page), "the page starts out due")?;

    let (stop_tx, handle) = spawn(Arc::clone(&journal), Duration::from_secs(3600));

    // At most 5 s (100 polls of 50 ms): the page drops out of `due` once its edits are sealed.
    let mut polls = 0u32;
    while !due.is_empty() && polls < 100 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        due = be::ok!(journal.due().await, "the sweep is asked again")?;
        polls += 1;
    }
    be::empty!(&due, "the scheduler sealed the due page within 5 s")?;

    // The stop is heard: the task returns within 5 s.
    let asked = stop_tx.send(true).is_ok();
    be::sure!(asked, "the scheduler is still watching for the stop")?;
    let joined = be::ok!(
        tokio::time::timeout(Duration::from_secs(5), handle).await,
        "the scheduler returned within 5 s of the stop"
    )?;
    be::ok!(joined, "and ended on its own answer, not a cancellation")?;

    // The seal moved the whole run: the rows are gone and the object stands in the store.
    let rows: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    be::eq!(rows, 0, "the sealed edits left `edits`")?;
    let segments: i64 =
        sqlx::query_scalar("SELECT count(*) FROM segments WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    be::eq!(segments, 1, "one segment index describes them")?;
    Ok(())
}

/// A store that refuses every put keeps the page due and the scheduler ticking: two attempts reach
/// the store, the edits stay where they are, and a stop still returns the task. Mutation: a tick
/// error that ends the task (the second attempt never arrives, or the join hangs on a panicked task).
#[tokio::test]
#[ignore = "database"]
async fn a_store_refusing_every_put_keeps_the_page_due_and_the_scheduler_beating() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(MemStore::new());
    store.fail_every_put();
    let mut arrivals = store.put_arrivals();
    let journal = Arc::new(PgJournal::new(pool.clone(), Arc::clone(&store), DUE_ABOVE_THREE));
    let page = append_a_due_page(&journal, author).await?;

    let (stop_tx, handle) = spawn(Arc::clone(&journal), Duration::from_millis(10));

    // Two refused attempts, within 5 s: the tick survived the first error.
    let counted = be::ok!(
        tokio::time::timeout(Duration::from_secs(5), arrivals.wait_for(|count| *count >= 2)).await,
        "the scheduler kept trying past the refusals"
    )?;
    // The count is copied out at once: the `Ref` holds the watch's read lock, and the scheduler's next
    // refused put waits on that lock synchronously, which on this one-thread runtime would hang the test.
    let count = *be::ok!(counted, "the store still watches its puts")?;
    be::ge!(count, 2, "two seal attempts reached the store")?;

    // Nothing was sealed: the page stands due and its edits stand in `edits`.
    let due = be::ok!(journal.due().await, "the due sweep answers")?;
    be::sure!(due.contains(&page), "the refused page is still due")?;
    let rows: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    be::eq!(rows, 4, "every edit is where it was")?;

    // A stop still returns the task.
    stop_tx.send(true).ok();
    let joined = be::ok!(
        tokio::time::timeout(Duration::from_secs(5), handle).await,
        "the scheduler returned within 5 s of the stop"
    )?;
    be::ok!(joined, "and ended on its own answer, not a cancellation")?;
    Ok(())
}

/// A page whose seal fails does not end the tick: the next due page is still sealed, and the failed
/// one stays due with its edits in place. Mutation: a failed seal that returns from the tick instead
/// of going on (the second page stays due).
#[tokio::test]
#[ignore = "database"]
async fn a_failed_seal_goes_on_to_the_next_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(MemStore::new());
    let journal = Arc::new(PgJournal::new(pool.clone(), Arc::clone(&store), DUE_ABOVE_THREE));
    let first = append_a_due_page(&journal, author).await?;
    let second = append_a_due_page(&journal, author).await?;
    // The sweep's order decides which page is sealed first; the store refuses that one alone.
    let due = be::ok!(journal.due().await, "the due sweep answers")?;
    be::eq!(due.len(), 2, "both pages start out due")?;
    let refused = due.first().copied().unwrap_or(first);
    let sealed = if refused == first { second } else { first };
    store.fail_puts_of(refused);

    // An hour between ticks: the first tick alone must reach the second page.
    let (stop_tx, handle) = spawn(Arc::clone(&journal), Duration::from_secs(3600));

    let mut due = be::ok!(journal.due().await, "the sweep is asked again")?;
    let mut polls = 0u32;
    while due.contains(&sealed) && polls < 100 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        due = be::ok!(journal.due().await, "the sweep is asked again")?;
        polls += 1;
    }
    be::sure!(!due.contains(&sealed), "the page after the failed one was sealed within 5 s")?;
    be::sure!(due.contains(&refused), "the refused page is still due")?;
    let rows: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(refused.0).fetch_one(pool).await?;
    be::eq!(rows, 4, "every edit of the refused page is where it was")?;

    stop_tx.send(true).ok();
    let joined = be::ok!(
        tokio::time::timeout(Duration::from_secs(5), handle).await,
        "the scheduler returned within 5 s of the stop"
    )?;
    be::ok!(joined, "and ended on its own answer, not a cancellation")?;
    Ok(())
}
