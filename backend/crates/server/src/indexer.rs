//! The search indexer: the index the search API reads is kept here, behind the journal and beside the
//! seal scheduler.
//!
//! The index follows the journal and never the other way round: this task sweeps the pages whose mark has
//! fallen behind their head ([`search::index::stale`]), lets the debounce decide which of them are due
//! ([`search::debounce::Debounce`]), and reads each due one from the journal into the index
//! ([`search::index::reindex`]). Nothing here touches an edit: the edit path never waits for the index,
//! and a failed read of a page is a log line and a longer wait, never anything else. One page at a time —
//! a reindex loads the page's whole history, and a reader that raced ahead would take the pool from the
//! pages being edited. A failure costs freshness, never an edit (D-018).
//!
//! The index's read is also the moment an Inbox entry about a page's text appears or goes (D-036): the entry is
//! shown while the index holds the member's name in its block, so after a read that brought a name or took one
//! away, those members are told their Inbox changed. A failed read tells nobody; the next one does.

use erris::tracked::TrackedResult;
use model::id::UserId;
use model::journal::Journal;
use search::debounce::Debounce;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

/// How the indexer keeps time.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Timing {
    /// Between sweeps: the index answers a few seconds after a pause in the typing.
    pub every: Duration,
    /// The longest a page may sit stale while its typing never pauses: past this it is read anyway, so a
    /// page under constant editing is reloaded at most this often.
    pub max_lag: Duration,
    /// How long a page whose read failed waits before it is tried again: a page the server cannot decode
    /// is not worth re-reading every sweep.
    pub retry: Duration,
}

impl Default for Timing {
    /// Sweep every 3 s, hold a page no more than 30 s behind, and retry a failed page after 60 s: a few
    /// seconds after typing pauses, never more than half a minute while it goes on, at one reload of a
    /// page's history per pause (the room loads the same history on every join).
    fn default() -> Self {
        Self { every: Duration::from_secs(3), max_lag: Duration::from_secs(30), retry: Duration::from_secs(60) }
    }
}

/// Keeps the search index behind the journal until `stop` is set.
///
/// Each tick sweeps the stale pages and reindexes the due ones one at a time, in order. A failed sweep or
/// a failed read is a log line, not an end: the next tick sweeps again, and the failed page waits out its
/// retry. Once `stop` is set the read in progress finishes — one page's work is one transaction, whole or
/// not at all — and the task returns; pages still stale wait for whoever runs the index next.
///
/// `told` hears, after a page's read, the members whose name came to one of its blocks or left one: never
/// for a read that changed no name, and never for a failed one.
pub(crate) async fn run<J: Journal>(
    pool: PgPool,
    journal: Arc<J>,
    timing: Timing,
    mut stop: watch::Receiver<bool>,
    told: impl Fn(&[UserId]) + Send + Sync,
) {
    let mut ticks = tokio::time::interval(timing.every);
    // A sweep that outruns `every` (many stale pages, a slow read) must not stack up missed ticks and
    // hammer the pool: the next tick waits a full `every` after this one ends.
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut debounce = Debounce::new(timing.max_lag, timing.retry);
    let Timing { every, max_lag, retry } = timing;
    tracing::info!(?every, ?max_lag, ?retry, "the search indexer started");
    while !*stop.borrow() {
        // `Err` from `changed` — the sender already dropped — means the server is ending without having
        // asked: the same stop, so the task ends with it rather than spin on a dead channel.
        let stopped = tokio::select! {
            _tick = ticks.tick() => false,
            _changed = stop.changed() => true,
        };
        if stopped {
            tracing::info!("the search indexer stopped");
            return;
        }
        index_due(&pool, journal.as_ref(), &mut debounce, &stop, &told).await;
    }
    tracing::info!("the search indexer stopped");
}

/// One tick's work: sweep the stale pages, let the debounce pick the due ones, and read each of those,
/// in order, until the list ends or a stop arrives between two reads (a read already under way always
/// finishes first — its transaction is the page's whole index, or nothing). `told` hears whose name each read
/// changed, once the read is committed.
async fn index_due<J: Journal>(
    pool: &PgPool,
    journal: &J,
    debounce: &mut Debounce,
    stop: &watch::Receiver<bool>,
    told: &(impl Fn(&[UserId]) + Send + Sync),
) {
    let swept = search::index::stale(pool).await;
    let stale = match swept {
        TrackedResult::Ok(stale) => stale,
        TrackedResult::Err(report) => {
            tracing::warn!(error = ?report, "the search sweep failed; the next tick sweeps again");
            return;
        }
    };
    let due = debounce.due(Instant::now(), &stale);
    for page in due {
        let stopped = *stop.borrow();
        if stopped {
            return;
        }
        let reindexed = search::index::reindex(pool, journal, page).await;
        match reindexed {
            TrackedResult::Ok(done) => {
                debounce.done(page);
                if !done.people.is_empty() {
                    told(&done.people);
                }
            }
            TrackedResult::Err(report) => {
                tracing::warn!(
                    page = %page,
                    error = ?report,
                    "search failed to read this page from its journal; it is tried again later"
                );
                debounce.failed(page, Instant::now());
            }
        }
    }
}
