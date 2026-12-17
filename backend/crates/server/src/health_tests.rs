//! Unit tests for [`crate::health`]: the probe over a lazy pool aimed at a closed port answers without ever
//! reaching a database.

use crate::health::router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use db::DatabaseConfig;
use erris::be;
use erris::prelude::*;
use tower::ServiceExt;

/// A lazy pool whose first connection attempt is refused: port 1 of the loopback takes no listener.
fn closed_port_pool() -> erris::Result<sqlx::PgPool> {
    let config =
        DatabaseConfig { url: "postgres://titus:titus_dev_password@127.0.0.1:1/titus".to_string(), max_connections: 1 };
    db::connect_lazy(&config)
}

/// The probe's other half: a reachable database answers 200, and only a running server can show it (live check).
/// Here: the unreachable half, which must be a 503 with exactly the documented body, never the optimistic 200.
#[tokio::test]
async fn health_answers_503_and_unavailable_when_the_database_is_unreachable() -> erris::Result<()> {
    let pool = be::ok!(closed_port_pool(), "a lazy pool opens without a database")?;
    let request = be::ok!(Request::builder().uri("/health").body(Body::empty()), "the probe request builds")?;
    // The router's error type is `Infallible`; through an `Option` the answer is checked without saying so.
    let answer = router(pool).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    be::eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE)?;
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    be::eq!(&text, "{\"status\":\"unavailable\"}", "the documented body")?;
    Ok(())
}
