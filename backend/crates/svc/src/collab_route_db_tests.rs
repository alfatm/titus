//! The co-editing socket against a real PostgreSQL: the handshake's refusals beside the request they admit
//! — combined wrongness included, so the order of the checks is pinned — a sync, a stored edit and its
//! fan-out over two joined connections, a title typed over the socket and its copy appearing in the tree,
//! the message size boundary and the close codes a refused frame
//! answers with, a journal made to refuse its inserts, an open noted in the member's Recent (D-015) and a
//! socket a Recent that cannot be written does not refuse, two edits keeping their order, and a server stop
//! closing the sockets it runs. They take a
//! database from `testkit`, serve the real router, and speak with `tokio-tungstenite`; they carry
//! `#[ignore = "database"]` and run under `just test-db`. One test — the session store that cannot
//! answer — needs no database and runs plain. Nothing here sleeps: every wait is `tokio::time::timeout`
//! on the next frame, and where a test must let the socket's shrunk clocks run their course, the window
//! passes by reading, so a client stays answered.

use crate::{State, router};
use axum::http::{HeaderValue, Request, StatusCode, header};
use collab::{ClientFrame, ServerFrame};
use erris::be;
use erris::prelude::*;
use futures_util::{SinkExt, StreamExt};
use model::id::{PageId, UserId};
use oidc::Profile;
use sqlx::{PgPool, Row as _};
use std::net::SocketAddr;
use std::result::Result as StdResult;
use std::time::Duration;
use testkit::Database;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::{MaybeTlsStream, tungstenite};
use tokio_util::task::TaskTracker;
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, GetString, Text, Transact};

/// How long a test waits for a frame it is owed. No test sleeps to wait for anything.
const FRAME_TIMEOUT: Duration = Duration::from_secs(5);

/// The issuer the test accounts are signed in under.
const ISSUER: &str = "http://issuer.test";

/// The install's public origin, exactly as a same-origin page would send it.
const ORIGIN: &str = "http://127.0.0.1:5173";

/// The client end of a co-editing socket.
type Client = tokio_tungstenite::WebSocketStream<MaybeTlsStream<TcpStream>>;

/// A trigger that refuses every `INSERT` into `edits`, and its undo. They run in the test's own
/// throwaway database, so no other test's journal feels them.
const REJECT_EDITS_SQL: &str = "
    CREATE FUNCTION collab_test_reject_edits() RETURNS trigger LANGUAGE plpgsql
        AS $fn$ BEGIN RAISE EXCEPTION 'the test forbids inserting into edits'; END $fn$;
    CREATE TRIGGER collab_test_reject_edits BEFORE INSERT ON edits
        FOR EACH ROW EXECUTE FUNCTION collab_test_reject_edits();";

/// The journal answering again: trigger and function gone.
const ACCEPT_EDITS_SQL: &str = "
    DROP TRIGGER collab_test_reject_edits ON edits;
    DROP FUNCTION collab_test_reject_edits();";

/// The router state riding a real test database; the provider is configured but never asked, and the S3
/// store is aimed at a closed port — these tests seal nothing, they only append. The stop sender comes back
/// beside it: a test that stops the server flips it, and any test holding it keeps the stop from coming.
fn state_on(pool: &PgPool) -> erris::Result<(State, watch::Sender<bool>)> {
    state_on_timings(pool, crate::SocketTimings::default())
}

/// The same, with the socket's clocks as `timings` sets them: the liveness tests shrink them.
fn state_on_timings(pool: &PgPool, sockets: crate::SocketTimings) -> erris::Result<(State, watch::Sender<bool>)> {
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: "http://127.0.0.1:1/oidc".to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: "http://127.0.0.1:5173/v1/auth/callback".to_string(),
        token_endpoint_auth_method: None,
    })?;
    let (stopping_tx, stopping_rx) = watch::channel(false);
    Ok((
        State {
            pool: pool.clone(),
            provider,
            cookies: crate::Cookies::for_public_url(ORIGIN),
            session_hours: 1,
            public_url: ORIGIN.to_string(),
            rooms: crate::caller_tests::closed_rooms(pool)?,
            assets: crate::caller_tests::closed_assets()?,
            links: None,
            sockets,
            stopping: stopping_rx,
            sockets_live: TaskTracker::new(),
        },
        stopping_tx,
    ))
}

/// The socket's clocks shrunk to test speed: a ping every 50 ms, deafness after 200 ms of silence, a
/// re-check every 100 ms, and a close handshake that may take 200 ms. A test whose promise the server owes
/// within these waits must also say so.
fn quick_timings() -> crate::SocketTimings {
    crate::SocketTimings {
        ping_every: Duration::from_millis(50),
        silent_for: Duration::from_millis(500),
        recheck_every: Duration::from_millis(100),
        close_drain: Duration::from_millis(200),
        ..crate::SocketTimings::default()
    }
}

/// How long a liveness test waits for a frame the shrunk clocks make owed: many periods of every one of
/// them, so only a broken promise misses it.
const LIVENESS: Duration = Duration::from_secs(2);

/// How long a stop test waits for the close a stop owes. The stop arm answers between frames at once, so
/// this is many times the truth of it; only a missing or deaf arm misses within it.
const STOP_CLOSE: Duration = Duration::from_secs(2);

/// A signed-in account with a known name, minted as `pages_db_tests` mints one.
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

/// Serve the real router on `127.0.0.1:0` in a task of its own; the address it answers on.
async fn serve(state: &State) -> erris::Result<SocketAddr> {
    let bound = TcpListener::bind("127.0.0.1:0").await;
    let listener = be::ok!(bound, "the test server binds")?;
    let addr = be::ok!(listener.local_addr(), "the bound address answers")?;
    let app = router(state.clone());
    tokio::spawn(async move {
        let served = axum::serve(listener, app).await;
        // The server only ends because the test process is ending; its report matters to nobody then.
        drop(served);
    });
    Ok(addr)
}

/// A join request for `page`: the upgrade GET with `Origin` the install's own and, when `token` names
/// one, that session cookie. `cross_site` carries the browser's own `Sec-Fetch-Site: cross-site`. The
/// WebSocket handshake headers, key included, come from tungstenite's own URL conversion.
fn join_request(
    addr: SocketAddr,
    page: &str,
    token: Option<&str>,
    origin: &str,
    cross_site: bool,
) -> erris::Result<Request<()>> {
    let url = format!("ws://{addr}/v1/collab/{page}");
    let made = tungstenite::client::IntoClientRequest::into_client_request(url.as_str());
    let mut request = be::ok!(made, "the join request builds")?;
    let headers = request.headers_mut();
    let origin = be::ok!(HeaderValue::try_from(origin), "the origin is a header value")?;
    headers.insert(header::ORIGIN, origin);
    if let Some(token) = token {
        let cookie = be::ok!(HeaderValue::try_from(format!("titus_session={token}")), "the cookie is a header value")?;
        headers.append(header::COOKIE, cookie);
    }
    if cross_site {
        headers.insert(header::HeaderName::from_static("sec-fetch-site"), HeaderValue::from_static("cross-site"));
    }
    Ok(request)
}

/// The outcome of asking for a handshake: the accepted upgrade, or the status that refused it.
/// The socket rides in a box: it dwarfs a status, and the refusal is what every test of the gate takes.
enum Handshake {
    Joined(Box<Client>),
    Refused(StatusCode),
}

/// Ask for the handshake described by `request` and report which way it went.
async fn handshake(request: Request<()>) -> erris::Result<Handshake> {
    let joined = tokio_tungstenite::connect_async(request).await;
    match joined {
        StdResult::Ok((socket, response)) => {
            let upgraded = response.status() == StatusCode::SWITCHING_PROTOCOLS;
            be::sure!(upgraded, "an accepted join answers 101, not {}", response.status())?;
            Ok(Handshake::Joined(Box::new(socket)))
        }
        StdResult::Err(err) => {
            let refused = match &err {
                tungstenite::Error::Http(response) => Some(response.status()),
                _ => None,
            };
            match refused {
                Some(status) => Ok(Handshake::Refused(status)),
                None => Err(erris::report!("the handshake failed for a reason no refusal answers: {err}")),
            }
        }
    }
}

/// Ask for the handshake over a plain socket and read the whole HTTP answer: its status and its body.
/// tungstenite's own handshake reports a refused status faithfully but its body only as far as the
/// bytes happened to arrive buffered, which is not a thing a test may bet on — so the envelope's `code`
/// is read here. The request tungstenite built (upgrade headers, key and `Host` included) goes out
/// byte for byte; a `101` from this probe is itself the failure the caller is looking for.
/// The probe gives up after 5 s: a handshake that never answers fails the test instead of hanging it.
/// A chunked body is not decoded; the refusals answer with a `content-length`.
async fn probe(request: &Request<()>) -> erris::Result<(StatusCode, String)> {
    let answered = tokio::time::timeout(FRAME_TIMEOUT, probe_once(request)).await;
    be::ok!(answered, "the probe is answered within 5 s")?
}

