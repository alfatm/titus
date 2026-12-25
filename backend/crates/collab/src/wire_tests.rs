//! Every frame of [`crate::wire`] round-trips; every [`WireError`] case is reached; and every prefix
//! of a valid frame of each kind decodes without panicking — a prefix shorter than the frame is an
//! error unless that kind takes "the rest" of the message.

use crate::wire::{ClientFrame, ServerFrame, WireError};
use crate::{ConnId, Event};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use std::borrow::Cow;
use std::sync::Arc;

/// Bytes that stand in for a Yjs update: the wire reads none of them.
fn body(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| seed.saturating_add(i as u8)).collect()
}

fn user() -> UserId {
    UserId::generate()
}

/// Every prefix of `bytes`, shortest first. `get` keeps this panic-free by construction.
fn prefixes(bytes: &[u8]) -> Vec<&[u8]> {
    (0..=bytes.len()).filter_map(|cut| bytes.get(..cut)).collect()
}

/// A client frame round-trips: encode, decode, and the decoded frame carries the same body.
#[test]
fn every_client_frame_round_trips() -> erris::Result<()> {
    let sync = body(1, 7);
    let edit = body(2, 40);
    let presence = body(3, 4);
    let cases = [
        (ClientFrame::Sync(&sync), "Sync", &sync),
        (ClientFrame::Edit(&edit), "Edit", &edit),
        (ClientFrame::Presence(&presence), "Presence", &presence),
    ];
    for (frame, name, want) in cases {
        let bytes = frame.encode();
        let decoded = be::ok!(ClientFrame::decode(&bytes), "{name} decodes what it encoded")?;
        let got = match decoded {
            ClientFrame::Sync(body) | ClientFrame::Edit(body) | ClientFrame::Presence(body) => body,
        };
        be::eq!(got, want.as_slice(), "{name} carries its body unchanged")?;
        be::eq!(&decoded.encode(), &bytes, "{name} re-encodes byte for byte")?;
    }
    Ok(())
}

/// A server frame round-trips, every field included.
#[test]
fn every_server_frame_round_trips() -> erris::Result<()> {
    let update = body(4, 11);
    let state = body(5, 6);
    let edit = body(7, 30);
    let payload = body(6, 9);
    let who = user();

    let synced = ServerFrame::Synced { update: &update, state: &state };
    let bytes = synced.encode();
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Synced decodes what it encoded")?;
    match decoded {
        ServerFrame::Synced { update: got_update, state: got_state } => {
            be::eq!(got_update, update.as_slice(), "Synced carries its update")?;
            be::eq!(got_state, state.as_slice(), "and its state vector")?;
        }
        other => return Err(erris::report!("a Synced decoded as {other:?}")),
    }
    be::eq!(&decoded.encode(), &bytes, "Synced re-encodes byte for byte")?;

    let edit_frame = ServerFrame::Edit(&edit);
    let bytes = edit_frame.encode();
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Edit decodes what it encoded")?;
    match decoded {
        ServerFrame::Edit(got) => be::eq!(got, edit.as_slice(), "Edit carries its body unchanged")?,
        other => return Err(erris::report!("an Edit decoded as {other:?}")),
    }
    be::eq!(&decoded.encode(), &bytes, "Edit re-encodes byte for byte")?;

    let presence = ServerFrame::Presence { conn: ConnId(4243), user: who, payload: &payload };
    let bytes = presence.encode();
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Presence decodes what it encoded")?;
    match decoded {
        ServerFrame::Presence { conn, user, payload: bytes } => {
            be::eq!(conn, ConnId(4243), "Presence carries the conn id")?;
            be::eq!(user, who, "and the user id")?;
            be::eq!(bytes, payload.as_slice(), "and the payload")?;
        }
        other => return Err(erris::report!("a Presence decoded as {other:?}")),
    }
    be::eq!(&decoded.encode(), &bytes, "Presence re-encodes byte for byte")?;

    // The whole u64 range rides: no byte of a conn id is lost.
    for number in [1u64, 256, u64::MAX] {
        let left = ServerFrame::Left { conn: ConnId(number) };
        let bytes = left.encode();
        let decoded = be::ok!(ServerFrame::decode(&bytes), "Left decodes what it encoded")?;
        match decoded {
            ServerFrame::Left { conn } => be::eq!(conn, ConnId(number), "Left carries its conn id")?,
            other => return Err(erris::report!("a Left decoded as {other:?}")),
        }
        be::eq!(&decoded.encode(), &bytes, "Left re-encodes byte for byte")?;
    }

    let stored = ServerFrame::Stored;
    let bytes = stored.encode();
    be::eq!(&bytes, &[0x04u8], "Stored is its tag alone")?;
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Stored decodes")?;
    be::sure!(matches!(decoded, ServerFrame::Stored), "and answers Stored")?;

    let comments = ServerFrame::Comments;
    let bytes = comments.encode();
    be::eq!(&bytes, &[0x05u8], "Comments is its tag alone")?;
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Comments decodes")?;
    be::sure!(matches!(decoded, ServerFrame::Comments), "and answers Comments")?;

    let inbox = ServerFrame::Inbox;
    let bytes = inbox.encode();
    be::eq!(&bytes, &[0x06u8], "Inbox is its tag alone")?;
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Inbox decodes")?;
    be::sure!(matches!(decoded, ServerFrame::Inbox), "and answers Inbox")?;
    Ok(())
}

