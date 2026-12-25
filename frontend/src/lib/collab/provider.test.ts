/**
 * The provider against a fake socket and a real `Y.Doc` as the room: the room answers `Sync` with a real
 * `Synced` and stores each `Edit` before answering `Stored`. The waits run on fake timers. Each test names
 * the mutation it catches, at its `it`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { LOCAL } from '../editor/model/page';
import { clientFrame, COMMENTS, concat, editFrame, FakeSocket, INBOX, leftFrame, presenceFrame, STORED, syncedBytes, syncedFrame } from '#lib/test-support/fake-room';
import { CollabProvider } from './provider';
import type { CollabStatus } from './provider';
import { MAX_PRESENCE_BYTES, MAX_UPDATE_BYTES } from './wire';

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
	/** Store every `Edit` the provider sends from `from` on — also while a `Stored` itself answers with
	 * the next piece — and answer each with `Stored`. */
	storeAll: (socket: FakeSocket, from?: number) => number;
}

function harness(
	options: {
		roomText?: string;
		check?: () => Promise<'retry' | 'signed-out' | 'gone'>;
		onPresence?: (conn: bigint, user: string, payload: Uint8Array) => void;
		onLeft?: (conn: bigint) => void;
		onComments?: () => void;
		onInbox?: () => void;
		onRows?: (ids: string[] | null) => void;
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
		onLeft: options.onLeft,
		onComments: options.onComments,
		onInbox: options.onInbox,
		onRows: options.onRows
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
			let at = from;
			// Bounded: a provider that answers every `Stored` with another `Edit` forever fails here, not hangs.
			while (at < socket.sent.length && stored < 10_000) {
				const frame = clientFrame(socket.sent[at]);
				at += 1;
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
	it('sends nothing to a room that already holds its deletions: a fresh join sends only Sync', () => {
		// Mutations: the `[0, 0]` empty check back (a state-vector diff always carries the doc's whole
		// delete set, so every open of a page that ever held a deletion would store an edit), or a
		// coverage check that lets a state vector alone decide (a deletion moves no clock).
		const h = harness();
		h.room.transact(() => {
			const text = h.room.getText('t');
			text.insert(0, 'hello world');
			text.delete(0, 6);
		});
		const socket = live(h);
		expect(socket.sent.length).toBe(1); // only the `Sync` — the room holds everything of this doc
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		expect(h.doc.getText('t').toString()).toBe('world');
	});

	it('resends a deletion made offline: one Edit goes and the room’s text equals the doc', async () => {
		// Mutation: a coverage check that ignores the delete set — the clocks say the room holds the doc
		// (a deletion moves none), so the deletion would never reach the room.
		const h = harness({ roomText: 'hello world' });
		const first = live(h);
		first.serverClose(1006);
		expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 });
		// Offline, before the retry's socket exists: take back 'hello '.
		h.doc.transact(() => h.doc.getText('t').delete(0, 6), LOCAL);
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		second.serverOpen();
		h.handshake(second);
		expect(second.sent.length).toBe(2); // `Sync`, then the one diff carrying the deletion
		const edit = clientFrame(second.sent[1]);
		expect(edit.tag).toBe(1);
		Y.applyUpdate(h.room, edit.body, 'room');
		second.serverSend(STORED);
		expect(h.room.getText('t').toString()).toBe('world');
		sameState(h);
	});

	it('counts a delete set the room encoded in adjacent fragments as holding the doc', () => {
		// Mutation: comparing the delete sets by shape instead of by coverage — the very same deletions,
		// encoded as two touching fragments, would count as missing and send an edit again.
		const h = harness();
		const source = new Y.Doc();
		source.clientID = 7; // small and fixed: its varuint is one byte, so the hand-built set reads plainly
		source.transact(() => source.getText('t').insert(0, 'abcdef'));
		const insert = Y.encodeStateAsUpdate(source); // [clients][structs][client…content…][empty delete set]
		const client = source.clientID;
		// The room's update, hand-built: the insert, and the whole deletion as the two adjacent fragments
		// (0,3) and (3,3) — valid v1 bytes, in a shape no encoder of this test writes.
		const deleteSet = new Uint8Array([1, client, 2, 0, 3, 3, 3]); // one client, two ranges: (0,3), (3,3)
		const update = concat(insert.subarray(0, insert.length - 1), deleteSet);
		h.provider.start();
		const socket = h.last();
		socket.serverOpen();
		socket.serverSend(syncedBytes(update, Y.encodeStateVector(source)));
		expect(h.doc.getText('t').toString()).toBe(''); // the fragments did delete all six characters
		expect(socket.sent.length).toBe(1); // only `Sync` — covered is covered, whatever the shape
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
	});

	it('sends a large rejoin in pieces — one per Stored — and never refuses it', async () => {
		// Mutation: the old refusal of a `Synced` diff over 1 MiB — an afternoon of small edits would
		// stop the provider `refused` even though every edit in it fits.
		const h = harness({ roomText: 'x' });
		const first = live(h);
		first.serverClose(1006);
		const chunk = 'z'.repeat(600_000); // one fits; three merged do not
		for (let piece = 0; piece < 3; piece += 1) {
			h.doc.transact(() => h.doc.getText('t').insert(h.doc.getText('t').length, chunk), LOCAL);
		}
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		second.serverOpen();
		h.handshake(second); // the diff is over the limit — so the kept updates go piece by piece
		expect(second.sent.length).toBe(2); // `Sync`, then only the first piece
		expect(clientFrame(second.sent[1]).tag).toBe(1);
		const stored = h.storeAll(second); // each piece is stored and answered before the next goes
		expect(stored).toBe(3);
		for (const message of second.sent.slice(1)) {
			expect(clientFrame(message).tag).toBe(1);
			expect(message.length - 1).toBeLessThanOrEqual(MAX_UPDATE_BYTES);
		}
		expect(h.statuses.some((s) => s.kind === 'refused')).toBe(false);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
	});

	it('resumes after signed-out with every kept edit: a rejoin over the limit still goes in runs', async () => {
		// Mutations: `resume` dropping or not having the kept edits (a fresh start) — the difference is
		// over the limit with nothing kept, so the rejoin is refused (1009) and the tab's afternoon can
		// never be stored; `resume` allowed after a `refused` stop or while running — bytes the server
		// refused open a second socket, or a live connection does.
		const h = harness({ roomText: 'x' });
		const first = live(h);
		first.serverClose(4401); // the session is over
		expect(h.statuses.at(-1)).toEqual({ kind: 'signed-out' });
		const chunk = 'z'.repeat(600_000);
		for (let piece = 0; piece < 3; piece += 1) {
			h.doc.transact(() => h.doc.getText('t').insert(h.doc.getText('t').length, chunk), LOCAL);
		}
		expect(h.sockets.length).toBe(1); // stopped: nothing reconnects on its own
		h.provider.resume();
		h.provider.resume(); // a second call while connecting opens nothing more
		expect(h.sockets.length).toBe(2);
		const second = h.last();
		second.serverOpen();
		h.handshake(second);
		expect(h.storeAll(second)).toBe(3);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
		h.provider.resume(); // running: nothing to resume
		expect(h.sockets.length).toBe(2);
	});

	it('resumes after a gone stop: a rejoin over the limit still goes in runs', () => {
		// Mutations: the `resume` guard left `signed-out`-only — Restore brings the page back but the
		// tab never rejoins, its kept edits unsaved for good; `resume` dropping the kept edits (as the
		// signed-out resume test over the limit): the difference is over the limit with nothing kept,
		// so the rejoin is refused (1009) and the afternoon can never be stored.
		const h = harness({ roomText: 'x' });
		const first = live(h);
		first.serverClose(4404); // the room says: this page is in the trash
		expect(h.statuses.at(-1)).toEqual({ kind: 'gone' });
		expect(h.sockets.length).toBe(1);
		const chunk = 'z'.repeat(600_000);
		for (let piece = 0; piece < 3; piece += 1) {
			h.doc.transact(() => h.doc.getText('t').insert(h.doc.getText('t').length, chunk), LOCAL);
		}
		h.provider.resume();
		expect(h.sockets.length).toBe(2); // the Restore's reconnect opens anew
		const second = h.last();
		second.serverOpen();
		h.handshake(second); // the diff is over the limit — so the kept updates go piece by piece
		expect(h.storeAll(second)).toBe(3);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
	});

	it('does not resume a refused stop: bytes the server refused never go again', () => {
		// Mutation: the `resume` guard widened to every stop — a `refused` byte would ride into a new
		// socket against a server that has already refused it.
		const h = harness({ roomText: 'x' });
		live(h).serverClose(1007);
		expect(h.statuses.at(-1)).toEqual({ kind: 'refused', code: 1007 });
		h.provider.resume();
		expect(h.sockets.length).toBe(1);
	});

	it('sends a large rejoin in the longest runs that fit, not one keystroke per Edit', async () => {
		// Mutation: the head alone sent each time — fifty keystrokes kept before two big pastes would go as
		// fifty-two `Edit`s (minutes of `saving` on a real afternoon offline), not two.
		const h = harness({ roomText: 'x' });
		const first = live(h);
		first.serverClose(1006);
		for (let key = 0; key < 50; key += 1) {
			h.doc.transact(() => h.doc.getText('t').insert(h.doc.getText('t').length, 'k'), LOCAL);
		}
		const chunk = 'z'.repeat(600_000); // one fits with the keystrokes; two do not
		for (let piece = 0; piece < 2; piece += 1) {
			h.doc.transact(() => h.doc.getText('t').insert(h.doc.getText('t').length, chunk), LOCAL);
		}
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		second.serverOpen();
		h.handshake(second);
		const stored = h.storeAll(second);
		expect(stored).toBe(2); // the keystrokes with the first paste, then the second paste
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
	});

	it('refuses one update over 1 MiB after one re-Sync, and keeps it in the doc', async () => {
		// Mutations: sending the over-limit update anyway (the server answers 1009 and the tab loses the
		// edit), or re-Syncing forever (the tab never settles), or dropping it from the doc.
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		const huge = 'x'.repeat(MAX_UPDATE_BYTES + 4096);
		type(h, huge);
		expect(socket.sent.length).toBe(2); // `Sync`, then one re-`Sync` asking for the room's difference
		const reSync = clientFrame(socket.sent[1]);
		expect(reSync.tag).toBe(0);
		expect(Array.from(reSync.body)).toEqual(Array.from(Y.encodeStateVector(h.doc)));
		socket.serverSend(syncedFrame(h.room, reSync.body)); // the difference is the huge insert itself
		expect(h.statuses.at(-1)).toEqual({ kind: 'refused', code: 1009 });
		expect(socket.closeCode).toBe(1000);
		await pastWaits();
		expect(h.sockets.length).toBe(1); // and no attempt resends them
		expect(socket.sent.length).toBe(2); // exactly one re-`Sync` was asked for
		expect(h.doc.getText('t').toString()).toContain(huge); // kept in the tab
	});

	it('sends the small diff after an over-limit insert behind an edit in flight is undone', () => {
		// Mutations: refusing on the queue's merge although the doc has undone the insert again (the
		// difference the room answers is small), or refusing once any head is over the limit.
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		type(h, 'a'); // in flight
		const huge = 'y'.repeat(MAX_UPDATE_BYTES + 4096);
		type(h, huge); // queued behind the edit in flight
		h.doc.transact(() => h.doc.getText('t').delete(2, huge.length), LOCAL); // undone before `Stored`
		h.storeAll(socket); // the room stores 'a' and answers — and the provider asks for a re-`Sync`
		expect(socket.closeCode).toBeNull(); // nothing was refused
		expect(h.statuses.at(-1)).toEqual({ kind: 'connecting' }); // waiting for the room's answer
		const reSync = clientFrame(socket.sent[2]);
		expect(reSync.tag).toBe(0);
		socket.serverSend(syncedFrame(h.room, reSync.body)); // the room only holds 'xa' — the diff is small
		const diff = clientFrame(socket.sent[3]);
		expect(diff.tag).toBe(1);
		expect(socket.sent[3].length).toBeLessThanOrEqual(MAX_UPDATE_BYTES);
		h.storeAll(socket, 3); // the room stores the diff
		expect(h.statuses.some((s) => s.kind === 'refused')).toBe(false);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
	});

	it('opens with the state vector, sends nothing before Synced, and keeps the room beyond undo', async () => {
		// Mutations: applying the room's update with the `LOCAL` origin (the model's undo manager would
		// take another person's text back), or sending an edit before the handshake.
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
		expect(socket.sent.length).toBe(3); // …only now does B go, and the room stores it and answers too
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
		sameState(h);
	});

	it('resends an unacknowledged edit after the reconnect’s Synced — the room never loses it', async () => {
		// Mutation: on close, dropping the kept edits without the `Synced` diff resend — the room stays
		// behind the doc forever.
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

	it('ignores a late Stored from a replaced socket', async () => {
		// Mutation: removing the old-socket guard — a stale `Stored` would clear the new socket's
		// in-flight edit and send the next edit over an unacknowledged one.
		const h = harness({ roomText: 'x' });
		const first = live(h);
		type(h, 'a'); // an `Edit` in flight on the first socket
		first.serverClose(1006);
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		second.serverOpen();
		h.handshake(second); // the diff is in flight on the second socket
		type(h, 'b'); // waits behind it
		first.serverSend(STORED); // the replaced socket answers late
		expect(second.sent.length).toBe(2); // `Sync` + the diff — the late `Stored` did nothing
		h.storeAll(second);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });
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

	it('retries when check() itself fails', async () => {
		// Mutation: leaving the provider stuck `connecting` when the session API the check calls rejects —
		// exactly when the network just failed, no edit would ever reach the server again.
		const h = harness({
			check: async () => {
				throw new Error('the session api is down');
			}
		});
		h.provider.start();
		h.last().serverClose(1006); // never opened, so the provider asks `check`
		await vi.advanceTimersByTimeAsync(0);
		expect(h.checkCalls.n).toBe(1);
		expect(h.statuses.at(-1)).toEqual({ kind: 'offline', retryInMs: 500 }); // a failure is a `'retry'`
		await vi.advanceTimersByTimeAsync(500);
		expect(h.sockets.length).toBe(2);
	});

	it('closes 1000 and rejoins when a Synced carries an update the doc cannot take', async () => {
		// Mutation: letting the throw escape the message handler — the socket would sit open, never live,
		// `connecting` forever.
		const h = harness({ roomText: 'x' });
		h.provider.start();
		const socket = h.last();
		socket.serverOpen();
		// A `Synced` frame that decodes, whose update promises five clients and holds nothing.
		socket.serverSend(new Uint8Array([0x00, 1, 0, 0, 0, 0x05]));
		expect(socket.closeCode).toBe(1000);
		await vi.advanceTimersByTimeAsync(499);
		expect(h.sockets.length).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.sockets.length).toBe(2);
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

	it('hands on each change of comments, and asks after every join', async () => {
		// Mutations: the frame closing the socket (read as no frame), a rejoin not asked after (a change missed
		// while offline stays unseen), or the frame read as a `Stored` (an edit in flight would count as saved).
		let asked = 0;
		const h = harness({ roomText: 'x', onComments: () => (asked += 1) });
		const socket = live(h);
		expect(asked).toBe(1); // the first `Synced`: this connection may have missed one
		socket.serverSend(COMMENTS);
		expect(asked).toBe(2);

		type(h, 'y');
		expect(h.statuses.at(-1)).toEqual({ kind: 'saving' });
		const sent = socket.sent.length;
		socket.serverSend(COMMENTS);
		expect(asked).toBe(3);
		expect(socket.sent.length).toBe(sent); // nothing sent for it
		expect(socket.closeCode).toBe(null);
		expect(h.statuses.at(-1)).toEqual({ kind: 'saving' }); // the edit is still in flight
		expect(h.storeAll(socket)).toBe(1);
		expect(h.statuses.at(-1)).toEqual({ kind: 'synced' });

		socket.serverClose(1006);
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		expect(second).not.toBe(socket);
		second.serverOpen();
		expect(asked).toBe(3); // not before the room has answered
		h.handshake(second);
		expect(asked).toBe(4);
	});

	it('an Inbox frame asks once and moves nothing', async () => {
		// Mutations: the frame read as a `Stored` (an edit in flight would count as saved), or as `comments`; a
		// rejoin not asked after (a change missed while offline stays unseen).
		let asked = 0;
		let comments = 0;
		const h = harness({ roomText: 'x', onInbox: () => (asked += 1), onComments: () => (comments += 1) });
		const socket = live(h);
		expect(asked).toBe(1); // the first `Synced`: this connection may have missed one

		type(h, 'y');
		const sent = socket.sent.length;
		socket.serverSend(INBOX);
		expect(asked).toBe(2);
		expect(comments).toBe(1); // only the `Synced`'s
		expect(socket.sent.length).toBe(sent);
		expect(socket.closeCode).toBe(null);
		expect(h.statuses.at(-1)).toEqual({ kind: 'saving' }); // the edit is still in flight

		socket.serverClose(1006);
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		second.serverOpen();
		h.handshake(second);
		expect(asked).toBe(3);
	});

	it('a Rows frame hands on its ids, or all of them when it names none, and moves nothing', async () => {
		// Mutations: the frame read as a `Stored` (an edit in flight would count as saved); its ids dropped; an empty
		// frame handed on as no row; a rejoin not asked after (a change missed while offline stays unseen).
		const told: (string[] | null)[] = [];
		const h = harness({ roomText: 'x', onRows: (ids) => told.push(ids) });
		const socket = live(h);
		expect(told).toEqual([null]); // the first `Synced`: this connection may have missed one

		type(h, 'y');
		const sent = socket.sent.length;
		const id = Uint8Array.from({ length: 16 }, (_, i) => 0xf0 + i);
		socket.serverSend(Uint8Array.from([0x07, ...id]));
		expect(told).toEqual([null, ['f0f1f2f3-f4f5-f6f7-f8f9-fafbfcfdfeff']]);
		socket.serverSend(Uint8Array.from([0x07]));
		expect(told.at(-1)).toBe(null);
		expect(socket.sent.length).toBe(sent);
		expect(socket.closeCode).toBe(null);
		expect(h.statuses.at(-1)).toEqual({ kind: 'saving' }); // the edit is still in flight

		socket.serverClose(1006);
		await vi.advanceTimersByTimeAsync(500);
		const second = h.last();
		second.serverOpen();
		h.handshake(second);
		expect(told).toEqual([null, ['f0f1f2f3-f4f5-f6f7-f8f9-fafbfcfdfeff'], null, null]);
	});
});
