//! The seal scheduler: D-008's other half at work. Every acknowledged edit stands in PostgreSQL; this
//! task asks the journal, every `TITUS_SEAL_INTERVAL_SECONDS`, which pages have grown past their seal
//! limits, and moves each one's older edits into an immutable object in the store so the database keeps
//! only the index and the newest edits. Seals run one at a time because the journal's seal assumes it:
//! a seal holds a database connection for its whole run (its advisory lock lives on it), and a
//! scheduler that sealed in parallel would let waiting sealers take the whole pool. A page whose seal
//! fails is not retried within the tick — the next tick asks again — and nothing here deletes anything:
//! only the journal's own seal decides what moves.

use erris::tracked::TrackedResult;
use journal::{ObjectStore, PgJournal};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

/// Seals the journal's due pages every `every`, until `stop` is set.
///
/// Each tick sweeps [`PgJournal::due`] and seals the pages it names one at a time, in order. A failed
/// sweep or a failed seal is a log line, not an end: the next tick asks again. Once `stop` is set the
/// seal in progress finishes, so a stop wastes no write, and the task returns; pages still due wait
/// for whoever runs next. A seal cut off by a crash loses nothing either: the journal stores and
/// verifies the object before one transaction moves the rows.
pub(crate) async fn run<S: ObjectStore>(journal: Arc<PgJournal<S>>, every: Duration, mut stop: watch::Receiver<bool>) {
    let mut ticks = tokio::time::interval(every);
    // A sweep that outruns `every` (a slow store, many pages) must not stack up missed ticks and
    // hammer the pool: the next tick waits a full `every` after this one ends.
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    tracing::info!(every = ?every, "the seal scheduler started");
    while !*stop.borrow() {
        // `Err` from `changed` — the sender already dropped — means the server is ending without
        // having asked: the same stop, so the task ends with it rather than spin on a dead channel.
        let stopped = tokio::select! {
            _tick = ticks.tick() => false,
            _changed = stop.changed() => true,
        };
        if stopped {
            tracing::info!("the seal scheduler stopped");
            return;
        }
        seal_due(&journal, &stop).await;
    }
    tracing::info!("the seal scheduler stopped");
}

/// One tick's work: sweep the due pages and seal each one, in order, until the list ends or a stop
/// arrives between two seals (a seal already under way always finishes first).
async fn seal_due<S: ObjectStore>(journal: &PgJournal<S>, stop: &watch::Receiver<bool>) {
    let swept = journal.due().await;
    let pages = match swept {
        TrackedResult::Ok(pages) => pages,
        TrackedResult::Err(report) => {
            tracing::warn!(error = ?report, "the seal sweep failed; the next tick asks again");
            return;
        }
    };
    for page in pages {
        let stopped = *stop.borrow();
        if stopped {
            return;
        }
        let sealed = journal.seal(page).await;
        if let TrackedResult::Err(report) = sealed {
            tracing::warn!(
                page = %page,
                error = ?report,
                "sealing this page failed; its edits stay where they are and the next tick tries again"
            );
        }
    }
}
