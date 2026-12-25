/**
 * The codec pinned to the Rust tests byte for byte: `every_frame_has_its_exact_bytes` and the exactness
 * tests of `backend/crates/collab/src/wire_tests.rs`, in both directions (what this side encodes goes to
 * the tags and order Rust decodes; what Rust encodes is what this side decodes). Every server frame here
 * is hand-built bytes — the codec has no server-side writer, so nothing is asserted against a test-side
 * helper; the pinned literals are what Rust writes. The mutations these catch: swapping two tag numbers,
 * writing either integer big endian, writing the UUID in any other order, trusting a `Synced` length
 * prefix that lies, ignoring a spare byte after `Left`, `Stored`, `Comments` or `Inbox`, letting a `Presence`
 * head shorter than 25 bytes through, and letting a short read throw instead of answering `truncated` —
 * the last one by hand.
 */

import { describe, expect, it } from 'vitest';

import { decodeServer, encodeEdit, encodePresence, encodeSync } from './wire';
import type { Decoded } from './wire';

/** Bytes that stand in for a Yjs update: the wire reads none of them. */
function body(seed: number, len: number): Uint8Array {
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) out[i] = (seed + i) % 256;
	return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** The server's `Synced` as hand-built bytes: tag, u32 LE length, update, state to the end. A builder of
 * test input only — no test asserts what it writes; the pinned literals state the Rust bytes. */
function synced(update: Uint8Array, state: Uint8Array): Uint8Array {
	const out = new Uint8Array(5 + update.length + state.length);
	out[0] = 0x00;
	new DataView(out.buffer).setUint32(1, update.length, true);
	out.set(update, 5);
	out.set(state, 5 + update.length);
	return out;
}

/** The server's `Presence` as hand-built bytes: tag, u64 LE conn, the 16 user bytes, the payload to the
 * end. A builder of test input only. */
function presence(conn: bigint, user: Uint8Array, payload: Uint8Array): Uint8Array {
	const head = new Uint8Array(9);
	head[0] = 0x02;
	new DataView(head.buffer).setBigUint64(1, conn, true);
	return concat(head, user, payload);
}

/** The server's `Left` as hand-built bytes: tag, u64 LE conn. A builder of test input only. */
function left(conn: bigint): Uint8Array {
	const out = new Uint8Array(9);
	out[0] = 0x03;
	new DataView(out.buffer).setBigUint64(1, conn, true);
	return out;
}

/** Every prefix of `bytes`, shortest first — slicing cannot throw, whatever the input. */
function prefixes(bytes: Uint8Array): Uint8Array[] {
	const out: Uint8Array[] = [];
	for (let cut = 0; cut <= bytes.length; cut++) out.push(bytes.subarray(0, cut));
	return out;
}

/** The verdict as one word a test can compare: the error, or `'ok'`. */
function verdict(d: Decoded): string {
	return d.ok ? 'ok' : d.error;
}

const USER = new Uint8Array([
	0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff
]);
const USER_TEXT = '00112233-4455-6677-8899-aabbccddeeff';
const BIG_CONN = 0x0102030405060708n; // past 2^53: only a bigint reads it exactly

