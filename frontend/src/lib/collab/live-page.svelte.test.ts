/**
 * One open page: `LivePage` against the fake room, and the two plain answers around it (`pageCheck`,
 * `leaveBlocked`, `collabUrl`). The room is a real `Y.Doc` answering `Sync` with a real `Synced`; the
 * waits run on fake timers. Each test names the mutation it catches, at its `it`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { RpcError } from '#lib/api/generated';
import { LOCAL } from '#lib/editor/model/page';
import { clientFrame, COMMENTS, editFrame, FakeSocket, STORED, syncedFrame } from '#lib/test-support/fake-room';
import { collabUrl, leaveBlocked, LivePage, pageCheck } from './live-page.svelte';
import type { CheckAnswer } from './live-page.svelte';
import { onPageStored } from './stored-pages';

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

/** A change of the peer's own doc, sent as the room sends it; with `seen`, the peer has that doc's
 * state first, so its change comes after it rather than beside it. */
function peerChange(edit: (peer: Y.Doc) => void, seen?: Y.Doc): Uint8Array {
	const peer = new Y.Doc();
	if (seen !== undefined) Y.applyUpdate(peer, Y.encodeStateAsUpdate(seen));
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
		// edit is made before the handshake so the queue phase exists at all; the next test catches
		// `hasUnsaved` reading only `unacked`.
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

	it('a difference the room lacks stays unsaved while it is in flight, though no edit of this tab is kept', () => {
		// Mutations: `hasUnsaved` reading only `unacked` — a room that lost what it once stored (a
		// restored backup) gets the difference with `unacked` empty, and the tab reads as saved while
		// that difference is not stored anywhere yet; the difference not kept itself — a close before
		// its `Stored` would leave the tab reading as saved through offline and every later stop.
		const h = harness();
		const page = h.live;
		const first = h.last();
		page.doc.transact(() => page.doc.getText('t').insert(0, 'stored once'), LOCAL);
		first.serverOpen();
		h.handshake(first);
		Y.applyUpdate(h.room, clientFrame(first.sent[1]).body, 'room');
		first.serverSend(STORED);
		expect(page.unsaved()).toBe(false);

		first.serverClose(1006);
		vi.advanceTimersByTime(60_000); // the retry opens
		const second = h.last();
		expect(second).not.toBe(first);
		second.serverOpen();
		const empty = new Y.Doc(); // the room answering now holds nothing
		second.serverSend(syncedFrame(empty, clientFrame(second.sent[0]).body));
		expect(clientFrame(second.sent[1]).tag).toBe(1); // the whole doc goes as the difference
		expect(page.unsaved()).toBe(true);
		second.serverClose(1006); // dropped before its `Stored`
		expect(page.unsaved()).toBe(true);
		vi.advanceTimersByTime(60_000);
		const third = h.last();
		expect(third).not.toBe(second);
		third.serverOpen();
		third.serverSend(syncedFrame(empty, clientFrame(third.sent[0]).body));
		expect(clientFrame(third.sent[1]).tag).toBe(1); // the difference goes again
		third.serverSend(STORED);
		expect(page.unsaved()).toBe(false);
	});

	it('a refused handshake answers signed-out, and the reconnect resumes with the edit kept', async () => {
		// Mutations: a reconnect that starts a fresh provider — it knows no kept edit, so the tab reads
		// as saved before anything is stored (and a rejoin over the limit would be refused, not sent in
		// runs); a reconnect over a fresh doc — the room would never end with the edit.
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
		page.reconnect(); // a second click while connecting opens nothing more
		expect(h.sockets.length).toBe(2); // the same provider, a new socket
		const second = h.last();
		expect(page.unsaved()).toBe(true); // the kept edit stays unsaved until its `Stored`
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

	it('a refusal counts as unsaved, kept edits or not', () => {
		// Mutation: `unsaved` reading the kept edits alone — a room that refuses what this tab holds
		// would let the tab close quietly while its line says "copy what you need".
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		expect(h.live.unsaved()).toBe(false);
		socket.serverClose(1007); // the server will not take these bytes
		expect(h.live.status.kind).toBe('refused');
		expect(h.live.unsaved()).toBe(true);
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

	it('is offline between two attempts, or when the browser says so', () => {
		// Mutations caught: `offline` answering false between attempts (a comment refused then reads the general words,
		// not that there is no connection); the browser's own word ignored; a live socket taken for offline.
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		expect(h.live.offline()).toBe(false);
		socket.serverClose(1006); // `offline`, a wait pending
		expect(h.live.offline()).toBe(true);
		const other = harness({ roomText: 'x' });
		live(other);
		const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
		expect(other.live.offline()).toBe(true);
		onLine.mockRestore();
		h.live.destroy();
		other.live.destroy();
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

	it('icon follows the document’s icon, a peer’s included', () => {
		// Mutations: the initial read skipped — a page opened on its icon keeps the browser's default
		// until the icon next changes; the observer not released — a doc change after the destroy
		// would still move what the destroyed view holds.
		const h = harness({ roomText: 'x' });
		const page = h.live;
		expect(page.icon).toBe(null); // no icon in the doc: the browser's default stands
		page.model.setIcon('🌿');
		expect(page.icon).toBe('🌿');
		const socket = live(h);
		// The peer has seen the local icon, so its own replaces it: two writes of one key made side by
		// side would be settled by Yjs on the client ids, which are random — half the runs would keep 🌿.
		socket.serverSend(peerChange((peer) => peer.getMap('page').set('icon', '🚀'), page.model.doc));
		expect(page.icon).toBe('🚀'); // a remote change keeps the icon live
		page.destroy();
		page.model.setIcon('🌙');
		expect(page.icon).toBe('🚀'); // the observer left with the page
	});

	it('look follows the document’s look and lock, a peer’s included', () => {
		// Mutations: the look's observer never made (a peer's lock leaves the page editable here), or not released
		// with the page.
		const h = harness({ roomText: 'x' });
		const page = h.live;
		expect(page.look).toEqual({});
		page.model.setLook({ fullWidth: true });
		expect(page.look).toEqual({ fullWidth: true });
		const socket = live(h);
		socket.serverSend(peerChange((peer) => peer.getMap('page').set('locked', true), page.model.doc));
		expect(page.look).toEqual({ fullWidth: true, locked: true });
		page.destroy();
		page.model.setLocked(false);
		expect(page.look).toEqual({ fullWidth: true, locked: true });
	});

	it('asks for the comments after each join and each change', () => {
		// Mutations caught: asked on every `Stored`; not asked after a rejoin.
		const h = harness({ roomText: 'x' });
		const page = h.live;
		expect(page.commentsAsk).toBe(0); // nothing to read before the room has spoken
		const first = live(h);
		expect(page.commentsAsk).toBe(1);
		first.serverSend(COMMENTS); // a member changed a comment
		expect(page.commentsAsk).toBe(2);
		page.doc.transact(() => page.doc.getText('t').insert(0, 'typed '), LOCAL);
		const edit = clientFrame(first.sent[first.sent.length - 1]);
		expect(edit.tag).toBe(1);
		Y.applyUpdate(h.room, edit.body, 'room');
		first.serverSend(STORED);
		expect(page.commentsAsk).toBe(2); // an edit and its `Stored` say nothing of comments
		first.serverClose(1006);
		expect(page.commentsAsk).toBe(2);
		vi.advanceTimersByTime(60_000); // the retry opens
		const second = h.last();
		expect(second).not.toBe(first);
		second.serverOpen();
		h.handshake(second);
		expect(page.commentsAsk).toBe(3); // a change missed while away is read again
	});

	it('tells a gallery once this tab\'s change to the cover or the blocks is stored, not a title nor a peer\'s change', () => {
		// Mutations: told on the edit rather than on its `Stored` (the card would ask before the server holds the
		// change and keep the old preview), told for a peer's change (a second request beside the one its rows bring),
		// told for the title alone, or told again at the next `Stored` with nothing new to preview.
		const h = harness({ roomText: 'x' });
		const page = h.live;
		const told: string[] = [];
		const stop = onPageStored((id) => told.push(id));
		const socket = live(h);
		const store = (): void => {
			const edit = clientFrame(socket.sent[socket.sent.length - 1]);
			expect(edit.tag).toBe(1);
			Y.applyUpdate(h.room, edit.body, 'room');
			socket.serverSend(STORED);
		};
		page.doc.transact(() => page.doc.getMap('page').set('cover', 'gradient:1'), LOCAL);
		expect(told).toEqual([]); // in flight: the server does not hold it yet
		store();
		expect(told).toEqual(['page-1']);
		page.doc.transact(() => page.doc.getText('title').insert(0, 'Renamed '), LOCAL);
		store();
		expect(told).toEqual(['page-1']); // a card's title comes with its row, not its preview
		page.doc.transact(() => page.doc.getMap('blocks').set('b1', new Y.Map()), LOCAL);
		store();
		expect(told).toEqual(['page-1', 'page-1']);
		socket.serverSend(peerChange((peer) => peer.getMap('page').set('cover', 'gradient:2'), page.doc));
		page.doc.transact(() => page.doc.getText('title').insert(0, 'Again '), LOCAL);
		store();
		expect(told).toEqual(['page-1', 'page-1']); // the peer's cover reaches the view with its rows
		stop();
		page.destroy();
	});

	it('hands the rows the database room names to `onRows`: all of them after a join, the ids named after a change', () => {
		// Mutations: `onRows` never called, called before the room has spoken, the ids of a `rows` frame dropped, or an
		// empty frame handed on as no row instead of all of them.
		const h = harness({ roomText: 'x' });
		const page = h.live;
		const told: (string[] | null)[] = [];
		page.onRows = (ids) => told.push(ids);
		const socket = live(h);
		expect(told).toEqual([null]); // a join may have missed a change
		const ids = Uint8Array.from({ length: 16 }, (_, i) => i);
		socket.serverSend(Uint8Array.from([0x07, ...ids]));
		expect(told).toEqual([null, ['00010203-0405-0607-0809-0a0b0c0d0e0f']]);
		socket.serverSend(Uint8Array.from([0x07]));
		expect(told).toEqual([null, ['00010203-0405-0607-0809-0a0b0c0d0e0f'], null]);
		page.destroy();
	});
});

describe('the plain answers', () => {
	it('pageCheck reads one plain places call: a standing page retries wherever it stands, the rest is gone', async () => {
		// Mutations: an absent page answered `'retry'` (the tab hammers a room that can never open), a
		// standing page answered `'gone'` (a live page is buried; a template's page, which the tree leaves out,
		// was buried so after a dropped connection), a page in the trash answered `'retry'`, the answer of
		// another id read as this one's, the call asking for anything but this page, `unauthorized`
		// answered `'retry'` (it retries a dead session forever), any other failure answered `'signed-out'`
		// or `'gone'` (a network blip ends the page, taking the unsaved edits with it).
		const [a, c, tpl] = ['a', 'c', 'e'].map((d) => `${d.repeat(8)}-0000-4000-8000-000000000001`);
		const asked: string[][] = [];
		const places =
			(found: { id: string; standing: boolean }[]) =>
			async (ids: string[]) => {
				asked.push(ids);
				return found.map(({ id, standing }) => ({ page: { id }, standing }));
			};
		// A template's page: no tree holds it, `places` finds it standing.
		expect(await pageCheck(tpl, places([{ id: tpl, standing: true }]))).toBe('retry');
		expect(asked).toEqual([[tpl]]);
		expect(await pageCheck(a, places([{ id: a, standing: false }]))).toBe('gone');
		expect(await pageCheck(c, places([]))).toBe('gone');
		expect(await pageCheck(c, places([{ id: a, standing: true }]))).toBe('gone');
		// An address that is no page id asks nothing: the server refuses to read it, which would retry for ever.
		asked.length = 0;
		expect(await pageCheck('hello', places([{ id: 'hello', standing: true }]))).toBe('gone');
		expect(asked).toEqual([]);
		const signedOut = new RpcError(401, [{ code: 'unauthorized' }]);
		expect(await pageCheck(a, async () => { throw signedOut; })).toBe('signed-out');
		const broken = new RpcError(500, [{ code: 'internal_error' }]);
		expect(await pageCheck(a, async () => { throw broken; })).toBe('retry');
		expect(await pageCheck(a, async () => { throw new TypeError('network down'); })).toBe('retry');
	});

	it('leaveBlocked: quiet when saved or staying, native for leave, the confirm for anything else', () => {
		// Mutations: the guard dropped (leaving silently loses edits) or `ask` reached on a quiet tab,
		// on a leave (a dialog where the browser asks better, and no dialog answers a close) or on a
		// move within the page (a prompt for a hash link); `confirm` yes answering 'stay' would trap
		// the tab.
		const refused = { calls: 0, ask: () => { refused.calls += 1; return false; } };
		const agreed = { calls: 0, ask: () => { agreed.calls += 1; return true; } };
		expect(leaveBlocked(false, 'link', false, agreed.ask)).toBe(false);
		expect(agreed.calls).toBe(0); // nothing unsaved — nobody is asked
		expect(leaveBlocked(true, 'leave', false, refused.ask)).toBe(true);
		expect(refused.calls).toBe(0); // a leave: the browser asks natively
		expect(leaveBlocked(true, 'link', true, refused.ask)).toBe(false);
		expect(refused.calls).toBe(0); // a hash or query change: the page stays open
		expect(leaveBlocked(true, 'goto', false, refused.ask)).toBe(true);
		expect(refused.calls).toBe(1); // an in-app navigation the confirm refused
		expect(leaveBlocked(true, 'popstate', false, agreed.ask)).toBe(false);
		expect(agreed.calls).toBe(1); // the confirm said yes — go
	});

	it('collabUrl speaks the socket scheme of the page’s own origin', () => {
		// Mutations: the scheme not following `protocol` (plain `ws:` on an https page dies at the
		// upgrade, or `wss:` never reaches a plain origin), the host or the path drifting.
		expect(collabUrl('abc-123', { protocol: 'http:', host: 'wiki.test' })).toBe('ws://wiki.test/v1/collab/abc-123');
		expect(collabUrl('abc-123', { protocol: 'https:', host: 'wiki.test' })).toBe('wss://wiki.test/v1/collab/abc-123');
		expect(collabUrl('a/b?c', { protocol: 'https:', host: 'wiki.test' })).toBe('wss://wiki.test/v1/collab/a%2Fb%3Fc');
	});

	it('saved answers once the edit is stored, and never hangs', async () => {
		// Mutation: a promise that never settles — a comment on a text waiting for good on a tab that cannot store.
		const answer = (promise: Promise<boolean>): { value: boolean | undefined } => {
			const got: { value: boolean | undefined } = { value: undefined };
			void promise.then((stored) => {
				got.value = stored;
			});
			return got;
		};
		const h = harness({ roomText: 'x' });
		const socket = live(h);
		expect(await h.live.saved()).toBe(true); // nothing waiting

		h.live.doc.transact(() => h.live.doc.getText('t').insert(0, 'typed'), LOCAL);
		const pending = answer(h.live.saved());
		await Promise.resolve();
		expect(pending.value).toBeUndefined(); // in flight, no `Stored` yet
		socket.serverSend(STORED);
		await Promise.resolve();
		expect(pending.value).toBe(true);

		h.live.doc.transact(() => h.live.doc.getText('t').insert(0, 'more'), LOCAL);
		const refused = answer(h.live.saved());
		socket.serverClose(1007); // the server will not take these bytes
		await Promise.resolve();
		expect(refused.value).toBe(false);
		expect(await h.live.saved()).toBe(false); // stopped: at once
		h.live.destroy();

		const offline = harness();
		offline.live.doc.transact(() => offline.live.doc.getText('t').insert(0, 'typed offline'), LOCAL);
		const late = answer(offline.live.saved());
		await vi.advanceTimersByTimeAsync(4999);
		expect(late.value).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(late.value).toBe(false);

		const closing = answer(offline.live.saved());
		offline.live.destroy();
		await Promise.resolve();
		expect(closing.value).toBe(false);
		expect(await offline.live.saved()).toBe(false); // closed: at once
	});
});
