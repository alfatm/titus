//! The co-editing socket: `GET /v1/collab/{page}`, the one route a browser opens to edit a page with others.
//!
//! Before the upgrade the handshake answers in plain HTTP, in this order: the shared cross-site gate
//! ([`crate::auth_routes::cross_site`], `403`), the session cookie (`401`, or `503` when the session store
//! cannot answer — a member is never bounced by an outage, D-010), a page id that parses (`404`), and the
//! page's standing (`404` missing, `409` trashed, `503` unreadable). After it, the project's first rule owns
//! the connection: an edit is acknowledged (`Stored`) only once the journal has stored it (D-008), and what
//! the server cannot do it refuses by closing, never by guessing. The close codes and what the client does
//! at each are the wire module's tables.
//!
//! # Ordering
//!
//! Client frames are handled one at a time: an `Edit` is awaited to its answer before the next frame is
//! read. That is what makes "one edit in flight per connection" hold, and it is why `Stored` answers exactly
//! the last edit — the client never has two of its edits the server is deciding between.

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
use std::sync::Arc;
use uuid::Uuid;

/// How long a join may take before the connection is turned away: the page's first joiner loads it from the
/// journal, and a load slower than this is a store no browser should hold a socket open for.
const JOIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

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
/// Try again later: the join did not answer within [`JOIN_TIMEOUT`].
const CLOSE_LATER: u16 = 1013;
/// The room closed for this session (it fell behind, or the room failed): the client rejoins.
const CLOSED: u16 = 4000;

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
    let member = match resolved {
        Ok(member) => member,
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
    // A tag byte plus the largest edit the room will take: a bigger message ends at the WebSocket layer,
    // closed `1009`, before the room ever sees it.
    let limit = state.rooms.limits().max_update_bytes.saturating_add(1);
    let rooms = Arc::clone(&state.rooms);
    ws.max_message_size(limit).max_frame_size(limit).on_upgrade(move |socket| drive(socket, rooms, page, member.id))
}

/// The signed-in member behind a request's session cookie, resolved exactly as `Caller::from_parts` resolves
/// it, and refused with exactly its answers. Duplicate on purpose: sharing one resolver with `caller.rs`
/// would change that module's surface, which this lane does not touch.
async fn resolve_member(state: &State, headers: &HeaderMap) -> Result<auth::Member, Refusal> {
    let token = state.cookies.session_value(headers);
    match token {
        // No cookie at all: the same answer as a cookie that resolves to nobody, so an anonymous caller
        // learns nothing about which.
        None => Err(caller::unauthorized()),
        Some(token) => {
            let resolved = auth::session::resolve(&state.pool, &token).await.into_std();
            match resolved {
                Ok(Some(member)) => Ok(member),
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

/// One connection's whole life: join the page's room, then carry frames both ways until either end ends.
/// Dropping the session on the way out is what leaves the room.
async fn drive<J: Journal>(socket: WebSocket, rooms: Arc<Rooms<J>>, page: PageId, user: UserId) {
    let mut socket = socket;
    let joined = tokio::time::timeout(JOIN_TIMEOUT, rooms.join(page, user)).await;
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
    // The loop stands over the two sources and ends by `return`: either socket ending, the room closing for
    // this session, or any send that failed — a connection that cannot be written is gone.
    while let Some(step) = next_step(&mut socket, &mut session).await {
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
                let answer = handle_message(&mut socket, &mut session, message).await;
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
        }
    }
}

/// What the driver has to answer this round: what the client sent, or what the room sent.
enum Step {
    /// One message from the client, or the receive error that broke the socket. The socket simply
    /// ending is not a step: it is [`next_step`] answering `None`, which ends the loop.
    Client(Result<Message, axum::Error>),
    /// One event from the room; `None`: the room closed for this session.
    Room(Option<collab::Event>),
}

/// The next thing this connection must answer; `None` once the socket ends. Both arms are cancel-safe —
/// `WebSocket::recv` reads through tungstenite's internally buffered stream, and `Session::next` is an
/// `mpsc::Receiver::recv`, documented as such — so dropping the loser of a round loses nothing, and the
/// select may freely race them.
async fn next_step<J: Journal>(socket: &mut WebSocket, session: &mut Session<J>) -> Option<Step> {
    tokio::select! {
        message = socket.recv() => message.map(Step::Client),
        event = session.next() => Some(Step::Room(event)),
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
async fn handle_message<J: Journal>(socket: &mut WebSocket, session: &mut Session<J>, message: Message) -> Done {
    match message {
        Message::Close(_frame) => {
            // tungstenite queued its close reply the moment the frame arrived and writes it on the
            // next read: drain to `None` so the reply goes out and the browser's `close()` ends
            // clean. The drain is a `while let` over the socket — it ends when tungstenite reports
            // the connection closed.
            while let Some(message) = socket.recv().await {
                drop(message);
            }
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
