//! `GET /v1/assets/{id}` against a real PostgreSQL and an in-memory store: a picture served inline with
//! every promised header, every other file as a download, the sign-in gate, ids that are not ids, and a row
//! whose bytes the store does not hold. They take a database of their own from `testkit`, serve the route
//! directly over [`MemStore`], and carry `#[ignore = "database"]`, running under `just test-db`.

use crate::asset_store_db_tests::MemStore;
use crate::assets_route::router;
use crate::{Cookies, State, asset_store};
use axum::body::Body;
use axum::extract::Request;
use axum::http::header::{self, HeaderValue};
use axum::http::{HeaderName, StatusCode};
use erris::be;
use erris::prelude::*;
use journal::ObjectStore;
use model::id::UserId;
use oidc::Profile;
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// The install's public origin, as `collab_route_db_tests` names it.
const ORIGIN: &str = "http://127.0.0.1:5173";

/// The issuer the test accounts are signed in under.
const ISSUER: &str = "http://issuer.test";

/// The policy header, which `http` has no constant for.
const CONTENT_SECURITY_POLICY: HeaderName = HeaderName::from_static("content-security-policy");

/// A valid asset id no row names — and, in one test, the id of a row recorded by hand.
const UNUSED_ID: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// The CSP every answer carries.
const NOTHING_RUNS: &str = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/// The router state riding a real test database, as `collab_route_db_tests` builds it; the store the route
/// gets is the caller's [`MemStore`], so `state.assets` is never asked and rides the closed S3 endpoint.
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
        cookies: Cookies::for_public_url(ORIGIN),
        session_hours: 1,
        public_url: ORIGIN.to_string(),
        rooms: crate::caller_tests::closed_rooms(pool)?,
        assets: crate::caller_tests::closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

/// A signed-in account, minted as `collab_route_db_tests` mints one.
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

/// One answer of the route: status, headers and body whole.
struct Answer {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: Vec<u8>,
}

impl Answer {
    fn header(&self, name: HeaderName) -> Option<&str> {
        self.headers.get(name).and_then(|value| value.to_str().ok())
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// `GET /v1/assets/{id}` over the route, carrying that session cookie when `token` names one.
async fn get_asset<S: ObjectStore>(
    state: &State,
    store: &Arc<S>,
    id: &str,
    token: Option<&str>,
) -> erris::Result<Answer> {
    get_asset_with(state, store, id, token, &[]).await
}

/// [`get_asset`] with the headers `extra` besides.
async fn get_asset_with<S: ObjectStore>(
    state: &State,
    store: &Arc<S>,
    id: &str,
    token: Option<&str>,
    extra: &[(HeaderName, &str)],
) -> erris::Result<Answer> {
    let uri = format!("{ORIGIN}/v1/assets/{id}");
    let mut builder = Request::builder().method("GET").uri(uri);
    for (name, value) in extra {
        builder = builder.header(name, *value);
    }
    if let Some(token) = token {
        let cookie = format!("titus_session={token}");
        builder =
            builder.header(header::COOKIE, HeaderValue::from_str(&cookie).wrap_report("the cookie is a header value")?);
    }
    let built = builder.body(Body::empty());
    let request = be::ok!(built, "the request builds")?;
    let answered = router(state.clone(), Arc::clone(store)).oneshot(request).await;
    let response = be::some!(answered.ok(), "the route answers")?;
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    Ok(Answer { status, headers, body: bytes.to_vec() })
}

/// Bytes that are a PNG by their first eight, as `asset_store_db_tests` makes them.
fn png() -> Vec<u8> {
    [vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], b"\x00\x00\x00\rIHDR".to_vec()].concat()
}

/// A kept PNG, asked for with a live cookie: `200`, its very bytes, and every header of the contract —
/// the row's own type, the byte count, a year of `immutable`, `nosniff`, the CSP, and `inline` because the
/// bytes are a picture.
///
/// Mutation this catches: a header dropped; `Content-Type` read from the upload's claim instead of the row
/// (a png claimed as `text/plain` would answer text).
#[tokio::test]
#[ignore = "database"]
async fn a_picture_is_served_inline_for_good() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-inline").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());

