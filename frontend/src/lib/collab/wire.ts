// The browser's half of the co-editing wire: the bytes `backend/crates/collab/src/wire.rs` describes.
// One binary WebSocket message is one frame — a tag byte, then the body. Integers are little endian;
// a user id is its UUID's 16 bytes in RFC 9562 order, the order of its text form. The Rust module is
// the contract; this file only speaks it, and `wire.test.ts` pins it to the Rust tests byte for byte.
//
// A frame is exact, as in Rust: what a frame does not name as taking "the rest" of the message must
// match its length byte for byte, so bytes after a `left`, a `stored`, a `comments` or an `inbox` are
// `'truncated'`, and so is a length prefix that promises more than the message holds, and a `rows` whose
// body is not whole ids. Decoding never
// throws on any input: every read checks its length first, and what it hands back are sub-arrays that
// may share the message's buffer — a caller that keeps a body past the message must copy it.
//
// The limits are the server's own, named there so a caller can check itself before it ever sends: an
// update (a `Sync` state vector or an `Edit` body) at most `MAX_UPDATE_BYTES`, a presence payload at
// most `MAX_PRESENCE_BYTES`. One message is at most one update plus its tag byte.

/** The largest update (a state vector or an edit body) the server takes. */
export const MAX_UPDATE_BYTES = 1_048_576;

/** The largest presence payload the server takes. */
export const MAX_PRESENCE_BYTES = 4_096;

/** One frame whose body is "the rest of the message": the tag, then the bytes as they stand. */
function framed(tag: number, body: Uint8Array): Uint8Array {
	const out = new Uint8Array(body.length + 1);
	out[0] = tag;
	out.set(body, 1);
	return out;
}

/** `0x00` — this client's Yjs state vector (v1); the server answers `Synced`. */
export function encodeSync(stateVector: Uint8Array): Uint8Array {
	return framed(0x00, stateVector);
}

/** `0x01` — a Yjs update (v1); the server stores it and answers `Stored`. */
export function encodeEdit(update: Uint8Array): Uint8Array {
	return framed(0x01, update);
}

/** `0x02` — this client's presence payload; the server reads none of it. */
export function encodePresence(payload: Uint8Array): Uint8Array {
	return framed(0x02, payload);
}

/** What the server sends. `edit`'s update and `presence`'s payload are the rest of the message;
 * everything else is exact. */
export type ServerFrame =
	| { kind: 'synced'; update: Uint8Array; state: Uint8Array }
	| { kind: 'edit'; update: Uint8Array }
	| { kind: 'presence'; conn: bigint; user: string; payload: Uint8Array }
	| { kind: 'left'; conn: bigint }
	| { kind: 'stored' }
	| { kind: 'comments' }
	| { kind: 'inbox' }
	/** Rows of the database this page is changed (D-052): these ids, or any when none is named. */
	| { kind: 'rows'; ids: string[] };

/** Why a message is not a frame: nothing it lacks is the decoder's guess to make. */
export type WireError = 'empty' | 'unknown-tag' | 'truncated';

/** The answer to one decode: the frame, or why the bytes are no frame. */
export type Decoded = { ok: true; frame: ServerFrame } | { ok: false; error: WireError };

const HEX = '0123456789abcdef';

/** The 16 bytes as the lowercase hyphenated UUID text form, bytes in order (RFC 9562). */
function uuidText(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < 16; i++) {
		const b = bytes[i];
		out += HEX[b >> 4] + HEX[b & 0x0f];
		if (i === 3 || i === 5 || i === 7 || i === 9) out += '-';
	}
	return out;
}

/** Reads one server frame out of a whole WebSocket message; never throws, on any input. */
export function decodeServer(bytes: Uint8Array): Decoded {
	if (bytes.length === 0) return { ok: false, error: 'empty' };
	// One view over the whole message; every read below has proved its bytes are there first.
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	switch (bytes[0]) {
		case 0x00: {
			// `Synced`: a u32 length, that many bytes of update, the room's state vector to the end.
			// A message too short for the length, or shorter than it promises, is `'truncated'`; a
			// state shorter than the sender's own is still a frame — the state takes the rest.
			if (bytes.length < 5) return { ok: false, error: 'truncated' };
			const want = view.getUint32(1, true);
			if (want > bytes.length - 5) return { ok: false, error: 'truncated' };
			return {
				ok: true,
				frame: { kind: 'synced', update: bytes.subarray(5, 5 + want), state: bytes.subarray(5 + want) }
			};
		}
		case 0x01:
			return { ok: true, frame: { kind: 'edit', update: bytes.subarray(1) } };
		case 0x02: {
			// `Presence`: a u64 conn id, the 16-byte user id, the payload to the end.
			if (bytes.length < 25) return { ok: false, error: 'truncated' };
			return {
				ok: true,
				frame: {
					kind: 'presence',
					conn: view.getBigUint64(1, true),
					user: uuidText(bytes.subarray(9, 25)),
					payload: bytes.subarray(25)
				}
			};
		}
		case 0x03: {
			// A `Left` is exactly its conn id: fewer bytes are `'truncated'`, and so are more.
			if (bytes.length !== 9) return { ok: false, error: 'truncated' };
			return { ok: true, frame: { kind: 'left', conn: view.getBigUint64(1, true) } };
		}
		case 0x04:
			if (bytes.length !== 1) return { ok: false, error: 'truncated' };
			return { ok: true, frame: { kind: 'stored' } };
		case 0x05:
			if (bytes.length !== 1) return { ok: false, error: 'truncated' };
			return { ok: true, frame: { kind: 'comments' } };
		case 0x06:
			// `Inbox`: this member's Inbox changed; exact, as `comments`.
			if (bytes.length !== 1) return { ok: false, error: 'truncated' };
			return { ok: true, frame: { kind: 'inbox' } };
		case 0x07: {
			// `Rows`: the ids of the rows that changed, 16 bytes each, to the end; part of one is `'truncated'`.
			const body = bytes.length - 1;
			if (body % 16 !== 0) return { ok: false, error: 'truncated' };
			const ids: string[] = [];
			for (let at = 1; at < bytes.length; at += 16) ids.push(uuidText(bytes.subarray(at, at + 16)));
			return { ok: true, frame: { kind: 'rows', ids } };
		}
		default:
			return { ok: false, error: 'unknown-tag' };
	}
}