/// Each frame is pinned to its exact bytes: the tag numbers, little-endian integers, and the user
/// id in RFC 9562 order (the order of its text form). The browser client implements these bytes.
/// Mutations: swapping two tags, `to_le_bytes` → `to_be_bytes` on either integer, or writing the
/// UUID in any other order — a round trip alone survives each, since encode and decode move together.
#[test]
fn every_frame_has_its_exact_bytes() -> erris::Result<()> {
    be::eq!(&ClientFrame::Sync(&[9]).encode(), &vec![0x00u8, 9], "client Sync is tag 0x00")?;
    be::eq!(&ClientFrame::Edit(&[9]).encode(), &vec![0x01u8, 9], "client Edit is tag 0x01")?;
    be::eq!(&ClientFrame::Presence(&[9]).encode(), &vec![0x02u8, 9], "client Presence is tag 0x02")?;

    let synced = ServerFrame::Synced { update: &[0xAA, 0xAB], state: &[0xBB] };
    be::eq!(
        &synced.encode(),
        &vec![0x00u8, 2, 0, 0, 0, 0xAA, 0xAB, 0xBB],
        "Synced: tag, u32 LE length, update, state"
    )?;
    be::eq!(&ServerFrame::Edit(&[9]).encode(), &vec![0x01u8, 9], "server Edit is tag 0x01")?;

    let who = UserId(uuid::Uuid::parse_str("00112233-4455-6677-8899-aabbccddeeff")?);
    let presence = ServerFrame::Presence { conn: ConnId(0x0102_0304_0506_0708), user: who, payload: &[0xEE] };
    let want: Vec<u8> = [
        vec![0x02u8],
        vec![8, 7, 6, 5, 4, 3, 2, 1],
        vec![0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF],
        vec![0xEE],
    ]
    .concat();
    be::eq!(&presence.encode(), &want, "Presence: tag, u64 LE conn, UUID in text order, payload")?;
    match be::ok!(ServerFrame::decode(&want), "the pinned Presence decodes")? {
        ServerFrame::Presence { conn, user, payload } => {
            be::eq!(conn, ConnId(0x0102_0304_0506_0708), "the conn id reads little endian")?;
            be::eq!(user, who, "the user id reads in text order")?;
            be::eq!(payload, [0xEEu8].as_slice(), "the payload is the rest")?;
        }
        other => return Err(erris::report!("the pinned Presence decoded as {other:?}")),
    }

    let left = ServerFrame::Left { conn: ConnId(0x0102_0304_0506_0708) };
    be::eq!(&left.encode(), &vec![0x03u8, 8, 7, 6, 5, 4, 3, 2, 1], "Left: tag, u64 LE conn")?;
    be::eq!(&ServerFrame::Stored.encode(), &vec![0x04u8], "Stored is tag 0x04")?;
    be::eq!(&ServerFrame::Comments.encode(), &vec![0x05u8], "Comments is tag 0x05")?;
    be::eq!(&ServerFrame::Inbox.encode(), &vec![0x06u8], "Inbox is tag 0x06")?;
    match be::ok!(ServerFrame::decode(&[0x00, 1, 0, 0, 0, 0xAA, 0xBB]), "a pinned Synced decodes")? {
        ServerFrame::Synced { update, state } => {
            be::eq!(update, [0xAAu8].as_slice(), "the length prefix reads little endian")?;
            be::eq!(state, [0xBBu8].as_slice(), "the state is the rest")?;
        }
        other => return Err(erris::report!("the pinned Synced decoded as {other:?}")),
    }
    Ok(())
}

