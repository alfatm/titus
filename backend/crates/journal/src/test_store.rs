//! The in-memory [`ObjectStore`] the tests seal into. Beyond holding and listing objects, it can do what
//! an object store does at its worst: refuse the next put, answer `Ok` to a put while keeping nothing,
//! corrupt or remove a stored object, and hold a put — or a get, per key — at the door until released.
//!
//! The gates are one-permit semaphores and every call takes its permit through `acquire_owned().await`, so
//! a held gate makes the caller behind it really yield — nothing here spins, polls or sleeps. Arrival
//! counters (`tokio::sync::watch`) let a test learn that a call reached the store, which is the only
//! ordering a gated test needs.

use crate::store::ObjectStore;
use erris::prelude::*;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, watch};

/// A store the tests control: instant, forgetful at will, and able to stall or refuse a put, stall a
/// single key's gets, or hand back damaged bytes on command.
pub(crate) struct TestStore {
    objects: Mutex<HashMap<String, Vec<u8>>>,
    /// The keys of every put that reached the store, in arrival order — before any gate or refusal.
    puts: Mutex<Vec<String>>,
    /// Puts that reached the store so far; a test waits on this to learn a seal reached its `put`.
    put_arrivals: watch::Sender<usize>,
    /// Gets that reached the store so far, for the same purpose on the read side.
    get_arrivals: watch::Sender<usize>,
    /// Set to fail exactly one next put (consumed by that put).
    fail_next_put: AtomicBool,
    /// Set to answer one next put with `Ok` while keeping nothing (consumed by that put).
    swallow_next_put: AtomicBool,
    /// The one gate all puts meet.
    put_gate: Arc<Semaphore>,
    /// Per-key get gates: a held gate stalls that one key's gets while every other key reads on — which
    /// is what lets a load wait mid-fetch while a seal commits.
    get_gates: Mutex<HashMap<String, Arc<Semaphore>>>,
}

impl Default for TestStore {
    fn default() -> Self {
        Self {
            objects: Mutex::new(HashMap::new()),
            puts: Mutex::new(Vec::new()),
            put_arrivals: watch::channel(0).0,
            get_arrivals: watch::channel(0).0,
            fail_next_put: AtomicBool::new(false),
            swallow_next_put: AtomicBool::new(false),
            put_gate: Arc::new(Semaphore::new(1)),
            get_gates: Mutex::new(HashMap::new()),
        }
    }
}

impl TestStore {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// The keys of the puts that reached the store, oldest first.
    pub(crate) fn put_keys(&self) -> Vec<String> {
        self.puts.lock().clone()
    }

    /// The object stored under `key`, as the store holds it now.
    pub(crate) fn object(&self, key: &str) -> Option<Vec<u8>> {
        self.objects.lock().get(key).cloned()
    }

    /// Makes the next put refuse; the one after it, not.
    pub(crate) fn fail_next_put(&self) {
        self.fail_next_put.store(true, Ordering::Release);
    }

    /// Makes the next put answer `Ok` while keeping nothing — the store that lies about durability.
    pub(crate) fn swallow_next_put(&self) {
        self.swallow_next_put.store(true, Ordering::Release);
    }

    /// Flips the object's first byte, so its bytes are no longer what was sealed. `false` when there is
    /// no such object.
    pub(crate) fn corrupt_object(&self, key: &str) -> bool {
        let damaged = self.objects.lock().get_mut(key).and_then(|bytes| bytes.first_mut()).map(|first| *first ^= 0xFF);
        damaged.is_some()
    }

    /// Removes the object, as if the bucket lost it.
    pub(crate) fn remove_object(&self, key: &str) {
        self.objects.lock().remove(key);
    }

    /// Blocks every put until the returned guard is dropped.
    pub(crate) async fn hold_puts(&self) -> erris::Result<OwnedSemaphorePermit> {
        let held =
            self.put_gate.clone().acquire_owned().await.wrap_report("the test store's put gate is never closed")?;
        Ok(held)
    }

    /// Blocks this key's gets until the returned guard is dropped; every other key reads on.
    pub(crate) async fn hold_get(&self, key: &str) -> erris::Result<OwnedSemaphorePermit> {
        let gate = self.get_gate(key);
        let held = gate.acquire_owned().await.wrap_report("the test store's get gates are never closed")?;
        Ok(held)
    }

    /// A watch over the count of puts that reached the store; subscribing is the test's way of saying
    /// "count from here".
    pub(crate) fn put_arrivals(&self) -> watch::Receiver<usize> {
        self.put_arrivals.subscribe()
    }

    /// A watch over the count of gets that reached the store.
    pub(crate) fn get_arrivals(&self) -> watch::Receiver<usize> {
        self.get_arrivals.subscribe()
    }

    /// The key's one-permit get gate, created on first use so holders and callers always meet the same
    /// semaphore.
    fn get_gate(&self, key: &str) -> Arc<Semaphore> {
        let mut gates = self.get_gates.lock();
        let gate = gates.entry(key.to_owned()).or_insert_with(|| Arc::new(Semaphore::new(1)));
        Arc::clone(gate)
    }
}

impl ObjectStore for TestStore {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> erris::Result<()> {
        self.put_arrivals.send_modify(|count| *count += 1);
        self.puts.lock().push(key.to_owned());
        // `None` only for a closed semaphore — this store never closes its gates.
        let _held = self.put_gate.clone().acquire_owned().await.ok();
        let refuse = self.fail_next_put.swap(false, Ordering::AcqRel);
        if refuse {
            return Err(erris::report!("the test store refuses this put"));
        }
        let swallowed = self.swallow_next_put.swap(false, Ordering::AcqRel);
        if !swallowed {
            self.objects.lock().insert(key.to_owned(), bytes);
        }
        Ok(())
    }

    async fn get(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        self.get_arrivals.send_modify(|count| *count += 1);
        let gate = self.get_gate(key);
        let _held = gate.acquire_owned().await.ok();
        Ok(self.objects.lock().get(key).cloned())
    }
}