async fn probe_once(request: &Request<()>) -> erris::Result<(StatusCode, String)> {
    let authority = be::some!(request.uri().authority(), "the request names a host")?;
    let addr = be::ok!(authority.as_str().parse::<SocketAddr>(), "the request's host is a socket address")?;
    let mut wire = format!("GET {} HTTP/1.1\r\n", request.uri().path());
    for (name, value) in request.headers() {
        let value = be::ok!(value.to_str(), "the header {name} is plain text")?;
        wire.push_str(&format!("{name}: {value}\r\n"));
    }
    wire.push_str("\r\n");
    let mut socket = be::ok!(TcpStream::connect(addr).await, "the probe connects")?;
    be::ok!(socket.write_all(wire.as_bytes()).await, "the probe writes its request")?;
    // One byte at a time to the end of the header block: the body is tiny, and the point is that no
    // header byte reads as body and no body byte as header.
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        let read = be::ok!(socket.read(&mut byte).await, "the probe reads an answer byte")?;
        let ended_early = read == 0;
        be::sure!(!ended_early, "the answer ended before the headers were whole")?;
        head.push(byte[0]);
    }
    let head = be::ok!(String::from_utf8(head), "the answer's headers are text")?;
    let status_line = be::some!(head.lines().next(), "the answer has a status line")?;
    let code_text = be::some!(status_line.split_whitespace().nth(1), "the status line names a code")?;
    let code = be::ok!(code_text.parse::<u16>(), "the status code is a number")?;
    let status = StatusCode::from_u16(code);
    let status = be::ok!(status, "the answer carries a status code that is one")?;
    let admitted = status == StatusCode::SWITCHING_PROTOCOLS;
    be::sure!(!admitted, "the probe's request was admitted with 101 where a refusal was owed")?;
    let length_text = head.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim().eq_ignore_ascii_case("content-length").then_some(value.trim())
    });
    // A bare status may arrive without a `content-length` at all — that is an empty body, not a
    // probe failure; the caller decides whether an empty body is the contract's answer.
    let want = match length_text {
        Some(text) => be::ok!(text.parse::<usize>(), "the body's length is a number")?,
        None => 0,
    };
    let mut body = vec![0_u8; want];
    be::ok!(socket.read_exact(&mut body).await, "the refusal's body arrives")?;
    Ok((status, String::from_utf8_lossy(&body).into_owned()))
}

/// Join `page` as `token`, sure it is admitted; the failure text names who.
async fn join(addr: SocketAddr, page: PageId, token: &str, who: &str) -> erris::Result<Client> {
    let request = join_request(addr, &page.0.to_string(), Some(token), ORIGIN, false)?;
    let joined = handshake(request).await;
    let outcome = be::ok!(joined, "{who} asks for the handshake")?;
    match outcome {
        Handshake::Joined(socket) => Ok(*socket),
        Handshake::Refused(status) => Err(erris::report!("{who} was refused the socket with {status}")),
    }
}

/// The next thing the socket has — `None` once it ends, `Some(Err)` where it broke — under the promise
/// that an answer the server owes arrives within [`FRAME_TIMEOUT`]; never a sleep.
async fn next_message(client: &mut Client, who: &str) -> erris::Result<Option<StdResult<Message, tungstenite::Error>>> {
    let arrived = tokio::time::timeout(FRAME_TIMEOUT, client.next()).await;
    be::ok!(arrived, "{who} got no frame within the wait")
}

/// The next message, as an error-free one: an ended or broken socket fails the test with the given text.
async fn next_frame(client: &mut Client, who: &str) -> erris::Result<Message> {
    let message = next_message(client, who).await?;
    let message = be::some!(message, "{who}'s socket ended: {who} was owed a frame")?;
    be::ok!(message, "{who}'s socket broke")
}

/// Read until a message `want` claims, under the deadline `within` — never a sleep to wait for a result.
/// Everything else (the pings and pongs of a socket that answers its own, and any frame the test has no
/// interest in) passes. A socket that ends, breaks, or stays silent past the deadline fails with `who`.
async fn next_until(
    client: &mut Client,
    who: &str,
    within: Duration,
    want: &dyn Fn(&Message) -> bool,
) -> erris::Result<Message> {
    let until = tokio::time::Instant::now() + within;
    while tokio::time::Instant::now() < until {
        let left = until.saturating_duration_since(tokio::time::Instant::now());
        let arrived = tokio::time::timeout(left, client.next()).await;
        let message = be::ok!(arrived, "{who} gave nothing the test wanted within its wait")?;
        let message = be::some!(message, "{who}'s socket ended with the wanted frame still owed")?;
        let message = be::ok!(message, "{who}'s socket broke with the wanted frame still owed")?;
        // The predicate answers on the borrowed message, which the caller gets back whole.
        let claimed = want(&message);
        if claimed {
            return Ok(message);
        }
    }
    Err(erris::report!("{who} gave nothing the test wanted within its wait"))
}

/// Send one client frame to `client` as a binary message.
async fn send_frame(client: &mut Client, frame: &ClientFrame<'_>, who: &str) -> erris::Result<()> {
    let sent = client.send(Message::Binary(frame.encode().into())).await;
    be::ok!(sent, "{who} sends its frame")?;
    Ok(())
}

/// The decoded server frame inside `message`, sure it was a binary message at all.
fn decoded(message: &Message) -> erris::Result<ServerFrame<'_>> {
    match message {
        Message::Binary(bytes) => {
            let frame = ServerFrame::decode(bytes.as_ref());
            Ok(be::ok!(frame, "the message is a server frame")?)
        }
        other => Err(erris::report!("the server sent {other:?} where a wire frame was owed")),
    }
}

/// The close code of a close frame, sure the message is one.
fn closed_code(message: &Message) -> erris::Result<u16> {
    let code = match message {
        Message::Close(Some(CloseFrame { code, reason: _reason })) => Some((*code).into()),
        Message::Close(None) => None,
        _other => return Err(erris::report!("the server sent {message:?} where a close frame was owed")),
    };
    be::some!(code, "the close frame names its code")
}

/// How many rows the journal holds for `page` — the "stored nothing" and "stored exactly this" of it all.
async fn edits_for(pool: &PgPool, page: PageId) -> erris::Result<Vec<Vec<u8>>> {
    let rows =
        sqlx::query("SELECT payload FROM edits WHERE page_id = $1 ORDER BY seq").bind(page.0).fetch_all(pool).await;
    let rows = be::ok!(rows, "the edits table answers")?;
    Ok(rows.iter().map(|row| row.get("payload")).collect())
}

/// The state vector (v1) of a client that holds nothing — what the sync-first client sends.
fn empty_state() -> Vec<u8> {
    yrs::StateVector::default().encode_v1()
}

/// A real `yrs` update (v1): `what` typed into a fresh page's text.
fn typed_update(what: &str) -> erris::Result<Vec<u8>> {
    let doc = Doc::new();
    let text = doc.get_or_insert_text("t");
    let mut txn = doc.transact_mut();
    text.push(&mut txn, what);
    Ok(txn.encode_update_v1())
}

/// The page `author` made under `parent` (none: the top level), standing and untitled — a page's title is
/// typed in its document, not at its making (D-014).
async fn page_under(pool: &PgPool, author: UserId, parent: Option<PageId>) -> erris::Result<PageId> {
    let page = be::ok!(pages::create(pool, author, parent, None).await, "the page is made")?;
    Ok(page.id)
}

/// The handshake refuses every request the socket must not admit — the anonymous, the cross-site, the
/// pageless, the trashed and the hidden, and the combinations of two wrongs — each beside the very same
/// request with the one wrong thing right, which is admitted. Refusals are probed over a plain socket,
/// so the answer's JSON envelope is read whole and its `code` with it.
///
/// Mutation this catches: the cross-site gate or the session guard not running before the upgrade (a
/// signed-out or foreign-site socket joins a room); the standing check trusting the parse (a trashed or
/// purged page opens a room); the page checks running above the session check — the anonymous cases at a
/// trashed or unknown page answer `401` here precisely so an anonymous caller cannot tell an existing
/// page from a missing one; or the envelope codes traded for each other.
#[tokio::test]
#[ignore = "database"]
async fn the_handshake_refuses_each_case_beside_the_request_it_admits() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-handshake").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;

    let open_page = be::ok!(page_under(pool, author, None).await, "a standing page")?;
    let trashed = be::ok!(page_under(pool, author, None).await, "a page for the trash")?;
    be::ok!(pages::trash(pool, trashed, author).await, "and it is trashed")?;
    let parent = be::ok!(page_under(pool, author, None).await, "a parent")?;
    let hidden = be::ok!(page_under(pool, author, Some(parent)).await, "a child under it")?;
    be::ok!(pages::trash(pool, parent, author).await, "the parent is trashed, the child hides")?;
    let nowhere = PageId::generate();

    // Each refusal: the request, the status it must answer with, and the `code` its envelope names —
    // `None` for the bare `403`, which carries no body at all.
    let anonymous =
        be::ok!(join_request(addr, &open_page.0.to_string(), None, ORIGIN, false), "the anonymous join builds")?;
    let foreign = be::ok!(
        join_request(addr, &open_page.0.to_string(), Some(token), "http://evil.example", false),
        "the foreign-origin join builds"
    )?;
    let cross =
        be::ok!(join_request(addr, &open_page.0.to_string(), Some(token), ORIGIN, true), "the cross-site join builds")?;
    let unknown =
        be::ok!(join_request(addr, &nowhere.0.to_string(), Some(token), ORIGIN, false), "the pageless join builds")?;
    let malformed =
        be::ok!(join_request(addr, "not-a-uuid", Some(token), ORIGIN, false), "the malformed-id join builds")?;
    let trashed_join = be::ok!(
        join_request(addr, &trashed.0.to_string(), Some(token), ORIGIN, false),
        "the trashed-page join builds"
    )?;
    let hidden_join =
        be::ok!(join_request(addr, &hidden.0.to_string(), Some(token), ORIGIN, false), "the hidden-page join builds")?;
    // The wrongs combined: anonymous at a page that would answer `409` or `404` if asked by a member,
    // and cross-site without any cookie — the gate before the guard answers first.
    let anon_trashed =
        be::ok!(join_request(addr, &trashed.0.to_string(), None, ORIGIN, false), "the anonymous trashed join builds")?;
    let anon_unknown =
        be::ok!(join_request(addr, &nowhere.0.to_string(), None, ORIGIN, false), "the anonymous pageless join builds")?;
    let cross_anon = be::ok!(
        join_request(addr, &open_page.0.to_string(), None, ORIGIN, true),
        "the anonymous cross-site join builds"
    )?;

    for (request, want_status, want_code) in [
        (anonymous, StatusCode::UNAUTHORIZED, Some("unauthorized")),
        (foreign, StatusCode::FORBIDDEN, None),
        (cross, StatusCode::FORBIDDEN, None),
        (unknown, StatusCode::NOT_FOUND, Some("not_found")),
        (malformed, StatusCode::NOT_FOUND, Some("not_found")),
        (trashed_join, StatusCode::CONFLICT, Some("page_trashed")),
        (hidden_join, StatusCode::CONFLICT, Some("page_trashed")),
        (anon_trashed, StatusCode::UNAUTHORIZED, Some("unauthorized")),
        (anon_unknown, StatusCode::UNAUTHORIZED, Some("unauthorized")),
        (cross_anon, StatusCode::FORBIDDEN, None),
    ] {
        let (status, body) = be::ok!(probe(&request).await, "the probe's request is answered")?;
        be::eq!(status, want_status, "the refusal answers the status the contract names")?;
        match want_code {
            Some(code) => {
                be::contains!(&body, code, "and its envelope names the code the contract names")?;
            }
            None => {
                be::sure!(body.is_empty(), "the cross-site refusal is a bare empty body: {body:?}")?;
            }
        }
    }

    // The same request with every one of them right is admitted.
    let admitted =
        be::ok!(join_request(addr, &open_page.0.to_string(), Some(token), ORIGIN, false), "the good join builds")?;
    let admitted = handshake(admitted).await;
    let admitted = be::ok!(admitted, "the good handshake answers")?;
    let admitted = matches!(admitted, Handshake::Joined(_));
    be::sure!(admitted, "the good request connects")?;
    Ok(())
}

