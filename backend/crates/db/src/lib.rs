//! Database access layer (Postgres via SQLx): the connection pool and the forward-only migration engine ([`migrate`]).
//!
//! The pool is built here and handed to whoever owns transactions; no db function takes one. Errors ride as
//! `erris::Report`: a typed error names what happened, a link of the report, never read back by a caller to decide.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod migrate;
#[cfg(test)]
mod migrate_db_tests;
#[cfg(test)]
mod migrate_tests;

use erris::TrackReport;
use sqlx::Connection;
use sqlx::postgres::PgPoolOptions;
use std::time::Duration;

/// A connection idled longer than this may have been closed behind our back by the server, a proxy or a NAT, so the
/// pool pings it before handing it out; one idled less is taken as alive. Pinging every connection on every acquire
/// (sqlx's default) costs a round trip on every transaction; a connection that died sooner fails its first statement,
/// and the request taking it sees one error instead of a silent swap.
const IDLE_PING_AFTER: Duration = Duration::from_secs(30);
/// Idle connections are dropped so a quiet install does not hold its pool open; long enough that ordinary gaps
/// between requests cost no reconnect.
const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Waiting for a free connection ends in an error the caller sees; generous because pool exhaustion is normally a
/// burst, not a deadlock.
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(30);

/// Postgres pool configuration.
#[derive(Debug, Clone)]
pub struct DatabaseConfig {
    /// Postgres DSN, e.g. `postgres://user:pass@host:5432/dbname`.
    pub url: String,
    /// Maximum number of open connections in the pool.
    pub max_connections: u32,
}

/// The options [`connect`] and [`connect_lazy`] build the pool from: the budget from `cfg` and the acquire-time ping
/// hook.
fn pool_options(cfg: &DatabaseConfig) -> PgPoolOptions {
    PgPoolOptions::new()
        .max_connections(cfg.max_connections)
        .idle_timeout(Some(IDLE_TIMEOUT))
        .acquire_timeout(ACQUIRE_TIMEOUT)
        // sqlx's default pings every idle connection before handing it out, a round trip on every transaction.
        // The hook keeps the safety on the connections old enough to need it (see [`IDLE_PING_AFTER`]); a failed
        // ping closes the connection and the acquire opens a fresh one.
        .test_before_acquire(false)
        .before_acquire(move |conn, meta| {
            Box::pin(async move {
                if meta.idle_for > IDLE_PING_AFTER {
                    Connection::ping(conn).await?;
                }
                Ok(true)
            })
        })
}

/// Build the Postgres pool from [`DatabaseConfig`], opening the first connection now so an unreachable database or a
/// bad DSN is this call's error.
pub async fn connect(cfg: &DatabaseConfig) -> erris::Result<sqlx::PgPool> {
    pool_options(cfg).connect(&cfg.url).await.track()
}

/// Build the pool without opening any connection: the DSN is checked and the first acquire does the connecting.
/// For a probe that must answer while the database may be down, and for tests that aim the pool at nothing.
pub fn connect_lazy(cfg: &DatabaseConfig) -> erris::Result<sqlx::PgPool> {
    pool_options(cfg).connect_lazy(&cfg.url).track()
}
