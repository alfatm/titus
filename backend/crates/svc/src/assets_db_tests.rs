//! `AssetService.create` over a real PostgreSQL and an in-memory [`MemStore`]: the upload answers the asset
//! the bytes are, a body past the limit keeps nothing, and no session is refused before the handler. They
//! carry `#[ignore = "database"]` and run under `just test-db`.

use crate::asset_store_db_tests::MemStore;
use crate::assets::AssetsApi;
use crate::caller_tests::{closed_assets, closed_rooms};
use crate::{Cookies, State, asset_store};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use generated_api::generated::asset_service_router;
use model::id::UserId;
use oidc::Profile;
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// The router state riding a real test database, as `session_db_tests` builds it: the provider is configured
/// but never asked, and the closed-port store answers nothing — the upload rides its own [`MemStore`].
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
        rooms: closed_rooms(pool)?,
        assets: closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

/// The issuer the test accounts are signed in under; the account is keyed by the pair of it and the subject.
const ISSUER: &str = "http://issuer.test";

/// A signed-in member, as `session_db_tests` signs one in.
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

/// Bytes that are a PNG by their first eight, sixteen bytes in all: the sniff must answer `image/png`
/// whatever the claim said.
fn png() -> Vec<u8> {
    [vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], b"\x00\x00\x00\rIHDR".to_vec()].concat()
}

/// The upload router: the service over the test store, under the same state layer [`crate::router`] mounts.
fn upload_router(store: Arc<MemStore>, max: u64, state: State) -> erris::Result<axum::Router> {
    Ok(axum::Router::new()
        .merge(asset_service_router(AssetsApi::new(state.pool.clone(), store, max)))
        .layer(axum::middleware::from_fn_with_state(state, crate::inject_state)))
}

/// `POST` the create path with the claimed type in the query, the bytes as the body, and the session cookie
/// when one is named.
async fn post_create(
    router: axum::Router,
    cookie: Option<&str>,
    claimed: &str,
    bytes: Vec<u8>,
) -> erris::Result<(StatusCode, serde_json::Value)> {
    let mut build = Request::builder()
        .method("POST")
        .uri(format!("/v1/api/assets/asset/create?type={claimed}"))
        .header(header::CONTENT_TYPE, "application/octet-stream");
    if let Some(cookie) = cookie {
        build = build.header(header::COOKIE, format!("titus_session={cookie}"));
    }
    let request = be::ok!(build.body(Body::from(bytes)), "the request builds")?;
    let answer = be::some!(router.oneshot(request).await.ok(), "the router answers")?;
    let status = answer.status();
    let body = be::ok!(axum::body::to_bytes(answer.into_body(), usize::MAX).await, "the body arrives")?;
    let value = be::ok!(serde_json::from_slice(&body), "the body is JSON")?;
    Ok((status, value))
}

/// The code of the first error one refusal's envelope carries, read by its wire name.
fn first_error_code(body: &serde_json::Value) -> erris::Result<String> {
    let errors = be::some!(body.get("errors").and_then(|errors| errors.as_array()), "the answer carries errors")?;
    let code = be::some!(
        errors.first().and_then(|error| error.get("code")).and_then(|code| code.as_str()),
        "the refusal names its code"
    )?;
    Ok(code.to_owned())
}

/// The id, size and media type one 200's answer carries, read by their wire names.
fn asset_fields(body: &serde_json::Value) -> erris::Result<(String, f64, String)> {
    let data = be::some!(body.get("data"), "the answer carries data")?;
    let id = be::some!(data.get("id").and_then(|id| id.as_str()), "the answer names the id")?;
    let size = be::some!(data.get("size").and_then(|size| size.as_f64()), "the answer names the size")?;
    let media = be::some!(data.get("media_type").and_then(|media| media.as_str()), "the answer names the media type")?;
    Ok((id.to_owned(), size, media.to_owned()))
}

/// A PNG claimed as a gif answers the asset the bytes are: the id is their hash, the size their count, the
/// media type what the sniff found — and the store holds the object under `assets/<id>` with the row standing.
///
/// Mutation this catches: the claimed type answered (a png claimed gif would answer `image/gif`); the row
/// skipped (the find would answer no row).
#[tokio::test]
#[ignore = "database"]
async fn an_upload_answers_the_asset_the_bytes_are() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "assets-a").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;

    let store = Arc::new(MemStore::new());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let router = be::ok!(upload_router(Arc::clone(&store), 1024, state), "the router builds")?;

    let bytes = png();
    let want_id = asset_store::asset_id(&bytes);
    let (status, body) =
        be::ok!(post_create(router, Some(token.as_str()), "image/gif", bytes.clone()).await, "the upload answers")?;
    be::eq!(status, StatusCode::OK, "the upload answers")?;
    let (id, size, media) = be::ok!(asset_fields(&body), "the answer carries the asset")?;
    be::eq!(id, want_id, "the id is the bytes' hash")?;
    be::eq!(size, bytes.len() as f64, "the size is the byte count")?;
    be::eq!(media, "image/png", "the bytes tell the type, not the claim")?;

    let held = be::some!(store.holds(&format!("assets/{want_id}")).await, "the store holds the object")?;
    be::eq!(held, bytes, "under `assets/<id>` — the prefix written here, not read off `object_key`")?;
    let row = be::ok!(pages::assets::find(pool, &want_id).await, "the find answers")?;
    be::sure!(row.is_some(), "the row stands")?;
    Ok(())
}

