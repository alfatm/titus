//! The app's one router over a real pool stand-in: it answers the API services and the database probe alike. The
//! test that fails when `svc::router()` stops being merged is the second half of this one.

use crate::app::router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use db::DatabaseConfig;
use erris::be;
use erris::prelude::*;
use std::sync::Arc;
use tower::ServiceExt;

/// The same lazy pool `health_tests` aims at a closed port: it opens without a database and never reaches one.
fn closed_port_pool() -> erris::Result<sqlx::PgPool> {
    let config =
        DatabaseConfig { url: "postgres://titus:titus_dev_password@127.0.0.1:1/titus".to_string(), max_connections: 1 };
    db::connect_lazy(&config)
}

/// The rooms of a state that never co-edits: an S3 store aimed at a closed port — building a store asks
/// the server nothing, and this test never joins a room, so nothing is ever put or got.
fn closed_rooms(pool: &sqlx::PgPool) -> erris::Result<Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>> {
    let store = Arc::new(s3store::S3Store::new(&s3store::S3Config {
        endpoint: Some("http://127.0.0.1:9".to_string()),
        region: "us-east-1".to_string(),
        bucket: "titus-test".to_string(),
        access_key_id: "titus".to_string(),
        secret_access_key: "titus_dev_password".to_string(),
        force_path_style: true,
    })?);
    let journal = Arc::new(journal::PgJournal::new(pool.clone(), store, journal::SealLimits::default()));
    Ok(Arc::new(collab::Rooms::new(journal, collab::Limits::default())))
}

/// An [`svc::Assets`](svc::Assets) over the same closed-port store, built the way the app builds it: this
/// test never uploads, so nothing is ever put or got.
fn closed_assets() -> erris::Result<svc::Assets> {
    let store = Arc::new(s3store::S3Store::with_timeout(
        &s3store::S3Config {
            endpoint: Some("http://127.0.0.1:9".to_string()),
            region: "us-east-1".to_string(),
            bucket: "titus-test".to_string(),
            access_key_id: "titus".to_string(),
            secret_access_key: "titus_dev_password".to_string(),
            force_path_style: true,
        },
        svc::asset_store::STORE_TIMEOUT,
    )?);
    Ok(svc::Assets { store, max_bytes: 1024 })
}

/// The [`svc::State`] the router needs, aimed at the closed-port pool and a provider that is configured but
/// never asked: building a provider fetches nothing, so this compiles and boots without a network.
fn closed_port_state() -> erris::Result<svc::State> {
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: "http://127.0.0.1:1/issuer".to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: "http://127.0.0.1:5173/v1/auth/callback".to_string(),
        token_endpoint_auth_method: None,
    })?;
    let pool = closed_port_pool()?;
    Ok(svc::State {
        rooms: closed_rooms(&pool)?,
        assets: closed_assets()?,
        links: None,
        pool,
        provider,
        cookies: svc::Cookies::for_public_url("http://127.0.0.1:5173"),
        session_hours: 336,
        public_url: "http://127.0.0.1:5173".to_string(),
        sockets: svc::SocketTimings::default(),
        stopping: tokio::sync::watch::channel(false).1,
        sockets_live: Default::default(),
    })
}

async fn send(build: Request<Body>) -> erris::Result<(StatusCode, String)> {
    let state = be::ok!(closed_port_state(), "a lazy state opens without a database or a provider")?;
    let answer = router(state).oneshot(build).await;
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