/// A store that cannot answer refuses the socket with `503`, never the guard's `401` — with no database
/// in sight: the state's pool is aimed at a closed port, and a cookie of the exact shape a minted one
/// has is a store question. No `#[ignore]` is needed: nothing here waits for anything but the refusal.
///
/// Mutation this catches: `resolve_member` folding the store's failure into `Ok(None)` — the signed-in
/// member whose pool is down looks signed out to the socket, and to everyone watching the codes.
#[tokio::test]
async fn a_store_that_cannot_answer_refuses_the_handshake_with_503() -> erris::Result<()> {
    let state = be::ok!(crate::caller_tests::closed_state(ORIGIN), "the closed state builds")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = PageId::generate();
    let token = "A".repeat(43);
    let request =
        be::ok!(join_request(addr, &page.0.to_string(), Some(token.as_str()), ORIGIN, false), "the request builds")?;
    let answered = handshake(request).await;
    let outcome = be::ok!(answered, "the handshake answers")?;
    match outcome {
        Handshake::Refused(status) => {
            be::eq!(
                status,
                StatusCode::SERVICE_UNAVAILABLE,
                "a store that cannot answer is the store's failure, not a sign-out"
            )?;
        }
        Handshake::Joined(_socket) => return Err(erris::report!("a store that cannot answer admitted the socket")),
    }
    Ok(())
}

/// Two clients on one page: `Sync` from an empty state vector, an edit stored before it is acknowledged,
/// its fan-out to the other connection with exactly the bytes its author sent and no echo back to the
/// author — the author's next frame after `Stored` is the other one *leaving* — the journal holding
/// that one row, and a third client that joins late catching the text up from its own empty sync.
///
/// Mutation this catches: the fan-out echoing the author its own edit (a document that applies its own
/// update twice); the `Synced` update being read ahead of, or behind, what the journal holds (the late
/// joiner sees a page no one edited); the stored row not being the bytes the author sent.
#[tokio::test]
#[ignore = "database"]
async fn sync_an_edit_and_catch_up_over_two_sockets() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-edit").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page for two")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let mut b = be::ok!(join(addr, page, token, "B").await, "B joins")?;

    // A syncs an empty state vector: the room answers `Synced`, even with nothing to send.
    let nothing = empty_state();
    be::ok!(send_frame(&mut a, &ClientFrame::Sync(&nothing), "A").await, "A syncs empty")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the room answers A's sync")?;
    let synced = be::ok!(decoded(&answer), "A's answer is a frame")?;
    let synced_empty = matches!(synced, ServerFrame::Synced { .. });
    be::sure!(synced_empty, "A is owed `Synced`: {answer:?}")?;

    // B announces a caret; A hears it, and learns the conn id B must leave under.
    let caret = b"caret-here";
    be::ok!(send_frame(&mut b, &ClientFrame::Presence(caret), "B").await, "B announces its caret")?;
    let heard = be::ok!(next_frame(&mut a, "A").await, "A hears B's caret")?;
    let heard = be::ok!(decoded(&heard), "A's event is a frame")?;
    let b_conn = match heard {
        ServerFrame::Presence { conn, user: _user, payload: _payload } => conn,
        other => return Err(erris::report!("A was owed B's `Presence`, got {other:?}")),
    };

    // A edits for real. A hears `Stored` — and only after the journal row exists.
    let update = be::ok!(typed_update("co-edited"), "a real yrs update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A edits")?;
    let stored = be::ok!(next_frame(&mut a, "A").await, "A's edit is answered")?;
    let stored = be::ok!(decoded(&stored), "A's answer is a frame")?;
    be::sure!(matches!(stored, ServerFrame::Stored), "A's edit answers `Stored`: {stored:?}")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 1, "the acknowledged edit sits in the journal as one row")?;
    be::eq!(rows.first().map(Vec::as_slice), Some(update.as_slice()), "the row holds exactly the bytes A sent")?;

    // B, who sent nothing, receives exactly those bytes as an `Edit` — never an echo of its own.
    let fanned = be::ok!(next_frame(&mut b, "B").await, "B hears A's edit")?;
    let fanned = be::ok!(decoded(&fanned), "B's event is a frame")?;
    match fanned {
        ServerFrame::Edit(body) => {
            be::eq!(body, update.as_slice(), "the fan-out carries exactly the bytes its author sent")?;
        }
        other => return Err(erris::report!("B was owed A's `Edit`, got {other:?}")),
    }

    // B closes, and drops, so the server sees its socket end. A's next frame is B leaving under the
    // conn it announced itself under — an echo of A's own edit would have arrived before it, and this
    // is the frame that proves the fan-out passed the author by.
    let closed = b.close(None).await;
    be::ok!(closed, "B closes its socket")?;
    drop(b);
    let left = be::ok!(next_frame(&mut a, "A").await, "A hears B leave")?;
    let left = be::ok!(decoded(&left), "A's event is a frame")?;
    match left {
        ServerFrame::Left { conn: gone } => {
            be::eq!(gone, b_conn, "A's next frame is B's `Left`, under B's conn — not an echo of A's edit")?;
        }
        other => return Err(erris::report!("A was owed B's `Left` after its own `Stored`, got {other:?}")),
    }

    // C joins after the edit and syncs empty: its catch-up, applied to a fresh document, is A's page.
    let mut c = be::ok!(join(addr, page, token, "C").await, "C joins")?;
    be::ok!(send_frame(&mut c, &ClientFrame::Sync(&nothing), "C").await, "C syncs empty")?;
    let answer = be::ok!(next_frame(&mut c, "C").await, "the room answers C's sync")?;
    let answer = be::ok!(decoded(&answer), "C's answer is a frame")?;
    let caught = match answer {
        ServerFrame::Synced { update, state: _state } => update,
        other => return Err(erris::report!("C was owed `Synced`, got {other:?}")),
    };
    let doc = Doc::new();
    let text = doc.get_or_insert_text("t");
    let decoded = yrs::Update::decode_v1(caught);
    let decoded = be::ok!(decoded, "the catch-up decodes")?;
    let applied = doc.transact_mut().apply_update(decoded);
    be::ok!(applied, "the catch-up applies")?;
    be::eq!(text.get_string(&doc.transact()).as_str(), "co-edited", "C catches up to A's page")?;
    Ok(())
}

/// An update (v1) of a client typing `what` into a fresh page's `title` root — the root the web editor
/// keeps the page title in (D-014).
fn typed_title(what: &str) -> erris::Result<Vec<u8>> {
    let doc = Doc::new();
    let title = doc.get_or_insert_text("title");
    let mut txn = doc.transact_mut();
    title.push(&mut txn, what);
    Ok(txn.encode_update_v1())
}

/// Typing into the document's `title` over the co-editing socket is stored like any other text — and the
/// tree answers the copy the journal wrote with that very edit, in the transaction that acknowledged it
/// (D-014): the next reader of the page sees the name the typer typed.
///
/// Mutation this catches: the room not reading the title around the apply, or the journal dropping the
/// copy it is handed (the socket answers `Stored` while the tree keeps showing an empty title). The copy
/// sharing the edit's transaction is pinned by the journal's own test.
#[tokio::test]
#[ignore = "database"]
async fn typing_the_title_over_the_socket_names_the_page_in_the_tree() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-title").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "an untitled page")?;
    let made = be::ok!(pages::get(pool, page).await, "the tree answers the page");
    be::eq!(be::ok!(made, "and it is untitled")?.title.as_str(), "", "no one has named it")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let update = be::ok!(typed_title("Renamed by hand"), "a real yrs title edit")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A types the title")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the edit is answered")?;
    let answer = be::ok!(decoded(&answer), "the answer is a frame")?;
    be::sure!(matches!(answer, ServerFrame::Stored), "the title edit answers `Stored`: {answer:?}")?;

    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 1, "the acknowledged edit sits in the journal as one row")?;
    be::eq!(rows.first().map(Vec::as_slice), Some(update.as_slice()), "the row holds exactly the bytes A sent")?;

    let named = be::ok!(pages::get(pool, page).await, "the tree answers the page again")?;
    be::eq!(named.title.as_str(), "Renamed by hand", "the tree shows the copy the edit stored with it")?;
    Ok(())
}

