/**
 * The provider against a fake socket and a real `Y.Doc` as the room: the room answers `Sync` with a real
 * `Synced` and stores each `Edit` before answering `Stored`. The waits run on fake timers. Each test names
 * the mutation it catches, at its `it`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { CollabProvider } from './provider';
import type { CollabStatus, SocketLike } from './provider';
import { MAX_PRESENCE_BYTES, MAX_UPDATE_BYTES } from './wire';

/** The origin a local edit carries here, as the model's `LOCAL` does in the app; only this origin is
 * tracked by the test's `UndoManager`. */
const LOCAL: unique symbol = Symbol('titus.test.local');

class FakeSocket implements SocketLike {
	binaryType = 'blob';
	readonly readyState = 1;
	onopen: ((ev: unknown) => void) | null = null;
	onmessage: ((ev: { data: unknown }) => void) | null = null;
	onclose: ((ev: { code: number }) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	/** Everything the provider sent, as messages arrived. */
	readonly sent: Uint8Array[] = [];
	closeCode: number | null = null;

	send(data: Uint8Array): void {
		this.sent.push(data);
	}

	close(code?: number): void {
		this.closeCode = code ?? 1005;
		this.onclose?.({ code: this.closeCode });
	}

	// The room's side, called by the tests:
	serverOpen(): void {
		this.onopen?.({});
	}
	serverSend(frame: Uint8Array): void {
		// A fresh buffer, as a received message is one: the provider reads `data` as an `ArrayBuffer`.
		const copy = new Uint8Array(frame.length);
		copy.set(frame);
		this.onmessage?.({ data: copy.buffer });
	}
	serverClose(code: number): void {
		this.onclose?.({ code });
	}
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

/** The room's `Synced` to the client's state vector: what it lacks, then the room's own vector. */
function syncedFrame(room: Y.Doc, clientStateVector: Uint8Array): Uint8Array {
	const update = Y.encodeStateAsUpdate(room, clientStateVector);
	const state = Y.encodeStateVector(room);
	const out = new Uint8Array(5 + update.length + state.length);
	out[0] = 0x00;
	new DataView(out.buffer).setUint32(1, update.length, true);
	out.set(update, 5);
	out.set(state, 5 + update.length);
	return out;
}

function editFrame(update: Uint8Array): Uint8Array {
	return new Uint8Array([0x01, ...update]);
}

function presenceFrame(conn: bigint, user: Uint8Array, payload: Uint8Array): Uint8Array {
	const head = new Uint8Array(9);
	head[0] = 0x02;
	new DataView(head.buffer).setBigUint64(1, conn, true);
	return concat(head, user, payload);
}

function leftFrame(conn: bigint): Uint8Array {
	const out = new Uint8Array(9);
	out[0] = 0x03;
	new DataView(out.buffer).setBigUint64(1, conn, true);
	return out;
}

const STORED = new Uint8Array([0x04]);

/** A client message as the room reads it: the tag and the body. */
function clientFrame(message: Uint8Array): { tag: number; body: Uint8Array } {
	return { tag: message[0], body: message.subarray(1) };
}

interface Harness {
	room: Y.Doc;
	doc: Y.Doc;
	provider: CollabProvider;
	sockets: FakeSocket[];
	statuses: CollabStatus[];
	checkCalls: { n: number };
	last: () => FakeSocket;
	/** Answer the socket's `Sync` with the room's own state. */
	handshake: (socket: FakeSocket) => void;
	/** Store every `Edit` the provider sent since `from` and answer each with `Stored`. */
	storeAll: (socket: FakeSocket, from?: number) => number;
}

function harness(
	options: {
		roomText?: string;
		check?: () => Promise<'retry' | 'signed-out' | 'gone'>;
		onPresence?: (conn: bigint, user: string, payload: Uint8Array) => void;
		onLeft?: (conn: bigint) => void;
	} = {}
): Harness {
	const room = new Y.Doc();
	const roomText = options.roomText;
	if (roomText !== undefined) room.transact(() => room.getText('t').insert(0, roomText));
	const doc = new Y.Doc();
	const sockets: FakeSocket[] = [];
	const statuses: CollabStatus[] = [];
	const checkCalls = { n: 0 };
	const provider = new CollabProvider({
		doc,
		url: 'wss://test.example/v1/collab/page',
		open: () => {
			const socket = new FakeSocket();
			sockets.push(socket);
			return socket;
		},
		check: () => {
			checkCalls.n += 1;
			return (options.check ?? (async () => 'retry' as const))();
		},
		onStatus: (s) => statuses.push(s),
		onPresence: options.onPresence,
		onLeft: options.onLeft
	});
	const h: Harness = {
		room,
		doc,
		provider,
		sockets,
		statuses,
		checkCalls,
		last: () => sockets[sockets.length - 1],
		handshake: (socket) => {
			const sync = clientFrame(socket.sent[0]);
			expect(sync.tag).toBe(0);
			socket.serverSend(syncedFrame(room, sync.body));
		},
		storeAll: (socket, from = 1) => {
			let stored = 0;
			for (const message of socket.sent.slice(from)) {
				const frame = clientFrame(message);
				if (frame.tag !== 1) continue;
				Y.applyUpdate(room, frame.body, 'room');
				socket.serverSend(STORED);
				stored += 1;
			}
			return stored;
		}
	};
	return h;
}

/** Open the first socket, complete the handshake and store whatever catch-up went. */
function live(h: Harness): FakeSocket {
	h.provider.start();
	const socket = h.last();
	socket.serverOpen();
	h.handshake(socket);
	return socket;
}

function type(h: Harness, text: string): void {
	h.doc.transact(() => h.doc.getText('t').insert(h.doc.getText('t').length, text), LOCAL);
}

/** Room and doc hold the same page: same text, same state vector (nothing on either side is lacking). */
function sameState(h: Harness): void {
	expect(h.room.getText('t').toString()).toBe(h.doc.getText('t').toString());
	expect(Array.from(Y.encodeStateVector(h.room))).toEqual(Array.from(Y.encodeStateVector(h.doc)));
}

/** Wait past every wait and every microtask: any retry the provider meant to make has opened its socket. */
async function pastWaits(): Promise<void> {
	await vi.advanceTimersByTimeAsync(120_000);
}

const USER = new Uint8Array([
	0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff
]);

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('the provider', () => {
	it('knows the empty update as Yjs writes it: exactly [0, 0]', () => {
		// Mutation: loosening `isEmptyUpdate` — every catch-up would send an empty `Edit` and report
		// `saving` for a page with nothing to store.
		expect(Array.from(Y.encodeStateAsUpdate(new Y.Doc()))).toEqual([0, 0]);
	});

	it('opens with the state vector, sends nothing before Synced, and keeps the room beyond undo', async () => {
		// Mutations: applying the room's update with the `LOCAL` origin (an undo manager tracking `LOCAL`
		// would take another person's text back), or sending an edit before the handshake.
		const h = harness({ roomText: 'kept by the room' });
		const um = new Y.UndoManager([h.doc.getText('t')], { trackedOrigins: new Set<unknown>([LOCAL]) });
		h.provider.start();
		const socket = h.last();
		expect(h.statuses.at(-1)).toEqual({ kind: 'connecting' });
		expect(socket.sent.length).toBe(0);

		socket.serverOpen();
		expect(socket.sent.length).toBe(1);
		const sync = clientFrame(socket.sent[0]);
		expect(sync.tag).toBe(0);
		expect(Array.from(sync.body)).toEqual(Array.from(Y.encodeStateVector(h.doc)));

		type(h, ' typed while connecting');
		expect(socket.sent.length).toBe(1); // nothing but `Sync` before `Synced`

		socket.serverSend(syncedFrame(h.room, sync.body));
		await h.provider.synced();
		// Both pieces are in the doc; their relative order is Yjs's conflict choice, not this code's.
		expect(h.doc.getText('t').toString()).toContain('kept by the room');
		expect(h.doc.getText('t').toString()).toContain('typed while connecting');

		expect(socket.sent.length).toBe(2); // the typing went as the one catch-up diff
		expect(h.statuses.at(-1)).toEqual({ kind: 'saving' });
		h.storeAll(socket, 1);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });

		// Undo takes back this person's typing and never the room's text: the room's update carried an
		// origin outside the tracked set.
		um.undo();
		expect(h.doc.getText('t').toString()).toBe('kept by the room');
	});

	it('sends edits made before Synced as one Edit, and the room ends equal to the doc', () => {
		// Mutation: sending each queued update as its own `Edit` — more than one message arrives here.
		const h = harness();
		h.provider.start();
		const socket = h.last();
		socket.serverOpen();
		type(h, 'one');
		type(h, ' two');
		h.handshake(socket);
		expect(socket.sent.length).toBe(2); // `Sync`, then one merged `Edit`
		const edit = clientFrame(socket.sent[1]);
		expect(edit.tag).toBe(1);
		Y.applyUpdate(h.room, edit.body, 'room');
		socket.serverSend(STORED);
		sameState(h);
	});

	it('keeps one edit in flight: the second goes only after Stored', () => {
		// Mutations: sending the second edit while the first is unacknowledged (two `Edit`s on the wire
		// before `Stored`), or forgetting to send it when `Stored` finally arrives (then none goes).
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });

		type(h, 'A');
		expect(socket.sent.length).toBe(2);
		expect(h.statuses.at(-1)).toEqual({ kind: 'saving' });
		type(h, 'B');
		expect(socket.sent.length).toBe(2); // in flight — B waits
		h.storeAll(socket, 1); // the room stores A and answers `Stored`…
		expect(socket.sent.length).toBe(3); // …and only now does B go
		h.storeAll(socket, 2); // the room stores B and answers
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
	});

	it('resends an unacknowledged edit after the reconnect’s Synced — the room never loses it', async () => {
		// Mutation: on close, dropping the queue and in-flight edit without the `Synced` diff resend —
		// the room stays behind the doc forever.
		const h = harness({ roomText: 'stored' });
		const first = live(h);
		type(h, ' in flight when the line died');
		expect(first.sent.length).toBe(2);
		// The server died before storing: no `Stored`, and the room never saw the bytes.
		first.serverClose(1001);
		expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 });
		await vi.advanceTimersByTimeAsync(500);

		expect(h.sockets.length).toBe(2);
		const second = h.last();
		second.serverOpen();
		const sync = clientFrame(second.sent[0]);
		second.serverSend(syncedFrame(h.room, sync.body)); // the room still holds only 'stored'
		expect(second.sent.length).toBe(2); // the diff, sent at once
		h.storeAll(second, 1);
		sameState(h);
	});

	it('applies a remote edit and never sends it back', () => {
		// Mutation: not skipping the `REMOTE` origin in the doc listener — the byte goes back out and the
		// room stores it a second time.
		const h = harness({ roomText: 'a' });
		const socket = live(h);
		const other = new Y.Doc();
		other.transact(() => other.getText('tail').insert(0, 'from the room'));
		socket.serverSend(editFrame(Y.encodeStateAsUpdate(other)));
		expect(h.doc.getText('tail').toString()).toBe('from the room');
		expect(socket.sent.length).toBe(1); // only the `Sync` — nothing went back
	});

	it('stops at the closes that name a reason, and rejoins after the others', async () => {
		// Mutation: retrying after 4401/4404 (signing in again and again against a page that is gone), or
		// stopping at 1001/4000/1006 (the tab could never save again after a server restart).
		const stops: Array<[number, CollabStatus]> = [
			[4401, { kind: 'signed-out' }],
			[4404, { kind: 'gone' }],
			[1007, { kind: 'refused', code: 1007 }]
		];
		for (const [code, status] of stops) {
			const h = harness({ roomText: 'x' });
			const socket = live(h);
			socket.serverClose(code);
			expect(h.statuses.at(-1)).toEqual(status);
			expect(h.checkCalls.n).toBe(0); // an opened socket's close never asks `check`
			await pastWaits();
			expect(h.sockets.length).toBe(1);
		}
		for (const code of [1001, 4000, 1006]) {
			const h = harness({ roomText: 'x' });
			const socket = live(h);
			socket.serverClose(code);
			expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 });
			await vi.advanceTimersByTimeAsync(499);
			expect(h.sockets.length).toBe(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.sockets.length).toBe(2);
			expect(h.statuses.at(-1)).toEqual({ kind: 'connecting' });
		}
	});

	it('asks check() after a socket that never opened: gone stops, retry retries', async () => {
		// Mutation: retrying blindly against a refused handshake — the tab hammers a server that answered
		// 401/403/404 forever.
		const gone = harness({ check: async () => 'gone' as const });
		gone.provider.start();
		gone.last().serverClose(1006); // a refused upgrade shows only as a close, never opened
		await pastWaits();
		expect(gone.checkCalls.n).toBe(1);
		expect(gone.statuses.at(-1)).toEqual({ kind: 'gone' });
		expect(gone.sockets.length).toBe(1);

		const retry = harness({ check: async () => 'retry' as const });
		retry.provider.start();
		retry.last().serverClose(1006);
		await vi.advanceTimersByTimeAsync(0); // the answer arrives as a microtask
		expect(retry.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 });
		await vi.advanceTimersByTimeAsync(500);
		expect(retry.sockets.length).toBe(2);

		const signedOut = harness({ check: async () => 'signed-out' as const });
		signedOut.provider.start();
		signedOut.last().serverClose(1006);
		await pastWaits();
		expect(signedOut.statuses.at(-1)).toEqual({ kind: 'signed-out' });
		expect(signedOut.sockets.length).toBe(1);
	});

	it('refuses a single update over 1 MiB, sends nothing, and keeps it in the doc', async () => {
		// Mutations: sending the over-limit update anyway (the server answers 1009 and the tab loses the
		// edit), or retrying it forever, or dropping it from the doc.
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		const huge = 'x'.repeat(MAX_UPDATE_BYTES + 4096);
		type(h, huge);
		expect(h.statuses.at(-1)).toEqual({ kind: 'refused', code: 1009 });
		expect(socket.sent.length).toBe(1); // only `Sync` — these bytes are never sent
		expect(socket.closeCode).toBe(1000);
		await pastWaits();
		expect(h.sockets.length).toBe(1); // and no attempt resends them
		expect(h.doc.getText('t').toString()).toContain(huge); // kept in the tab
	});

	it('grows the waits between attempts and resets them after a Synced', async () => {
		// Mutation: a counter that never resets — after one long outage the tab waits 30 s even for the
		// first retry after a good connection.
		const h = harness({ roomText: 'x' });
		h.provider.start();
		h.last().serverOpen();
		h.last().serverClose(1006);
		expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 });
		await vi.advanceTimersByTimeAsync(499);
		expect(h.sockets.length).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		h.last().serverOpen();
		h.last().serverClose(1006); // a second failed attempt
		expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 1000 });
		await vi.advanceTimersByTimeAsync(1000);
		const third = h.last();
		third.serverOpen();
		h.handshake(third); // a `Synced`: the count starts again
		third.serverClose(1006);
		expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 });
	});

	it('destroy() closes with 1000 and nothing follows it', async () => {
		// Mutations: the close the destroy itself causes scheduling a retry, or the doc listener surviving
		// the destroy (edits keep flowing to a socket the caller closed).
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		const statusCount = h.statuses.length;
		h.provider.destroy();
		expect(socket.closeCode).toBe(1000);
		await pastWaits();
		expect(h.sockets.length).toBe(1);
		expect(h.statuses.length).toBe(statusCount);
		type(h, ' after destroy');
		expect(socket.sent.length).toBe(1); // nothing is sent any more
		socket.serverSend(editFrame(new Uint8Array([0, 0])));
		socket.serverClose(1006);
		await pastWaits();
		expect(h.sockets.length).toBe(1);
		h.provider.destroy(); // idempotent
	});

	it('routes Presence and Left, and sends presence only when synced and within 4 KiB', () => {
		// Mutations: forgetting the limit (the server closes 1009 for one caret blink), or sending presence
		// during the handshake the socket may never finish.
		const seen: Array<[bigint, string, Uint8Array]> = [];
		const left: bigint[] = [];
		const h = harness({
			roomText: 'x',
			onPresence: (conn, user, payload) => seen.push([conn, user, payload]),
			onLeft: (conn) => left.push(conn)
		});
		h.provider.sendPresence(new Uint8Array([1])); // before `start` — dropped
		h.provider.start();
		const socket = h.last();
		socket.serverOpen();
		h.provider.sendPresence(new Uint8Array([1])); // before `Synced` — dropped
		expect(socket.sent.length).toBe(1); // only the `Sync`

		h.handshake(socket);
		h.provider.sendPresence(new Uint8Array([7, 7]));
		const presence = clientFrame(socket.sent[1]);
		expect(presence.tag).toBe(2);
		expect(Array.from(presence.body)).toEqual([7, 7]);
		h.provider.sendPresence(new Uint8Array(MAX_PRESENCE_BYTES + 1)); // over the limit — dropped
		expect(socket.sent.length).toBe(2);
		h.provider.sendPresence(new Uint8Array(MAX_PRESENCE_BYTES)); // exactly on it — goes
		expect(socket.sent.length).toBe(3);

		socket.serverSend(presenceFrame(0x0102030405060708n, USER, new Uint8Array([0xee])));
		expect(seen.length).toBe(1);
		expect(seen[0][0]).toBe(0x0102030405060708n);
		expect(seen[0][1]).toBe('00112233-4455-6677-8899-aabbccddeeff');
		expect(Array.from(seen[0][2])).toEqual([0xee]);
		socket.serverSend(leftFrame(9n));
		expect(left).toEqual([9n]);
	});
});