/// The limit at 16: 17 bytes are refused `asset_too_large` with nothing kept and no row, and exactly 16 are
/// kept and answered.
///
/// Mutation this catches: `>=` for `>` (16 bytes would be refused); the body read unbounded and kept (17 bytes
/// would land and answer 200).
#[tokio::test]
#[ignore = "database"]
async fn an_upload_past_the_limit_keeps_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "assets-b").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;

    let store = Arc::new(MemStore::new());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let router = be::ok!(upload_router(Arc::clone(&store), 16, state), "the router builds")?;

    let over = vec![0u8; 17];
    let (status, body) = be::ok!(
        post_create(router, Some(token.as_str()), "image/png", over.clone()).await,
        "the over-limit upload answers"
    )?;
    be::eq!(status, StatusCode::OK, "the refusal reaches the logic and rides 200")?;
    let code = be::ok!(first_error_code(&body), "the refusal names its code")?;
    be::eq!(code, "asset_too_large", "the code names the refusal")?;
    be::eq!(store.len().await, 0, "nothing is kept")?;
    let want_id = asset_store::asset_id(&over);
    let row = be::ok!(pages::assets::find(pool, &want_id).await, "the find answers")?;
    be::eq!(row, None, "no row names the refused bytes")?;

    let state = be::ok!(state_on(pool), "the state rides the test database again")?;
    let router = be::ok!(upload_router(Arc::clone(&store), 16, state), "the router builds again")?;
    let bytes = png();
    let (status, body) =
        be::ok!(post_create(router, Some(token.as_str()), "image/png", bytes.clone()).await, "the upload answers")?;
    be::eq!(status, StatusCode::OK, "exactly the limit is kept")?;
    let (id, _size, _media) = be::ok!(asset_fields(&body), "the answer carries the asset")?;
    be::eq!(id, asset_store::asset_id(&bytes), "and it is the asset the bytes are")?;
    be::eq!(store.len().await, 1, "one object stands")?;
    Ok(())
}

/// No cookie: the guard refuses before the handler — 401 with the `unauthorized` envelope, and the store is
/// never touched.
///
/// Mutation this catches: `@auth` dropped from the service (an anonymous upload would run and keep).
#[tokio::test]
#[ignore = "database"]
async fn an_upload_without_a_session_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();

    let store = Arc::new(MemStore::new());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let router = be::ok!(upload_router(Arc::clone(&store), 1024, state), "the router builds")?;

    let (status, body) = be::ok!(post_create(router, None, "image/png", png()).await, "the anonymous upload answers")?;
    be::eq!(status, StatusCode::UNAUTHORIZED, "the guard refuses before the handler")?;
    let code = be::ok!(first_error_code(&body), "the refusal names its code")?;
    be::eq!(code, "unauthorized", "the envelope names the guard's code")?;
    be::eq!(store.len().await, 0, "the store stays empty")?;
    Ok(())
}

/// A request that declares a length past the limit is refused by its declaration, before a byte is read: its body
/// here is sixteen bytes, which the read alone would take.
///
/// Mutation this catches: the early `content_length()` refusal dropped (the short body would be read and kept).
#[tokio::test]
#[ignore = "database"]
async fn an_upload_declared_past_the_limit_is_refused_unread() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "assets-declared").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let store = Arc::new(MemStore::new());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let router = be::ok!(upload_router(Arc::clone(&store), 16, state), "the router builds")?;

    let request = Request::builder()
        .method("POST")
        .uri("/v1/api/assets/asset/create?type=image/png")
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, "17")
        .header(header::COOKIE, format!("titus_session={}", token.as_str()))
        .body(Body::from(png()));
    let request = be::ok!(request, "the request builds")?;
    let answer = be::some!(router.oneshot(request).await.ok(), "the router answers")?;
    let body = be::ok!(axum::body::to_bytes(answer.into_body(), usize::MAX).await, "the body arrives")?;
    let body: serde_json::Value = be::ok!(serde_json::from_slice(&body), "the body is JSON")?;
    be::eq!(be::ok!(first_error_code(&body), "a refusal")?, "asset_too_large", "refused by its declaration")?;
    be::eq!(store.len().await, 0, "nothing is kept")?;
    Ok(())
}
