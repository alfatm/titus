//! The co-editing socket: `GET /v1/collab/{page}`, the one route a browser opens to edit a page with others.
//!
//! Before the upgrade the handshake answers in plain HTTP, in this order: the shared cross-site gate
//! ([`crate::auth_routes::cross_site`], `403`), the session cookie (`401`, or `503` when the session store
//! cannot answer — a member is never bounced by an outage, D-010), a page id that parses (`404`), and the
//! page's standing (`404` missing, `409` trashed, `503` unreadable). A handshake that passes them notes the
//! page in the member's Recent (D-015); a failure to note it refuses nothing. After it, the project's first rule owns
//! the connection: an edit is acknowledged (`Stored`) only once the journal has stored it (D-008), and what
//! the server cannot do it refuses by closing, never by guessing. The close codes and what the client does
//! at each are the wire module's tables.
//!
//! # Ordering
//!
//! Client frames are handled one at a time: an `Edit` is awaited to its answer before the next frame is
//! read. That is what makes "one edit in flight per connection" hold, and it is why `Stored` answers exactly
//! the last edit — the client never has two of its edits the server is deciding between.
//!
//! # Time
//!
//! A socket lives for hours, and [`SocketTimings`] is how the driver keeps it honest over them. It pings an
//! idle client, and a client that has answered nothing for `silent_for` is a peer already gone (a closed lid
//! sends no FIN), so the driver ends without a close frame — one could not reach it — and dropping the
//! session is what tells the room. Between frames the driver also re-checks the session and the page: a
//! session ended by sign-out or expiry closes `4401`, a page trashed or deleted since the handshake closes
//! `4404`, and a store that cannot answer — or answers slower than [`RECHECK_LIMIT`] — closes nothing
//! (D-010). The drain after a client's `Close` is bounded by `close_drain`, so a close reply that cannot be
//! written (the pipe to a dead peer full) cannot hold the session open. And one arm waits for the server's
//! stop: once it comes, the next frame boundary closes `1001` — an edit being journalled finishes and gets
//! its `Stored` before the close.

use crate::auth_routes::cross_site;
use crate::{State, caller};
use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State as StateExtractor};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use collab::{ClientFrame, Rooms, ServerFrame, Session};
use generated_api::generated::Refusal;
use model::id::{PageId, UserId};
use model::journal::Journal;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

/// How the co-editing socket keeps time; the defaults are the product's, tests shrink them.
#[derive(Debug, Clone, Copy)]
pub struct SocketTimings {
    /// How often the server pings an idle client. Default 30 s.
    pub ping_every: Duration,
    /// How long without hearing anything (a frame, a pong, a ping) before the server drops the client as
    /// dead: default 75 s, so a client misses two pings and a half before it goes.
    pub silent_for: Duration,
    /// How often the session and the page are checked again. Default 60 s.
    pub recheck_every: Duration,
    /// How long a join may take before the connection is turned away: the page's first joiner loads it from
    /// the journal, and a load slower than this is a store no browser should hold a socket open for.
    /// Default 30 s.
    pub join_timeout: Duration,
    /// How long the close handshake may take after a client's `Close`. Default 5 s.
    pub close_drain: Duration,
}

impl Default for SocketTimings {
    fn default() -> Self {
        Self {
            ping_every: Duration::from_secs(30),
            silent_for: Duration::from_secs(75),
            recheck_every: Duration::from_secs(60),
            join_timeout: Duration::from_secs(30),
            close_drain: Duration::from_secs(5),
        }
    }
}

