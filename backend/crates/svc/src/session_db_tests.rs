//! `SessionService.whoami` over a real PostgreSQL: the guard resolving a live session and handing the
//! service exactly that member. They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::caller_tests::whoami;
use crate::{Cookies, State};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use model::id::UserId;
use oidc::Profile;
use sqlx::PgPool;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// The router state riding a real test database; the provider is configured but never asked.
fn state_on(pool: &PgPool) -> erris::Result<State> {
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: "http://127.0.0.1:1/oidc".to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: "http://127.0.0.1:5173/v1/auth/callback".to_string(),
        token_endpoint_auth_method: None,
    })?;
    Ok(State {
        pool: pool.clone(),
        provider,
        cookies: Cookies::for_public_url("http://127.0.0.1:5173"),
        session_hours: 1,
        public_url: "http://127.0.0.1:5173".to_string(),
        rooms: crate::caller_tests::closed_rooms(pool)?,
        assets: crate::caller_tests::closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

/// The issuer the test accounts are signed in under; the account is keyed by the pair of it and the subject.
const ISSUER: &str = "http://issuer.test";

/// A signed-in account with a known name and email.
async fn member(pool: &PgPool, subject: &str) -> erris::Result<UserId> {
    let profile = Profile {
        subject: subject.to_string(),
        email: Some(format!("{subject}@example")),
        email_verified: None,
        name: Some(format!("Member {subject}")),
        picture: None,
    };
    Ok(auth::sign_in::sign_in(pool, ISSUER, &profile).await?)
}

/// `whoami` with a valid session cookie answers the member behind it: id, name, email — the data envelope,
/// not the guard's refusal.
///
/// Mutation this catches: `whoami` answering the session's id instead of the member's, or the guard
/// resolving one token to another user's row (a join that lost its `user_id` link).
#[tokio::test]
#[ignore = "database"]
async fn whoami_answers_the_member_behind_a_live_session() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "whoami-a").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;

    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let request = be::ok!(whoami(Some(token.as_str())), "the request builds")?;
    let answer = crate::router(state).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    be::eq!(response.status(), StatusCode::OK, "the live cookie opens the operation")?;
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    let body = String::from_utf8_lossy(&bytes).into_owned();
    be::contains!(&body, &user.0.to_string(), "the answer carries the member's id, hyphenated as `UUID` serializes")?;
    be::contains!(&body, "Member whoami-a", "and the name")?;
    be::contains!(&body, "whoami-a@example", "and the email")?;
    be::sure!(!body.contains(token.as_str()), "the session token appears nowhere in the answer")?;
    Ok(())
}

/// The member `whoami` answers is the row the last sign-in refreshed: a profile change lands in the next
/// request's answer without re-minting the session.
///
/// Mutation this catches: the member cached into the session row — the old name would ride every request
/// until expiry.
#[tokio::test]
#[ignore = "database"]
async fn whoami_follows_the_name_the_last_sign_in_stored() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "whoami-b").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;

    let renamed = Profile {
        subject: "whoami-b".to_string(),
        email: None,
        email_verified: None,
        name: Some("Renamed".to_string()),
        picture: None,
    };
    let again = be::ok!(auth::sign_in::sign_in(pool, ISSUER, &renamed).await, "the second sign-in")?;
    be::eq!(again, user, "the same subject, the same account")?;

    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let request = be::ok!(whoami(Some(token.as_str())), "the request builds")?;
    let answer = crate::router(state).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    be::eq!(response.status(), StatusCode::OK)?;
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    let body = String::from_utf8_lossy(&bytes).into_owned();
    be::contains!(&body, "Renamed", "the fresh name answers on the old session")?;
    Ok(())
}

/// A guarded operation on the plain-http router still answers through the `titus_session` cookie name —
/// and a cookie under the https `__Host-` name is simply not a session cookie here.
///
/// Mutation this catches: reading either name on either install — a sibling-domain cookie planted as
/// `titus_session` would open the API on an http install that only promised to read its own.
#[tokio::test]
#[ignore = "database"]
async fn the_guard_reads_the_plain_name_on_http_and_not_the_prefixed_one() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "whoami-c").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;

    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let wrong_name = Request::builder()
        .method("POST")
        .uri("/v1/api/session/whoami")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, format!("__Host-titus_session={}", token.as_str()))
        .body(Body::from("{}"));
    let answer = crate::router(state).oneshot(be::ok!(wrong_name, "the request builds")?).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    be::eq!(response.status(), StatusCode::UNAUTHORIZED, "the prefixed name names no cookie on http")?;
    Ok(())
}