/// An empty message is `Empty` in both directions; a tag no table names is `UnknownTag` naming it.
/// Mutation: answering `Empty` for an unknown tag — the client could not tell its bug from a stub.
#[test]
fn an_empty_message_is_empty_and_a_foreign_tag_is_named() -> erris::Result<()> {
    be::eq!(ClientFrame::decode(&[]).err(), Some(WireError::Empty))?;
    be::eq!(ServerFrame::decode(&[]).err(), Some(WireError::Empty))?;
    // 0x03 and 0x04 are the server's Left and Stored; a client sending one is a buggy client.
    be::eq!(ClientFrame::decode(&[0x03, 1, 2]).err(), Some(WireError::UnknownTag(0x03)))?;
    be::eq!(ClientFrame::decode(&[0xff]).err(), Some(WireError::UnknownTag(0xff)))?;
    be::eq!(ServerFrame::decode(&[0x7f, 9]).err(), Some(WireError::UnknownTag(0x7f)))?;
    Ok(())
}

/// A `Synced` goes wrong one way at a time: too few header bytes, a length past the body, an update
/// the message stops inside — each is `Truncated`; a prefix inside the state is fine, the state
/// takes the rest. Mutation: trusting the length prefix and slicing past the message.
#[test]
fn a_synced_frame_must_hold_exactly_its_length_prefix_promises() -> erris::Result<()> {
    let update = body(8, 5);
    let state = body(9, 4);
    let whole = ServerFrame::Synced { update: &update, state: &state }.encode();

    for prefix in prefixes(&whole) {
        let len = prefix.len();
        // Every cut before the 4-byte length ends, and every cut inside the update, is refused; a
        // cut inside the state is a smaller, valid Synced — the state takes the rest.
        let state_from = 5 + update.len();
        if len == 0 || len >= state_from {
            continue;
        }
        be::eq!(
            ServerFrame::decode(prefix).err(),
            Some(WireError::Truncated),
            "a {len}-byte Synced before its update ends is no frame"
        )?;
    }
    be::eq!(ServerFrame::decode(&[]).err(), Some(WireError::Empty), "no bytes is Empty")?;

    // A length prefix past the end of the message.
    let mut lying = Vec::new();
    lying.push(0x00u8);
    lying.extend_from_slice(&100u32.to_le_bytes());
    lying.extend_from_slice(&update);
    lying.extend_from_slice(&state);
    be::eq!(ServerFrame::decode(&lying).err(), Some(WireError::Truncated), "a length past the body is refused")?;

    // A prefix inside the state is a smaller, valid Synced.
    let Some(less_state) = whole.get(..whole.len().saturating_sub(2)) else {
        return Err(erris::report!("the state is longer than 2 bytes, so the frame is too"));
    };
    let decoded = be::ok!(ServerFrame::decode(less_state), "a state shorter than the sender's is still a frame")?;
    match decoded {
        ServerFrame::Synced { update: got, state: got_state } => {
            be::eq!(got, update.as_slice(), "the update stands")?;
            let Some(want_state) = state.get(..state.len().saturating_sub(2)) else {
                return Err(erris::report!("the state is longer than 2 bytes"));
            };
            be::eq!(got_state, want_state, "the state is what rode to the end")?;
        }
        other => return Err(erris::report!("a Synced prefix decoded as {other:?}")),
    }
    Ok(())
}