/// Presence travels from one connection to the others with its author's user id, and when the author
/// closes, the others hear it `Left` under the very same conn id it first appeared under.
///
/// Mutation this catches: the presence relayed to the author itself instead of the others (its own caret
/// bouncing back); `Left` naming no conn, or a different one (the ghost cursor stays on the page forever);
/// the presence frame losing whose it is (two members' carets become one anonymous caret).
#[tokio::test]
#[ignore = "database"]
async fn presence_reaches_the_others_and_leaving_announces_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-presence").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let mut b = be::ok!(join(addr, page, token, "B").await, "B joins")?;

    let payload = b"caret-at-7";
    be::ok!(send_frame(&mut a, &ClientFrame::Presence(payload), "A").await, "A announces its caret")?;
    let heard = be::ok!(next_frame(&mut b, "B").await, "B hears A's caret")?;
    let heard = be::ok!(decoded(&heard), "B's event is a frame")?;
    let conn = match heard {
        ServerFrame::Presence { conn, user, payload: body } => {
            be::eq!(user, author, "the presence names whose caret it is")?;
            be::eq!(body, payload.as_slice(), "and carries the payload as it came")?;
            conn
        }
        other => return Err(erris::report!("B was owed A's `Presence`, got {other:?}")),
    };

    // A closes and drops: the server drains its close to the socket's end, leaves the room, and B
    // hears it left, under the same conn id.
    let closed = a.close(None).await;
    be::ok!(closed, "A closes its socket")?;
    drop(a);
    let left = be::ok!(next_frame(&mut b, "B").await, "B hears A leave")?;
    let left = be::ok!(decoded(&left), "B's event is a frame")?;
    match left {
        ServerFrame::Left { conn: gone } => {
            be::eq!(gone, conn, "the `Left` names the same conn the caret arrived under")?;
        }
        other => return Err(erris::report!("B was owed A's `Left`, got {other:?}")),
    }
    Ok(())
}

/// A frame the server refuses ends the connection with the code the contract names — and the journal keeps
/// nothing any time of refusal: a garbage `Edit` closes `1007`, a `Text` message `1003`, an unknown tag
/// `1002`, a `Presence` past the room's payload limit `1009`, and the message-size boundary holds at both
/// edges — a message of exactly `max_update_bytes + 1` reaches the room, one byte more closes `1009` at
/// the WebSocket layer.
///
/// Mutation this catches: a refusal answering `Stored` instead of closing (a client that believes garbage
/// is kept); a refused frame reaching the journal (garbage in the page's history); `TooLarge` mapped to
/// any other code; the upgrade's `+ 1` dropped, which would turn the exact-boundary message into a
/// WebSocket-layer death; that limit removed whole, which would let the oversized message in to the room
/// — telltale: the room's `TooLarge` names the byte count in its close reason, the socket layer's does
/// not; or the capacity close removed, leaving an oversized message ended with no code at all (`1006`).
#[tokio::test]
#[ignore = "database"]
async fn refused_frames_close_and_store_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-refusals").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;

    // A garbage `Edit`: a varint running past the end of the bytes — no Yjs update, refused `Malformed`.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let garbage = vec![0xff_u8, 0xff, 0xff, 0xff, 0xff];
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&garbage), "A").await, "A edits with garbage")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1007, "a garbage edit closes `1007`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the garbage stored nothing")?;

    // A `Text` message: the socket carries binary frames only.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let sent = a.send(Message::Text("sync, but in prose".into())).await;
    be::ok!(sent, "A sends a text message")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1003, "a text message closes `1003`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the text message stored nothing")?;

    // An unknown tag: no frame of this direction.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let sent = a.send(Message::Binary(vec![0x09_u8, 1, 2, 3].into())).await;
    be::ok!(sent, "A sends tag 0x09")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1002, "an unknown tag closes `1002`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the unknown tag stored nothing")?;

    // The exact boundary: a message of `max_update_bytes + 1` bytes — the largest the socket carries —
    // is admitted by the WebSocket layer and answered by the room. Its body is a varint prefix that
    // demands more blocks than any message holds, so the room refuses `Malformed`; a body that decoded
    // would turn this into a stored edit, and no 1 MiB of anything belongs in a journal.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let biggest = collab::Limits::default().max_update_bytes;
    let mut body = vec![0xff_u8; 5];
    body.resize(biggest, 0);
    let mut message = Vec::with_capacity(biggest + 1);
    message.push(0x01);
    message.extend_from_slice(&body);
    let sent = a.send(Message::Binary(message.into())).await;
    be::ok!(sent, "A sends the largest message the socket carries")?;
    let refused = be::ok!(next_frame(&mut a, "A").await, "the boundary message is answered")?;
    let code = be::ok!(closed_code(&refused), "the boundary answer is a close")?;
    be::eq!(code, 1007, "the largest message is answered by the room, with `1007` — not a dropped socket")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the boundary message stored nothing")?;

    // One byte past it: tungstenite refuses at the frame header and the driver closes `1009` — a code,
    // never a silent `1006`. The room never saw it, and says so: the socket layer's reason does not
    // name the room's byte limit, which the room's own `TooLarge` reason does.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    // The send's own answer is not asserted: the server may close before the kernel took the whole
    // message, which is the very thing this test expects to see answered with a `1009`.
    let _sent = a.send(Message::Binary(vec![0_u8; biggest + 2].into())).await;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the oversized message is answered")?;
    let (code, reason) = match &closed {
        Message::Close(Some(frame)) => (u16::from(frame.code), frame.reason.to_string()),
        other => return Err(erris::report!("the oversized message was answered with {other:?}, not a close frame")),
    };
    be::eq!(code, 1009, "the oversized message closes with a `1009`")?;
    let limit_text = biggest.to_string();
    let names_the_room_limit = reason.contains(&limit_text);
    be::sure!(!names_the_room_limit, "the WebSocket layer refused it, not the room — no {limit_text} in {reason:?}")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the oversized message stored nothing")?;

    // A `Presence` one byte past the room's payload limit: the room's `TooLarge`, which maps to `1009`.
    // The one path to `1009` that runs through the room — the message itself is well inside the
    // socket's largest message.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let payload = vec![7_u8; 4_097];
    be::ok!(send_frame(&mut a, &ClientFrame::Presence(&payload), "A").await, "A announces a huge caret")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1009, "a `Presence` of 4 097 bytes closes with `1009`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the huge presence stored nothing")?;
    Ok(())
}

/// The journal itself refusing: a trigger in the test's own throwaway database raises on every
/// `INSERT INTO edits`. An edit that meets that journal gets no `Stored` — the next frame is a close
/// with `4000` — and `edits` holds no row. With the trigger gone, the client's answer to `4000`: rejoin
/// on a new connection, sync, resend the same bytes (D-008), and this time `Stored` — one row.
///
/// Mutation this catches: `Stored` sent before the journal has answered, or on its failure — a client
/// that believes an edit is kept which the journal never took (D-008, the first rule); or `NotStored`
/// closing with any code but `4000`, so the client does not rejoin and the edit dies unsent again.
#[tokio::test]
#[ignore = "database"]
async fn a_journal_that_refuses_the_edit_closes_4000_and_the_retry_stores() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-journal-failure").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let raised = sqlx::raw_sql(REJECT_EDITS_SQL).execute(pool).await;
    be::ok!(raised, "the journal is made to refuse its inserts")?;

    // A joins, syncs, edits — and the refusing journal answers with no row and no acknowledgment.
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let nothing = empty_state();
    be::ok!(send_frame(&mut a, &ClientFrame::Sync(&nothing), "A").await, "A syncs empty")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the room answers A's sync")?;
    let synced = be::ok!(decoded(&answer), "A's answer is a frame")?;
    let synced_ok = matches!(synced, ServerFrame::Synced { .. });
    be::sure!(synced_ok, "A is owed `Synced` before any edit: {answer:?}")?;

    let update = be::ok!(typed_update("refused"), "a real yrs update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A edits a refusing journal")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the refused edit is answered")?;
    let code = be::ok!(closed_code(&answer), "the refused edit closes the socket, not a frame")?;
    be::eq!(code, 4000, "an unjournalable edit closes with `4000` — never `Stored`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the refused edit left no row")?;

    let dropped = sqlx::raw_sql(ACCEPT_EDITS_SQL).execute(pool).await;
    be::ok!(dropped, "the journal is made to answer again")?;

    // Rejoin, sync, resend — what the wire doc promises at `4000` — and it stores.
    let mut a = be::ok!(join(addr, page, token, "A on a new connection").await, "A rejoins")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Sync(&nothing), "A").await, "A syncs empty again")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the room answers A's sync again")?;
    let synced = be::ok!(decoded(&answer), "A's answer is a frame")?;
    let synced_ok = matches!(synced, ServerFrame::Synced { .. });
    be::sure!(synced_ok, "the rejoined A is owed `Synced`: {answer:?}")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A resends the same edit")?;
    let stored = be::ok!(next_frame(&mut a, "A").await, "the resent edit is answered")?;
    let stored = be::ok!(decoded(&stored), "the answer is a frame")?;
    let stored_ok = matches!(stored, ServerFrame::Stored);
    be::sure!(stored_ok, "the resent edit answers `Stored`: {stored:?}")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 1, "the resent edit sits in the journal as one row")?;
    be::eq!(rows.first().map(Vec::as_slice), Some(update.as_slice()), "the row holds exactly the resent bytes")?;
    Ok(())
}

