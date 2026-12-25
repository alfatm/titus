//! The bytes a browser and this server exchange over a WebSocket: one binary message is one frame —
//! one tag byte, then the body. Integers (`u32`, `u64`) are little endian; a user id is its UUID's
//! 16 bytes in RFC 9562 order, the order of its text form. This module is the contract the browser
//! client implements; the route that carries it is the server's websocket lane.
//!
//! Client → server:
//!
//! | Tag | Name | Body |
//! |---|---|---|
//! | `0x00` | `Sync` | a Yjs state vector (v1), the rest of the message |
//! | `0x01` | `Edit` | a Yjs update (v1), the rest of the message |
//! | `0x02` | `Presence` | the client's presence payload, opaque, the rest of the message |
//!
//! Server → client:
//!
//! | Tag | Name | Body |
//! |---|---|---|
//! | `0x00` | `Synced` | `u32` length of the update, the update (v1), then the room's state vector (v1) to the end |
//! | `0x01` | `Edit` | someone else's update (v1), the rest of the message |
//! | `0x02` | `Presence` | `u64` conn id, the user id (16 bytes, RFC 9562 order), then the payload to the end |
//! | `0x03` | `Left` | `u64` conn id |
//! | `0x04` | `Stored` | empty: the client's last `Edit` is stored (the client sends its next edit only after this) |
//! | `0x05` | `Comments` | empty: the page's comments changed; ask the API for them |
//! | `0x06` | `Inbox` | empty: this member's Inbox changed; ask the API for it |
//! | `0x07` | `Rows` | the changed rows of this database, 16 bytes an id (RFC 9562 order), to the end; none: all |
//!
//! A `Synced` update carries the room's whole delete set, so a client can tell whether the room holds its
//! deletions.
//!
//! A frame is exact: what a frame does not name as taking "the rest" must match its length byte for
//! byte, so extra bytes after a `Left`, a `Stored`, a `Comments` or an `Inbox` are [`WireError::Truncated`],
//! and so is a length prefix that promises more than the message holds, and a `Rows` whose body is not whole ids.
//! Decoding never panics: it reads through `split_first`, `split_first_chunk` and `split_at_checked`, never through an
//! index.
//!
//! # The handshake
//!
//! A browser opens `GET /v1/collab/{page}` with its session cookie and upgrades to this wire. Before any
//! upgrade the server checks, in this order, and refuses with plain HTTP:
//!
//! | Check | Refusal |
//! |---|---|
//! | the request says it came from another site: `cross-site` in `Sec-Fetch-Site`, or a foreign `Origin` | `403` |
//! | the session cookie resolves to a member | none, or nobody: `401`; the store cannot answer: `503` |
//! | `{page}` parses as a UUID | `404` |
//! | the page can be edited now | no row: `404`; trashed: `409`; the read failed: `503` |
//!
//! The `403` is a bare empty body, as the sign-out answers; the others carry the JSON error envelope.
//!
//! The socket carries binary frames only, and it names its limits so a client can check itself before
//! it ever sends:
//!
//! - one message is at most `max_update_bytes + 1` = 1 048 577 bytes;
//! - an update (`Sync`'s state vector or `Edit`'s bytes) is at most 1 048 576 bytes;
//! - a `Presence` payload is at most 4 096 bytes.
//!
//! A message past the first limit is refused where it is read: the server closes the connection with
//! `1009`. That close is best effort — the rest of the message is still arriving, so the connection
//! may be reset first and the client then sees `1006`. The guarantee is the client's own check: it
//! never sends a message past these limits, whatever close it saw, and splits an edit that would be.
//!
//! # Close codes, and what the client does at each
//!
//! | Code | What the client does |
//! |---|---|
//! | `4000` | rejoin: a new connection, then `Sync` |
//! | `4401` | sign in again; do not rejoin with this session |
//! | `4404` | leave the page; it is in the trash or gone |
//! | `1001` | the server is restarting: rejoin after a short wait, then `Sync` |
//! | `1013` | retry later |
//! | `1007` / `1009` / `1002` / `1003` | a client bug: do not retry the same bytes |
//! | `1011` | a server fault: retry later |
//!
//! The server keeps time on the socket: it pings every 30 s, and a client silent for 75 s — no frame, no
//! pong — is dropped at the next ping after that (75–105 s after it was last heard) without a close frame,
//! because it is gone and a close could not reach it. Browsers
//! answer pings on their own, so a live client never notices. Every 60 s the server re-checks the session
//! and the page: a session ended by sign-out or expiry closes `4401`, and a page that reached the trash or
//! was deleted since the handshake closes `4404`.
//!
//! An update or state vector with bytes after its end is `1007`: an `Edit` body is exactly one Yjs update,
//! and a `Sync` body exactly one state vector — junk trailing either is refused like junk replacing it.
//!
//! The client sends `Sync` first, and its next `Edit` only after `Stored`. An `Edit` that got no `Stored`
//! before the connection ended may or may not be stored: Yjs updates are idempotent, so the client resends
//! it after rejoining (D-008). The resending rule covers every close but `1007`, `1009`, `1002` and
//! `1003`: those name bytes the server will not take, and the client keeps them out of every later send.

