/**
 * The open page in real Chromium: the status line, the appearance of the editor, and what a stopped
 * connection offers — DOM behaviour jsdom would only imitate. The room is the fake of
 * `#lib/test-support/fake-room`; each test names the mutation it catches.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import { clientFrame, FakeSocket, syncedFrame } from '#lib/test-support/fake-room';
import * as m from '#lib/paraglide/messages.js';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';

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
	/** The editor's title editable, or null while the editor is not in the DOM. */
	title: () => HTMLElement | null;
}

const open: View[] = [];

function mountView(options: { roomText?: string; roomTitle?: string } = {}): View {
	const room = new Y.Doc();
	room.transact(() => {
		if (options.roomText !== undefined) room.getText('t').insert(0, options.roomText);
		if (options.roomTitle !== undefined) room.getText('title').insert(0, options.roomTitle);
	});
	const sockets: FakeSocket[] = [];
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(LivePageView, {
		target: container,
		props: {
			id: 'abc-123',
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
			const el = container.querySelector<HTMLElement>('[role="status"]');
			if (el === null) throw new Error('no status line');
			return el;
		},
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
		const title = v.title();
		expect(title).not.toBeNull();
		expect(title?.textContent).toBe('Room title');
	});

	it('a stop keeps the shown editor, and signed-out offers the sign-in link and a reconnect', async () => {
		// Mutations caught: the editor bound to `synced` alone — every drop then takes the page away
		// from someone mid-edit; the link missing its `return_to`, target or rel (sign-in would not
		// come back, or the new tab could reach the opener); and a button that opens no socket.
		const gone = mountView({ roomText: 'x', roomTitle: 'T' });
		const first = gone.last();
		first.serverOpen();
		gone.handshake(first);
		await tick();
		first.serverClose(4404); // the room says: this page is in the trash
		await tick();
		expect(gone.status().textContent).toContain(m.page_status_gone());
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
		button?.click();
		expect(out.sockets.length).toBe(2); // the reconnect opens a new socket over the same page
	});
});
