/**
 * One open page: `LivePage` against the fake room, and the two plain answers around it (`pageCheck`,
 * `leaveBlocked`, `collabUrl`). The room is a real `Y.Doc` answering `Sync` with a real `Synced`; the
 * waits run on fake timers. Each test names the mutation it catches, at its `it`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { RpcError } from '#lib/api/generated';
import { LOCAL } from '#lib/editor/model/page';
import { clientFrame, editFrame, FakeSocket, STORED, syncedFrame } from '#lib/test-support/fake-room';
import { collabUrl, leaveBlocked, LivePage, pageCheck } from './live-page.svelte';
import type { CheckAnswer } from './live-page.svelte';

interface Harness {
	live: LivePage;
	room: Y.Doc;
	sockets: FakeSocket[];
	last: () => FakeSocket;
	/** Answer the socket's `Sync` with the room's own state. */
	handshake: (socket: FakeSocket) => void;
}

function harness(
	options: { roomText?: string; roomTitle?: string; check?: () => Promise<CheckAnswer> } = {}
): Harness {
	const room = new Y.Doc();
	room.transact(() => {
		if (options.roomText !== undefined) room.getText('t').insert(0, options.roomText);
		if (options.roomTitle !== undefined) room.getText('title').insert(0, options.roomTitle);
	});
	const sockets: FakeSocket[] = [];
	const live = new LivePage('page-1', {
		open: () => {
			const socket = new FakeSocket();
			sockets.push(socket);
			return socket;
		},
		check: options.check ?? (async () => 'retry' as const),
		loc: { protocol: 'https:', host: 'test.example' }
	});
	return {
		live,
		room,
		sockets,
		last: () => sockets[sockets.length - 1],
		handshake: (socket) => {
			const sync = clientFrame(socket.sent[0]);
			expect(sync.tag).toBe(0);
			socket.serverSend(syncedFrame(room, sync.body));
		}
	};
}

/** Open the first socket and complete the handshake. */
function live(h: Harness): FakeSocket {
	const socket = h.last();
	socket.serverOpen();
	h.handshake(socket);
	return socket;
}

