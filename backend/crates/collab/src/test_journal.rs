//! The in-memory [`Journal`] the tests drive the rooms with. Beyond recording appends in order and counting
//! loads per page, it can do what a real store does at its worst: refuse the next append, hold one page's appends
//! — or its loads — at the door until released while other pages run on, and hold bytes that are no update at
//! all (seeded, or repaired away). `load_through` answers a prefix of the stored updates, uncounted and ungated.
//!
//! The gates are semaphores of one permit per page, and every call takes its permit through `acquire_owned().await`,
//! so a held gate makes the callers behind it really yield — nothing here spins or polls.

use erris::WrapReport;
use erris::tracked::TrackedResult;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Forward, Journal, NewThread};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// One stored append, as the room gave it.
struct Appended {
    page: PageId,
    author: UserId,
    update: Vec<u8>,
    title: Option<String>,
    icon: Option<Option<String>>,
    values: Option<Option<serde_json::Value>>,
    restored_from: Option<i64>,
    forwards: Vec<Forward>,
    comment: Option<NewThread>,
}

/// What the journal holds: the page contents by page, the log of `append` calls, and per-page counts of the
/// calls that arrived.
#[derive(Default)]
struct Store {
    pages: HashMap<PageId, Vec<Vec<u8>>>,
    /// One entry per `append` call that stored, oldest first: this order is what the room promises the document
    /// matches.
    appends: Vec<Appended>,
    /// Appends that reached the journal per page — before any hold gate: a held append counts here but stores
    /// nothing.
    arrived: HashMap<PageId, usize>,
    /// `load` calls that reached the journal per page, likewise counted on arrival, before any hold gate.
    loads: HashMap<PageId, usize>,
}

/// A journal for tests: instant, forgetful at will, and able to stall or refuse an append, or stall a load, on
/// command — per page, so one page can wait while another runs on.
#[derive(Default)]
pub(crate) struct TestJournal {
    store: Mutex<Store>,
    /// Set to fail exactly one next append (consumed by that append).
    fail_next: AtomicBool,
    append_gates: Mutex<HashMap<PageId, Arc<Semaphore>>>,
    load_gates: Mutex<HashMap<PageId, Arc<Semaphore>>>,
    /// The database each row stands in, as the tree would answer `database_of`.
    databases: Mutex<HashMap<PageId, PageId>>,
    /// A row's `database_of` waits at its gate, as its appends do.
    database_gates: Mutex<HashMap<PageId, Arc<Semaphore>>>,
    /// Set to fail every `database_of`.
    fail_database_of: AtomicBool,
}

impl TestJournal {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Makes the page's stored updates exactly these, replacing whatever was there — seeding a page (a corrupt
    /// update included), or repairing one after a failed load.
    pub(crate) fn set_page(&self, page: PageId, updates: Vec<Vec<u8>>) {
        let mut store = self.store.lock();
        store.pages.insert(page, updates);
    }

