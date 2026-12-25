//! `GET /v1/assets/{id}` against a real PostgreSQL and an in-memory store: a picture served inline with
//! every promised header, every other file as a download, the sign-in gate, ids that are not ids, and a row
//! whose bytes the store does not hold; over a real socket, a file streamed as the store reads it and a store failing
//! midway cutting the connection. They take a database of their own from `testkit`, serve the route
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
use futures_util::{StreamExt, stream};
use journal::{ObjectStore, Opened};
use model::id::UserId;
use oidc::Profile;
use sqlx::PgPool;
use std::net::SocketAddr;
use std::sync::Arc;
use testkit::Database;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Semaphore, watch};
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

/// An object kept by hand whose length is not its row's, and a row with no object, read whole and by range: `503
/// internal_error` each time, decided before any byte is sent.
///
/// Mutation this catches: the length check dropped from the opening, whole or by range (a cut file served as whole,
/// or a short part as the range); a missing object read by range answered `404` or an empty `206`.
#[tokio::test]
#[ignore = "database"]
async fn an_object_of_another_length_is_a_failure_whole_and_by_range() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "assets-damaged").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let store = Arc::new(MemStore::new());
    let token = Some(token.as_str());

    let damaged = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    let row = pages::assets::AssetRow {
        id: damaged.to_owned(),
        size: TWELVE.len() as i64,
        media_type: asset_store::OCTET_STREAM.to_owned(),
    };
    be::ok!(pages::assets::record(pool, &row, author).await, "a row by hand")?;
    be::ok!(store.put(&asset_store::object_key(damaged), b"cut".to_vec()).await, "a shorter object")?;
    let lost = pages::assets::AssetRow { id: UNUSED_ID.to_owned(), ..row };
    be::ok!(pages::assets::record(pool, &lost, author).await, "a row with no object")?;

    for id in [damaged, UNUSED_ID] {
        let whole = get_asset(&state, &store, id, token).await?;
        be::eq!(whole.status, StatusCode::SERVICE_UNAVAILABLE, "{id}: whole")?;
        be::contains!(&whole.text(), "internal_error", "{id}: the envelope says so")?;
        let part = get_asset_with(&state, &store, id, token, &[(header::RANGE, "bytes=1-")]).await?;
        be::eq!(part.status, StatusCode::SERVICE_UNAVAILABLE, "{id}: by range")?;
        be::contains!(&part.text(), "internal_error", "{id}: the envelope says so")?;
    }
    Ok(())
}

/// The bytes of the file the socket tests serve: two pieces of six.
const TWELVE: &[u8] = b"first-second";

/// A store whose every object comes in two pieces of [`TWELVE`]: the second held back until `gate` gives a permit, and
/// a failure in its place when `breaks` — after the wait, as a real store fails while the answer is under way. Only
/// opened: a put or a whole get is refused.
struct TwoPieces {
    breaks: bool,
    gate: Arc<Semaphore>,
}

impl ObjectStore for TwoPieces {
    async fn put(&self, _key: &str, _bytes: Vec<u8>) -> erris::Result<()> {
        Err(erris::report!("this test store takes no puts"))
    }

    async fn get(&self, _key: &str) -> erris::Result<Option<Vec<u8>>> {
        Err(erris::report!("this test store is only opened"))
    }

    async fn open(&self, _key: &str, _range: Option<(u64, u64)>) -> erris::Result<Option<Opened>> {
        let (first, second) = TWELVE.split_at(6);
        let (first, second) = (first.to_vec(), second.to_vec());
        let breaks = self.breaks;
        let gate = Arc::clone(&self.gate);
        let tail = async move {
            let opened = gate.acquire().await;
            if opened.is_err() {
                return Err(erris::report!("the gate was closed"));
            }
            if breaks {
                return Err(erris::report!("the test store broke off"));
            }
            Ok(second)
        };
        let chunks = stream::once(std::future::ready(Ok(first))).chain(stream::once(tail)).boxed();
        Ok(Some(Opened { len: TWELVE.len() as u64, chunks }))
    }
}

