//! The session guard in front of a guarded operation: what a request without a live cookie is answered
//! with. No database is reachable from these tests — the guard must refuse the shapeless cookie before it
//! would query, so the lazy pool standing in for one is never touched.

use crate::{Cookies, State, router};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use tower::ServiceExt;

/// The router state aimed at nothing that answers: a pool that never connects, a provider that never gets
/// asked, plain-http cookies.
pub(crate) fn closed_state(public_url: &str) -> erris::Result<State> {
    let pool = db::connect_lazy(&db::DatabaseConfig {
        url: "postgres://titus:titus_dev_password@127.0.0.1:1/titus".to_string(),
        max_connections: 1,
    })?;
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: "http://127.0.0.1:1/oidc".to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: format!("{public_url}/v1/auth/callback"),
        token_endpoint_auth_method: None,
    })?;
    Ok(State { pool, provider, cookies: Cookies::for_public_url(public_url), session_hours: 336 })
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