    /// The page's updates as stored by `append` (seeding is not an append), oldest first.
    pub(crate) fn appends(&self, page: PageId) -> Vec<Vec<u8>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.update.clone()).collect()
    }

    /// The titles the page's appends were given, oldest first — the title copies the room said rode with
    /// those edits, `None` where the edit changed no title.
    pub(crate) fn titles(&self, page: PageId) -> Vec<Option<String>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.title.clone()).collect()
    }

    /// The icon copies the page's appends were given, oldest first: `None` where the edit changed no icon,
    /// `Some(None)` where it cleared the tree's icon.
    pub(crate) fn icons(&self, page: PageId) -> Vec<Option<Option<String>>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.icon.clone()).collect()
    }

    /// The copies of the values the page's appends were given, oldest first: `None` where the edit changed none,
    /// `Some(None)` where it took the last of them.
    pub(crate) fn values(&self, page: PageId) -> Vec<Option<Option<serde_json::Value>>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.values.clone()).collect()
    }

    /// Makes `row` a row of `database`, as the tree's `database_of` answers.
    pub(crate) fn set_database(&self, row: PageId, database: PageId) {
        self.databases.lock().insert(row, database);
    }

    /// Makes every later `database_of` fail.
    pub(crate) fn fail_database_of(&self) {
        self.fail_database_of.store(true, Ordering::Release);
    }

    /// The edits the page's appends restored, oldest first: `None` for an edit a client sent.
    pub(crate) fn restores(&self, page: PageId) -> Vec<Option<i64>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.restored_from).collect()
    }

    /// The forwards the page's appends filed, one entry per append, oldest first: empty for an edit that moved
    /// no block in.
    pub(crate) fn forwards(&self, page: PageId) -> Vec<Vec<Forward>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.forwards.clone()).collect()
    }

    /// The threads the page's appends opened, one entry per append, oldest first: `None` for an edit that marks no
    /// comment's text.
    pub(crate) fn comments(&self, page: PageId) -> Vec<Option<NewThread>> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.comment.clone()).collect()
    }

    /// The authors of the page's appends, oldest first.
    pub(crate) fn authors(&self, page: PageId) -> Vec<UserId> {
        let store = self.store.lock();
        store.appends.iter().filter(|at| at.page == page).map(|at| at.author).collect()
    }

    /// How many appends stored, on any page.
    pub(crate) fn append_count(&self) -> usize {
        let store = self.store.lock();
        store.appends.len()
    }

    /// How many appends for `page` reached the journal, gate or no gate.
    pub(crate) fn arrived(&self, page: PageId) -> usize {
        let store = self.store.lock();
        match store.arrived.get(&page) {
            Some(count) => *count,
            None => 0,
        }
    }

    /// How many `load` calls for `page` reached the journal, gate or no gate — the room's promises about loading
    /// once, or again after a reload.
    pub(crate) fn loads(&self, page: PageId) -> usize {
        let store = self.store.lock();
        match store.loads.get(&page) {
            Some(count) => *count,
            None => 0,
        }
    }

    /// Makes the next append refuse; the one after it, not.
    pub(crate) fn fail_next_append(&self) {
        self.fail_next.store(true, Ordering::Release);
    }

    /// Blocks this page's appends until the returned guard is dropped; other pages are untouched.
    pub(crate) async fn hold_appends(&self, page: PageId) -> erris::Result<OwnedSemaphorePermit> {
        let gate = self.gate(&self.append_gates, page);
        let held = gate.acquire_owned().await.wrap_report("the test journal's append gate is never closed")?;
        TrackedResult::Ok(held)
    }

    /// Blocks this page's loads until the returned guard is dropped; other pages are untouched.
    pub(crate) async fn hold_loads(&self, page: PageId) -> erris::Result<OwnedSemaphorePermit> {
        let gate = self.gate(&self.load_gates, page);
        let held = gate.acquire_owned().await.wrap_report("the test journal's load gate is never closed")?;
        TrackedResult::Ok(held)
    }

    /// Blocks every `database_of` of this row until the returned guard is dropped.
    pub(crate) async fn hold_database_of(&self, row: PageId) -> erris::Result<OwnedSemaphorePermit> {
        let gate = self.gate(&self.database_gates, row);
        let held = gate.acquire_owned().await.wrap_report("the test journal's database gate is never closed")?;
        TrackedResult::Ok(held)
    }

    /// The page's one-permit gate in `gates`, created on first use so holders and callers always meet the
    /// same semaphore.
    fn gate(&self, gates: &Mutex<HashMap<PageId, Arc<Semaphore>>>, page: PageId) -> Arc<Semaphore> {
        let mut gates = gates.lock();
        let gate = gates.entry(page).or_insert_with(|| Arc::new(Semaphore::new(1)));
        Arc::clone(gate)
    }
}

impl Journal for TestJournal {
    async fn load(&self, page: PageId) -> erris::Result<Vec<Vec<u8>>> {
        {
            let mut store = self.store.lock();
            let count = store.loads.entry(page).or_default();
            *count += 1;
        }
        let gate = self.gate(&self.load_gates, page);
        // `None` only for a closed semaphore — this journal never closes its gates.
        let _held = gate.acquire_owned().await.ok();
        let updates = {
            let store = self.store.lock();
            store.pages.get(&page).cloned().unwrap_or_default()
        };
        TrackedResult::Ok(updates)
    }

    async fn load_through(&self, page: PageId, seq: i64) -> erris::Result<Option<Vec<Vec<u8>>>> {
        let store = self.store.lock();
        let updates = store.pages.get(&page);
        let wanted = usize::try_from(seq).ok().filter(|count| *count >= 1);
        let through = match (updates, wanted) {
            (Some(updates), Some(count)) => updates.get(..count).map(<[Vec<u8>]>::to_vec),
            _ => None,
        };
        TrackedResult::Ok(through)
    }

    async fn append(&self, page: PageId, author: UserId, update: &[u8], meta: EditMeta<'_>) -> erris::Result<()> {
        {
            let mut store = self.store.lock();
            let count = store.arrived.entry(page).or_default();
            *count += 1;
        }
        let gate = self.gate(&self.append_gates, page);
        // `None` only for a closed semaphore — this journal never closes its gates.
        let _held = gate.acquire_owned().await.ok();
        let fail = self.fail_next.swap(false, Ordering::AcqRel);
        if fail {
            return TrackedResult::Err(erris::report!("the test journal refuses this append"));
        }
        let mut store = self.store.lock();
        store.pages.entry(page).or_default().push(update.to_vec());
        store.appends.push(Appended {
            page,
            author,
            update: update.to_vec(),
            title: meta.title.map(str::to_owned),
            icon: meta.icon.map(|icon| icon.map(str::to_owned)),
            values: meta.values.map(|values| values.cloned()),
            restored_from: meta.restored_from,
            forwards: meta.forwards.to_vec(),
            comment: meta.comment.cloned(),
        });
        TrackedResult::Ok(())
    }

    async fn database_of(&self, page: PageId) -> erris::Result<Option<PageId>> {
        let gate = self.gate(&self.database_gates, page);
        // `None` only for a closed semaphore — this journal never closes its gates.
        let _held = gate.acquire_owned().await.ok();
        let fail = self.fail_database_of.load(Ordering::Acquire);
        if fail {
            return TrackedResult::Err(erris::report!("the test journal refuses to say where {page} stands"));
        }
        let database = self.databases.lock().get(&page).copied();
        TrackedResult::Ok(database)
    }
}