/// The asset route over `store` served on `127.0.0.1:0` in a task of its own, a row for [`TWELVE`] under
/// [`UNUSED_ID`], and a live session: the address and the session's token.
async fn serve_twelve(pool: &PgPool, subject: &str, store: TwoPieces) -> erris::Result<(SocketAddr, String)> {
    let author = be::ok!(member(pool, subject).await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let row = pages::assets::AssetRow {
        id: UNUSED_ID.to_owned(),
        size: TWELVE.len() as i64,
        media_type: asset_store::OCTET_STREAM.to_owned(),
    };
    be::ok!(pages::assets::record(pool, &row, author).await, "the row by hand")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let listener = be::ok!(TcpListener::bind("127.0.0.1:0").await, "the test server binds")?;
    let addr = be::ok!(listener.local_addr(), "the bound address answers")?;
    let app = router(state, Arc::new(store));
    tokio::spawn(async move {
        let served = axum::serve(listener, app).await;
        // The server only ends because the test process is ending; its report matters to nobody then.
        drop(served);
    });
    Ok((addr, token.as_str().to_owned()))
}

/// `GET /v1/assets/<UNUSED_ID>` written to a plain socket with the session cookie and `Connection: close`.
async fn ask_twelve(addr: SocketAddr, token: &str) -> erris::Result<TcpStream> {
    let mut socket = be::ok!(TcpStream::connect(addr).await, "the test server answers the dial")?;
    let request = format!(
        "GET /v1/assets/{UNUSED_ID} HTTP/1.1\r\nHost: {addr}\r\nCookie: titus_session={token}\r\n\
         Connection: close\r\n\r\n"
    );
    be::ok!(socket.write_all(request.as_bytes()).await, "the request is written")?;
    Ok(socket)
}

/// Everything the socket sends until it closes, within [`SOCKET_GRACE`]; a connection reset ends it as a close does.
async fn read_to_close(socket: &mut TcpStream, got: &mut Vec<u8>) -> erris::Result<()> {
    let read = tokio::time::timeout(SOCKET_GRACE, socket.read_to_end(got)).await;
    let read = be::ok!(read, "the connection closed within the grace")?;
    let closed = match &read {
        std::result::Result::Ok(_count) => true,
        std::result::Result::Err(err) => err.kind() == std::io::ErrorKind::ConnectionReset,
    };
    be::sure!(closed, "the socket ended in a close or a reset: {read:?}")?;
    Ok(())
}

/// Reads from `socket` into `got` until the head and the first piece of [`TWELVE`] are in, each read within
/// [`SOCKET_GRACE`]: the store still holds the second piece back, so they can only have come streamed.
async fn read_first_piece(socket: &mut TcpStream, got: &mut Vec<u8>) -> erris::Result<()> {
    let mut buffer = [0u8; 4096];
    while !head_and_body(got).is_ok_and(|(_head, body)| body.len() >= 6) {
        let read = tokio::time::timeout(SOCKET_GRACE, socket.read(&mut buffer)).await;
        let read = be::ok!(read, "the first piece came while the second was held back")?;
        let count = be::ok!(read, "the socket reads")?;
        be::sure!(count > 0, "the socket closed before the first piece")?;
        got.extend(buffer.get(..count).unwrap_or_default());
    }
    let (_head, body) = head_and_body(got)?;
    be::eq!(body.as_slice(), b"first-", "the first piece, and nothing of the held one")?;
    Ok(())
}

/// The answer's head, lower-cased, and its body, split at the blank line.
fn head_and_body(raw: &[u8]) -> erris::Result<(String, Vec<u8>)> {
    let at = be::some!(raw.windows(4).position(|window| window == b"\r\n\r\n"), "the head ends")?;
    let head = String::from_utf8_lossy(raw.get(..at).unwrap_or_default()).to_lowercase();
    let body = raw.get(at.saturating_add(4)..).unwrap_or_default().to_vec();
    Ok((head, body))
}

/// How long a socket test waits for what the server must send at once.
const SOCKET_GRACE: std::time::Duration = std::time::Duration::from_secs(10);

/// A store that fails after the first piece has gone out: the answer is `200` with the whole file's `Content-Length`,
/// the body stops short at the first piece, and the connection closes. Beside it the same store not failing sends
/// every byte.
///
/// Mutation this catches: the store's failure swallowed and the body ended cleanly (a cut file that looks whole to a
/// reader whose client does not count); the body padded to its length; the `Content-Length` taken from what came
/// instead of the row.
#[tokio::test]
#[ignore = "database"]
async fn a_store_that_fails_midway_cuts_the_connection() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let gate = Arc::new(Semaphore::new(0));
    let breaking = TwoPieces { breaks: true, gate: Arc::clone(&gate) };
    let (addr, token) = serve_twelve(pool, "assets-cut", breaking).await?;
    let mut socket = ask_twelve(addr, &token).await?;
    let mut got = Vec::new();
    read_first_piece(&mut socket, &mut got).await?;
    gate.add_permits(1);
    read_to_close(&mut socket, &mut got).await?;
    let (head, body) = head_and_body(&got)?;
    be::sure!(head.starts_with("http/1.1 200"), "the answer had begun: {head}")?;
    be::contains!(&head, "content-length: 12", "the whole file's length")?;
    be::eq!(body.as_slice(), b"first-", "the first piece alone, short of the length")?;

    let database = Database::migrated().await?;
    let pool = database.pool();
    let whole = TwoPieces { breaks: false, gate: Arc::new(Semaphore::new(1)) };
    let (addr, token) = serve_twelve(pool, "assets-whole", whole).await?;
    let mut socket = ask_twelve(addr, &token).await?;
    let mut got = Vec::new();
    read_to_close(&mut socket, &mut got).await?;
    let (head, body) = head_and_body(&got)?;
    be::sure!(head.starts_with("http/1.1 200"), "the answer: {head}")?;
    be::eq!(body.as_slice(), TWELVE, "every byte")?;
    Ok(())
}

/// The first piece reaches the reader while the store still holds the second one back; once the store lets it go,
/// the rest follows. This is the test that says the file is streamed.
///
/// Mutation this catches: the store's pieces collected before the answer is sent (the reader would get nothing until
/// the gate opens, and the read of the first piece runs out its grace).
#[tokio::test]
#[ignore = "database"]
async fn the_first_piece_arrives_before_the_store_sends_the_second() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let gate = Arc::new(Semaphore::new(0));
    let gated = TwoPieces { breaks: false, gate: Arc::clone(&gate) };
    let (addr, token) = serve_twelve(pool, "assets-streamed", gated).await?;
    let mut socket = ask_twelve(addr, &token).await?;
    let mut got = Vec::new();
    read_first_piece(&mut socket, &mut got).await?;
    gate.add_permits(1);
    read_to_close(&mut socket, &mut got).await?;
    let (_head, body) = head_and_body(&got)?;
    be::eq!(body.as_slice(), TWELVE, "the rest followed once the store let it go")?;
    Ok(())
}