/// Going away: the server is restarting — the client rejoins after a short wait, then `Sync`.
const CLOSE_GOING_AWAY: u16 = 1001;
/// Protocol error: the message is no frame of this wire (a [`collab::WireError`] on decode).
const CLOSE_PROTOCOL: u16 = 1002;
/// Unsupported data: a `Text` message arrived on a socket that carries binary frames only.
const CLOSE_TYPE: u16 = 1003;
/// Bad payload: the bytes were a frame, but their body is no Yjs update or state vector.
const CLOSE_PAYLOAD: u16 = 1007;
/// Too big: a message past the room's largest edit plus its tag byte.
const CLOSE_TOO_BIG: u16 = 1009;
/// Internal error: the server itself failed — here, a join its room refused.
const CLOSE_FAULT: u16 = 1011;
/// Try again later: the join did not answer within [`SocketTimings::join_timeout`].
const CLOSE_LATER: u16 = 1013;
/// The room closed for this session (it fell behind, or the room failed): the client rejoins.
const CLOSED: u16 = 4000;
/// The session ended — signed out or expired — since the handshake: the client signs in again, and does
/// not rejoin with this session.
const CLOSE_SESSION: u16 = 4401;
/// The page is gone — trashed or deleted since the handshake: the client leaves it.
const CLOSE_PAGE: u16 = 4404;

/// The co-editing route over `state`.
pub(crate) fn router(state: State) -> Router {
    Router::new().route("/v1/collab/{page}", get(collab)).with_state(state)
}

/// The handshake: refuse everything a socket must not carry, then hand the connection to [`drive`].
async fn collab(
    StateExtractor(state): StateExtractor<State>,
    Path(page): Path<String>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if cross_site(&headers, &state.public_url) {
        tracing::warn!("collab: refused as a cross-site request");
        return StatusCode::FORBIDDEN.into_response();
    }
    let resolved = resolve_member(&state, &headers).await;
    let (member, token) = match resolved {
        Ok(pair) => pair,
        Err(refusal) => return refusal.into_response(),
    };
    let parsed = Uuid::parse_str(&page);
    let page = match parsed {
        Err(_err) => {
            return caller::refusal(StatusCode::NOT_FOUND, "not_found", "that id is not a page id").into_response();
        }
        Ok(id) => PageId(id),
    };
    let standing = pages::standing(&state.pool, page).await.into_std();
    match standing {
        Ok(pages::Standing::Open) => {}
        Ok(pages::Standing::Missing) => {
            return caller::refusal(StatusCode::NOT_FOUND, "not_found", "no page answers to that id").into_response();
        }
        Ok(pages::Standing::Trashed) => {
            return caller::refusal(StatusCode::CONFLICT, "page_trashed", "that page is in the trash").into_response();
        }
        Err(report) => {
            tracing::warn!(page = %page, error = ?report, "collab: the page's standing could not be read");
            return caller::refusal(StatusCode::SERVICE_UNAVAILABLE, "internal_error", "the page could not be read")
                .into_response();
        }
    }
    // Recent (D-015): the member opened this page. A convenience list never costs the member the page, so a
    // failed write is a line in the log and the socket opens all the same.
    let noted = pages::recent::note_opened(&state.pool, member.id, page).await.into_std();
    if let Err(report) = noted {
        tracing::warn!(page = %page, error = ?report, "collab: the open could not be noted in Recent");
    }
    // A tag byte plus the largest edit the room will take: a bigger message ends at the WebSocket layer,
    // closed `1009`, before the room ever sees it.
    let limit = state.rooms.limits().max_update_bytes.saturating_add(1);
    let rooms = Arc::clone(&state.rooms);
    let pool = state.pool.clone();
    let timings = state.sockets;
    let stopping = state.stopping.clone();
    let recheck = Recheck { pool, token };
    // Counted from the handshake, not from the upgrade: axum runs the upgrade callback in a task of its own
    // once the HTTP connection has handed the socket off, and a stop in between would find the count at
    // zero and leave this socket to a reset instead of its `1001`.
    let tracked = state.sockets_live.token();
    ws.max_message_size(limit).max_frame_size(limit).on_upgrade(move |socket| {
        async move {
            drive(socket, rooms, page, member.id, recheck, timings, stopping).await;
            drop(tracked);
        }
    })
}

