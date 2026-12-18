/**
 * The open page in real Chromium: the status line, the appearance of the editor, and what a stopped
 * connection offers — DOM behaviour jsdom would only imitate. The room is the fake of
 * `#lib/test-support/fake-room`; each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import { clientFrame, editFrame, FakeSocket, syncedFrame } from '#lib/test-support/fake-room';
import * as m from '#lib/paraglide/messages.js';
import { blockJump, requestBlockJump } from '#lib/editor/block-jump.svelte';
import { anyUnsaved, onAskAgain, signedInAgain } from '#lib/session/unsaved';
import { openDocument } from './open-document.svelte';
import { openTitle } from './open-title.svelte';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';

/** The navigation guards the views registered, newest last: SvelteKit's router is not here to call them. */
const guards = vi.hoisted(() => [] as ((navigation: unknown) => void)[]);
vi.mock('$app/navigation', () => ({
	beforeNavigate: (guard: (navigation: unknown) => void) => {
		guards.push(guard);
	}
}));

/** The toast the view calls when the page holds no such block. */
const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** A navigation as SvelteKit hands it to the guard, with `cancel` counted. */
function navigation(type: string, to: string | null): { cancelled: number; nav: unknown } {
	const out = { cancelled: 0, nav: {} as unknown };
	out.nav = {
		type,
		from: { url: new URL('https://test.example/p/abc-123') },
		to: to === null ? null : { url: new URL(to, 'https://test.example') },
		cancel: () => {
			out.cancelled += 1;
		}
	};
	return out;
}

interface View {
	room: Y.Doc;
	/** The mounted component, kept so nothing can garbage-collect the tree mid-test. */
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	sockets: FakeSocket[];
	last: () => FakeSocket;
	/** Answer the socket's `Sync` with the room's own state. */
	handshake: (socket: FakeSocket) => void;
	/** The status line. */
	status: () => HTMLElement;
	/** The part of it a screen reader is told about. */
	announced: () => string;
	/** The editor's title editable, or null while the editor is not in the DOM. */
	title: () => HTMLElement | null;
}

const open: View[] = [];

function mountView(
	options: {
		roomText?: string;
		roomTitle?: string;
		roomBlocks?: Array<{ id: string; text: string }>;
		hash?: string;
	} = {}
): View {
	const room = new Y.Doc();
	room.transact(() => {
		if (options.roomText !== undefined) room.getText('t').insert(0, options.roomText);
		if (options.roomTitle !== undefined) room.getText('title').insert(0, options.roomTitle);
		if (options.roomBlocks !== undefined) {
			const map = room.getMap('blocks');
			options.roomBlocks.forEach((one, i) => {
				const block = new Y.Map<unknown>();
				block.set('type', 'p');
				block.set('pos', `a${i}`);
				block.set('html', new Y.Text(one.text));
				map.set(one.id, block);
			});
		}
	});
	const sockets: FakeSocket[] = [];
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(LivePageView, {
		target: container,
		props: {
			id: 'abc-123',
			hash: options.hash ?? '',
			deps: {
				open: () => {
					const socket = new FakeSocket();
					sockets.push(socket);
					return socket;
				},
				// These tests never let a socket close without opening; if one ever does, this keeps
				// the check away from the real API.
				check: async (): Promise<CheckAnswer> => 'retry',
				loc: { protocol: 'https:', host: 'test.example' }
			}
		}
	});
	const view: View = {
		room,
		app,
		container,
		sockets,
		last: () => sockets[sockets.length - 1],
		handshake: (socket) => {
			const sync = clientFrame(socket.sent[0]);
			socket.serverSend(syncedFrame(room, sync.body));
		},
		status: () => {
			const el = container.querySelector<HTMLElement>('[data-status-line]');
			if (el === null) throw new Error('no status line');
			return el;
		},
		announced: () => container.querySelector('[role="status"]')?.textContent?.trim() ?? '',
		title: () => container.querySelector<HTMLElement>('[data-edit="title"]')
	};
	open.push(view);
	return view;
}

afterEach(() => {
	while (open.length > 0) {
		const view = open.pop() as View;
		void unmount(view.app);
		view.container.remove();
	}
});