/// `Presence` needs its 24-byte head; `Left` is exactly 8 bytes, and a `Stored`, a `Comments` and an `Inbox`
/// exactly none — extra bytes after any of them are `Truncated`, because a frame is exact.
/// Mutation: reading the first 8 bytes of a `Left` and ignoring the tail; a byte after an `Inbox` accepted.
#[test]
fn the_exact_frames_are_exact_in_both_directions() -> erris::Result<()> {
    let left = ServerFrame::Left { conn: ConnId(7) }.encode();
    for prefix in prefixes(&left) {
        let len = prefix.len();
        if len == 0 || len >= left.len() {
            continue;
        }
        be::eq!(ServerFrame::decode(prefix).err(), Some(WireError::Truncated), "a {len}-byte Left is no frame")?;
    }
    be::eq!(ServerFrame::decode(&[]).err(), Some(WireError::Empty), "no bytes is Empty")?;
    let mut fat_left = left.clone();
    fat_left.push(0);
    be::eq!(ServerFrame::decode(&fat_left).err(), Some(WireError::Truncated), "a Left with a spare byte is refused")?;

    be::sure!(ServerFrame::decode(&[0x04]).is_ok(), "Stored is its tag alone")?;
    be::eq!(ServerFrame::decode(&[0x04, 0]).err(), Some(WireError::Truncated), "and nothing may follow it")?;
    be::sure!(ServerFrame::decode(&[0x05]).is_ok(), "Comments is its tag alone")?;
    be::eq!(ServerFrame::decode(&[0x05, 0]).err(), Some(WireError::Truncated), "and nothing may follow it either")?;
    be::sure!(ServerFrame::decode(&[0x06]).is_ok(), "Inbox is its tag alone")?;
    be::eq!(ServerFrame::decode(&[0x06, 0]).err(), Some(WireError::Truncated), "and nothing may follow it")?;

    let payload = body(10, 3);
    let presence = ServerFrame::Presence { conn: ConnId(11), user: user(), payload: &payload }.encode();
    // The head is 1 + 8 + 16 bytes: every cut inside it is refused.
    for prefix in prefixes(&presence) {
        let len = prefix.len();
        if len == 0 || len >= 25 {
            continue;
        }
        be::eq!(
            ServerFrame::decode(prefix).err(),
            Some(WireError::Truncated),
            "a {len}-byte Presence head is no frame"
        )?;
    }
    Ok(())
}

/// One fuzz round's decoder: reads a frame, keeps nothing of it.
type Decoder = fn(&[u8]) -> Result<(), WireError>;

/// Every prefix of a valid frame of each kind reaches `decode`: no panic, ever. A prefix shorter
/// than the frame is an error unless the kind takes "the rest" — the client frames and the server's
/// `Edit` do, and every one of their non-empty prefixes decodes as a frame.
#[test]
fn no_prefix_of_any_frame_panics() -> erris::Result<()> {
    // Kinds taking "the rest": from the tag up, every prefix is a valid (smaller) frame.
    let rest_frames: [(&str, Vec<u8>, Decoder); 4] = [
        ("client Sync", ClientFrame::Sync(&body(1, 12)).encode(), decode_client),
        ("client Edit", ClientFrame::Edit(&body(2, 12)).encode(), decode_client),
        ("client Presence", ClientFrame::Presence(&body(3, 12)).encode(), decode_client),
        ("server Edit", ServerFrame::Edit(&body(4, 12)).encode(), decode_server),
    ];
    for (name, frame, decode) in rest_frames {
        for prefix in prefixes(&frame) {
            let answer = decode(prefix);
            if prefix.is_empty() {
                be::eq!(answer.err(), Some(WireError::Empty), "{name}: no bytes is Empty")?;
            } else {
                be::sure!(answer.is_ok(), "{name}: a {}-byte prefix takes the rest, got {answer:?}", prefix.len())?;
            }
        }
    }

    // Exact kinds: every strict prefix is an error, the whole frame is not.
    let empty: &[u8] = &[];
    let exact_frames: [(&str, Vec<u8>); 6] = [
        ("server Stored", ServerFrame::Stored.encode()),
        ("server Comments", ServerFrame::Comments.encode()),
        ("server Inbox", ServerFrame::Inbox.encode()),
        ("server Left", ServerFrame::Left { conn: ConnId(5) }.encode()),
        ("server Presence", ServerFrame::Presence { conn: ConnId(6), user: user(), payload: empty }.encode()),
        ("server Synced", ServerFrame::Synced { update: &body(7, 6), state: empty }.encode()),
    ];
    for (name, frame) in exact_frames {
        for prefix in prefixes(&frame) {
            if prefix.len() == frame.len() {
                continue; // the whole frame is checked to decode below
            }
            let answer = decode_server(prefix).err();
            let wanted = if prefix.is_empty() { Some(WireError::Empty) } else { Some(WireError::Truncated) };
            be::eq!(answer, wanted, "{name}: a {}-byte prefix is refused", prefix.len())?;
        }
        be::sure!(decode_server(&frame).is_ok(), "{name}: the whole frame decodes")?;
    }
    Ok(())
}

