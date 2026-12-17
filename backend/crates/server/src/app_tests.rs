//! The app's one router over a real pool stand-in: it answers the API services and the database probe alike. The
//! test that fails when `svc::router()` stops being merged is the second half of this one.

use crate::app::router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use db::DatabaseConfig;
use erris::be;
use erris::prelude::*;
use tower::ServiceExt;

/// The same lazy pool `health_tests` aims at a closed port: it opens without a database and never reaches one.
fn closed_port_pool() -> erris::Result<sqlx::PgPool> {
    let config =
        DatabaseConfig { url: "postgres://titus:titus_dev_password@127.0.0.1:1/titus".to_string(), max_connections: 1 };
    db::connect_lazy(&config)
}

async fn send(build: Request<Body>) -> erris::Result<(StatusCode, String)> {
    let pool = be::ok!(closed_port_pool(), "a lazy pool opens without a database")?;
    let answer = router(pool).oneshot(build).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    let status = response.status();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
}

/// Both halves of the app answer through the one merged router.
#[tokio::test]
async fn the_app_router_serves_the_probe_and_the_api() -> erris::Result<()> {
    // The probe answers with what it can reach: a 503 from the closed port, but it answers.
    let health = Request::builder().uri("/health").body(Body::empty());
    let (health_status, health_body) = send(be::ok!(health, "the probe request builds")?).await?;
    be::eq!(health_status, StatusCode::SERVICE_UNAVAILABLE)?;
    be::eq!(&health_body, "{\"status\":\"unavailable\"}", "the documented probe body")?;

    // And the API route rides the same router: the version, no database touched.
    let info = Request::builder()
        .method("POST")
        .uri("/v1/api/instance/info")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{}"));
    let (info_status, info_body) = send(be::ok!(info, "the API request builds")?).await?;
    be::eq!(info_status, StatusCode::OK, "the operation answers through the app router")?;
    let wanted = format!("\"version\":\"{}\"", env!("CARGO_PKG_VERSION"));
    let carries_version = info_body.contains(&wanted).then_some(());
    be::some!(carries_version, format!("the answer carries the build version, got {info_body}"))?;
    Ok(())
}