describe('the wire codec', () => {
	it('sends each client frame under its pinned tag', () => {
		// Mutation: swapping two tags — a round trip alone survives that, encode and decode moving together.
		expect(Array.from(encodeSync(new Uint8Array([9])))).toEqual([0x00, 9]);
		expect(Array.from(encodeEdit(new Uint8Array([9])))).toEqual([0x01, 9]);
		expect(Array.from(encodePresence(new Uint8Array([9])))).toEqual([0x02, 9]);
	});

	it('takes Synced as tag, u32 LE length, update, state — the exact bytes Rust pins', () => {
		// Mutations: `to_le_bytes` → `to_be_bytes` on the length (a big endian 2 would read 33 554 432 and
		// refuse the message as truncated) and reading the update past its own length.
		const answer = decodeServer(new Uint8Array([0x00, 2, 0, 0, 0, 0xaa, 0xab, 0xbb]));
		expect(answer.ok && answer.frame.kind).toBe('synced');
		if (!answer.ok || answer.frame.kind !== 'synced') return;
		expect(Array.from(answer.frame.update)).toEqual([0xaa, 0xab]);
		expect(Array.from(answer.frame.state)).toEqual([0xbb]);

		const one = decodeServer(new Uint8Array([0x00, 1, 0, 0, 0, 0xaa, 0xbb]));
		expect(one.ok && one.frame.kind).toBe('synced');
		if (!one.ok || one.frame.kind !== 'synced') return;
		expect(Array.from(one.frame.update)).toEqual([0xaa]);
		expect(Array.from(one.frame.state)).toEqual([0xbb]); // the state takes the rest
	});

	it('takes an Edit as its tag and the update to the end of the message', () => {
		// Mutations: reading the `Edit` body as something other than the rest, or reading it at another
		// offset: the exact bytes Rust writes for a three-byte update must read back whole.
		const answer = decodeServer(new Uint8Array([0x01, 0xaa, 0x0b, 0x1c]));
		expect(answer.ok && answer.frame.kind).toBe('edit');
		if (!answer.ok || answer.frame.kind !== 'edit') return;
		expect(Array.from(answer.frame.update)).toEqual([0xaa, 0x0b, 0x1c]);
	});

	it('reads Presence as tag, u64 LE conn, the UUID in text order, payload', () => {
		// Mutations: big endian on the conn (the pinned id would read 578 492 370 762 351 616), or the
		// 16 user bytes rendered in any other order than the text form's.
		const want = new Uint8Array([
			0x02, 8, 7, 6, 5, 4, 3, 2, 1, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa,
			0xbb, 0xcc, 0xdd, 0xee, 0xff, 0xee
		]); // exactly the bytes Rust pins: tag, conn 0x0102030405060708 LE, the UUID in order, the payload
		const answer = decodeServer(want);
		expect(answer.ok).toBe(true);
		if (!answer.ok) return;
		expect(answer.frame.kind).toBe('presence');
		if (answer.frame.kind !== 'presence') return;
		expect(answer.frame.conn).toBe(BIG_CONN);
		expect(answer.frame.user).toBe(USER_TEXT);
		expect(Array.from(answer.frame.payload)).toEqual([0xee]);
	});

	it('reads a conn id past 2^53 exactly, on Left as on Presence', () => {
		// Mutation: a Number where the conn is read — the pinned id lands on 73624387648258840± rounding.
		const answer = decodeServer(left(BIG_CONN));
		expect(answer.ok && answer.frame.kind).toBe('left');
		if (!answer.ok || answer.frame.kind !== 'left') return;
		expect(answer.frame.conn).toBe(BIG_CONN);
	});

	it('takes a Left as exactly 9 bytes and a Stored as exactly 1, in both directions', () => {
		// Mutations: reading a Left's first 8 bytes and ignoring the tail; letting bytes follow a Stored.
		const exact = decodeServer(new Uint8Array([0x03, 7, 0, 0, 0, 0, 0, 0, 0])); // the exact bytes Rust pins
		expect(exact.ok && exact.frame.kind).toBe('left');
		if (exact.ok && exact.frame.kind === 'left') expect(exact.frame.conn).toBe(7n);
		for (const cut of prefixes(left(7n))) {
			const answer = decodeServer(cut);
			if (cut.length === 0) expect(answer).toEqual({ ok: false, error: 'empty' });
			else if (cut.length === 9) expect(answer.ok).toBe(true);
			else expect(answer, `${cut.length}-byte Left`).toEqual({ ok: false, error: 'truncated' });
		}
		const fat = new Uint8Array([...left(7n), 0]);
		expect(decodeServer(fat)).toEqual({ ok: false, error: 'truncated' });

		expect(decodeServer(new Uint8Array([0x04]))).toEqual({ ok: true, frame: { kind: 'stored' } });
		expect(decodeServer(new Uint8Array([0x04, 0]))).toEqual({ ok: false, error: 'truncated' });

		// Mutation: the tags of `stored` and `comments` swapped.
		expect(decodeServer(new Uint8Array([0x05]))).toEqual({ ok: true, frame: { kind: 'comments' } });
		expect(decodeServer(new Uint8Array([0x05, 0]))).toEqual({ ok: false, error: 'truncated' });

		// Mutation: a byte after an `inbox` accepted, or its tag read as `comments`.
		expect(decodeServer(new Uint8Array([0x06]))).toEqual({ ok: true, frame: { kind: 'inbox' } });
		expect(decodeServer(new Uint8Array([0x06, 0]))).toEqual({ ok: false, error: 'truncated' });
	});

	it('reads a Rows frame as whole ids, none naming all of them, the bytes Rust pins', () => {
		// Mutations: the ids read in another byte order, the second id dropped, a body that leaves part of an id
		// accepted (or cut to the whole ids it holds), an empty body refused.
		expect(decodeServer(new Uint8Array([0x07]))).toEqual({ ok: true, frame: { kind: 'rows', ids: [] } });
		const two = concat(new Uint8Array([0x07]), concat(USER, Uint8Array.from({ length: 16 }, (_, i) => i)));
		expect(decodeServer(two)).toEqual({
			ok: true,
			frame: { kind: 'rows', ids: [USER_TEXT, '00010203-0405-0607-0809-0a0b0c0d0e0f'] }
		});
		for (const cut of prefixes(two)) {
			if (cut.length <= 1) continue;
			const whole = (cut.length - 1) % 16 === 0;
			expect(decodeServer(cut).ok, `a ${cut.length}-byte Rows`).toBe(whole);
		}
	});

	it('refuses a Synced whose length prefix promises more than the message holds', () => {
		// Mutation: trusting the prefix and slicing past the message — here every cut inside the update is a
		// refusal, while a cut inside the state stays a frame (the state takes the rest).
		const update = body(8, 5);
		const state = body(9, 4);
		const whole = synced(update, state);
		const stateFrom = 5 + update.length;
		for (const cut of prefixes(whole)) {
			if (cut.length === 0 || cut.length >= stateFrom) continue;
			expect(decodeServer(cut), `${cut.length}-byte Synced`).toEqual({ ok: false, error: 'truncated' });
		}

		const lying = concat(new Uint8Array([0x00]), new Uint8Array([100, 0, 0, 0]), update, state);
		expect(decodeServer(lying)).toEqual({ ok: false, error: 'truncated' });

		const less = whole.subarray(0, whole.length - 2);
		const answer = decodeServer(less);
		expect(answer.ok).toBe(true);
		if (!answer.ok || answer.frame.kind !== 'synced') return;
		expect(Array.from(answer.frame.update)).toEqual(Array.from(update));
		expect(Array.from(answer.frame.state)).toEqual(Array.from(state.subarray(0, state.length - 2)));
	});

	it('refuses a Presence with less than its 25-byte head and takes its payload as the rest', () => {
		// Mutation: letting a short head through, or demanding the payload be exactly some fixed length.
		const frame = presence(11n, USER, body(10, 3));
		for (const cut of prefixes(frame)) {
			const answer = decodeServer(cut);
			if (cut.length === 0) expect(answer).toEqual({ ok: false, error: 'empty' });
			else if (cut.length < 25) expect(answer, `${cut.length}-byte head`).toEqual({ ok: false, error: 'truncated' });
			else expect(answer.ok).toBe(true);
		}
		const headless = decodeServer(frame.subarray(0, 25));
		expect(headless.ok).toBe(true);
		if (headless.ok && headless.frame.kind === 'presence') expect(headless.frame.payload.length).toBe(0);
	});

	it('names an empty message and a tag no frame of this direction has', () => {
		// Mutation: answering truncated for an unknown tag — the client could not tell a stub server from a
		// short message.
		expect(decodeServer(new Uint8Array([]))).toEqual({ ok: false, error: 'empty' });
		expect(decodeServer(new Uint8Array([0x7f, 9]))).toEqual({ ok: false, error: 'unknown-tag' });
		expect(decodeServer(new Uint8Array([0x08]))).toEqual({ ok: false, error: 'unknown-tag' });
		expect(decodeServer(new Uint8Array([0xff]))).toEqual({ ok: false, error: 'unknown-tag' });
	});

	it('never throws: every prefix of every frame, and a sweep of junk, answer ok or an error', () => {
		// The Rust `no_prefix_of_any_frame_panics`, as a throw-check plus its expected answers: an `edit`
		// takes the rest, so every non-empty prefix is a frame; the exact kinds refuse every strict prefix.
		const edit = concat(new Uint8Array([0x01]), body(4, 12));
		for (const cut of prefixes(edit)) {
			if (cut.length === 0) expect(verdict(decodeServer(cut))).toBe('empty');
			else expect(decodeServer(cut).ok).toBe(true);
		}
		const exact: Array<[string, Uint8Array]> = [
			['stored', new Uint8Array([0x04])],
			['comments', new Uint8Array([0x05])],
			['inbox', new Uint8Array([0x06])],
			['left', left(5n)],
			['presence', presence(6n, USER, new Uint8Array([]))],
			['synced', synced(body(7, 6), new Uint8Array([]))]
		];
		for (const [name, frame] of exact) {
			for (const cut of prefixes(frame)) {
				const answer = decodeServer(cut);
				if (cut.length === frame.length) {
					expect(answer.ok, `${name}: the whole frame decodes`).toBe(true);
					continue;
				}
				const wanted = cut.length === 0 ? 'empty' : 'truncated';
				expect(answer.ok ? 'ok' : answer.error, `${name}: a ${cut.length}-byte prefix`).toBe(wanted);
			}
		}
		// Junk of every single tag, and a deterministic pseudo-random sweep: nothing throws.
		for (let tag = 0; tag < 256; tag++) expect(() => decodeServer(new Uint8Array([tag]))).not.toThrow();
		let seed = 12345;
		const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
		for (let round = 0; round < 200; round++) {
			const junk = new Uint8Array(1 + (round % 30));
			for (let i = 0; i < junk.length; i++) junk[i] = next();
			expect(() => decodeServer(junk)).not.toThrow();
		}
	});
});
