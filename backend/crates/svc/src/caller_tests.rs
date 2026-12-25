//! The session guard in front of a guarded operation: what a request without a live cookie is answered
//! with. No database is reachable from these tests — the guard must refuse the shapeless cookie before it
//! would query, so the lazy pool standing in for one is never touched.

use crate::{Cookies, State, router};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use std::sync::Arc;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// The rooms of a [`State`] built over a store nobody listens on: the S3 endpoint is a closed port, and
/// building a store asks it nothing. A join through these rooms works for any page with no sealed
/// segments — every page a test creates is one — because the store is only ever asked for segments.
pub(crate) fn closed_rooms(
    pool: &sqlx::PgPool,
) -> erris::Result<Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>> {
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

/// An [`Assets`](crate::Assets) over the same closed-port store: building it asks the endpoint nothing, and
/// no test here uploads. `max_bytes` 1024 is a bound the tests never reach.
pub(crate) fn closed_assets() -> erris::Result<crate::Assets> {
    let store = Arc::new(s3store::S3Store::with_timeout(
        &s3store::S3Config {
            endpoint: Some("http://127.0.0.1:9".to_string()),
            region: "us-east-1".to_string(),
            bucket: "titus-test".to_string(),
            access_key_id: "titus".to_string(),
            secret_access_key: "titus_dev_password".to_string(),
            force_path_style: true,
        },
        crate::asset_store::STORE_TIMEOUT,
    )?);
    Ok(crate::Assets { store, max_bytes: 1024 })
}

/// The router state aimed at nothing that answers: a lazy pool at a closed port that never connects —
/// with a three-second acquire budget, because sqlx retries a failed connect until that budget runs out
/// and the one test that does ask the pool must hear the failure, not wait out the default half-minute —
/// a provider that never gets asked, plain-http cookies.
pub(crate) fn closed_state(public_url: &str) -> erris::Result<State> {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(std::time::Duration::from_secs(3))
        .connect_lazy("postgres://titus:titus_dev_password@127.0.0.1:1/titus")?;
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: "http://127.0.0.1:1/oidc".to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: format!("{public_url}/v1/auth/callback"),
        token_endpoint_auth_method: None,
    })?;
    Ok(State {
        pool: pool.clone(),
        provider,
        cookies: Cookies::for_public_url(public_url),
        session_hours: 336,
        public_url: public_url.to_string(),
        rooms: closed_rooms(&pool)?,
        assets: closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

/// The `whoami` request, with a session cookie if `cookie` names one.
pub(crate) fn whoami(cookie: Option<&str>) -> erris::Result<Request<Body>> {
    let mut build = Request::builder()
        .method("POST")
        .uri("/v1/api/session/whoami")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(cookie) = cookie {
        build = build.header(header::COOKIE, format!("titus_session={cookie}"));
    }
    Ok(build.body(Body::from("{}"))?)
}

/// The status, the `Set-Cookie` values and the body text of the answer to `request`.
pub(crate) async fn send(state: State, request: Request<Body>) -> erris::Result<(StatusCode, Vec<String>, String)> {
    let answer = router(state).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    let status = response.status();
    let cookies: Vec<String> = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .map(str::to_string)
        .collect();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    Ok((status, cookies, String::from_utf8_lossy(&bytes).into_owned()))
}

/// A guarded operation with no cookie — none, an empty one, and shapes no token can have — is answered
/// `401` with the `unauthorized` envelope, without a database being asked.
///
/// Mutation this catches: the guard answering `200`-with-`null` for an anonymous caller, or the refusal
/// losing its status and riding as `200` — a browser would read a signed-out session as a signed-in nobody.
#[tokio::test]
async fn a_guarded_operation_without_a_live_cookie_is_401_unauthorized() -> erris::Result<()> {
    let no_token_shapes: [Option<String>; 5] =
        [None, Some(String::new()), Some("short".to_string()), Some("A".repeat(42)), Some("*".repeat(43))];
    for cookie in &no_token_shapes {
        let state = be::ok!(closed_state("http://127.0.0.1:5173"), "the closed state builds")?;
        let request = be::ok!(whoami(cookie.as_deref()), "the request builds")?;
        let (status, _cookies, body) = be::ok!(send(state, request).await, "the router answers")?;
        be::eq!(status, StatusCode::UNAUTHORIZED, "`{cookie:?}` must not reach the operation")?;
        be::contains!(&body, "unauthorized", "the envelope names the guard's code")?;
    }
    Ok(())
}

/// A token of the exact shape a minted one has — 43 base64url characters — is a database question, and a
/// database that cannot answer is not answered as a sign-out: `503` with the `internal_error` envelope,
/// never the guard's `401`.
///
/// Mutation this catches: folding the resolve's error into `Ok(None)` — the signed-in person whose pool
/// timed out is bounced to the sign-in screen and cannot tell a store outage from being signed out.
#[tokio::test]
async fn a_well_shaped_token_on_a_store_that_cannot_answer_is_503() -> erris::Result<()> {
    let state = be::ok!(closed_state("http://127.0.0.1:5173"), "the closed state builds")?;
    let request = be::ok!(whoami(Some(&"A".repeat(43))), "the request builds")?;
    let (status, _cookies, body) = be::ok!(send(state, request).await, "the router answers")?;
    be::eq!(
        status,
        StatusCode::SERVICE_UNAVAILABLE,
        "a store question the store cannot answer is the store's failure"
    )?;
    be::contains!(&body, "internal_error", "the envelope names the outage, not a refusal to sign in")?;
    Ok(())
}