/// Two edits from one connection: each is awaited to its `Stored` before the next is sent, the other
/// client receives them in exactly that order, and the journal's rows follow the same order.
///
/// Mutation this catches: the fan-out delivering in an order that is not the append order (the two
/// members' documents diverging from the journal, and from each other); the journal rows keeping an
/// order other than the edits' arrival.
#[tokio::test]
#[ignore = "database"]
async fn two_edits_from_one_connection_arrive_in_order() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-order").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let mut b = be::ok!(join(addr, page, token, "B").await, "B joins")?;

    let first = be::ok!(typed_update("one"), "the first update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&first), "A").await, "A sends edit 1")?;
    let stored = be::ok!(next_frame(&mut a, "A").await, "edit 1 is answered")?;
    let stored = be::ok!(decoded(&stored), "edit 1's answer is a frame")?;
    be::sure!(matches!(stored, ServerFrame::Stored), "edit 1 answers `Stored`")?;

    let second = be::ok!(typed_update(" two"), "the second update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&second), "A").await, "A sends edit 2")?;
    let stored = be::ok!(next_frame(&mut a, "A").await, "edit 2 is answered")?;
    let stored = be::ok!(decoded(&stored), "edit 2's answer is a frame")?;
    be::sure!(matches!(stored, ServerFrame::Stored), "edit 2 answers `Stored`")?;

    for (want, name) in [(&first, "edit 1"), (&second, "edit 2")] {
        let heard = be::ok!(next_frame(&mut b, "B").await, "B hears an edit")?;
        let heard = be::ok!(decoded(&heard), "B's event is a frame")?;
        match heard {
            ServerFrame::Edit(body) => {
                be::eq!(body, want.as_slice(), "B receives {name} exactly")?;
            }
            other => return Err(erris::report!("B was owed {name} as an `Edit`, got {other:?}")),
        }
    }

    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    let stored: Vec<&[u8]> = rows.iter().map(Vec::as_slice).collect();
    be::eq!(
        stored.as_slice(),
        [first.as_slice(), second.as_slice()],
        "the journal's rows keep the order the edits arrived in"
    )?;
    Ok(())
}

/// With the socket's clocks shrunk, A joins, announces its caret, and then never reads its socket again —
/// so it can never answer a ping. The server pings, finds A silent past `silent_for`, and drops it
/// **without a close frame**: the peer is gone, and a close could not reach it. B, who does read, hears A's
/// `Left` within 2 s, and A's own socket ends as a death (a broken or ended stream), never as a close.
///
/// Mutation this catches: no liveness arm at all, or a ping that is sent while `silent_for` is never
/// checked — the closed lid whose caret stays on the page for everyone, forever.
#[tokio::test]
#[ignore = "database"]
async fn a_client_that_goes_deaf_is_dropped_and_the_others_hear_its_left() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-deaf").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) =
        be::ok!(state_on_timings(pool, quick_timings()), "the state rides the database on quick clocks")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let mut b = be::ok!(join(addr, page, token, "B").await, "B joins")?;

    be::ok!(send_frame(&mut a, &ClientFrame::Presence(b"caret-at-rest"), "A").await, "A announces its caret")?;
    let heard = be::ok!(
        next_until(&mut b, "B", LIVENESS, &|message| matches!(message, Message::Binary(_))).await,
        "B hears A's caret"
    )?;
    let heard = be::ok!(decoded(&heard), "B's event is a frame")?;
    let a_conn = match heard {
        ServerFrame::Presence { conn, .. } => conn,
        other => return Err(erris::report!("B was owed A's `Presence`, got {other:?}")),
    };

    // From here A reads nothing more. B is owed its `Left` within 2 s — many `silent_for`s of it.
    let left = be::ok!(
        next_until(&mut b, "B", LIVENESS, &|message| matches!(message, Message::Binary(_))).await,
        "B hears the deaf A leave"
    )?;
    let left = be::ok!(decoded(&left), "B's event is a frame")?;
    match left {
        ServerFrame::Left { conn } => {
            be::eq!(conn, a_conn, "the `Left` names the deaf A's conn")?;
        }
        other => return Err(erris::report!("B was owed A's `Left`, got {other:?}")),
    }

    // And A is told nothing but its socket's death: the pings that were already in flight arrive first,
    // and after them the end — tungstenite breaking the stream over a connection closed without a close
    // handshake, or simply ending. A close frame is what the mutation would earn, and what fails here.
    let until = tokio::time::Instant::now() + LIVENESS;
    while tokio::time::Instant::now() < until {
        let left = until.saturating_duration_since(tokio::time::Instant::now());
        let arrived = tokio::time::timeout(left, a.next()).await;
        match arrived {
            StdResult::Err(_silence) => {
                return Err(erris::report!("the deaf client's socket stood open: the server never dropped it"));
            }
            StdResult::Ok(None) => return Ok(()),
            StdResult::Ok(Some(StdResult::Ok(message))) => {
                if message.is_ping() || message.is_pong() {
                    continue; // the server's last asks, buffered while A stood deaf
                }
                return Err(erris::report!("the deaf client was handed {message:?} where its socket's death was owed"));
            }
            StdResult::Ok(Some(StdResult::Err(_err))) => return Ok(()),
        }
    }
    Err(erris::report!("the deaf client's socket stood open: the server never dropped it"))
}

/// On quick clocks A reads steadily for five times `silent_for` — every poll takes the server's ping, and
/// tungstenite answers it with a pong on its own — and A is still in the room at the end: its next edit is
/// answered `Stored`. The window passes by reading, never by a bare sleep: every poll is bounded and every
/// outcome but death is a pass.
///
/// Mutation this catches: dropping the client on elapsed time alone, regardless of the pongs that answer
/// every ping — a reader with nothing to send is never a dead peer.
#[tokio::test]
#[ignore = "database"]
async fn a_client_that_answers_every_ping_stays_in_the_room() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-reading").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let timings = quick_timings();
    let (state, _stopping) = be::ok!(state_on_timings(pool, timings), "the state rides the database on quick clocks")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;

    let alive_for = timings.silent_for * 5;
    let until = tokio::time::Instant::now() + alive_for;
    while tokio::time::Instant::now() < until {
        let polled = tokio::time::timeout(timings.ping_every * 3, a.next()).await;
        match polled {
            // A quiet window on a clock this fast is the ping still in flight; A stays open regardless.
            StdResult::Err(_elapsed) => {}
            StdResult::Ok(None) => return Err(erris::report!("A's socket ended inside its first five `silent_for`s")),
            StdResult::Ok(Some(message)) => {
                let message = be::ok!(message, "A's socket broke while it read")?;
                let dropped = message.is_close();
                be::sure!(!dropped, "the server closed a client that answered every ping: {message:?}")?;
            }
        }
    }

    // The proof of standing in the room: an edit, answered `Stored`.
    let update = be::ok!(typed_update("still here"), "a real yrs update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A edits")?;
    let answer = be::ok!(
        next_until(&mut a, "A", FRAME_TIMEOUT, &|message| matches!(message, Message::Binary(_))).await,
        "A's edit is answered"
    )?;
    let answer = be::ok!(decoded(&answer), "the answer is a frame")?;
    be::sure!(matches!(answer, ServerFrame::Stored), "the reading client's edit answers `Stored`: {answer:?}")?;
    Ok(())
}

/// On quick clocks the socket re-resolves its session every 100 ms. While the session store cannot answer —
/// its table renamed out of the way in this test's own throwaway database — the re-checks fail, and close
/// nothing: A keeps editing and gets `Stored`. With the store answering again, revoking A's session (what
/// signing out does) brings `4401` within 2 s.
///
/// Mutation this catches: `Ok(None)` ignored at the re-check (a revoked session keeps editing for its whole
/// socket's life), or `Err` closing (a database hiccup throws everyone off the page — D-010 says a member
/// is never bounced by an outage).
#[tokio::test]
#[ignore = "database"]
async fn a_revoked_session_closes_4401_and_a_store_that_cannot_answer_closes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-revoked").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let timings = quick_timings();
    let (state, _stopping) = be::ok!(state_on_timings(pool, timings), "the state rides the database on quick clocks")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;

    // The store made unable to answer the re-check's question. Nothing else the driver does touches
    // `sessions`, and these tests run in their own throwaway database.
    let hidden = sqlx::raw_sql("ALTER TABLE sessions RENAME TO collab_test_sessions_hidden;").execute(pool).await;
    be::ok!(hidden, "the session store is made unable to answer")?;

    // Five re-check periods against the broken store. The window passes by reading — A must answer its
    // pings through the outage or it would be dropped as deaf before the outage ever proved anything —
    // and a close frame arriving now is exactly the outage-bouncing failure this leg forbids.
    let until = tokio::time::Instant::now() + timings.recheck_every * 5;
    while tokio::time::Instant::now() < until {
        let polled = tokio::time::timeout(timings.ping_every * 3, a.next()).await;
        if let StdResult::Ok(Some(message)) = polled {
            let message = be::ok!(message, "the store's outage broke A's socket")?;
            let bounced = message.is_close();
            be::sure!(!bounced, "a store that could not answer closed the socket: {message:?}")?;
        }
    }
    let update = be::ok!(typed_update("through the outage"), "a real yrs update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A edits during the outage")?;
    let answer = be::ok!(
        next_until(&mut a, "A", FRAME_TIMEOUT, &|message| matches!(message, Message::Binary(_))).await,
        "the outage did not stop A's edit"
    )?;
    let answer = be::ok!(decoded(&answer), "the answer is a frame")?;
    be::sure!(matches!(answer, ServerFrame::Stored), "an outage is no reason to refuse A's edit: {answer:?}")?;

    // The store answering again, and the session ended the way signing out ends it.
    let shown = sqlx::raw_sql("ALTER TABLE collab_test_sessions_hidden RENAME TO sessions;").execute(pool).await;
    be::ok!(shown, "the session store answers again")?;
    be::ok!(auth::session::revoke(pool, token).await, "the session is revoked as sign-out revokes it")?;

    let closed = be::ok!(
        next_until(&mut a, "A", LIVENESS, &|message| matches!(message, Message::Close(_frame))).await,
        "A is told its session ended"
    )?;
    let code = be::ok!(closed_code(&closed), "the end is a close")?;
    be::eq!(code, 4401, "a revoked session closes `4401` — sign in again")?;
    Ok(())
}