/// The signed-in member behind a request's session cookie, resolved exactly as `Caller::from_parts` resolves
/// it, and refused with exactly its answers — with the token, which the driver must resolve again as the
/// socket lives. Duplicate on purpose: sharing one resolver with `caller.rs` would change that module's
/// surface, which this lane does not touch.
pub(crate) async fn resolve_member(state: &State, headers: &HeaderMap) -> Result<(auth::Member, String), Refusal> {
    let token = state.cookies.session_value(headers);
    match token {
        // No cookie at all: the same answer as a cookie that resolves to nobody, so an anonymous caller
        // learns nothing about which.
        None => Err(caller::unauthorized()),
        Some(token) => {
            let resolved = auth::session::resolve(&state.pool, &token).await.into_std();
            match resolved {
                Ok(Some(member)) => Ok((member, token)),
                Ok(None) => Err(caller::unauthorized()),
                Err(err) => {
                    tracing::warn!(error = %err, "collab session resolve: the database could not answer");
                    Err(caller::refusal(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "internal_error",
                        "the session store could not be read",
                    ))
                }
            }
        }
    }
}

/// What the driver re-checks between frames, and with what: the store to ask and the session whose
/// standing to ask about. The re-checks are their only use on a live socket, so they ride the driver as
/// one.
struct Recheck {
    pool: PgPool,
    token: String,
}

/// One connection's whole life: join the page's room, then carry frames both ways until either end ends,
/// the client goes deaf, a re-check finds its session or its page gone, or the server stops. Dropping the
/// session on the way out is what leaves the room.
async fn drive<J: Journal>(
    socket: WebSocket,
    rooms: Arc<Rooms<J>>,
    page: PageId,
    user: UserId,
    recheck: Recheck,
    timings: SocketTimings,
    stopping: watch::Receiver<bool>,
) {
    let mut socket = socket;
    let mut stopping = stopping;
    let joined = tokio::time::timeout(timings.join_timeout, rooms.join(page, user)).await;
    let session = match joined {
        Err(_elapsed) => {
            close(&mut socket, CLOSE_LATER, "the page is slow to open; try again later").await;
            return;
        }
        Ok(joined) => {
            match joined.into_std() {
                Err(report) => {
                    tracing::warn!(page = %page, error = ?report, "collab: the page's room would not open");
                    close(&mut socket, CLOSE_FAULT, "the server could not open this page").await;
                    return;
                }
                Ok(session) => session,
            }
        }
    };
    let mut session = session;
    // The two clocks. Both start a full period after the handshake: the upgrade itself is the freshest
    // proof the client is alive, so an immediate first tick would ask nothing new — and, for the ping, a
    // frame on the wire before the room's first event. `Delay` so a round spent inside a slow `Edit`
    // never banks a burst of ticks.
    let mut pings = tokio::time::interval(timings.ping_every);
    pings.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    pings.reset_after(timings.ping_every);
    let mut rechecks = tokio::time::interval(timings.recheck_every);
    rechecks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    rechecks.reset_after(timings.recheck_every);
    let mut last_seen = tokio::time::Instant::now();
    // The loop stands over the sources and ends by `return`: either socket ending, the room closing for
    // this session, any send that failed — a connection that cannot be written is gone — the client gone
    // deaf, a re-check that found the session or the page gone, or the server's stop.
    while let Some(step) =
        next_step(&mut socket, &mut session, &mut pings, &mut rechecks, &mut last_seen, &mut stopping).await
    {
        match step {
            Step::Client(Err(err)) => {
                let inner = err.into_inner();
                // A message past the size limit ends at the frame header: tungstenite is still Active
                // there, so the socket can carry a close, and the code is the whole point — the client
                // should learn `1009` rather than `1006`. Best effort: the wire doc puts the guarantee on the client's
                // own size check.
                let too_big = is_capacity(&inner);
                if too_big {
                    close(&mut socket, CLOSE_TOO_BIG, "the message is bigger than this socket carries").await;
                } else {
                    tracing::debug!(page = %page, error = ?inner, "collab: the socket broke");
                }
                return;
            }
            Step::Client(Ok(message)) => {
                let answer = handle_message(&mut socket, &mut session, message, timings.close_drain).await;
                match answer {
                    Done::Continue => {}
                    Done::Leave => return,
                    Done::Close { code, reason } => {
                        close(&mut socket, code, &reason).await;
                        return;
                    }
                    Done::Refused(refusal) => {
                        close_for_refusal(&mut socket, refusal).await;
                        return;
                    }
                }
            }
            // The room closed for this session: everything it owed was already queued and delivered, and
            // what comes after is for a new connection — the client rejoins.
            Step::Room(None) => {
                close(&mut socket, CLOSED, "the room closed; rejoin").await;
                return;
            }
            Step::Room(Some(event)) => {
                let frame = ServerFrame::of_event(&event);
                let message = Message::Binary(frame.encode().into());
                let sent = socket.send(message).await;
                if sent.is_err() {
                    return;
                }
            }
            // The liveness tick: a client that has answered nothing for `silent_for` is a peer already
            // gone, and a close frame could not reach it — the driver ends, and dropping the session is
            // what tells the room, which tells the others.
            Step::Ping => {
                let deaf = last_seen.elapsed() >= timings.silent_for;
                if deaf {
                    tracing::debug!(page = %page, "collab: the client answered nothing; dropping it as dead");
                    return;
                }
                let sent = socket.send(Message::Ping(Vec::new().into())).await;
                if sent.is_err() {
                    return;
                }
            }
            // The re-check tick: the session must still stand, and the page still be open. It runs
            // between frames, like every arm: an edit in flight is never cut by it.
            Step::Recheck => {
                let ended = recheck_session(&recheck, user).await;
                if ended {
                    close(&mut socket, CLOSE_SESSION, "the session ended; sign in again").await;
                    return;
                }
                let gone = recheck_page(&recheck, page).await;
                if gone {
                    close(&mut socket, CLOSE_PAGE, "the page is gone").await;
                    return;
                }
            }
            // The server is stopping — or its stop sender is gone, and a server whose stop sender is
            // gone is going away too. Either way the client hears a code, never a reset; the close
            // falls between frames, like every arm, so an edit just journalled already has its
            // `Stored`.
            Step::Stopping => {
                close(&mut socket, CLOSE_GOING_AWAY, "the server is restarting").await;
                return;
            }
        }
    }
}

