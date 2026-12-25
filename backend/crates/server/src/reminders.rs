//! The reminders' clock (D-045): every tick, the reminders of dates in the pages' text whose moment has come are told,
//! beside the indexer and the seal scheduler, nobody needing a page open.
//!
//! The index holds each reminder and whether it is still to be told; this task only asks, round after round, for the
//! pending ones whose moment came ([`pages::inbox::remind_due`]), and tells the tabs of the members it wrote an entry
//! for. A round is one transaction: a crash or a stop between rounds loses nothing and tells nothing twice, and a
//! server that was down tells, at its first tick, everything that fell due meanwhile. A failed round is a log line, and
//! the next tick tries again.

use erris::tracked::TrackedResult;
use model::id::UserId;
use sqlx::PgPool;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

/// How the reminders' clock keeps time.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Timing {
    /// Between ticks: a reminder is told at most this long after its moment.
    pub every: Duration,
    /// The most reminders one round takes, so one transaction never holds thousands of rows.
    pub round: i64,
}

impl Default for Timing {
    /// A tick every 10 s, rounds of 500.
    fn default() -> Self {
        Self { every: Duration::from_secs(10), round: 500 }
    }
}

/// Tells the reminders whose moment came, every tick, until `stop` is set. `told` hears, after each round that wrote
/// entries, the members it told anew.
pub(crate) async fn run(
    pool: PgPool,
    timing: Timing,
    mut stop: watch::Receiver<bool>,
    told: impl Fn(&[UserId]) + Send + Sync,
) {
    let mut ticks = tokio::time::interval(timing.every);
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let Timing { every, round } = timing;
    tracing::info!(?every, round, "the reminders' clock started");
    while !*stop.borrow() {
        // `Err` from `changed`, the sender gone, is the same stop.
        let stopped = tokio::select! {
            _tick = ticks.tick() => false,
            _changed = stop.changed() => true,
        };
        if stopped {
            break;
        }
        remind(&pool, round, &stop, &told).await;
    }
    tracing::info!("the reminders' clock stopped");
}

/// One tick's work: rounds of at most `round` reminders, until a round is not full, a round fails, or a stop arrives
/// between two rounds.
async fn remind(pool: &PgPool, round: i64, stop: &watch::Receiver<bool>, told: &(impl Fn(&[UserId]) + Send + Sync)) {
    let mut more = true;
    while more && !*stop.borrow() {
        let answered = pages::inbox::remind_due(pool, round).await;
        more = match answered {
            TrackedResult::Ok(done) => {
                if !done.told.is_empty() {
                    told(&done.told);
                }
                done.taken >= round
            }
            TrackedResult::Err(report) => {
                tracing::warn!(error = ?report, "the reminders could not be told; the next tick tries again");
                false
            }
        };
    }
}
