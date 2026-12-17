//! The co-editing socket against a real PostgreSQL: the handshake's refusals beside the request they admit,
//! a sync, a stored edit and its fan-out over two joined connections, the close codes a refused frame
//! answers with, and two edits keeping their order. They take a database from `testkit`, serve the real
//! router, and speak with `tokio-tungstenite`; they carry `#[ignore = "database"]` and run under `just
//! test-db`. Nothing here sleeps: every wait is `tokio::time::timeout` on the next frame.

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
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::{MaybeTlsStream, tungstenite};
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

/// The router state riding a real test database; the provider is configured but never asked, and the S3
/// store is aimed at a closed port — these tests seal nothing, they only append.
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
        cookies: crate::Cookies::for_public_url(ORIGIN),
        session_hours: 1,
        public_url: ORIGIN.to_string(),
        rooms: crate::caller_tests::closed_rooms(pool)?,
    })
}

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

/// Join `page` as `token`, sure it is admitted; the failure text names who.
async fn join(addr: SocketAddr, page: PageId, token: &str, who: &str) -> erris::Result<Client> {
    let request = join_request(addr, &page.0.to_string(), Some(token), ORIGIN, false)?;
    let joined = handshake(request).await;
    match be::ok!(joined, "{who} asks for the handshake")? {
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
    match message {
        Message::Close(Some(CloseFrame { code, reason: _reason })) => Ok((*code).into()),
        other => Err(erris::report!("the server sent {other:?} where a close frame was owed")),
    }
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

/// The page `author` made under `parent` (none: the top level), standing.
async fn page_under(pool: &PgPool, author: UserId, parent: Option<PageId>, title: &str) -> erris::Result<PageId> {
    let page = be::ok!(pages::create(pool, author, parent, None, title).await, "the page is made")?;
    Ok(page.id)
}

/// The handshake refuses every request the socket must not admit — the anonymous, the cross-site, the
/// pageless, the trashed and the hidden — each beside the very same request with the one wrong thing
/// right, which is admitted.
///
/// Mutation this catches: the cross-site gate or the session guard not running before the upgrade (a
/// signed-out or foreign-site socket joins a room); the standing check trusting the parse (a trashed or
/// purged page opens a room); or the refusals leaking the difference between "no such session" and "no
/// such page" to an anonymous caller in the wrong order.
#[tokio::test]
#[ignore = "database"]
async fn the_handshake_refuses_each_case_beside_the_request_it_admits() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-handshake").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;

    let open_page = be::ok!(page_under(pool, author, None, "Open").await, "a standing page")?;
    let trashed = be::ok!(page_under(pool, author, None, "Trashed").await, "a page for the trash")?;
    be::ok!(pages::trash(pool, trashed, author).await, "and it is trashed")?;
    let parent = be::ok!(page_under(pool, author, None, "Parent").await, "a parent")?;
    let hidden = be::ok!(page_under(pool, author, Some(parent), "Hidden").await, "a child under it")?;
    be::ok!(pages::trash(pool, parent, author).await, "the parent is trashed, the child hides")?;
    let nowhere = PageId::generate();

    // Each refusal: the request, and the status it must answer with.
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

    for (request, want) in [
        (anonymous, StatusCode::UNAUTHORIZED),
        (foreign, StatusCode::FORBIDDEN),
        (cross, StatusCode::FORBIDDEN),
        (unknown, StatusCode::NOT_FOUND),
        (malformed, StatusCode::NOT_FOUND),
        (trashed_join, StatusCode::CONFLICT),
        (hidden_join, StatusCode::CONFLICT),
    ] {
        let refused = match be::ok!(handshake(request).await, "the handshake answers")? {
            Handshake::Refused(status) => status,
            Handshake::Joined(_socket) => return Err(erris::report!("a request the socket must refuse was admitted")),
        };
        be::eq!(refused, want, "and refuses with the status the contract names")?;
    }

    // The same request with every one of them right is admitted.
    let admitted =
        be::ok!(join_request(addr, &open_page.0.to_string(), Some(token), ORIGIN, false), "the good join builds")?;
    let admitted = be::ok!(handshake(admitted).await, "the good handshake answers")?;
    let admitted = matches!(admitted, Handshake::Joined(_));
    be::sure!(admitted, "the good request connects")?;
    Ok(())
}

/// Two clients on one page: `Sync` from an empty state vector, an edit stored before it is acknowledged,
/// its fan-out to the other connection with exactly the bytes its author sent, the journal holding that
/// one row, and a third client that joins late catching the text up from its own empty sync.
///
/// Mutation this catches: `Stored` answering before the journal has the bytes (an acknowledged edit lost
/// by a crash, D-008); the fan-out echoing the author its own edit; the `Synced` update being read ahead
/// of, or behind, what the journal holds (the late joiner sees a page no one edited).
#[tokio::test]
#[ignore = "database"]
async fn sync_an_edit_and_catch_up_over_two_sockets() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-edit").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None, "Shared").await, "a page for two")?;

    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let mut b = be::ok!(join(addr, page, token, "B").await, "B joins")?;

    // A syncs an empty state vector: the room answers `Synced`, even with nothing to send.
    let nothing = empty_state();
    be::ok!(send_frame(&mut a, &ClientFrame::Sync(&nothing), "A").await, "A syncs empty")?;
    let answer = be::ok!(next_frame(&mut a, "A").await, "the room answers A's sync")?;
    let synced = be::ok!(decoded(&answer), "A's answer is a frame")?;
    let synced_empty = matches!(synced, ServerFrame::Synced { .. });
    be::sure!(synced_empty, "A is owed `Synced`: {answer:?}")?;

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
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None, "Caret").await, "a page")?;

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

    // A closes: B hears it left, under the same conn id.
    let closed = a.close(None).await;
    be::ok!(closed, "A closes its socket")?;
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
/// `1002`, and a message past the room's largest edit ends at the WebSocket layer.
///
/// Mutation this catches: a refusal answering `Stored` instead of closing (a client that believes garbage
/// is kept); a refused frame reaching the journal (garbage in the page's history); or an oversized message
/// being truncated into the room instead of ending the connection.
#[tokio::test]
#[ignore = "database"]
async fn refused_frames_close_and_store_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-refusals").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;

    // A garbage `Edit`: a varint running past the end of the bytes — no Yjs update, refused `Malformed`.
    let page = be::ok!(page_under(pool, author, None, "Garbage").await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let garbage = vec![0xff_u8, 0xff, 0xff, 0xff, 0xff];
    be::ok!(send_frame(&mut a, &ClientFrame::Edit(&garbage), "A").await, "A edits with garbage")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1007, "a garbage edit closes `1007`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the garbage stored nothing")?;

    // A `Text` message: the socket carries binary frames only.
    let page = be::ok!(page_under(pool, author, None, "Text").await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let sent = a.send(Message::Text("sync, but in prose".into())).await;
    be::ok!(sent, "A sends a text message")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1003, "a text message closes `1003`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the text message stored nothing")?;

    // An unknown tag: no frame of this direction.
    let page = be::ok!(page_under(pool, author, None, "Tag").await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let sent = a.send(Message::Binary(vec![0x09_u8, 1, 2, 3].into())).await;
    be::ok!(sent, "A sends tag 0x09")?;
    let closed = be::ok!(next_frame(&mut a, "A").await, "the refusal arrives")?;
    let code = be::ok!(closed_code(&closed), "the refusal is a close")?;
    be::eq!(code, 1002, "an unknown tag closes `1002`")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the unknown tag stored nothing")?;

    // A message past the room's largest edit: the WebSocket layer ends it, the room never sees it.
    let page = be::ok!(page_under(pool, author, None, "Oversized").await, "a page")?;
    let mut a = be::ok!(join(addr, page, token, "A").await, "A joins")?;
    let biggest = collab::Limits::default().max_update_bytes;
    let sent = a.send(Message::Binary(vec![0u8; biggest + 2].into())).await;
    be::ok!(sent, "A sends past the largest message")?;
    // The client rides the server's close as a close frame, an error, or the socket simply ending; what
    // must not happen is the socket going on to answer frames.
    let ended = match be::ok!(next_message(&mut a, "A").await, "A's oversized message is answered")? {
        None => true,
        Some(StdResult::Err(_err)) => true,
        Some(StdResult::Ok(Message::Close(_frame))) => true,
        Some(StdResult::Ok(other)) => return Err(erris::report!("the oversized message was answered with {other:?}")),
    };
    be::sure!(ended, "the oversized message ends the connection")?;
    let rows = be::ok!(edits_for(pool, page).await, "the journal answers")?;
    be::eq!(rows.len(), 0, "the oversized message stored nothing")?;
    Ok(())
}

/// Two edits from one connection: each is awaited to its `Stored` before the next is sent, the other
/// client receives them in exactly that order, and the journal's rows follow the same order.
///
/// Mutation this catches: reading the next client frame while an edit is still in flight (two edits of one
/// connection racing into the room out of order, so `Stored` no longer answers the last edit); the fan-out
/// delivering in an order that is not the append order (the two members' documents diverging from the
/// journal, and from each other).
#[tokio::test]
#[ignore = "database"]
async fn two_edits_from_one_connection_arrive_in_order() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "collab-order").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let token = token.as_str();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let addr = be::ok!(serve(&state).await, "the router is served")?;
    let page = be::ok!(page_under(pool, author, None, "Order").await, "a page")?;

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