/// How long one re-check query may take. The driver answers no ping while it waits, so a store that stalls
/// (a Postgres restart: the pool retries until its own 30 s acquire timeout) would otherwise leave every
/// client on the page silent past `silent_for` and dropped as dead. Well under `silent_for − ping_every`,
/// and a re-check that runs out is a store that cannot answer: the socket stays (D-010).
const RECHECK_LIMIT: Duration = Duration::from_secs(5);

/// Whether this socket's session has ended since the handshake: `true` asks for the `4401` close. A store
/// that cannot answer is never a sign-out (D-010): the socket stays.
async fn recheck_session(recheck: &Recheck, user: UserId) -> bool {
    let answered = tokio::time::timeout(RECHECK_LIMIT, auth::session::resolve(&recheck.pool, &recheck.token)).await;
    let Ok(resolved) = answered else {
        tracing::warn!("collab re-check: the session store did not answer in time; the socket stays");
        return false;
    };
    match resolved.into_std() {
        Ok(Some(member)) => member.id != user,
        Ok(None) => true,
        Err(err) => {
            tracing::warn!(error = %err, "collab re-check: the session store could not be read; the socket stays");
            false
        }
    }
}

/// Whether this socket's page has gone — trashed (itself, or hidden under a trashed ancestor) or deleted.
/// A page whose standing cannot be read is not a page that is gone: the socket stays.
async fn recheck_page(recheck: &Recheck, page: PageId) -> bool {
    let answered = tokio::time::timeout(RECHECK_LIMIT, pages::standing(&recheck.pool, page)).await;
    let Ok(standing) = answered else {
        tracing::warn!(page = %page, "collab re-check: the page's standing did not answer in time; the socket stays");
        return false;
    };
    match standing.into_std() {
        Ok(pages::Standing::Open) => false,
        Ok(pages::Standing::Trashed) | Ok(pages::Standing::Missing) => true,
        Err(report) => {
            tracing::warn!(page = %page, error = ?report, "collab re-check: the page's standing could not be read; the socket stays");
            false
        }
    }
}