/// On quick clocks a page that reaches the trash after the handshake ends the sockets editing it: `4404`
/// whether the page was trashed itself or hidden under a freshly trashed parent — the very standing the
/// handshake checked, read again while the socket lives.
///
/// Mutation this catches: the page re-check missing — a trashed page keeps a live room, and its ghosts keep
/// editing a page nobody can open.
#[tokio::test]
#[ignore = "database"]
async fn a_page_that_reached_the_trash_after_the_handshake_closes_4404() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-trashed-page").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) =
        be::ok!(state_on_timings(pool, quick_timings()), "the state rides the database on quick clocks")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;

    // The page itself: trashed under A's open socket.
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    be::ok!(pages::trash(pool, page, author).await, "the page is trashed under the open socket")?;
    let closed = be::ok!(
        next_until(&mut a, "A", LIVENESS, &|message| matches!(message, Message::Close(_frame))).await,
        "A is told the page is gone"
    )?;
    let code = be::ok!(closed_code(&closed), "the end is a close")?;
    be::eq!(code, 4404, "a page trashed after the handshake closes `4404`")?;

    // A trashed parent hides the child exactly as the handshake's standing check sees it — and closes
    // the child's socket the same way.
    let parent = be::ok!(page_under(pool, author, None).await, "a parent")?;
    let child = be::ok!(page_under(pool, author, Some(parent)).await, "a child under it")?;
    let mut c = be::ok!(join(addr, child, token, "C").await, "C joins the child")?;
    be::ok!(pages::trash(pool, parent, author).await, "the parent is trashed, hiding the child")?;
    let closed = be::ok!(
        next_until(&mut c, "C", LIVENESS, &|message| matches!(message, Message::Close(_frame))).await,
        "C is told the page is gone"
    )?;
    let code = be::ok!(closed_code(&closed), "the end is a close")?;
    be::eq!(code, 4404, "a page hidden under a trashed parent closes `4404` as well")?;
    Ok(())
}

/// A sends `Close` and never reads again, kept alive (undropped) all the while; B, who does read, hears A's
/// `Left` within 2 s. This pins that a client's `Close` ends its session even when the client then stops
/// reading.
///
/// Mutation this does NOT catch: the drain unbounded. tungstenite ends the connection as soon as its close
/// reply is written, without waiting for the client, so the drain ends at once here. The `close_drain`
/// bound only matters when that reply cannot be written — the pipe to a dead peer full — which a test on
/// loopback cannot stage.
#[tokio::test]
#[ignore = "database"]
async fn a_close_handshake_nobody_answers_is_bounded() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-stubborn-close").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) =
        be::ok!(state_on_timings(pool, quick_timings()), "the state rides the database on quick clocks")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let mut b = be::ok!(join(addr, page, token, "B").await, "B joins")?;

    be::ok!(send_frame(&mut a, &ClientFrame::Presence(b"caret-about-to-go"), "A").await, "A announces its caret")?;
    let heard = be::ok!(
        next_until(&mut b, "B", LIVENESS, &|message| matches!(message, Message::Binary(_))).await,
        "B hears A's caret"
    )?;
    let heard = be::ok!(decoded(&heard), "B's event is a frame")?;
    let a_conn = match heard {
        ServerFrame::Presence { conn, .. } => conn,
        other => return Err(erris::report!("B was owed A's `Presence`, got {other:?}")),
    };

    // `Close`, and then A stops listening. A's `StreamExt::next` is never polled again.
    let sent = a.send(Message::Close(None)).await;
    be::ok!(sent, "A sends its Close")?;

    let left = be::ok!(
        next_until(&mut b, "B", LIVENESS, &|message| matches!(message, Message::Binary(_))).await,
        "B hears the stubborn A leave"
    )?;
    let left = be::ok!(decoded(&left), "B's event is a frame")?;
    match left {
        ServerFrame::Left { conn } => {
            be::eq!(conn, a_conn, "the bounded drain still names the conn that left")?;
        }
        other => return Err(erris::report!("B was owed A's `Left`, got {other:?}")),
    }
    drop(a);
    Ok(())
}

/// An `Edit` whose body is a real update plus one byte is refused as no update: the socket closes `1007`
/// and the journal holds no row. The room itself is unharmed — a second connection sends the very same
/// update, unpadded, and it is `Stored` as one row.
///
/// Mutation this catches: `check_update` ignoring whatever trails the update it decoded — journalling junk
/// behind every edit, up to 1 MiB per keystroke, forever, and a page no client can load.
#[tokio::test]
#[ignore = "database"]
async fn an_update_with_trailing_bytes_closes_1007_and_stores_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-padded").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let update = be::ok!(typed_update("a whole update"), "a real yrs update")?;
    let mut padded = update.clone();
    padded.push(0x00);
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&padded), "A").await, "A edits with a padded update")?;
    let closed = be::ok!(
        next_until(&mut a, "A", FRAME_TIMEOUT, &|message| matches!(message, Message::Close(_frame))).await,
        "the padded edit is answered"
    )?;
    let code = be::ok!(closed_code(&closed), "the answer is a close")?;
    be::eq!(code, 1007, "an update with one byte after its end closes `1007`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the padded update stored nothing")?;

    // The refusal was at the door, not the death of the room: the same bytes, unpadded, store.
    let mut second = be::ok!(join(addr, page, token, "the second client").await, "a fresh client joins")?;
    be::ok!(send_frame(&mut second, &ClientFrame::Edit(&update), "the second client").await, "the clean edit is sent")?;
    let answer = be::ok!(
        next_until(&mut second, "the second client", FRAME_TIMEOUT, &|message| matches!(message, Message::Binary(_)))
            .await,
        "the clean edit is answered"
    )?;
    let answer = be::ok!(decoded(&answer), "the answer is a frame")?;
    be::sure!(matches!(answer, ServerFrame::Stored), "the unpadded update answers `Stored`: {answer:?}")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 1, "and it is the journal's only row")?;
    Ok(())
}

/// A joins, and the test flips the stop sender: A is answered a close with `1001` within 2 s — the code of
/// a restart, never a bare reset, so the client can tell a stopping server from a fault and rejoin.
///
/// Mutation this catches: the stop arm missing (or deaf) — the process exits under the open socket, the
/// client sees a connection reset with no code, and cannot tell a restart from a fault.
#[tokio::test]
#[ignore = "database"]
async fn a_stop_closes_an_open_socket_1001() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-stop").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    be::ok!(stopping.send(true), "the stop is sent")?;
    let closed = be::ok!(
        next_until(&mut a, "A", STOP_CLOSE, &|message| matches!(message, Message::Close(_frame))).await,
        "A is told the server is restarting"
    )?;
    let code = be::ok!(closed_code(&closed), "the end is a close")?;
    be::eq!(code, 1001, "a stop closes `1001` — the server is restarting")?;
    Ok(())
}

/// The stop came first, and only then does A join: the handshake still admits the socket — it is the driver
/// that is stopping, not the gate — and the first thing A's socket carries is a close with `1001`. A sends
/// nothing, so a `Synced` (or any frame) arriving first is the stopped driver reading frames it must not.
///
/// Mutations this catches: the stop arm missing, or a driver that marks the stop seen before its loop.
/// `changed()` in place of `wait_for` is not one: every driver's receiver is a clone of the state's, which
/// is never marked seen, so `changed()` answers at once for a stop that came first, exactly as `wait_for`.
#[tokio::test]
#[ignore = "database"]
async fn a_socket_upgraded_after_the_stop_closes_1001_at_once() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-stop-upgrade").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    be::ok!(stopping.send(true), "the stop comes before the join")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins into the stop")?;
    let arrived = tokio::time::timeout(STOP_CLOSE, a.next()).await;
    let message = be::ok!(arrived, "A got nothing from the stopped server")?;
    let message = be::some!(message, "A's socket ended where a close was owed")?;
    let message = be::ok!(message, "A's socket broke where a close was owed")?;
    let code = be::ok!(closed_code(&message), "the first thing A gets is the close, not {message:?}")?;
    be::eq!(code, 1001, "a socket upgraded into the stop closes `1001` at once")?;
    Ok(())
}

/// A's edit is journalled and acknowledged before the stop is even sent: `Stored`, then the stop, then the
/// `1001` close — and the journal holds exactly that edit. This pins the order the module doc promises (a
/// stop never cuts an edit being journalled); it is not a race test: the flip only comes once the `Stored`
/// has arrived.
#[tokio::test]
#[ignore = "database"]
async fn an_edit_stored_before_the_stop_keeps_its_row() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-stop-edit").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a page")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let nothing = empty_state();
    be::ok!(send_frame(&mut a, &ClientFrame::Sync(&nothing), "A").await, "A syncs empty")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the room answers A's sync")?;
    let synced = be::ok!(decoded(&answer), "A's answer is a frame")?;
    let synced_ok = matches!(synced, ServerFrame::Synced { .. });
    be::sure!(synced_ok, "A is owed `Synced` before any edit: {answer:?}")?;

    let update = be::ok!(typed_update("into the stop"), "a real yrs update")?;
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&update), "A").await, "A edits")?;
    let stored = be::ok!(next_frame(&mut a, "A").await, "A's edit is answered")?;
    let stored = be::ok!(decoded(&stored), "A's answer is a frame")?;
    be::sure!(matches!(stored, ServerFrame::Stored), "the edit answers `Stored` before the stop: {stored:?}")?;

    be::ok!(stopping.send(true), "the stop follows the stored edit")?;
    let closed = be::ok!(
        next_until(&mut a, "A", STOP_CLOSE, &|message| matches!(message, Message::Close(_frame))).await,
        "A is told the server is restarting"
    )?;
    let code = be::ok!(closed_code(&closed), "the end is a close")?;
    be::eq!(code, 1001, "the stored edit's socket closes `1001`: {closed:?}")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 1, "the journal holds the edit that came before the stop")?;
    be::eq!(rows.first().map(Vec::as_slice), Some(update.as_slice()), "the row holds exactly the bytes A sent")?;
    Ok(())
}