    let bytes = png();
    let row = be::ok!(asset_store::keep(pool, store.as_ref(), author, "text/plain", bytes.clone()).await, "the keep")?;

    let answer = be::ok!(get_asset(&state, &store, &row.id, Some(token.as_str())).await, "the GET answers")?;
    be::eq!(answer.status, StatusCode::OK, "a kept picture is served")?;
    be::eq!(answer.body, bytes, "the very bytes that were kept")?;
    be::eq!(answer.header(header::CONTENT_TYPE), Some("image/png"), "`Content-Type` is the row's, not the claim's")?;
    let length = bytes.len().to_string();
    be::eq!(answer.header(header::CONTENT_LENGTH), Some(length.as_str()), "`Content-Length` is the byte count")?;
    be::eq!(
        answer.header(header::CACHE_CONTROL),
        Some("private, max-age=31536000, immutable"),
        "the bytes never change under their id, so the browser may keep them for good"
    )?;
    be::eq!(answer.header(header::X_CONTENT_TYPE_OPTIONS), Some("nosniff"), "no sniffing")?;
    be::eq!(answer.header(CONTENT_SECURITY_POLICY), Some(NOTHING_RUNS), "nothing runs on the install's origin")?;
    be::eq!(answer.header(header::CONTENT_DISPOSITION), Some("inline"), "a picture shows in place")?;
    Ok(())
}

/// Bytes no picture magic names, uploaded under an HTML claim, kept and read back: served as
/// `application/octet-stream` with `attachment` and the CSP — the row's sniffed type, never the claim, is
/// what an `<img>`-less download link and a typed address answer with.
///
/// Mutation this catches: `inline` for every type (an upload claimed as HTML rides its tab and runs script).
#[tokio::test]
#[ignore = "database"]
async fn any_other_file_is_a_download() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-download").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());

    let bytes = b"hello".to_vec();
    let row = be::ok!(asset_store::keep(pool, store.as_ref(), author, "text/html", bytes.clone()).await, "the keep")?;

    let answer = be::ok!(get_asset(&state, &store, &row.id, Some(token.as_str())).await, "the GET answers")?;
    be::eq!(answer.status, StatusCode::OK, "the kept file is served")?;
    be::eq!(answer.body, bytes, "its very bytes")?;
    be::eq!(
        answer.header(header::CONTENT_TYPE),
        Some("application/octet-stream"),
        "the sniffed type answers, never the HTML claim"
    )?;
    be::eq!(answer.header(header::CONTENT_DISPOSITION), Some("attachment"), "it downloads instead of showing")?;
    be::eq!(answer.header(CONTENT_SECURITY_POLICY), Some(NOTHING_RUNS), "and the policy rides it either way")?;
    Ok(())
}

