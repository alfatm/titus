//! `GET /health` — the probe that answers from the database's own voice.
//!
//! - `200 {"status":"ok"}` — a `SELECT 1` came back within [`DB_TIMEOUT`];
//! - `503 {"status":"unavailable"}` — it failed or timed out.
//!
//! The body names no host, DSN, version or error text; the cause of a failed check goes to the log only. Pending
//! migrations are not re-checked per probe: `run` refuses to boot on a pending schema (`crate::app`), and the
//! migrations directory is fixed for the process's life.

use axum::Router;
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use sqlx::PgPool;
use std::time::Duration;

/// How long `/health` waits for its `SELECT 1` (pool acquire included) before reporting the database as down.
/// Probe timeouts should be longer than this.
pub(crate) const DB_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone)]
struct Health {
    pool: PgPool,
}

/// The probe route, with its own state; merged into the app ahead of any other router.
pub(crate) fn router(pool: PgPool) -> Router {
    Router::new().route("/health", get(health)).with_state(Health { pool })
}

async fn health(State(health): State<Health>) -> Response {
    let reachable = db_reachable(&health.pool).await;
    let (status, state) =
        if reachable { (StatusCode::OK, "ok") } else { (StatusCode::SERVICE_UNAVAILABLE, "unavailable") };
    let body = serde_json::json!({ "status": state });
    (status, [(header::CACHE_CONTROL, "no-store")], axum::Json(body)).into_response()
}

async fn db_reachable(pool: &PgPool) -> bool {
    match tokio::time::timeout(DB_TIMEOUT, sqlx::query("SELECT 1").execute(pool)).await {
        Ok(Ok(_)) => true,
        Ok(Err(err)) => {
            tracing::warn!(error = %err, "health: the database check failed");
            false
        }
        Err(_elapsed) => {
            tracing::warn!(timeout_ms = DB_TIMEOUT.as_millis(), "health: the database did not answer in time");
            false
        }
    }
}