describe('the open page', () => {
	it('before the room has spoken it shows only the connecting line; after it, the page, saved', async () => {
		// Mutation caught: the editor mounted regardless of `ready` — an empty page shows before the
		// room answers and invites typing it again beside the text that fills in a second later.
		const v = mountView({ roomText: 'kept by the room', roomTitle: 'Room title' });
		await tick();
		expect(v.status().textContent).toContain(m.page_status_connecting());
		expect(v.title()).toBeNull(); // no editor before the first `Synced`

		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		expect(v.status().textContent).toContain(m.page_status_saved());
		expect(v.announced()).toBe(''); // `Saved` / `Saving…` change on every keystroke: never announced
		const title = v.title();
		expect(title).not.toBeNull();
		expect(title?.textContent).toBe('Room title');
	});

	it('a stop keeps the shown editor, and signed-out offers the sign-in link and a reconnect', async () => {
		// Mutations caught: the editor bound to `synced` alone — every drop then takes the page away
		// from someone mid-edit; the link missing its `return_to`, target or rel (sign-in would not
		// come back, or the new tab could reach the opener); and a button that opens no socket.
		// The click goes through a stand-in for the session gate: Reconnect asks the gate, and this
		// stand-in answers by telling the pages again, as the real gate does once the same member is back.
		const gone = mountView({ roomText: 'x', roomTitle: 'T' });
		const first = gone.last();
		first.serverOpen();
		gone.handshake(first);
		await tick();
		first.serverClose(4404); // the room says: this page is in the trash
		await tick();
		expect(gone.status().textContent).toContain(m.page_status_gone());
		expect(gone.announced()).toBe(m.page_status_gone()); // a stop is announced
		expect(gone.title()).not.toBeNull(); // once shown, the editor stays shown

		const out = mountView({ roomText: 'x' });
		const second = out.last();
		second.serverOpen();
		out.handshake(second);
		await tick();
		second.serverClose(4401); // the session is over
		await tick();
		const line = out.status();
		expect(line.textContent).toContain(m.page_status_signed_out());
		const link = line.querySelector('a');
		expect(link).not.toBeNull();
		expect(link?.getAttribute('href')).toBe(`/sign-in?return_to=${encodeURIComponent('/p/abc-123')}`);
		expect(link?.getAttribute('target')).toBe('_blank');
		expect(link?.getAttribute('rel')).toBe('noopener');
		const button = line.querySelector('button');
		expect(button).not.toBeNull();
		expect(button?.textContent).toBe(m.page_reconnect());
		const releaseGate = onAskAgain(() => signedInAgain()); // the stand-in gate named above
		try {
			button?.click();
			expect(out.sockets.length).toBe(2); // the reconnect opens a new socket over the same page
		} finally {
			releaseGate();
		}
	});

	it('leaving warns only with something unsaved, and never for a move within the page', async () => {
		// Mutations caught: `navigation.cancel()` not called (a leave or a refused confirm goes, and the
		// tab's edits with it); the guard asking on a quiet tab or on a hash link; `confirm` yes
		// answered by staying.
		const v = mountView({ roomText: 'x' });
		const guard = guards[guards.length - 1];
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		const ask = vi.spyOn(window, 'confirm');
		try {
			const quiet = navigation('link', '/p/other');
			guard(quiet.nav);
			expect(quiet.cancelled).toBe(0);
			expect(ask).not.toHaveBeenCalled(); // nothing unsaved: nobody is asked

			socket.serverClose(1007); // refused: the tab holds what the room will not take
			await tick();
			const leave = navigation('leave', null);
			guard(leave.nav);
			expect(leave.cancelled).toBe(1); // the browser asks natively
			expect(ask).not.toHaveBeenCalled();

			const hash = navigation('link', '/p/abc-123#below');
			guard(hash.nav);
			expect(hash.cancelled).toBe(0); // the page stays open
			expect(ask).not.toHaveBeenCalled();

			ask.mockReturnValueOnce(false);
			const stay = navigation('link', '/p/other');
			guard(stay.nav);
			expect(stay.cancelled).toBe(1);
			ask.mockReturnValueOnce(true);
			const go = navigation('link', '/p/other');
			guard(go.nav);
			expect(go.cancelled).toBe(0);
			expect(ask).toHaveBeenCalledTimes(2);
		} finally {
			ask.mockRestore();
		}
	});

	it('a closed page stops answering for unsaved edits', async () => {
		// Mutation caught: the view not releasing its registration — a closed page that held an edit
		// keeps the session gate holding forever, and sign-out asks about a page that is gone.
		const v = mountView({ roomText: 'x' });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		socket.serverClose(1007); // refused: the tab holds what the room will not take
		await tick();
		expect(anyUnsaved()).toBe(true);
		const index = open.indexOf(v);
		open.splice(index, 1);
		await unmount(v.app);
		v.container.remove();
		expect(anyUnsaved()).toBe(false);
	});

	it('claims the open title only once the room has spoken, keeps it live, and lets it go', async () => {
		// Mutations caught: `openTitle.id` set at mount whatever the document's state — the tree's row
		// reads *Untitled* until the first sync, or for good if none ever comes; the title not kept
		// live, so a rename leaves the row on the old words; the id not let go on destroy, so the
		// sidebar keeps a dead page's row lit as the open one.
		const v = mountView({ roomText: 'x', roomTitle: 'Room title' });
		await tick();
		expect(openTitle.id).not.toBe('abc-123'); // before the first `Synced` the tree keeps the server's copy

		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		expect(openTitle.id).toBe('abc-123');
		expect(openTitle.title).toBe('Room title');

		// A peer renames the page: the room sends the change, and the row's title moves with it.
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(v.room));
		peer.transact(() => {
			const title = peer.getText('title');
			title.delete(0, title.length);
			title.insert(0, 'Renamed by a peer');
		});
		socket.serverSend(editFrame(Y.encodeStateAsUpdate(peer, Y.encodeStateVector(v.room))));
		await tick();
		expect(openTitle.id).toBe('abc-123');
		expect(openTitle.title).toBe('Renamed by a peer');

		const index = open.indexOf(v);
		open.splice(index, 1);
		await unmount(v.app);
		v.container.remove();
		expect(openTitle.id).toBeNull();
	});

	it('claims the open document once the room has spoken, and lets it go', async () => {
		// Mutation caught: the store never set, or never released.
		const v = mountView({ roomText: 'x', roomBlocks: [{ id: 'a', text: 'first' }] });
		await tick();
		expect(openDocument.id).toBeNull(); // before the first `Synced` there is no document to search

		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		expect(openDocument.id).toBe('abc-123');
		expect(openDocument.model?.blocks().map((one) => one.id)).toEqual(['a']); // the page's own model

		const index = open.indexOf(v);
		open.splice(index, 1);
		await unmount(v.app);
		v.container.remove();
		expect(openDocument.id).toBeNull();
		expect(openDocument.model).toBeNull();
	});

	it('a jump asked before the first sync reveals the block once the room has spoken', async () => {
		// Mutation caught: the jump run before the document shows — there is no row yet to flash,
		// and the ask is lost; the jump left pending after its page took it.
		toastStub.mockClear();
		blockJump.pending = null;
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }] });
		requestBlockJump('abc-123', 'b');
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const rowB = () => v.container.querySelector<HTMLElement>('.blk[data-id="b"]');
		await expect.poll(() => rowB()?.getAnimations().length ?? 0, { timeout: 5000 }).toBeGreaterThan(0);
		expect(blockJump.pending).toBeNull();

		// A block the page lacks: the member is told, and the jump is spent all the same.
		const firstIndex = open.indexOf(v);
		open.splice(firstIndex, 1);
		await unmount(v.app);
		v.container.remove();

		const bare = mountView({ roomBlocks: [{ id: 'a', text: 'first' }] });
		requestBlockJump('abc-123', 'gone');
		const second = bare.last();
		second.serverOpen();
		bare.handshake(second);
		await expect
			.poll(() => toastStub.mock.calls.map((call) => call[0]), { timeout: 5000 })
			.toContain(m.search_block_missing());
		expect(blockJump.pending).toBeNull();
	});

	it('a block link hash asks for the jump, and the row flashes once the room has spoken', async () => {
		// Mutation caught: the hash effect dropped — the copied `/p/<pageId>#<blockId>` link opens the
		// page and reveals nothing; the member is left on the top of the page.
		toastStub.mockClear();
		blockJump.pending = null;
		const blockId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
		const v = mountView({
			roomBlocks: [{ id: blockId, text: 'the linked block' }],
			hash: '#' + blockId
		});
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const row = () => v.container.querySelector<HTMLElement>(`.blk[data-id="${blockId}"]`);
		await expect.poll(() => row()?.getAnimations().length ?? 0, { timeout: 5000 }).toBeGreaterThan(0);
		expect(blockJump.pending).toBeNull();
		expect(toastStub).not.toHaveBeenCalled();
	});

	it('a hash that names no block asks for no jump and toasts nothing', async () => {
		// Mutation caught: `blockIdOf` bypassed — any hash requests a jump, and a slug like `#intro`
		// toasts "block missing" for a block that was never named.
		toastStub.mockClear();
		blockJump.pending = null;
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }], hash: '#intro' });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		await tick();
		await tick();
		expect(blockJump.pending).toBeNull();
		expect(toastStub).not.toHaveBeenCalled();
	});
});
