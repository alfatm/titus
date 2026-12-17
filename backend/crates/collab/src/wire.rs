//! The bytes a browser and this server exchange over a WebSocket: one binary message is one frame —
//! one tag byte, then the body, little endian throughout. This module is the contract the browser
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
//! | `0x02` | `Presence` | `u64` conn id, 16-byte user id (UUID bytes), then the payload to the end |
//! | `0x03` | `Left` | `u64` conn id |
//! | `0x04` | `Stored` | empty: the client's last `Edit` is stored (the client sends its next edit only after this) |
//!
//! A frame is exact: what a frame does not name as taking "the rest" must match its length byte for
//! byte, so extra bytes after a `Left` or a `Stored` are [`WireError::Truncated`], and so is a length
//! prefix that promises more than the message holds. Decoding never panics: it reads through
//! `split_first`, `get` and `split_at_checked`, never through an index.

use crate::room::{ConnId, Event};
use model::id::UserId;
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
                let Some(len_bytes) = rest.get(..4).and_then(|raw| <[u8; 4]>::try_from(raw).ok()) else {
                    return Err(WireError::Truncated);
                };
                let Some(want) = usize::try_from(u32::from_le_bytes(len_bytes)).ok() else {
                    return Err(WireError::Truncated);
                };
                let body = rest.get(4..);
                let Some((update, state)) = body.and_then(|body| body.split_at_checked(want)) else {
                    return Err(WireError::Truncated);
                };
                Ok(Self::Synced { update, state })
            }
            0x01 => Ok(Self::Edit(rest)),
            0x02 => {
                let Some((head, payload)) = rest.split_at_checked(24) else {
                    return Err(WireError::Truncated);
                };
                let Some(conn) = head.get(..8).and_then(|raw| <[u8; 8]>::try_from(raw).ok()) else {
                    return Err(WireError::Truncated);
                };
                let Some(user) = head.get(8..24).and_then(|raw| <[u8; 16]>::try_from(raw).ok()) else {
                    return Err(WireError::Truncated);
                };
                Ok(Self::Presence {
                    conn: ConnId(u64::from_le_bytes(conn)),
                    user: UserId(Uuid::from_bytes(user)),
                    payload,
                })
            }
            0x03 => {
                // A `Left` is exactly its conn id: fewer bytes are Truncated, and so are more.
                let Some((raw, extra)) = rest.split_at_checked(8) else {
                    return Err(WireError::Truncated);
                };
                let exact = extra.is_empty();
                if !exact {
                    return Err(WireError::Truncated);
                }
                let Some(conn) = raw.get(..8).and_then(|bytes| <[u8; 8]>::try_from(bytes).ok()) else {
                    return Err(WireError::Truncated);
                };
                Ok(Self::Left { conn: ConnId(u64::from_le_bytes(conn)) })
            }
            0x04 => {
                let exact = rest.is_empty();
                if !exact {
                    return Err(WireError::Truncated);
                }
                Ok(Self::Stored)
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
                // The prefix is a u32, and an update past 4 GiB cannot be framed: a room caps one at
                // `Limits::max_update_bytes`, far below that, and a frame that outran even the cap
                // answers `Truncated` at the client rather than a length that lies about its body.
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
        }
    }

    /// The frame that carries a room event; the driver encodes it and sends it as one message.
    #[must_use]
    pub fn of_event(event: &Event) -> ServerFrame<'_> {
        match event {
            Event::Edit(update) => ServerFrame::Edit(update),
            Event::Presence { conn, user, payload } => ServerFrame::Presence { conn: *conn, user: *user, payload },
            Event::Left { conn } => ServerFrame::Left { conn: *conn },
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