/** A change of the peer's own doc, sent as the room sends it. */
function peerChange(edit: (peer: Y.Doc) => void): Uint8Array {
	const peer = new Y.Doc();
	peer.transact(() => edit(peer));
	return editFrame(Y.encodeStateAsUpdate(peer));
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('the live page', () => {
	it('shows the editor only after the room has spoken: the doc and title hold what it brought', () => {
		// Mutation: `ready` set at construction — the empty editor paints before the room answers and
		// invites typing the page again beside the text that arrives a second later.
		const h = harness({ roomText: 'kept by the room', roomTitle: 'Room title' });
		expect(h.live.ready).toBe(false);
		expect(h.live.status.kind).toBe('connecting');
		const socket = h.last();
		expect(socket.sent.length).toBe(0); // the constructor started the provider; `Sync` waits for `open`
		socket.serverOpen();
		h.handshake(socket);
		expect(h.live.ready).toBe(true);
		expect(h.live.status.kind).toBe('synced');
		expect(h.live.doc.getText('t').toString()).toBe('kept by the room');
		expect(h.live.title).toBe('Room title');
	});

	it('a local edit stays unsaved until its Stored — queued before the handshake, in flight after it', () => {
		// Mutations: `hasUnsaved` reading only the edit in flight (one made before the handshake, while
		// it only waits in the queue, would read as saved), or one `Stored` leaving the flags set. The
		// edit is made before the handshake so the queue phase exists at all; the sibling test below
		// catches `hasUnsaved` reading only `unacked` (there the `Synced` diff goes with none kept).
		const h = harness();
		const live = h.live;
		const socket = h.last();
		live.doc.transact(() => live.doc.getText('t').insert(0, 'typed while connecting'), LOCAL);
		expect(live.unsaved()).toBe(true); // queued: no socket has opened yet
		socket.serverOpen(); // `Sync` goes; the edit may not follow before `Synced`
		expect(live.unsaved()).toBe(true); // still only queued
		h.handshake(socket); // the catch-up diff goes as one `Edit`
		const edit = clientFrame(socket.sent[1]);
		expect(edit.tag).toBe(1);
		Y.applyUpdate(h.room, edit.body, 'room');
		expect(live.unsaved()).toBe(true); // in flight — no `Stored` yet
		socket.serverSend(STORED);
		expect(live.unsaved()).toBe(false);
		expect(live.status.kind).toBe('synced');
	});

	it('a refused handshake answers signed-out, and the reconnect carries the edit over to the room', async () => {
		// Mutations: dropping the carried flag — after the reconnect the tab would read as saved while
		// the new connection has stored nothing of the edit (its `Synced` diff goes with `unacked`
		// empty, so this is also where `hasUnsaved` reading only `unacked` is caught); or a reconnect
		// over a fresh doc — the room would never end with the edit.
		const h = harness({ check: async () => 'signed-out' as const });
		const page = h.live;
		page.doc.transact(() => page.doc.getText('t').insert(0, 'keep me'), LOCAL);
		const first = h.last();
		first.serverClose(1006); // a refused upgrade never opened: `check()` decides
		await vi.advanceTimersByTimeAsync(0);
		expect(page.status.kind).toBe('signed-out');
		expect(h.sockets.length).toBe(1); // stopped, not a retry
		expect(page.unsaved()).toBe(true);

		page.reconnect();
		expect(h.sockets.length).toBe(2); // a new provider over the same doc
		const second = h.last();
		expect(page.unsaved()).toBe(true); // carried: unsaved until the new connection first reports synced
		second.serverOpen();
		h.handshake(second); // the diff carrying the edit is in flight
		expect(page.unsaved()).toBe(true);
		const edit = clientFrame(second.sent[1]);
		expect(edit.tag).toBe(1);
		Y.applyUpdate(h.room, edit.body, 'room');
		second.serverSend(STORED);
		expect(page.unsaved()).toBe(false);
		expect(page.status.kind).toBe('synced');
		expect(h.room.getText('t').toString()).toBe('keep me'); // the room ends with the edit
	});

	it('reconnect opens no socket in any other status', () => {
		// Mutation: the status guard removed — a call in `connecting`, `synced` or `offline` replaces a
		// connection that recovers on its own, dropping a live socket or racing the pending retry.
		const h = harness({ roomText: 'x' });
		h.live.reconnect(); // `connecting`
		expect(h.sockets.length).toBe(1);
		const socket = live(h); // `synced`
		h.live.reconnect();
		expect(h.sockets.length).toBe(1);
		socket.serverClose(1006); // `offline`, a wait pending
		h.live.reconnect();
		expect(h.sockets.length).toBe(1);
	});

	it('destroy closes the socket, stops the waits, and takes the title observer with it', async () => {
		// Mutations: the retry timer or the socket surviving the destroy (a page that left opens rooms
		// again); the title observer not removed — a doc change after the destroy would still move
		// what the destroyed view holds.
		const h = harness({ roomText: 'x' });
		const page = h.live;
		const socket = live(h);
		socket.serverSend(peerChange((peer) => peer.getText('title').insert(0, 'Renamed')));
		expect(page.title).toBe('Renamed'); // a remote change keeps the title live
		page.destroy();
		page.destroy(); // idempotent
		expect(socket.closeCode).toBe(1000);
		page.doc.transact(() => page.doc.getText('title').insert(0, 'After '));
		expect(page.title).toBe('Renamed'); // the observer left with the page

		const offline = harness({ roomText: 'x' });
		const late = offline.last();
		late.serverOpen();
		late.serverClose(1006); // a wait is pending
		offline.live.destroy();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(offline.sockets.length).toBe(1); // no wait of a destroyed page opens a socket
	});
});

describe('the plain answers', () => {
	it('pageCheck reads one plain tree call: in the tree retries, absent is gone, a refusal names itself', async () => {
		// Mutations: an absent page answered `'retry'` (the tab hammers a room that can never open), a
		// page in the tree answered `'gone'` (a live page is buried), `unauthorized` answered `'retry'`
		// (it retries a dead session forever), any other failure answered `'signed-out'` or `'gone'`
		// (a network blip ends the page, taking the unsaved edits with it).
		const tree =
			(ids: string[]) =>
			async () =>
				ids.map((id) => ({ id }));
		expect(await pageCheck('a', tree(['a', 'b']))).toBe('retry');
		expect(await pageCheck('c', tree(['a', 'b']))).toBe('gone');
		const signedOut = new RpcError(401, [{ code: 'unauthorized' }]);
		expect(await pageCheck('a', async () => { throw signedOut; })).toBe('signed-out');
		const broken = new RpcError(500, [{ code: 'internal_error' }]);
		expect(await pageCheck('a', async () => { throw broken; })).toBe('retry');
		expect(await pageCheck('a', async () => { throw new TypeError('network down'); })).toBe('retry');
	});

	it('leaveBlocked: quiet when saved, native for leave, the confirm for anything else', () => {
		// Mutations: the guard dropped (leaving silently loses edits) or `ask` reached on a quiet tab
		// and on a leave (a dialog where the browser asks better, and no dialog answers a close);
		// `confirm` yes answering 'stay' would trap the tab.
		const refused = { calls: 0, ask: () => { refused.calls += 1; return false; } };
		const agreed = { calls: 0, ask: () => { agreed.calls += 1; return true; } };
		expect(leaveBlocked(false, 'link', agreed.ask)).toBe(false);
		expect(agreed.calls).toBe(0); // nothing unsaved — nobody is asked
		expect(leaveBlocked(true, 'leave', refused.ask)).toBe(true);
		expect(refused.calls).toBe(0); // a leave: the browser asks natively
		expect(leaveBlocked(true, 'goto', refused.ask)).toBe(true);
		expect(refused.calls).toBe(1); // an in-app navigation the confirm refused
		expect(leaveBlocked(true, 'popstate', agreed.ask)).toBe(false);
		expect(agreed.calls).toBe(1); // the confirm said yes — go
	});

	it('collabUrl speaks the socket scheme of the page’s own origin', () => {
		// Mutations: the scheme not following `protocol` (plain `ws:` on an https page dies at the
		// upgrade, or `wss:` never reaches a plain origin), the host or the path drifting.
		expect(collabUrl('abc-123', { protocol: 'http:', host: 'wiki.test' })).toBe('ws://wiki.test/v1/collab/abc-123');
		expect(collabUrl('abc-123', { protocol: 'https:', host: 'wiki.test' })).toBe('wss://wiki.test/v1/collab/abc-123');
	});
});