/// What the driver has to answer this round: what the client sent, what the room sent, what a clock
/// struck, or the server's stop.
enum Step {
    /// One message from the client, or the receive error that broke the socket. The socket simply
    /// ending is not a step: it is [`next_step`] answering `None`, which ends the loop.
    Client(Result<Message, axum::Error>),
    /// One event from the room; `None`: the room closed for this session.
    Room(Option<collab::Event>),
    /// The liveness clock struck: ping, and end the connection if the client has been silent too long.
    Ping,
    /// The re-check clock struck: the session and the page, again.
    Recheck,
    /// The server stopped, or its stop sender is gone — a server going away either way.
    Stopping,
}

/// The next thing this connection must answer; `None` once the socket ends. Every arm is cancel-safe —
/// `WebSocket::recv` reads through tungstenite's internally buffered stream, `Session::next` is an
/// `mpsc::Receiver::recv`, documented as such, and so are `Interval::tick` and `watch::Receiver::wait_for`
/// — so dropping the loser of a round loses nothing, and the select may freely race all five.
async fn next_step<J: Journal>(
    socket: &mut WebSocket,
    session: &mut Session<J>,
    pings: &mut tokio::time::Interval,
    rechecks: &mut tokio::time::Interval,
    last_seen: &mut tokio::time::Instant,
    stopping: &mut watch::Receiver<bool>,
) -> Option<Step> {
    tokio::select! {
        message = socket.recv() => {
            // Anything at all received keeps the client alive: a frame, a pong, a ping.
            if let Some(Ok(_message)) = &message {
                *last_seen = tokio::time::Instant::now();
            }
            message.map(Step::Client)
        }
        _tick = pings.tick() => Some(Step::Ping),
        _tick = rechecks.tick() => Some(Step::Recheck),
        event = session.next() => Some(Step::Room(event)),
        // `wait_for` answers at once when the value is already true, so a socket upgraded during the
        // stop is closed too; `Err` is the sender gone, which closes the same way.
        stopped = stopping.wait_for(|stop| *stop) => {
            drop(stopped); // the value's read lock: nothing past "stopping" is read from it
            Some(Step::Stopping)
        }
    }
}

/// Whether a broken receive is tungstenite's own refusal of an oversized message: a frame or the
/// message it belongs to grew past the limits the upgrade was given, so the message never reached the
/// room. Only that error deserves the `1009` close.
fn is_capacity(inner: &axum::BoxError) -> bool {
    matches!(
        inner.downcast_ref::<tokio_tungstenite::tungstenite::Error>(),
        Some(tokio_tungstenite::tungstenite::Error::Capacity(_))
    )
}

/// What one client message leaves the driver to do.
enum Done {
    /// Read the next frame.
    Continue,
    /// End the task without closing: the socket is already ending.
    Leave,
    /// Close with `code` and a short English reason, then end: the client reads the code, not the reason.
    Close { code: u16, reason: String },
    /// The room refused: close by the refusal's code, then end.
    Refused(collab::Refusal),
}