fn decode_client(bytes: &[u8]) -> Result<(), WireError> {
    ClientFrame::decode(bytes).map(drop)
}

fn decode_server(bytes: &[u8]) -> Result<(), WireError> {
    ServerFrame::decode(bytes).map(drop)
}

/// [`ServerFrame::of_event`] carries each room event whole: bytes and identity intact.
#[test]
fn a_room_event_becomes_its_frame_whole() -> erris::Result<()> {
    let update: Arc<[u8]> = Arc::from(body(11, 8).as_slice());
    let edit = Event::Edit(Arc::clone(&update));
    let frame = ServerFrame::of_event(&edit);
    be::sure!(matches!(frame, ServerFrame::Edit(bytes) if bytes == update.as_ref()), "an Edit rides as an Edit")?;

    let who = user();
    let payload: Arc<[u8]> = Arc::from(body(12, 5).as_slice());
    let presence = Event::Presence { conn: ConnId(99), user: who, payload: Arc::clone(&payload) };
    let frame = ServerFrame::of_event(&presence);
    match frame {
        ServerFrame::Presence { conn, user, payload: bytes } => {
            be::eq!(conn, ConnId(99), "the conn rides")?;
            be::eq!(user, who, "and the user")?;
            be::eq!(bytes, payload.as_ref(), "and the payload byte for byte")?;
        }
        other => return Err(erris::report!("a Presence event became {other:?}")),
    }

    let left = Event::Left { conn: ConnId(3) };
    let frame = ServerFrame::of_event(&left);
    be::sure!(matches!(frame, ServerFrame::Left { conn: ConnId(3) }), "a Left rides as a Left with its conn")?;

    let frame = ServerFrame::of_event(&Event::Comments);
    be::sure!(matches!(frame, ServerFrame::Comments), "a change of comments rides as Comments")?;

    let frame = ServerFrame::of_event(&Event::Inbox);
    be::sure!(matches!(frame, ServerFrame::Inbox), "a change of the Inbox rides as Inbox")?;
    Ok(())
}

/// A `Rows` carries whole ids, 16 bytes each in RFC 9562 order, to the end: it round-trips, a body that leaves part of
/// an id is `Truncated`, an empty one names no row, and the room's event rides as it. The bytes are the ones the
/// browser's `wire.test.ts` pins. Mutation: the ids written in another byte order, the second one dropped, a part of an
/// id accepted or cut away, an empty body refused, the event carried as another frame.
#[test]
fn a_rows_frame_carries_whole_ids() -> erris::Result<()> {
    let first = PageId(uuid::Uuid::from_bytes(std::array::from_fn(|at| u8::try_from(at).unwrap_or(0))));
    let second = PageId::generate();
    let rows = [first, second];
    let bytes = ServerFrame::Rows(Cow::Borrowed(&rows)).encode();
    let mut want = vec![0x07u8];
    want.extend(0u8..16);
    want.extend_from_slice(second.0.as_bytes());
    be::eq!(&bytes, &want, "Rows is its tag, then each id's 16 bytes")?;
    let decoded = be::ok!(ServerFrame::decode(&bytes), "Rows decodes")?;
    be::sure!(matches!(&decoded, ServerFrame::Rows(ids) if ids.as_ref() == rows), "and answers the same ids")?;

    for prefix in prefixes(&bytes) {
        let len = prefix.len();
        if len <= 1 {
            continue;
        }
        let whole = len.saturating_sub(1) % 16 == 0;
        let answer = ServerFrame::decode(prefix);
        be::eq!(answer.is_ok(), whole, "a {len}-byte Rows decodes only with whole ids")?;
    }
    let none = be::ok!(ServerFrame::decode(&[0x07]), "a Rows naming no row decodes")?;
    be::sure!(matches!(&none, ServerFrame::Rows(ids) if ids.is_empty()), "and names none")?;

    let event = Event::Rows(Arc::from(rows.as_slice()));
    let frame = ServerFrame::of_event(&event);
    be::sure!(matches!(&frame, ServerFrame::Rows(ids) if ids.as_ref() == rows), "the room's word rides as Rows")?;
    Ok(())
}
