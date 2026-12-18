//! When a stale page is due to be reindexed: the typing paused, or the typing has gone on long enough, or
//! the wait after a failure is over. The rule is memory alone — the journal's own mark says which pages are
//! stale; this only keeps a page that is being typed in from being read every sweep.

use model::id::PageId;
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::time::{Duration, Instant};

/// What one stale page has waited for, since the sweep first saw it.
#[derive(Debug)]
struct Seen {
    /// The journal head the last sweep saw for the page.
    head: i64,
    /// When the page was first seen stale: the wait `max_lag` counts from here, not from the last change,
    /// so typing that never pauses still ends up due.
    first: Instant,
    /// Set while a failed reindex's retry is running: the page is due no earlier than this.
    retry_at: Option<Instant>,
}

/// Which stale pages to reindex now: a page is due once its journal head stops moving for one sweep (the
/// typing paused), or once it has been stale for `max_lag` (the typing goes on); after a failure it waits
/// `retry`.
#[derive(Debug)]
pub struct Debounce {
    max_lag: Duration,
    retry: Duration,
    seen: HashMap<PageId, Seen>,
}

impl Debounce {
    /// A debouncer: the longest a page may sit stale before it is read anyway, and the wait after a failed
    /// read of it.
    pub fn new(max_lag: Duration, retry: Duration) -> Self {
        Self { max_lag, retry, seen: HashMap::new() }
    }

    /// This sweep's stale pages (page, journal head) in; the pages due now out, in the order given.
    pub fn due(&mut self, now: Instant, stale: &[(PageId, i64)]) -> Vec<PageId> {
        let mut due_now: Vec<PageId> = Vec::new();
        for (page, head) in stale {
            let entry = self.seen.entry(*page);
            match entry {
                // A first sighting is never due: it owes one quiet sweep first.
                Entry::Vacant(empty) => {
                    empty.insert(Seen { head: *head, first: now, retry_at: None });
                }
                Entry::Occupied(known) => {
                    let waiting = known.get().retry_at;
                    let retry_over = waiting.is_some_and(|at| now >= at);
                    let quiet = waiting.is_none() && *head == known.get().head;
                    let overdue = waiting.is_none() && now.saturating_duration_since(known.get().first) >= self.max_lag;
                    if retry_over || quiet || overdue {
                        due_now.push(*page);
                    } else if waiting.is_none() {
                        known.into_mut().head = *head;
                    }
                }
            }
        }
        // A page no sweep called stale is forgotten: its next staleness starts a fresh wait, and the map
        // holds only what the last sweep still found stale.
        self.seen.retain(|page, _seen| stale.iter().any(|(stale_page, _head)| stale_page == page));
        due_now
    }

    /// The page was reindexed: forget it, so a later edit starts a fresh wait.
    pub fn done(&mut self, page: PageId) {
        self.seen.remove(&page);
    }

    /// Reindexing the page failed: it is not due again before `now + retry`.
    pub fn failed(&mut self, page: PageId, now: Instant) {
        let retry_at = now.checked_add(self.retry);
        match self.seen.entry(page) {
            Entry::Occupied(known) => known.into_mut().retry_at = retry_at,
            // Failed without ever being swept stale (a rebuild's failure, say): remember it as stale
            // from now, waiting, so the retry wait stands on its own.
            Entry::Vacant(empty) => {
                empty.insert(Seen { head: 0, first: now, retry_at });
            }
        }
    }
}
