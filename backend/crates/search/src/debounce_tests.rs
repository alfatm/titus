//! The debounce's clock read by hand: instants are made from one anchor and added to, never slept on.
//! Plain `#[test]`s.

use crate::debounce::Debounce;
use model::id::PageId;
use std::time::{Duration, Instant};

const MAX_LAG: Duration = Duration::from_secs(30);
const RETRY: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_secs(3);

/// Mutation this catches: a first sighting due at once; the quiet check inverted.
#[test]
fn a_page_is_due_once_its_head_stops_moving() {
    let page = PageId::generate();
    let mut debounce = Debounce::new(MAX_LAG, RETRY);
    let t0 = Instant::now();
    let first = debounce.due(t0, &[(page, 1)]);
    assert!(first.is_empty(), "a page first seen stale waits one sweep");
    let moved = debounce.due(t0 + TICK, &[(page, 2)]);
    assert!(moved.is_empty(), "a page whose head moved is not quiet yet");
    let quiet = debounce.due(t0 + TICK + TICK, &[(page, 2)]);
    assert_eq!(quiet, [page], "a head that stopped moving is due");
}

/// Mutation this catches: the lag ignored, or counted from the last change.
#[test]
fn a_page_typed_in_without_pause_is_due_after_the_longest_lag() {
    let page = PageId::generate();
    let mut debounce = Debounce::new(MAX_LAG, RETRY);
    let t0 = Instant::now();
    let first = debounce.due(t0, &[(page, 1)]);
    assert!(first.is_empty(), "the typing starts with a first sighting");
    for n in 2..=10u32 {
        let at = t0 + TICK.saturating_mul(n.saturating_sub(1));
        let due = debounce.due(at, &[(page, i64::from(n))]);
        assert!(due.is_empty(), "head {n} at {} s into the typing is not due yet", n * 3);
    }
    let due = debounce.due(t0 + MAX_LAG, &[(page, 11)]);
    assert_eq!(due, [page], "at thirty seconds of unpaused typing the page is due");
}

/// Mutation this catches: `failed` ignored (a broken page retried every sweep).
#[test]
fn done_starts_over_and_a_failure_waits_for_the_retry() {
    let page = PageId::generate();
    let mut debounce = Debounce::new(MAX_LAG, RETRY);
    let t0 = Instant::now();

    // `done` starts the wait over: the same head is a first sighting again.
    debounce.due(t0, &[(page, 1)]);
    let due = debounce.due(t0 + TICK, &[(page, 1)]);
    assert_eq!(due, [page], "a head quiet for one sweep is due");
    debounce.done(page);
    let again = debounce.due(t0 + 2 * TICK, &[(page, 1)]);
    assert!(again.is_empty(), "after a reindex the same head waits one sweep again");

    // A failure waits out the retry, head unmoved or not.
    debounce.due(t0 + 3 * TICK, &[(page, 1)]);
    let due = debounce.due(t0 + 4 * TICK, &[(page, 1)]);
    assert_eq!(due, [page], "due again, and it will fail");
    let failed_at = t0 + 4 * TICK;
    debounce.failed(page, failed_at);
    let soon = debounce.due(failed_at + TICK, &[(page, 1)]);
    assert!(soon.is_empty(), "a failed page is not due inside the retry");
    let later = debounce.due(failed_at + RETRY, &[(page, 1)]);
    assert_eq!(later, [page], "when the retry runs out the page is due");
}

/// Mutation this catches: entries never forgotten (memory grows; a page stale again is due at once).
#[test]
fn a_page_no_longer_stale_is_forgotten() {
    let page = PageId::generate();
    let mut debounce = Debounce::new(MAX_LAG, RETRY);
    let t0 = Instant::now();
    debounce.due(t0, &[(page, 1)]);
    debounce.due(t0 + TICK, &[]);
    let again = debounce.due(t0 + 2 * TICK, &[(page, 1)]);
    assert!(again.is_empty(), "a page stale again after being clean is a first sighting");
}