/// Answers one client message. Nothing here returns until its room call has answered — that is the module
/// doc's ordering, and what makes a `Stored` answer exactly the edit the client last sent.
async fn handle_message<J: Journal>(
    socket: &mut WebSocket,
    session: &mut Session<J>,
    message: Message,
    close_drain: Duration,
) -> Done {
    match message {
        Message::Close(_frame) => {
            // tungstenite queued its close reply the moment the frame arrived and writes it on the
            // next read: drain to `None` so the reply goes out and the browser's `close()` ends
            // clean. The drain is a `while let` over the socket — it ends when tungstenite reports
            // the connection closed, which is as soon as the reply is written — and the whole
            // handshake is bounded by `close_drain`: a reply that cannot be written (the pipe to a dead
            // peer full) must not hold the session, and its caret, open.
            let drain = async {
                while let Some(message) = socket.recv().await {
                    drop(message);
                }
            };
            let answered = tokio::time::timeout(close_drain, drain).await;
            // `Err` is the timeout: nobody is left to answer, and dropping the socket ends it.
            drop(answered);
            Done::Leave
        }
        // axum answers pings itself; nothing here is ours to do.
        Message::Ping(_payload) | Message::Pong(_payload) => Done::Continue,
        Message::Text(_text) => Done::Close { code: CLOSE_TYPE, reason: "this socket carries binary frames".into() },
        Message::Binary(bytes) => {
            let frame = ClientFrame::decode(bytes.as_ref());
            let frame = match frame {
                Err(err) => {
                    return Done::Close { code: CLOSE_PROTOCOL, reason: err.to_string() };
                }
                Ok(frame) => frame,
            };
            match frame {
                ClientFrame::Sync(client_state) => {
                    let answer = session.sync(client_state).await;
                    match answer {
                        Err(refusal) => Done::Refused(refusal),
                        Ok(reply) => {
                            let frame = ServerFrame::Synced { update: &reply.update, state: &reply.state };
                            let sent = socket.send(Message::Binary(frame.encode().into())).await;
                            if sent.is_err() {
                                return Done::Leave;
                            }
                            Done::Continue
                        }
                    }
                }
                ClientFrame::Edit(update) => {
                    let answer = session.edit(update.to_vec()).await;
                    match answer {
                        Err(refusal) => Done::Refused(refusal),
                        // The journal acknowledged these exact bytes: only now is the edit the client's.
                        Ok(()) => {
                            let stored = ServerFrame::Stored;
                            let sent = socket.send(Message::Binary(stored.encode().into())).await;
                            if sent.is_err() {
                                return Done::Leave;
                            }
                            Done::Continue
                        }
                    }
                }
                ClientFrame::Presence(payload) => {
                    let answer = session.presence(payload.to_vec()).await;
                    match answer {
                        Err(refusal) => Done::Refused(refusal),
                        Ok(()) => Done::Continue,
                    }
                }
            }
        }
    }
}

/// The close a refusal deserves. Nothing was stored or sent for any of them; `NotStored` warns, because
/// whether the journal took an applied edit is the one doubt this product refuses to answer from — the room
/// already closed itself, and the next join reloads the page from the journal.
async fn close_for_refusal(socket: &mut WebSocket, refusal: collab::Refusal) {
    match refusal {
        collab::Refusal::Malformed => close(socket, CLOSE_PAYLOAD, "the bytes are no Yjs update").await,
        collab::Refusal::TooLarge { limit } => {
            let reason = format!("the bytes pass the limit of {limit}");
            close(socket, CLOSE_TOO_BIG, &reason).await;
        }
        collab::Refusal::NotStored(report) => {
            tracing::warn!(error = ?report, "collab: the journal did not store an edit this connection sent");
            close(socket, CLOSED, "the edit is of unknown storage; rejoin").await;
        }
        collab::Refusal::Closed => close(socket, CLOSED, "the room closed; rejoin").await,
    }
}

/// Sends the close frame with `code` and a short reason. A socket that will not take even this is already
/// gone; there is nobody left to tell.
async fn close(socket: &mut WebSocket, code: u16, reason: &str) {
    let frame = axum::extract::ws::CloseFrame { code, reason: reason.into() };
    socket.send(Message::Close(Some(frame))).await.ok();
}

/// Close the tracker and wait at most `within` for every tracked socket driver to end. Answers how many
/// were still running when the wait ran out (0 when all ended).
pub async fn drain_sockets(live: &TaskTracker, within: Duration) -> usize {
    // A tracker's wait ends only once it is closed and its count is zero; a driver whose handshake is
    // still under way holds the count up until its socket closes.
    live.close();
    let ended = tokio::time::timeout(within, live.wait()).await;
    match ended {
        Ok(()) => 0,
        // The bound ran out: the answer is the count still running, and those sockets die with the
        // process — their clients resend what got no `Stored`.
        Err(_elapsed) => live.len(),
    }
}