/// `drain_sockets` is bounded and answers a count: a tracker holding one pending future answers `1` when
/// its 50 ms bound runs out — the call itself stands under a 2 s timeout, so an unbounded wait fails the
/// test instead of hanging it — and a tracker whose one future ends answers `0` long before its 30 s bound.
/// No database is anywhere near this one.
///
/// Mutations this catches: the wait unbounded — one driver that will not end hangs the stop forever, and
/// the process never exits; and the tracker never closed — its wait never ends, so every stop would sit
/// out the whole bound.
#[tokio::test]
async fn drain_sockets_answers_within_its_bound() -> erris::Result<()> {
    let stuck = TaskTracker::new();
    stuck.spawn(std::future::pending::<()>());
    let answered = tokio::time::timeout(STOP_CLOSE, crate::drain_sockets(&stuck, Duration::from_millis(50))).await;
    let left = be::ok!(answered, "drain_sockets did not answer within 2 s — the wait is unbounded")?;
    be::eq!(left, 1, "the pending driver is the one the bound counted still running")?;

    let ended = TaskTracker::new();
    ended.spawn(async {});
    let answered = tokio::time::timeout(STOP_CLOSE, crate::drain_sockets(&ended, Duration::from_secs(30))).await;
    let left = be::ok!(answered, "drain_sockets did not answer within 2 s — the tracker was never closed")?;
    be::eq!(left, 0, "a tracker whose one future ended drains to none")?;
    Ok(())
}

/// A trigger that refuses every write to `recent_pages`, and its undo. They run in the test's own
/// throwaway database, so no other test's Recent feels them.
const REJECT_RECENT_SQL: &str = "
    CREATE FUNCTION collab_test_reject_recent() RETURNS trigger LANGUAGE plpgsql
        AS $fn$ BEGIN RAISE EXCEPTION 'the test forbids writing recent_pages'; END $fn$;
    CREATE TRIGGER collab_test_reject_recent BEFORE INSERT OR UPDATE ON recent_pages
        FOR EACH ROW EXECUTE FUNCTION collab_test_reject_recent();";

/// Recent answering again: trigger and function gone.
const ACCEPT_RECENT_SQL: &str = "
    DROP TRIGGER collab_test_reject_recent ON recent_pages;
    DROP FUNCTION collab_test_reject_recent();";

/// The socket is the open (D-015): M joining A and then B puts both in M's Recent, newest first, and in
/// nobody else's — the author's own list stays empty. A refused handshake notes nothing: the trashed page
/// M reaches answers `Refused` and holds no row.
///
/// Mutation this catches: the note missing (M's list stands empty); the note keyed by the page's creator
/// (the author's list fills and M's stays empty); the note placed before the standing check (the refused
/// page would hold a row).
#[tokio::test]
#[ignore = "database"]
async fn joining_a_page_notes_it_in_the_members_recent() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "recent-author").await, "the pages' author")?;
    let opener = be::ok!(member(pool, "recent-opener").await, "another member")?;
    let opener_token = be::ok!(auth::session::issue(pool, opener, 1).await, "the opener's session")?;
    let opener_token = opener_token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;

    let a = be::ok!(page_under(pool, author, None).await, "a page")?;
    let b = be::ok!(page_under(pool, author, None).await, "another page")?;

    let opened = be::ok!(join(addr, a, opener_token, "M at A").await, "M opens A")?;
    drop(opened);
    let opened = be::ok!(join(addr, b, opener_token, "M at B").await, "M opens B")?;
    drop(opened);

    let found = be::ok!(pages::recent::list(pool, opener, 30).await, "M's Recent answers")?;
    let ids: Vec<PageId> = found.iter().map(|opened| opened.page.id).collect();
    be::eq!(ids.as_slice(), [b, a], "both opens, the newest first")?;
    let author_list = be::ok!(pages::recent::list(pool, author, 30).await, "the author's Recent answers")?;
    be::sure!(author_list.is_empty(), "the author's own list stays empty: the opens are the opener's")?;

    let trashed = be::ok!(page_under(pool, author, None).await, "a page for the trash")?;
    be::ok!(pages::trash(pool, trashed, author).await, "and it is trashed")?;
    let request = be::ok!(
        join_request(addr, &trashed.0.to_string(), Some(opener_token), ORIGIN, false),
        "the trashed join builds",
    )?;
    let outcome = be::ok!(handshake(request).await, "the trashed page answers")?;
    match outcome {
        Handshake::Refused(_status) => {}
        Handshake::Joined(socket) => {
            drop(socket);
            return Err(erris::report!("a trashed page admitted the socket where a refusal was owed"));
        }
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM recent_pages WHERE page_id = $1")
        .bind(trashed.0)
        .fetch_one(pool)
        .await?;
    be::eq!(count, 0, "the refused handshake noted nothing")?;
    Ok(())
}

/// A Recent that cannot be written costs the member nothing: with a trigger refusing every write to
/// `recent_pages`, the handshake to a standing page still passes — the failed note is a line in the log,
/// not a refusal — and the table holds no row. With the trigger gone the same handshake notes, which is
/// what proves the note itself stands behind the row and not merely the trigger.
///
/// Mutation this catches: the note's failure refusing the socket (Recent would break the editor) or
/// closing it; a note that never runs would pass the zero-row half and fail the note after the undo.
#[tokio::test]
#[ignore = "database"]
async fn a_recent_that_cannot_be_written_does_not_refuse_the_socket() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "recent-refused").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None).await, "a standing page")?;

    let raised = sqlx::raw_sql(REJECT_RECENT_SQL).execute(pool).await;
    be::ok!(raised, "the Recent is made to refuse every write")?;

    let request = be::ok!(join_request(addr, &page.0.to_string(), Some(token), ORIGIN, false), "the join builds")?;
    let outcome = be::ok!(handshake(request).await, "the handshake answers")?;
    match outcome {
        Handshake::Joined(socket) => drop(socket),
        Handshake::Refused(status) => {
            return Err(erris::report!("a Recent that cannot be written refused the socket with {status}"));
        }
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM recent_pages").fetch_one(pool).await?;
    be::eq!(count, 0, "the refused note left no row")?;

    let dropped = sqlx::raw_sql(ACCEPT_RECENT_SQL).execute(pool).await;
    be::ok!(dropped, "the Recent is made to answer again")?;
    let opened = be::ok!(join(addr, page, token, "A on a new connection").await, "A opens the page again")?;
    drop(opened);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM recent_pages").fetch_one(pool).await?;
    be::eq!(count, 1, "with the trigger gone, the same handshake notes the open")?;
    Ok(())
}

/// A frame that says the page's comments changed (D-035).
fn is_comments(message: &Message) -> bool {
    matches!(message, Message::Binary(bytes) if bytes.as_ref() == [0x05_u8].as_slice())
}

/// A comment written over HTTP tells every socket on the page, the writer's own too, once the write went
/// through: Ann's socket A and Ben's socket B both hear Ben's `create`. A refused `create` tells nobody, and a
/// `setResolved` tells once: B's next frames are exactly one `Comments` and then the caret A sends after it, the
/// room's order being the order its events were made in.
///
/// Mutation this catches: the signal sent before the domain's answer is checked (a refused write tells too —
/// B would hear two `Comments` before the caret); one of the writes not telling at all; the writer's own socket
/// left out.
#[tokio::test]
#[ignore = "database"]
async fn a_comment_over_http_tells_every_socket_on_the_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "collab-comments-ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "collab-comments-ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, ann, None).await, "a page for two")?;

    let mut a = be::ok!(join(addr, page, ann_token.as_str(), "A").await, "Ann's socket joins")?;
    let mut b = be::ok!(join(addr, page, ben_token.as_str(), "B").await, "Ben's socket joins")?;
    // Each sync answered proves its socket sits in the room before any comment is written.
    let nothing = empty_state();
    for (client, who) in [(&mut a, "A"), (&mut b, "B")] {
        be::ok!(send_frame(client, &ClientFrame::Sync(&nothing), who).await, "{who} syncs")?;
        let answer = be::ok!(next_frame(client, who).await, "the room answers {who}'s sync")?;
        let synced = be::ok!(decoded(&answer), "{who}'s answer is a frame")?;
        be::sure!(matches!(synced, ServerFrame::Synced { .. }), "{who} is owed `Synced`: {answer:?}")?;
    }

    let create = "/v1/api/pages/page/thread/create";
    let body = serde_json::json!({"page_id": page.0, "block_id": "blk-1", "body": "Ben asks"});
    let made = crate::pages_db_tests::call(&state, create, Some(ben_token.as_str()), body).await;
    let (status, answer) = be::ok!(made, "Ben's create answers")?;
    be::eq!(status, StatusCode::OK, "Ben's create is taken: {answer}")?;
    let thread = answer.pointer("/data/id").and_then(serde_json::Value::as_str).map(str::to_owned);
    let thread = be::some!(thread, "the create answers its thread: {answer}")?;
    be::ok!(next_until(&mut a, "A", FRAME_TIMEOUT, &is_comments).await, "Ann's socket hears it")?;
    be::ok!(next_until(&mut b, "B", FRAME_TIMEOUT, &is_comments).await, "and Ben's own")?;
    // Ben wrote in the thread, so his own socket also hears that his Inbox may have changed, right after.
    let heard = be::ok!(next_frame(&mut b, "B").await, "B hears what came after")?;
    be::sure!(is_inbox(&heard), "B hears his Inbox may have changed: {heard:?}")?;

    let body = serde_json::json!({"page_id": page.0, "body": ""});
    let refused = crate::pages_db_tests::call(&state, create, Some(ben_token.as_str()), body).await;
    let (_, answer) = be::ok!(refused, "the empty create answers")?;
    let code = be::ok!(crate::pages_db_tests::code_of(&answer), "an empty comment is refused")?;
    be::eq!(code.as_str(), "comment_invalid", "refused as no text")?;
    let resolve = "/v1/api/pages/thread/resolved/set";
    let body = serde_json::json!({"thread_id": thread, "resolved": true});
    let resolved = crate::pages_db_tests::call(&state, resolve, Some(ann_token.as_str()), body).await;
    let (status, answer) = be::ok!(resolved, "Ann's resolve answers")?;
    be::eq!(status, StatusCode::OK, "Ann's resolve is taken: {answer}")?;

    let caret = b"caret-after";
    be::ok!(send_frame(&mut a, &ClientFrame::Presence(caret), "A").await, "A announces a caret after it all")?;
    let heard = be::ok!(next_frame(&mut b, "B").await, "B hears what came next")?;
    be::sure!(is_comments(&heard), "B hears the resolve: {heard:?}")?;
    let heard = be::ok!(next_frame(&mut b, "B").await, "B hears what came after")?;
    let heard = be::ok!(decoded(&heard), "B's event is a frame")?;
    let caret_next = matches!(heard, ServerFrame::Presence { payload, .. } if payload == caret.as_slice());
    be::sure!(caret_next, "the caret comes right after one `Comments`, not a second: {heard:?}")?;
    Ok(())
}