/// One byte range is answered `206` with its bytes, its `Content-Range`, its length and every header of the whole
/// answer; each answer says ranges are answered; a range past the end is `416` with `bytes */<size>`; several ranges,
/// another unit, a malformed range or one under `If-Range` get the whole file, `200`.
///
/// Mutation this catches: the range ignored (a player cannot seek); `Content-Range` off by one or missing; a security
/// or cache header missing from the 206; `Accept-Ranges` missing; a past-the-end range answered 200 or an empty 206;
/// a comma list or an `If-Range` answered with a part.
#[tokio::test]
#[ignore = "database"]
async fn one_range_is_answered_in_part() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-range").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());
    let bytes = b"0123456789".to_vec();
    let row = be::ok!(asset_store::keep(pool, store.as_ref(), author, "text/plain", bytes.clone()).await, "the keep")?;
    let id = row.id.as_str();
    let token = Some(token.as_str());

    let whole = get_asset(&state, &store, id, token).await?;
    be::eq!(whole.header(header::ACCEPT_RANGES), Some("bytes"), "the whole answer says ranges are answered")?;

    for (asked, part, range) in
        [("bytes=2-4", "234", "bytes 2-4/10"), ("bytes=7-", "789", "bytes 7-9/10"), ("bytes=-2", "89", "bytes 8-9/10")]
    {
        let answer = get_asset_with(&state, &store, id, token, &[(header::RANGE, asked)]).await?;
        be::eq!(answer.status, StatusCode::PARTIAL_CONTENT, "{asked} is answered in part")?;
        be::eq!(answer.text(), part.to_owned(), "{asked}: its bytes")?;
        be::eq!(answer.header(header::CONTENT_RANGE), Some(range), "{asked}: where they stand")?;
        let length = part.len().to_string();
        be::eq!(answer.header(header::CONTENT_LENGTH), Some(length.as_str()), "{asked}: their count")?;
        be::eq!(answer.header(header::ACCEPT_RANGES), Some("bytes"), "{asked}: ranges answered")?;
        be::eq!(answer.header(header::CONTENT_TYPE), Some("application/octet-stream"), "{asked}: the row's type")?;
        be::eq!(answer.header(header::CACHE_CONTROL), Some("private, max-age=31536000, immutable"), "cache")?;
        be::eq!(answer.header(header::X_CONTENT_TYPE_OPTIONS), Some("nosniff"), "{asked}: no sniffing")?;
        be::eq!(answer.header(CONTENT_SECURITY_POLICY), Some(NOTHING_RUNS), "{asked}: the policy")?;
        be::eq!(answer.header(header::CONTENT_DISPOSITION), Some("attachment"), "{asked}: a download")?;
    }

    let past = get_asset_with(&state, &store, id, token, &[(header::RANGE, "bytes=10-")]).await?;
    be::eq!(past.status, StatusCode::RANGE_NOT_SATISFIABLE, "a range past the end")?;
    be::eq!(past.header(header::CONTENT_RANGE), Some("bytes */10"), "it names the size")?;

    for extra in [
        vec![(header::RANGE, "bytes=0-1,4-5")],
        vec![(header::RANGE, "items=0-1")],
        vec![(header::RANGE, "bytes=x-1")],
        vec![(header::RANGE, "bytes=0-1"), (header::IF_RANGE, "\"tag\"")],
    ] {
        let answer = get_asset_with(&state, &store, id, token, &extra).await?;
        be::eq!(answer.status, StatusCode::OK, "{extra:?} gets the whole file")?;
        be::eq!(answer.body, bytes, "{extra:?}: every byte")?;
    }
    Ok(())
}

/// Nobody gets an asset: no cookie at all, and a cookie whose session was revoked since, both answer the
/// `401` envelope with no bytes behind it.
///
/// Mutation this catches: the session check skipped (any stranger reads any upload's bytes).
#[tokio::test]
#[ignore = "database"]
async fn a_reader_must_be_signed_in() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-gate").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());

    let bytes = png();
    let row = be::ok!(asset_store::keep(pool, store.as_ref(), author, "text/plain", bytes).await, "the keep")?;

    let answer = be::ok!(get_asset(&state, &store, &row.id, None).await, "the anonymous GET answers")?;
    be::eq!(answer.status, StatusCode::UNAUTHORIZED, "no cookie is a refusal")?;
    be::contains!(&answer.text(), "unauthorized", "and the refusal is the envelope's")?;

    let revoked = auth::session::revoke(pool, token.as_str());
    be::ok!(revoked.await, "the session is ended")?;
    let answer = be::ok!(get_asset(&state, &store, &row.id, Some(token.as_str())).await, "the ended GET answers")?;
    be::eq!(answer.status, StatusCode::UNAUTHORIZED, "a cookie that resolves to nobody is the same refusal")?;
    be::contains!(&answer.text(), "unauthorized", "the same envelope")?;
    Ok(())
}