use crate::room::{ConnId, Event};
use model::id::{PageId, UserId};
use std::borrow::Cow;
use uuid::Uuid;

/// What a client sends. The tag byte picks the variant; every body is the rest of the message.
#[derive(Debug)]
pub enum ClientFrame<'a> {
    /// `0x00` — the client's Yjs state vector (v1); the server answers `Synced`.
    Sync(&'a [u8]),
    /// `0x01` — a Yjs update (v1); the server stores it and answers `Stored`.
    Edit(&'a [u8]),
    /// `0x02` — the client's presence payload; the server reads none of it.
    Presence(&'a [u8]),
}

/// What the server sends. `Edit`'s body and `Presence`'s payload are the rest of the message;
/// everything else is exact.
#[derive(Debug)]
pub enum ServerFrame<'a> {
    /// `0x00` — the answer to `Sync`: the update (v1) that catches the client's state vector up,
    /// then the room's own state vector (v1).
    Synced { update: &'a [u8], state: &'a [u8] },
    /// `0x01` — someone else's stored update (v1), exactly as its author sent it.
    Edit(&'a [u8]),
    /// `0x02` — someone else's presence: whose connection, whose user, and their payload.
    Presence { conn: ConnId, user: UserId, payload: &'a [u8] },
    /// `0x03` — this connection left the room.
    Left { conn: ConnId },
    /// `0x04` — the client's last `Edit` is stored; it sends its next edit only after this.
    Stored,
    /// `0x05` — the page's comments changed (D-035); the client asks the API for them.
    Comments,
    /// `0x06` — this member's Inbox changed (D-036); the client asks the API for it.
    Inbox,
    /// `0x07` — rows of the database this page is changed (D-052): these, or any when none is named; the client asks
    /// the API for them.
    Rows(Cow<'a, [PageId]>),
}

/// Why a message is not a frame. Nothing here is a client's fault to guess at: each case says what
/// the bytes lacked.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum WireError {
    /// A frame starts with a tag byte, and the message had nothing.
    #[error("the message is empty: a frame starts with a tag byte")]
    Empty,
    /// The tag byte names no frame of this direction.
    #[error("the tag byte {0:#04x} names no frame of this direction")]
    UnknownTag(u8),
    /// The message stops before the frame it announced ends — or runs past one that must be exact.
    #[error("the message does not hold exactly the frame its tag announced")]
    Truncated,
}

impl<'a> ClientFrame<'a> {
    /// Reads one frame out of a whole WebSocket message.
    pub fn decode(bytes: &'a [u8]) -> Result<Self, WireError> {
        let Some((tag, body)) = bytes.split_first() else {
            return Err(WireError::Empty);
        };
        match tag {
            0x00 => Ok(Self::Sync(body)),
            0x01 => Ok(Self::Edit(body)),
            0x02 => Ok(Self::Presence(body)),
            other => Err(WireError::UnknownTag(*other)),
        }
    }

    /// The message this frame is one of.
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Sync(body) => framed(0x00, body),
            Self::Edit(body) => framed(0x01, body),
            Self::Presence(body) => framed(0x02, body),
        }
    }
}

impl<'a> ServerFrame<'a> {
    /// Reads one frame out of a whole WebSocket message.
    pub fn decode(bytes: &'a [u8]) -> Result<Self, WireError> {
        let Some((tag, rest)) = bytes.split_first() else {
            return Err(WireError::Empty);
        };
        match tag {
            0x00 => {
                // The body: a u32 length, that many bytes of update, the state to the end. A length
                // past the body is `Truncated`, and so is a message that stops short of the update.
                let Some((len_bytes, body)) = rest.split_first_chunk::<4>() else {
                    return Err(WireError::Truncated);
                };
                let Ok(want) = usize::try_from(u32::from_le_bytes(*len_bytes)) else {
                    return Err(WireError::Truncated);
                };
                let Some((update, state)) = body.split_at_checked(want) else {
                    return Err(WireError::Truncated);
                };
                Ok(Self::Synced { update, state })
            }
            0x01 => Ok(Self::Edit(rest)),
            0x02 => {
                let Some((conn, rest)) = rest.split_first_chunk::<8>() else {
                    return Err(WireError::Truncated);
                };
                let Some((user, payload)) = rest.split_first_chunk::<16>() else {
                    return Err(WireError::Truncated);
                };
                Ok(Self::Presence {
                    conn: ConnId(u64::from_le_bytes(*conn)),
                    user: UserId(Uuid::from_bytes(*user)),
                    payload,
                })
            }
            0x03 => {
                // A `Left` is exactly its conn id: fewer bytes are Truncated, and so are more.
                let Ok(conn) = <[u8; 8]>::try_from(rest) else {
                    return Err(WireError::Truncated);
                };
                Ok(Self::Left { conn: ConnId(u64::from_le_bytes(conn)) })
            }
            0x04 if rest.is_empty() => Ok(Self::Stored),
            0x04 => Err(WireError::Truncated),
            0x05 if rest.is_empty() => Ok(Self::Comments),
            0x05 => Err(WireError::Truncated),
            0x06 if rest.is_empty() => Ok(Self::Inbox),
            0x06 => Err(WireError::Truncated),
            0x07 => {
                // Whole ids only: a body that leaves part of one is `Truncated`.
                let (ids, rest) = rest.as_chunks::<16>();
                if !rest.is_empty() {
                    return Err(WireError::Truncated);
                }
                let rows: Vec<PageId> = ids.iter().map(|id| PageId(Uuid::from_bytes(*id))).collect();
                Ok(Self::Rows(Cow::Owned(rows)))
            }
            other => Err(WireError::UnknownTag(*other)),
        }
    }

    /// The message this frame is one of.
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Synced { update, state } => {
                let mut out = Vec::with_capacity(update.len().saturating_add(state.len()).saturating_add(5));
                out.push(0x00);
                // The prefix is a u32, so an update past 4 GiB cannot be framed. A catch-up update is
                // the whole document for a new client, bounded only by the WebSocket message limit,
                // which sits far below that.
                out.extend_from_slice(&u32::try_from(update.len()).unwrap_or(u32::MAX).to_le_bytes());
                out.extend_from_slice(update);
                out.extend_from_slice(state);
                out
            }
            Self::Edit(update) => framed(0x01, update),
            Self::Presence { conn, user, payload } => {
                let mut out = Vec::with_capacity(payload.len().saturating_add(25));
                out.push(0x02);
                out.extend_from_slice(&conn.0.to_le_bytes());
                out.extend_from_slice(user.0.as_bytes());
                out.extend_from_slice(payload);
                out
            }
            Self::Left { conn } => {
                let mut out = Vec::with_capacity(9);
                out.push(0x03);
                out.extend_from_slice(&conn.0.to_le_bytes());
                out
            }
            Self::Stored => vec![0x04],
            Self::Comments => vec![0x05],
            Self::Inbox => vec![0x06],
            Self::Rows(rows) => {
                let mut out = Vec::with_capacity(rows.len().saturating_mul(16).saturating_add(1));
                out.push(0x07);
                for row in rows.iter() {
                    out.extend_from_slice(row.0.as_bytes());
                }
                out
            }
        }
    }

    /// The frame that carries a room event; the driver encodes it and sends it as one message.
    #[must_use]
    pub fn of_event(event: &Event) -> ServerFrame<'_> {
        match event {
            Event::Edit(update) => ServerFrame::Edit(update),
            Event::Presence { conn, user, payload } => ServerFrame::Presence { conn: *conn, user: *user, payload },
            Event::Left { conn } => ServerFrame::Left { conn: *conn },
            Event::Comments => ServerFrame::Comments,
            Event::Inbox => ServerFrame::Inbox,
            Event::Rows(rows) => ServerFrame::Rows(Cow::Borrowed(rows)),
        }
    }
}

/// One frame whose body is "the rest of the message": the tag, then the bytes as they stand.
fn framed(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len().saturating_add(1));
    out.push(tag);
    out.extend_from_slice(body);
    out
}