fn is_inbox(message: &Message) -> bool {
    matches!(message, Message::Binary(bytes) if bytes.as_ref() == [0x06_u8].as_slice())
}

/// Ben replies in Ann's thread of page P over HTTP while Ann's socket A and a stranger's socket C sit on another page
/// Q: A's next frames are exactly one `Inbox` and then the caret C sends after it all, though a refused reply came
/// between; C's next frame is the caret A sends, with no `Inbox` before it.
///
/// Mutation this catches: only the page's room told (A, on Q, would hear nothing); every session told (C would hear
/// `Inbox`); the signal sent before the domain's answer is checked (the refused reply would make a second `Inbox`).
#[tokio::test]
#[ignore = "database"]
async fn a_reply_tells_the_member_on_another_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "collab-inbox-ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "collab-inbox-ben").await, "Ben signs in")?;
    let cy = be::ok!(member(pool, "collab-inbox-cy").await, "Cy signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let cy_token = be::ok!(auth::session::issue(pool, cy, 1).await, "Cy's session")?;
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let commented = be::ok!(page_under(pool, ann, None).await, "P, where the thread is")?;
    let elsewhere = be::ok!(page_under(pool, ann, None).await, "Q, where Ann is")?;
    // Written straight through the domain, so no signal of its own reaches anyone.
    let thread = pages::comments::create(pool, ann, commented, None, "Ann asks").await;
    let thread = be::ok!(thread, "Ann's thread on P")?;

    let mut a = be::ok!(join(addr, elsewhere, ann_token.as_str(), "A").await, "Ann's socket on Q joins")?;
    let mut c = be::ok!(join(addr, elsewhere, cy_token.as_str(), "C").await, "Cy's socket on Q joins")?;
    // Each sync answered proves its socket sits in the room before any comment is written.
    let nothing = empty_state();
    for (client, who) in [(&mut a, "A"), (&mut c, "C")] {
        be::ok!(send_frame(client, &ClientFrame::Sync(&nothing), who).await, "{who} syncs")?;
        let answer = be::ok!(next_frame(client, who).await, "the room answers {who}'s sync")?;
        let synced = be::ok!(decoded(&answer), "{who}'s answer is a frame")?;
        be::sure!(matches!(synced, ServerFrame::Synced { .. }), "{who} is owed `Synced`: {answer:?}")?;
    }

    let reply = "/v1/api/pages/thread/comment/create";
    let body = serde_json::json!({"thread_id": thread.id.0, "body": "Ben answers"});
    let replied = crate::pages_db_tests::call(&state, reply, Some(ben_token.as_str()), body).await;
    let (status, answer) = be::ok!(replied, "Ben's reply answers")?;
    be::eq!(status, StatusCode::OK, "Ben's reply is taken: {answer}")?;
    let body = serde_json::json!({"thread_id": thread.id.0, "body": ""});
    let refused = crate::pages_db_tests::call(&state, reply, Some(ben_token.as_str()), body).await;
    let (_, answer) = be::ok!(refused, "the empty reply answers")?;
    let code = be::ok!(crate::pages_db_tests::code_of(&answer), "an empty reply is refused")?;
    be::eq!(code.as_str(), "comment_invalid", "refused as no text")?;

    let caret = b"caret-after";
    be::ok!(send_frame(&mut c, &ClientFrame::Presence(caret), "C").await, "C announces a caret after it all")?;
    let heard = be::ok!(next_frame(&mut a, "A").await, "A hears what came next")?;
    be::sure!(is_inbox(&heard), "A hears that her Inbox changed: {heard:?}")?;
    let heard = be::ok!(next_frame(&mut a, "A").await, "A hears what came after")?;
    let heard = be::ok!(decoded(&heard), "A's event is a frame")?;
    let caret_next = matches!(heard, ServerFrame::Presence { payload, .. } if payload == caret.as_slice());
    be::sure!(caret_next, "the caret comes right after one `Inbox`, not a second: {heard:?}")?;

    be::ok!(send_frame(&mut a, &ClientFrame::Presence(caret), "A").await, "A announces a caret")?;
    let heard = be::ok!(next_frame(&mut c, "C").await, "C hears what came next")?;
    let heard = be::ok!(decoded(&heard), "C's event is a frame")?;
    let caret_first = matches!(heard, ServerFrame::Presence { payload, .. } if payload == caret.as_slice());
    be::sure!(caret_first, "the stranger hears the caret and no `Inbox` before it: {heard:?}")?;
    Ok(())
}

/// Reads `client`'s frames until the presence `caret` another socket sent, refusing a `Comments` on the way: what
/// came before the caret told the page nothing about its comments.
async fn no_comments_before(client: &mut Client, who: &str, caret: &[u8]) -> erris::Result<()> {
    for _ in 0..8 {
        let heard = be::ok!(next_frame(client, who).await, "{who} hears the next frame")?;
        be::sure!(!is_comments(&heard), "{who} heard no `Comments` before the caret")?;
        let frame = be::ok!(decoded(&heard), "{who}'s event is a frame")?;
        let is_caret = matches!(frame, ServerFrame::Presence { payload, .. } if payload == caret);
        if is_caret {
            return Ok(());
        }
    }
    Err(erris::report!("{who} never heard the caret"))
}

/// Ben moves a block of S into T through `blocks/create` with `from`: Ann's socket on S and Ben's on T both hear
/// `Comments`, the threads having gone from one to the other. Blocks written without `from` then tell neither page:
/// each socket hears the caret a second socket on its page sends after them with no `Comments` before it.
///
/// Mutation this catches: the page the blocks left not told (its badges stay until a reload); the target not told;
/// a write that moved nothing telling anyone.
#[tokio::test]
#[ignore = "database"]
async fn a_move_tells_both_pages_their_comments_changed() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "collab-move-ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "collab-move-ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let (state, _stopping) = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let source = be::ok!(page_under(pool, ann, None).await, "S")?;
    let target = be::ok!(page_under(pool, ann, None).await, "T")?;

    let mut a = be::ok!(join(addr, source, ann_token.as_str(), "A").await, "Ann's socket on S joins")?;
    let mut a2 = be::ok!(join(addr, source, ben_token.as_str(), "A2").await, "Ben's socket on S joins")?;
    let mut b = be::ok!(join(addr, target, ben_token.as_str(), "B").await, "Ben's socket on T joins")?;
    let mut b2 = be::ok!(join(addr, target, ann_token.as_str(), "B2").await, "Ann's socket on T joins")?;
    // Each sync answered proves its socket sits in the room before anything is written.
    let nothing = empty_state();
    for (client, who) in [(&mut a, "A"), (&mut a2, "A2"), (&mut b, "B"), (&mut b2, "B2")] {
        be::ok!(send_frame(client, &ClientFrame::Sync(&nothing), who).await, "{who} syncs")?;
        let answer = be::ok!(next_frame(client, who).await, "the room answers {who}'s sync")?;
        let synced = be::ok!(decoded(&answer), "{who}'s answer is a frame")?;
        be::sure!(matches!(synced, ServerFrame::Synced { .. }), "{who} is owed `Synced`: {answer:?}")?;
    }

    let path = "/v1/api/pages/page/blocks/create";
    let blocks = serde_json::json!([
        {"type": "p", "indent": 0, "html": "moved", "from": {"page_id": source.0, "block_id": "b-1"}},
    ]);
    let body = serde_json::json!({"id": target.0, "blocks": blocks});
    let moved = crate::pages_db_tests::call(&state, path, Some(ben_token.as_str()), body).await;
    let (status, answer) = be::ok!(moved, "Ben's move answers")?;
    be::eq!(status, StatusCode::OK, "Ben's move is taken: {answer}")?;
    be::ok!(next_until(&mut a, "A", FRAME_TIMEOUT, &is_comments).await, "Ann's socket on S hears it")?;
    be::ok!(next_until(&mut b, "B", FRAME_TIMEOUT, &is_comments).await, "and Ben's on T")?;

    let blocks = serde_json::json!([{"type": "p", "indent": 0, "html": "fresh"}]);
    let body = serde_json::json!({"id": target.0, "blocks": blocks});
    let fresh = crate::pages_db_tests::call(&state, path, Some(ben_token.as_str()), body).await;
    let (status, answer) = be::ok!(fresh, "Ben's fresh blocks answer")?;
    be::eq!(status, StatusCode::OK, "Ben's fresh blocks are taken: {answer}")?;
    let caret = b"caret-after";
    be::ok!(send_frame(&mut a2, &ClientFrame::Presence(caret), "A2").await, "A2 announces a caret on S")?;
    be::ok!(send_frame(&mut b2, &ClientFrame::Presence(caret), "B2").await, "B2 announces a caret on T")?;
    be::ok!(no_comments_before(&mut a, "A", caret).await, "S was told nothing more")?;
    be::ok!(no_comments_before(&mut b, "B", caret).await, "T was told nothing more")?;
    Ok(())
}
