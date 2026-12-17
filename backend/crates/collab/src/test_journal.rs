//! The in-memory [`Journal`] the tests drive the rooms with. Beyond recording appends in order and counting
//! loads, it can do what a real store does at its worst: refuse the next append, hold an append at the door
//! until released, and hold bytes that are no update at all (seeded, or repaired away).

use erris::tracked::TrackedResult;
use model::id::{PageId, UserId};
use model::journal::Journal;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

/// What the journal holds: the page contents by page, the log of `append` calls, and how many `load` calls ran.
#[derive(Default)]
struct Store {
    pages: HashMap<PageId, Vec<Vec<u8>>>,
    /// One entry per `append` call that stored, oldest first: this order is what the room promises the document
    /// matches.
    appends: Vec<(PageId, UserId, Vec<u8>)>,
    /// Appends that reached the journal — before any hold gate: a held append counts here but stores nothing.
    arrived: usize,
    loads: usize,
}

/// A journal for tests: instant, forgetful at will, and able to stall or refuse an append on command.
#[derive(Default)]
pub(crate) struct TestJournal {
    store: Mutex<Store>,
    /// Set to fail exactly one next append (consumed by that append).
    fail_next: AtomicBool,
    /// While a test holds this lock, appends wait here: nothing arrives, nothing stores.
    gate: tokio::sync::Mutex<()>,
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
        store.appends.iter().filter(|(at, _, _)| *at == page).map(|(_, _, update)| update.clone()).collect()
    }

    /// How many appends stored, on any page.
    pub(crate) fn append_count(&self) -> usize {
        self.store.lock().appends.len()
    }

    /// How many appends reached the journal, gate or no gate.
    pub(crate) fn arrived(&self) -> usize {
        self.store.lock().arrived
    }

    /// How many `load` calls ran — the room's promises about loading once, or again after a reload.
    pub(crate) fn loads(&self) -> usize {
        self.store.lock().loads
    }

    /// The next append will refuse; the one after it, not.
    pub(crate) fn fail_next_append(&self) {
        self.fail_next.store(true, Ordering::Release);
    }

    /// Blocks every append until the returned guard is dropped.
    pub(crate) async fn hold_appends(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.gate.lock().await
    }
}

impl Journal for TestJournal {
    async fn load(&self, page: PageId) -> erris::Result<Vec<Vec<u8>>> {
        let updates = {
            let mut store = self.store.lock();
            store.loads += 1;
            store.pages.get(&page).cloned().unwrap_or_default()
        };
        TrackedResult::Ok(updates)
    }

    async fn append(&self, page: PageId, author: UserId, update: &[u8]) -> erris::Result<()> {
        {
            let mut store = self.store.lock();
            store.arrived += 1;
        }
        let _gate = self.gate.lock().await;
        if self.fail_next.swap(false, Ordering::AcqRel) {
            return TrackedResult::Err(erris::report!("the test journal refuses this append"));
        }
        let mut store = self.store.lock();
        store.pages.entry(page).or_default().push(update.to_vec());
        store.appends.push((page, author, update.to_vec()));
        TrackedResult::Ok(())
    }
}