/// A valid id no row names answers the `404` envelope; `../x` and an upper-case id answer `404` too —
/// refused in front of the store, which is never asked for an `assets/../x` object.
///
/// Mutation this catches: `is_asset_id` skipped (the store is asked for `assets/../x`, and every id shape
/// that is no id reaches `pages::assets::find` and the store).
#[tokio::test]
#[ignore = "database"]
async fn an_unknown_or_malformed_id_is_not_found() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-not-found").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());

    let answer = be::ok!(get_asset(&state, &store, UNUSED_ID, Some(token.as_str())).await, "the unknown GET answers")?;
    be::eq!(answer.status, StatusCode::NOT_FOUND, "a valid id no row names is not found")?;
    be::contains!(&answer.text(), "not_found", "and the refusal is the envelope's")?;

    // Percent-encoded: a plain `/v1/assets/../x` never reaches the handler at all — the router has no four-
    // segment route to answer it with. Encoded, it is the handler's `is_asset_id` that must refuse it.
    let answer = be::ok!(get_asset(&state, &store, "..%2Fx", Some(token.as_str())).await, "the traversal GET answers")?;
    be::eq!(answer.status, StatusCode::NOT_FOUND, "`../x` is not an asset id")?;

    let upper = "B".repeat(64);
    let answer = be::ok!(get_asset(&state, &store, &upper, Some(token.as_str())).await, "the upper-case GET answers")?;
    be::eq!(answer.status, StatusCode::NOT_FOUND, "an upper-case id is not an asset id either")?;
    Ok(())
}

/// A row recorded by hand with no object in the store is the store's failure, not the asset's absence:
/// `503 internal_error`, never the `404` that would tell the reader the upload is gone.
///
/// Mutation this catches: a lost object answered 404 (a store fault dressed as "no such asset", and the
/// reader deletes the block that names it).
#[tokio::test]
#[ignore = "database"]
async fn a_row_without_its_bytes_is_a_failure_not_an_absence() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-fault").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());

    let row = pages::assets::AssetRow {
        id: UNUSED_ID.to_owned(),
        size: b"never put".len() as i64,
        media_type: "image/png".to_owned(),
    };
    let recorded = pages::assets::record(pool, &row, author);
    be::ok!(recorded.await, "the row is recorded by hand")?;

    let answer = be::ok!(get_asset(&state, &store, UNUSED_ID, Some(token.as_str())).await, "the GET answers")?;
    be::eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE, "a row without its bytes is a fault")?;
    be::contains!(&answer.text(), "internal_error", "the envelope says so")?;
    Ok(())
}

/// A row recorded by hand whose media type is no header value (a line break in it) is served as nothing: `503
/// internal_error`, the same fault line as a row without its object, though the bytes stand whole.
///
/// Mutation this catches: the bytes served under a guessed type (`application/octet-stream`, or none) when the row's
/// type cannot be a header.
#[tokio::test]
#[ignore = "database"]
async fn a_row_whose_type_is_no_header_value_is_a_failure() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-type").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());

    let bytes = png();
    let id = asset_store::asset_id(&bytes);
    let row =
        pages::assets::AssetRow { id: id.clone(), size: bytes.len() as i64, media_type: "image/png\n".to_owned() };
    be::ok!(pages::assets::record(pool, &row, author).await, "the row is recorded by hand")?;
    be::ok!(store.put(&asset_store::object_key(&id), bytes).await, "its bytes stand whole")?;

    let answer = be::ok!(get_asset(&state, &store, &id, Some(token.as_str())).await, "the GET answers")?;
    be::eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE, "a type that is no header value is a fault")?;
    be::contains!(&answer.text(), "internal_error", "the envelope says so")?;
    Ok(())
}
