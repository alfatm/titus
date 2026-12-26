/**
 * The open page in real Chromium: the status line, the appearance of the editor, and what a stopped
 * connection offers — DOM behaviour jsdom would only imitate. The room is the fake of
 * `#lib/test-support/fake-room`; each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import * as Y from 'yjs';
import { userEvent } from 'vitest/browser';

import { api } from '#lib/api';
import { RpcClient, RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { focusAt } from '#lib/editor/editor-test-utils';
import { emojiFavicon } from '#lib/ui/favicon';
import { ICON_HEX } from '#lib/ui/page-icon';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { isNote, isRow } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import { closeExport, exportDialog } from '#lib/export/export-dialog.svelte';
import { pageMenu } from '#lib/shell/page-menu.svelte';
import { pageLock } from '#lib/shell/page-lock.svelte';
import { closeMenu, menuState, openMenu } from '#lib/ui/menu-state.svelte';
import { clientFrame, editFrame, FakeSocket, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { versionStamp } from '#lib/history/history';
import { blockJump, requestBlockJump } from '#lib/editor/block-jump.svelte';
import { provideMember } from '#lib/session/session.svelte';
import { anyUnsaved, onAskAgain, signedInAgain } from '#lib/session/unsaved';
import { openDocument } from './open-document.svelte';
import { openTitle } from './open-title.svelte';
import { requestTitleSelect, takeTitleSelect } from './title-select';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';
import type { TrashedDeps } from './trashed-page.svelte';

/** The navigation guards the views registered, newest last: SvelteKit's router is not here to call them. */
const guards = vi.hoisted(() => [] as ((navigation: unknown) => void)[]);
/** The navigation a block that was moved asks for. */
const gotoStub = vi.hoisted(() => vi.fn(async () => {}));
/** The address a database's tab puts the view it shows in. */
const replaceStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({
	beforeNavigate: (guard: (navigation: unknown) => void) => {
		guards.push(guard);
	},
	goto: gotoStub,
	replaceState: replaceStub
}));

/** The toast the view calls when the page holds no such block. */
const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** Where a block the page lacks went: the view asks it before telling the member the block is missing. */
const movedToStub = vi.hoisted(() =>
	vi.fn(async (_pageId: string, _blockId: string): Promise<{ pageId: string; blockId: string } | null> => null)
);
vi.mock('./block-forward', () => ({ movedTo: movedToStub }));

/** The system's file picker and the uploader, which the cover's upload goes through. */
const mediaStubs = vi.hoisted(() => ({ pickFile: vi.fn(), uploadAsset: vi.fn(), uploadLimit: vi.fn() }));
vi.mock('#lib/editor/media/pick', () => ({ pickFile: mediaStubs.pickFile }));
vi.mock('#lib/editor/media/upload', () => ({ uploadAsset: mediaStubs.uploadAsset, uploadLimit: mediaStubs.uploadLimit }));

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
	/** The cache the view's tree watch reads — the test seeds it to stand in for a restore elsewhere. */
	client: QueryClient;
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
/** The frame that sets the query client on context as `QueryClientProvider` does, and the member as the session
 * gate does, then renders the view under it: the browser project mounts with plain Svelte, so there is no `wrapper`,
 * the view's tree watch reads the client the test seeds, and its comments read the member. */
const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: 'u-1', name: 'U' }));
	(LivePageView as unknown as (anchor: unknown, props: Record<string, never>) => void)(
		anchor,
		props.viewProps as Record<string, never>
	);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const open: View[] = [];

function mountView(
	options: {
		roomText?: string;
		roomTitle?: string;
		/** The page's icon, as the room holds it. */
		roomIcon?: string;
		roomBlocks?: Array<{ id: string; text: string }>;
		/** The address's hash; a reader of reactive state stands for an address that changes. */
		hash?: string | (() => string);
		/** Answers the provider's `check()`; default: `'retry'`. */
		check?: () => Promise<CheckAnswer>;
		/** The deps of the trashed-page read, for a page the room calls gone. */
		trashed?: Partial<TrashedDeps>;
		/** The tree the page is read from before it mounts; default: one holding the page, an ordinary one. Null: no
		 * answer, so what the page is stays unknown. */
		tree?: unknown[] | null;
	} = {}
): View {
	const room = new Y.Doc();
	room.transact(() => {
		if (options.roomText !== undefined) room.getText('t').insert(0, options.roomText);
		if (options.roomTitle !== undefined) room.getText('title').insert(0, options.roomTitle);
		if (options.roomIcon !== undefined) room.getMap('page').set('icon', options.roomIcon);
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
	const client = testQueryClient();
	const tree = options.tree === undefined ? [pageRow()] : options.tree;
	if (tree !== null) client.setQueryData(api.pagesservice.tree.queryKey(), tree);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: {
			client,
			viewProps: {
				id: 'abc-123',
				get hash() {
					return typeof options.hash === 'function' ? options.hash() : (options.hash ?? '');
				},
				trashed: options.trashed,
				deps: {
					open: () => {
						const socket = new FakeSocket();
						sockets.push(socket);
						return socket;
					},
					// These tests never let a socket close without opening; if one ever does, this keeps
					// the check away from the real API.
					check: options.check ?? (async (): Promise<CheckAnswer> => 'retry'),
					loc: { protocol: 'https:', host: 'test.example' }
				}
			}
		}
	});
	const view: View = {
		room,
		app,
		container,
		client,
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

/** The page row as `get`, `restore` and the tree answer one; last edited by `editor`, by its creator without one. */
function pageRow(title = 'Gone title', editor?: string) {
	return {
		id: 'abc-123',
		position: 'a0',
		template: false,
		database: false,
		title,
		created_by: { id: 'u-1', name: 'U' },
		edited_by: editor === undefined ? { id: 'u-1', name: 'U' } : { id: `u-${editor}`, name: editor },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

/** The deps of a gone page read: `get` answers the page, one version holds the title and the one
 * block `a0`, with what `more` adds, and `restore` (given one) answers with it. */
function trashedDeps(
	restore?: NonNullable<TrashedDeps['restore']>,
	more?: (blocks: Y.Map<unknown>) => void
): Partial<TrashedDeps> {
	const title = 'Gone title';
	const text = 'from the version';
	const doc = new Y.Doc();
	doc.transact(() => {
		doc.getText('title').insert(0, title);
		const block = new Y.Map<unknown>();
		block.set('type', 'p');
		block.set('pos', 'a0');
		block.set('html', new Y.Text(text));
		doc.getMap('blocks').set('a0', block);
		more?.(doc.getMap('blocks'));
	});
	const bytes = Y.encodeStateAsUpdate(doc);
	let raw = '';
	for (const byte of bytes) raw += String.fromCharCode(byte);
	return {
		get: async () => pageRow(),
		history: {
			list: async () => ({
				versions: [
					{
						seq: 7,
						first_seq: 7,
						started_at: '2026-12-18T00:00:00.000Z',
						ended_at: '2026-12-18T00:00:00.000Z',
						authors: [{ id: 'u-1', name: 'U' }]
					}
				],
				next: null
			}),
			get: async () => ({ seq: 7, update: btoa(raw) })
		},
		restore: restore ?? (async () => pageRow('Restored page'))
	};
}

/** A backlinks answer for the page: one block of another page links here. */
function seedBacklinks(v: View): void {
	v.client.setQueryData(api.pagesservice.backlinks.queryKey({ id: 'abc-123' }), {
		links: [{ page: { ...pageRow('Elsewhere'), id: 'other-1' }, block_id: 'b-1', text: 'see abc' }],
		total: 1,
		pages: 1
	});
}

/** A comments answer for the page: one open thread on block `blockId`. */
function seedComments(v: View, blockId: string): void {
	v.client.setQueryData(api.commentsservice.list.queryKey({ id: 'abc-123' }), [
		{
			id: 't-1',
			block_id: blockId,
			comments: [
				{ id: 'c-1', author: { id: 'u-2', name: 'Grace' }, body: 'look here', mentions: [], created_at: '2026-12-18T00:00:00.000Z' }
			]
		}
	]);
}

/** The banner the view stands for a page in the trash. */
function bannerOf(v: View): HTMLElement | null {
	return v.container.querySelector<HTMLElement>('.trash-banner');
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

	it('the status line is not printed', async () => {
		// Mutation caught: the print rule dropped — *Saved* or *Offline* printed above the page's title. The
		// print media cannot be switched on here, so the page's own print rules are read for one that hides it.
		const v = mountView({ roomText: 'kept by the room', roomTitle: 'Room title' });
		await tick();
		const line = v.status();
		const hidden = [...document.styleSheets].some((sheet) => {
			let rules: CSSRuleList;
			try {
				rules = sheet.cssRules;
			} catch {
				return false;
			}
			return [...rules].some(
				(rule) =>
					rule instanceof CSSMediaRule &&
					rule.media.mediaText === 'print' &&
					[...rule.cssRules].some(
						(inner) =>
							inner instanceof CSSStyleRule &&
							line.matches(inner.selectorText) &&
							inner.style.display === 'none'
					)
			);
		});
		expect(hidden).toBe(true);
	});

	it('a stop keeps the shown editor, and signed-out offers the sign-in link and a reconnect', async () => {
		// Mutations caught: the editor bound to `synced` alone — every drop then takes the page away
		// from someone mid-edit; the banner missing mid-edit, its words not announced in the status
		// span; the link missing its `return_to`, target or rel (sign-in would not come back, or the
		// new tab could reach the opener); and a button that opens no socket.
		// The click goes through a stand-in for the session gate: Reconnect asks the gate, and this
		// stand-in answers by telling the pages again, as the real gate does once the same member is back.
		const gone = mountView({ roomText: 'x', roomTitle: 'T', trashed: trashedDeps() });
		const first = gone.last();
		first.serverOpen();
		gone.handshake(first);
		await tick();
		first.serverClose(4404); // the room says: this page is in the trash
		await expect.poll(() => bannerOf(gone), { timeout: 5000 }).not.toBeNull(); // the probe answers: trashed
		expect(gone.announced()).toContain(m.page_in_trash_editing());
		expect(gone.status().textContent).not.toContain(m.page_status_gone());
		expect(gone.title()).not.toBeNull(); // once shown, the editor stays shown
		expect(gone.title()?.getAttribute('contenteditable')).toBe('plaintext-only'); // and stays editable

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

	it('a name picked and not told is kept when the page is closed, and sent by the next page', async () => {
		// Mutations caught: `close` not called on destroy (no last try); the pick lost with the page instead of kept
		// under the member who picked; the kept pick not sent by the next page; the call sent under another page's id or
		// the cell's key; the pick told through nothing at all.
		const MENTION = '/v1/api/pages/block/mention/create';
		const P = '33333333-3333-4333-8333-333333333333';
		const sent: Array<{ path: string; input: unknown }> = [];
		const lostCall = async (path: string, input: unknown): Promise<never> => {
			sent.push({ path, input });
			throw new TypeError('network down');
		};
		const spy = vi.spyOn(RpcClient.prototype, 'call').mockImplementation(lostCall);
		const told = (): number => sent.filter((one) => one.path === MENTION).length;
		const notTold = m.mention_not_told({ names: 'Ann' });
		queryClient.setQueryData(api.pagesservice.tree.queryKey(), []);
		queryClient.setQueryData(api.membersservice.list.queryKey(), [{ id: P, name: 'Ann', email: 'ann@x.y' }]);
		toastStub.mockClear();
		const host = mount(MenuHost, { target: document.body });
		try {
			const v = mountView({ roomTitle: 'T', roomBlocks: [{ id: 'b-1', text: '' }] });
			const socket = v.last();
			socket.serverOpen();
			v.handshake(socket);
			const text = (): HTMLElement | null => v.container.querySelector<HTMLElement>('.blk[data-id="b-1"] .txt');
			await expect.poll(text, { timeout: 5000 }).not.toBeNull();
			const user = userEvent.setup();
			await focusAt(user, text() as HTMLElement, 0);
			await user.keyboard('@an');
			await expect.poll(() => document.querySelector('.menu[data-slot="menu-content"] .item')).not.toBeNull();
			await user.keyboard('{Enter}');
			await expect.poll(told).toBe(1);
			expect(sent.find((one) => one.path === MENTION)?.input).toEqual({
				page_id: 'abc-123',
				block_id: 'b-1',
				member_id: P
			});
			await tick();
			expect(toastStub).not.toHaveBeenCalledWith(notTold); // lost once: it waits, nobody is told of it yet

			open.splice(open.indexOf(v), 1);
			await unmount(v.app);
			v.container.remove();
			await expect.poll(told).toBe(2); // the last try, at the close
			const kept = `titus:mention-pick:u-1:abc-123:b-1:${P}`;
			await expect.poll(() => localStorage.getItem(kept)).not.toBeNull();
			expect(toastStub).not.toHaveBeenCalledWith(notTold); // kept, so nobody is said to be missed

			spy.mockImplementation(async (path: string, input: unknown) => {
				sent.push({ path, input });
				// the tree and the templates are lists: the page reads where it stands from them
				return path.endsWith('/api/pages/templates') || path.endsWith('/api/pages/tree') ? [] : {};
			});
			mountView({ roomTitle: 'T' }); // the member's next page
			await expect.poll(told).toBe(3);
			expect(sent.filter((one) => one.path === MENTION)[2]?.input).toEqual({
				page_id: 'abc-123',
				block_id: 'b-1',
				member_id: P
			});
			await expect.poll(() => localStorage.getItem(kept)).toBeNull();
		} finally {
			spy.mockRestore();
			localStorage.clear();
			void unmount(host);
			queryClient.removeQueries({ queryKey: api.pagesservice.tree.queryKey() });
			queryClient.removeQueries({ queryKey: api.membersservice.list.queryKey() });
		}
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

		// A block the page lacks and no move took: the member is told, and the jump is spent all the same.
		movedToStub.mockImplementation(async () => null);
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

	it('a jump to a block that was moved goes where it went, replacing the address', async () => {
		// Mutations caught: the forward asked but not followed (the member told the block is missing); the
		// address pushed instead of replaced (Back returning to the dead link); the jump not handed to the page
		// it went to.
		toastStub.mockClear();
		gotoStub.mockClear();
		blockJump.pending = null;
		movedToStub.mockImplementation(async () => ({ pageId: 'p-2', blockId: 'b-2' }));
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }] });
		requestBlockJump('abc-123', 'moved-away');
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => gotoStub.mock.calls.length, { timeout: 5000 }).toBe(1);
		expect(movedToStub).toHaveBeenCalledWith('abc-123', 'moved-away');
		expect(gotoStub).toHaveBeenCalledWith('/p/p-2#b-2', { replaceState: true });
		expect(blockJump.pending).toMatchObject({ pageId: 'p-2', blockId: 'b-2' });
		expect(toastStub).not.toHaveBeenCalled();
		blockJump.pending = null;
	});

	it('a late answer about a moved block does nothing once the view has gone', async () => {
		// Mutation caught: a late answer pulling the member back to where the block went, or toasting, after
		// they left the page.
		toastStub.mockClear();
		gotoStub.mockClear();
		blockJump.pending = null;
		let answer: (went: { pageId: string; blockId: string } | null) => void = () => {};
		movedToStub.mockImplementation(
			() =>
				new Promise<{ pageId: string; blockId: string } | null>((resolve) => {
					answer = resolve;
				})
		);
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }] });
		requestBlockJump('abc-123', 'moved-away');
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => movedToStub.mock.calls.length, { timeout: 5000 }).toBeGreaterThan(0);
		open.splice(open.indexOf(v), 1);
		await unmount(v.app);
		v.container.remove();
		answer({ pageId: 'p-2', blockId: 'b-2' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gotoStub).not.toHaveBeenCalled();
		expect(toastStub).not.toHaveBeenCalled();
		expect(blockJump.pending).toBeNull();
	});

	it('a page asked for opens with its whole title selected', async () => {
		// Mutations caught: the title focused without its text selected (typing would add to the name,
		// not replace it); the request read before the document shows (no title yet: the ask is spent on
		// nothing).
		const v = mountView({ roomText: 'x', roomTitle: 'Plan' });
		requestTitleSelect('abc-123');
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title() !== null && document.activeElement === v.title(), { timeout: 5000 }).toBe(true);
		expect(document.getSelection()?.toString()).toBe('Plan');
	});

	it('a page nobody asked for leaves the focus where it was', async () => {
		// Mutation caught: every page opening with its title selected, asked or not.
		takeTitleSelect('abc-123'); // spends any request an earlier test left standing
		const v = mountView({ roomText: 'x', roomTitle: 'Plan' });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(document.activeElement).not.toBe(v.title());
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

	it('a block link waits for the page to be known an ordinary one, and is not called missing meanwhile', async () => {
		// Mutation caught: the jump taken as soon as the room has spoken, while a row's page (in no tree) draws no block yet
		// — the link would say the block is missing.
		toastStub.mockClear();
		blockJump.pending = null;
		const blockId = '6ba7b810-9dad-11d1-80b4-00c04fd430ca';
		const v = mountView({ roomBlocks: [{ id: blockId, text: 'the linked block' }], hash: '#' + blockId, tree: null });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.container.querySelector('[data-edit="title"]')).not.toBeNull();
		await tick();
		expect(blockJump.pending).not.toBeNull();
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]);
		const row = () => v.container.querySelector<HTMLElement>(`.blk[data-id="${blockId}"]`);
		await expect.poll(() => row()?.getAnimations().length ?? 0, { timeout: 5000 }).toBeGreaterThan(0);
		expect(toastStub).not.toHaveBeenCalled();
	});

	it("a search hit on the open page, then the same block's address typed by hand, reveals the block again", async () => {
		// Mutation caught: the hand-typed hash taken for the one that follows the jump already made (a search hit on the
		// open page changes no address, so no hash follows it), revealing nothing.
		toastStub.mockClear();
		blockJump.pending = null;
		const blockId = '6ba7b810-9dad-11d1-80b4-00c04fd430c9';
		const address = new SvelteMap<string, string>([['hash', '']]);
		const v = mountView({
			roomBlocks: [{ id: 'a', text: 'first' }, { id: blockId, text: 'the found block' }],
			hash: () => address.get('hash') ?? ''
		});
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const row = () => v.container.querySelector<HTMLElement>(`.blk[data-id="${blockId}"]`);
		await expect.poll(row, { timeout: 5000 }).not.toBeNull();
		requestBlockJump('abc-123', blockId); // the search dialog's hit in *In current page*
		await expect.poll(() => row()?.getAnimations().length ?? 0, { timeout: 5000 }).toBeGreaterThan(0);
		await expect.poll(() => row()?.getAnimations().length ?? 0, { timeout: 5000 }).toBe(0);
		address.set('hash', '#' + blockId); // typed by hand: no `goto` behind it
		await expect.poll(() => row()?.getAnimations().length ?? 0, { timeout: 5000 }).toBeGreaterThan(0);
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

	it('opened while gone: the banner, the newest version read-only', async () => {
		// Mutations caught: the page shown with today's line only (no content, no way back); the
		// banner's words not announced (a filled `role="status"` node arriving — screen readers often
		// skip that); the version drawn editable (typing into a page the room refuses); the read run
		// for a page that never went gone; the backlinks bar given to the read-only version too.
		const v = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		seedBacklinks(v); // other pages link here: still no bar over the trash's read-only version
		v.last().serverClose(1006); // never opened: `check()` decides — and answers `gone`
		await expect.poll(() => bannerOf(v), { timeout: 5000 }).not.toBeNull();
		expect(bannerOf(v)?.querySelector('button')?.textContent).toBe(m.page_restore());
		expect(v.announced()).toContain(m.page_in_trash());
		const title = v.container.querySelector<HTMLElement>('[data-edit="title"]');
		expect(title?.textContent).toBe('Gone title');
		expect(title?.getAttribute('contenteditable')).toBe('false'); // read-only, as the history preview
		const blk = v.container.querySelector<HTMLElement>('.blk[data-id="a0"]');
		expect(blk?.textContent).toContain('from the version');
		expect(v.status().textContent).not.toContain(m.page_status_gone()); // the banner took its place
		expect(v.container.querySelector('.bl-tool')).toBeNull(); // the bar is the live editor's only
		expect(v.container.querySelector('.backlinks')).toBeNull();
	});

	it("the trash banner's Restore is not printed", async () => {
		// Mutation caught: the banner left out of the print rule — *Restore* printed under a trashed page's
		// status line, which no longer prints. Read the way the status line's own print test reads it.
		const v = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		v.last().serverClose(1006);
		await expect.poll(() => bannerOf(v), { timeout: 5000 }).not.toBeNull();
		const banner = bannerOf(v)!;
		const hidden = [...document.styleSheets].some((sheet) => {
			let rules: CSSRuleList;
			try {
				rules = sheet.cssRules;
			} catch {
				return false;
			}
			return [...rules].some(
				(rule) =>
					rule instanceof CSSMediaRule &&
					rule.media.mediaText === 'print' &&
					[...rule.cssRules].some(
						(inner) => inner instanceof CSSStyleRule && banner.matches(inner.selectorText) && inner.style.display === 'none'
					)
			);
		});
		expect(hidden).toBe(true);
	});

	it('a page row in a trashed page is named by the tree', async () => {
		// Mutation caught: the trash's editor given no `ops` (the row reads *Loading…* for good).
		const treeKey = api.pagesservice.tree.queryKey();
		queryClient.setQueryData(treeKey, [{ ...pageRow('Elsewhere'), id: 'other-1' }]);
		const deps = trashedDeps(undefined, (blocks) => {
			const row = new Y.Map<unknown>();
			row.set('type', 'page');
			row.set('pos', 'a1');
			row.set('page', 'other-1');
			blocks.set('a1', row);
		});
		const v = mountView({ check: async () => 'gone', trashed: deps });
		v.last().serverClose(1006); // never opened: `check()` decides — and answers `gone`
		await expect.poll(() => v.container.querySelector('.plink .label')?.textContent, { timeout: 5000 }).toBe('Elsewhere');
		queryClient.removeQueries({ queryKey: treeKey });
	});

	it('the live page shows Backlinks N above its title', async () => {
		// Mutation caught: the bar never handed to the live editor (no `headTools`), or drawn outside the page head.
		const v = mountView({ roomText: 'x', roomTitle: 'Plan' });
		seedBacklinks(v);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.container.querySelector('.page-head .page-tools .bl-tool'), { timeout: 5000 }).not.toBeNull();
		expect(v.container.querySelector('.bl-tool')?.textContent?.trim()).toBe(m.backlinks_count({ count: 1 }));
	});

	it('a block another page links to shows its count on the live page', async () => {
		// Mutation caught: the backlinks by block never handed to the live editor (no `blockRefs`).
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }] });
		v.client.setQueryData(api.pagesservice.backlinks.queryKey({ id: 'abc-123' }), {
			links: [{ page: { ...pageRow('Elsewhere'), id: 'other-1' }, block_id: 'b-1', text: 'see b', target_block_id: 'b' }],
			total: 1,
			pages: 1
		});
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const badge = () => v.container.querySelector<HTMLElement>('.blk[data-id="b"] .refs-badge');
		await expect.poll(() => badge()?.querySelector('span')?.textContent, { timeout: 5000 }).toBe('1');
		expect(v.container.querySelector('.blk[data-id="a"] .refs-badge')).toBeNull();
	});

	it("a block's list of references is walked by keyboard once opened by it; opened by mouse it keeps the caret", async () => {
		// Mutations caught: the badge out of the Tab order, or the list opened by the keyboard leaving the focus outside
		// (its rows unreachable); the arrows not walking the rows; closing not giving the focus back to the badge; a
		// mouse opening taking the focus from the caret.
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }] });
		v.client.setQueryData(api.pagesservice.backlinks.queryKey({ id: 'abc-123' }), {
			links: [
				{ page: { ...pageRow('One'), id: 'other-1' }, block_id: 'b-1', text: 'see b', target_block_id: 'b' },
				{ page: { ...pageRow('Two'), id: 'other-2' }, block_id: 'b-2', text: 'and b', target_block_id: 'b' }
			],
			total: 2,
			pages: 1
		});
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const badge = () => v.container.querySelector<HTMLElement>('.blk[data-id="b"] .refs-badge');
		await expect.poll(badge, { timeout: 5000 }).not.toBeNull();
		const rows = () => [...document.querySelectorAll<HTMLElement>('.refs-pop a.ref')];
		const user = userEvent.setup();
		expect(badge()?.tabIndex).toBe(0);
		badge()?.focus();
		await user.keyboard('{Enter}');
		await expect.poll(() => rows().length).toBe(2);
		await expect.poll(() => document.activeElement).toBe(rows()[0]);
		await user.keyboard('{ArrowDown}');
		expect(document.activeElement).toBe(rows()[1]);
		await user.keyboard('{ArrowDown}');
		expect(document.activeElement).toBe(rows()[0]);
		await user.keyboard('{End}');
		expect(document.activeElement).toBe(rows()[1]);
		await user.keyboard('{Escape}');
		await expect.poll(() => rows().length).toBe(0);
		await expect.poll(() => document.activeElement).toBe(badge());

		const text = v.container.querySelector<HTMLElement>('.blk[data-id="a"] .txt') as HTMLElement;
		await focusAt(user, text, 2);
		await user.click(badge() as HTMLElement);
		await expect.poll(() => rows().length).toBe(2);
		await tick();
		expect(document.activeElement).toBe(text);
	});

	it("a block's comments show on the live page and in the trash, there to be read only", async () => {
		// Mutations caught: the prop missing on either editor; `ops` handed to the trash.
		const v = mountView({ roomBlocks: [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }] });
		seedComments(v, 'b');
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const liveBadge = () => v.container.querySelector<HTMLElement>('.blk[data-id="b"] .cm-badge');
		await expect.poll(() => liveBadge()?.querySelector('span')?.textContent, { timeout: 5000 }).toBe('1');
		expect(v.container.querySelector('.blk[data-id="a"] .cm-badge')).toBeNull();

		const gone = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		seedComments(gone, 'a0');
		gone.last().serverClose(1006); // never opened: `check()` decides — and answers `gone`
		const goneBadge = () => gone.container.querySelector<HTMLElement>('.blk[data-id="a0"] .cm-badge');
		await expect.poll(goneBadge, { timeout: 5000 }).not.toBeNull();
		goneBadge()?.click();
		const pop = () => document.querySelector<HTMLElement>('.comments-pop');
		await expect.poll(pop).not.toBeNull();
		expect(pop()?.querySelector('.cm-text')?.textContent).toBe('look here');
		expect(pop()?.querySelector('textarea')).toBeNull();
	});

	it('Restore clicked: the id of the page goes, and the provider rejoins on a new socket', async () => {
		// Mutations caught: Restore doing nothing (the page stays trashed, its kept edits unsaved);
		// the provider not resuming after the restore (the room never takes the kept edits back);
		// another page id sent.
		const sent: Array<{ id: string }> = [];
		const v = mountView({
			check: async () => 'gone',
			trashed: trashedDeps(async (input) => {
				sent.push(input);
				return pageRow('Restored page');
			})
		});
		v.last().serverClose(1006);
		await expect.poll(() => bannerOf(v)?.querySelector('button'), { timeout: 5000 }).not.toBeNull();
		const button = bannerOf(v)?.querySelector('button');
		expect(button?.textContent).toBe(m.page_restore());
		button?.click();
		expect(sent).toEqual([{ id: 'abc-123' }]);
		await expect.poll(() => v.sockets.length, { timeout: 5000 }).toBe(2); // the provider resumed: a new socket
	});

	it('gone mid-edit: the typed text stays in an editable editor, under the banner', async () => {
		// Mutations caught: the gone page taking the editor away mid-edit (the kept edits vanish from
		// sight); the read-only version model swapped into the open editor; the banner missing; the
		// edits-matter words missing from the announcement (the plain trash line mid-edit would drop
		// the one warning that the edits are not stored).
		const v = mountView({ roomTitle: 'Room title', trashed: trashedDeps() });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		const title = v.title();
		expect(title).not.toBeNull();
		title?.focus();
		const sel = document.getSelection();
		const range = document.createRange();
		range.selectNodeContents(title as HTMLElement);
		range.collapse(false);
		sel?.removeAllRanges();
		sel?.addRange(range);
		document.execCommand('insertText', false, ' typed');
		await tick();
		expect(v.title()?.textContent).toBe('Room title typed');

		socket.serverClose(4404); // the room says: this page is in the trash
		await expect.poll(() => bannerOf(v)?.querySelector('button'), { timeout: 5000 }).not.toBeNull();
		expect(v.announced()).toContain(m.page_in_trash_editing());
		expect(v.title()?.textContent).toBe('Room title typed'); // the editor as it was
		expect(v.title()?.getAttribute('contenteditable')).toBe('plaintext-only'); // still editable
	});

	it('gone mid-edit with the page deleted for good: the gone line only, the editor kept', async () => {
		// Mutations caught: the deleted page dressed as trashed (a banner whose Restore can only
		// fail); every probe failure read as trashed (the way back over a page gone for good); the
		// editor taken away or frozen with it.
		let probed = false;
		const v = mountView({
			roomTitle: 'Room title',
			trashed: {
				get: async () => {
					probed = true;
					throw new RpcError(404, [{ code: 'not_found' }]);
				}
			}
		});
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		const title = v.title();
		expect(title).not.toBeNull();
		title?.focus();
		const sel = document.getSelection();
		const range = document.createRange();
		range.selectNodeContents(title as HTMLElement);
		range.collapse(false);
		sel?.removeAllRanges();
		sel?.addRange(range);
		document.execCommand('insertText', false, ' typed');
		await tick();
		expect(v.title()?.textContent).toBe('Room title typed');

		socket.serverClose(4404); // the room says: this page is in the trash — for good
		await expect.poll(() => probed, { timeout: 5000 }).toBe(true);
		await tick();
		expect(bannerOf(v)).toBeNull();
		expect(v.announced()).toContain(m.page_status_gone());
		expect(v.title()?.textContent).toBe('Room title typed'); // the editor as it was
		expect(v.title()?.getAttribute('contenteditable')).toBe('plaintext-only'); // still editable
	});

	it('Restore stands disabled while its call is on its way, so a second click sends nothing', async () => {
		// Mutation caught: `disabled={restoring}` dropped and the `restoring` guard in `restoreNow` gone with it
		// (a double click sends two restores, and the second one's answer reconnects a second time).
		const sent: Array<{ id: string }> = [];
		let answer: (() => void) | undefined;
		const v = mountView({
			check: async () => 'gone',
			trashed: trashedDeps(async (input) => {
				sent.push(input);
				await new Promise<void>((resolve) => { answer = resolve; });
				return pageRow('Restored page');
			})
		});
		v.last().serverClose(1006);
		await expect.poll(() => bannerOf(v)?.querySelector('button'), { timeout: 5000 }).not.toBeNull();
		const button = bannerOf(v)?.querySelector<HTMLButtonElement>('button');
		button?.click();
		await tick();
		expect(button?.disabled).toBe(true);
		button?.click();
		button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(sent).toEqual([{ id: 'abc-123' }]);
		answer?.();
		await expect.poll(() => v.sockets.length, { timeout: 5000 }).toBe(2);
		expect(sent).toHaveLength(1);
	});

	it('gone mid-edit with the read failing: the banner keeps the way back, and the page is probed once', async () => {
		// Mutations caught: the banner's gate narrowed to `probeState === 'trashed'` (a failed read takes the
		// way back down, though the page may well stand in the trash); the probe run again as the member goes
		// on typing under the banner (a `get` per render instead of one per `gone` stop).
		let probes = 0;
		const v = mountView({
			roomTitle: 'Room title',
			trashed: {
				get: async () => {
					probes += 1;
					throw new Error('the api is down');
				}
			}
		});
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await tick();
		socket.serverClose(4404);
		await expect.poll(() => bannerOf(v)?.querySelector('button'), { timeout: 5000 }).not.toBeNull();
		expect(v.announced()).toContain(m.page_in_trash_editing());
		const title = v.title() as HTMLElement;
		title.focus();
		const range = document.createRange();
		range.selectNodeContents(title);
		range.collapse(false);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		document.execCommand('insertText', false, ' more');
		await tick();
		document.execCommand('insertText', false, ' words');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(v.title()?.textContent).toBe('Room title more words');
		expect(probes).toBe(1);
		expect(bannerOf(v)).not.toBeNull();
	});

	it('the tab icon is the emoji at once, a named icon once drawn, and none for a name the set lacks', async () => {
		// Mutation caught: the `<link rel="icon">` never set (the tab keeps the app's icon on every page); a
		// named icon handed to `emojiFavicon` (an empty href, a broken tab icon); an unknown name drawn as a
		// blank icon instead of leaving the default.
		// The page's own link: the test runner's frame wears an icon link of its own, a plain path.
		const iconHref = (): string | null =>
			[...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')]
				.map((link) => link.getAttribute('href') ?? '')
				.find((href) => href.startsWith('data:')) ?? null;
		async function opened(icon: string): Promise<View> {
			const v = mountView({ roomTitle: 'Iconned', roomIcon: icon });
			const socket = v.last();
			socket.serverOpen();
			v.handshake(socket);
			await expect.poll(() => v.title() !== null).toBe(true);
			return v;
		}
		async function close(v: View): Promise<void> {
			open.splice(open.indexOf(v), 1);
			await unmount(v.app);
			v.container.remove();
		}
		const emoji = await opened('🚀');
		await expect.poll(iconHref).toBe(emojiFavicon('🚀'));
		await close(emoji);
		expect(iconHref()).toBeNull();

		const named = await opened('icon:rocket:red');
		await expect.poll(iconHref, { timeout: 5000 }).not.toBeNull();
		const href = decodeURIComponent(iconHref() ?? '');
		expect(href.startsWith('data:image/svg+xml,<svg')).toBe(true);
		expect(href).toContain(ICON_HEX.red[0]);
		await close(named);

		const unknown = await opened('icon:no-such-icon-anywhere');
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(iconHref()).toBeNull();
		await close(unknown);
	});

	it('a failed restore leaves the banner standing and opens no socket', async () => {
		// Mutations caught: a failed restore answering `restored` (the provider reconnects to a page
		// still in the trash, and the banner comes down over it); the failure un-toasted.
		toastStub.mockClear();
		const v = mountView({
			check: async () => 'gone',
			trashed: trashedDeps(async () => {
				throw new Error('the restore api is down');
			})
		});
		v.last().serverClose(1006); // never opened: `check()` decides — and answers `gone`
		await expect.poll(() => bannerOf(v)?.querySelector('button'), { timeout: 5000 }).not.toBeNull();
		bannerOf(v)?.querySelector('button')?.click();
		await expect
			.poll(() => toastStub.mock.calls.map((call) => call[0]), { timeout: 5000 })
			.toContain(m.toast_restore_failed());
		expect(v.sockets.length).toBe(1); // no new socket: nothing was restored
		expect(bannerOf(v)).not.toBeNull(); // the banner stands for another click
	});

	it('restored elsewhere: the tree shows the page again, and the tab rejoins once', async () => {
		// Mutations caught: the tree not watched (a restore made elsewhere — the dialog, another
		// member — leaves the open tab saying "in the trash" until someone clicks Restore); another
		// socket per tree answer.
		const v = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		v.last().serverClose(1006); // never opened: `check()` decides — and answers `gone`
		await expect.poll(() => bannerOf(v), { timeout: 5000 }).not.toBeNull();
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]); // another member restored it
		await expect.poll(() => v.sockets.length, { timeout: 5000 }).toBe(2); // the tab rejoined
	});

	it('restored elsewhere: a tree answer from before the gone stop neither rejoins nor spends the rejoin', async () => {
		// Mutations caught: every tree answer read, whenever it was fetched — a cache that still holds the
		// page (it has not seen the trashing) rejoins at once, the stop answers gone again, and the one
		// rejoin is spent before the real restore (or, without the once, the tab loops sockets).
		const v = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]); // the sidebar's cache, before the trashing
		await new Promise((resolve) => setTimeout(resolve, 5));
		v.last().serverClose(1006);
		await expect.poll(() => bannerOf(v), { timeout: 5000 }).not.toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(v.sockets.length).toBe(1); // the stale answer is not a restore
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]); // a fresh answer: restored elsewhere
		await expect.poll(() => v.sockets.length, { timeout: 5000 }).toBe(2);
	});
	it("the line under the title tells the tree's last edit, and follows a new answer", async () => {
		// Mutations caught: the line read once and never again (a later edit by someone else never shows);
		// the creator shown instead of the last editor.
		const v = mountView({ roomText: 'x', roomTitle: 'Plan' });
		const row = pageRow('Plan', 'Bea');
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [row]);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.container.querySelector('[data-page-meta]'), { timeout: 5000 }).not.toBeNull();
		const time = versionStamp(row.edited_at, new Date(), getLocale());
		const line = v.container.querySelector('[data-page-meta]');
		expect(line?.textContent).toBe(m.page_last_edited({ time, name: 'Bea' }));
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow('Plan', 'Cy')]); // a refetch: Cy edited since
		await expect
			.poll(() => v.container.querySelector('[data-page-meta]')?.textContent, { timeout: 5000 })
			.toBe(m.page_last_edited({ time, name: 'Cy' }));
	});

	it('the line follows the clock: past New Year it words an edit of the old year with its year', async () => {
		// Mutation caught: the present day read once when the tree answered (the line goes on leaving the
		// year out after midnight); no timer re-armed after the first midnight. Only `Date` is faked, so the
		// view's midnight timer is a real one, armed for a tenth of a second ahead.
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59, 900));
			const v = mountView({ roomText: 'x', roomTitle: 'Plan' });
			const row = pageRow('Plan', 'Bea');
			v.client.setQueryData(api.pagesservice.tree.queryKey(), [row]);
			const socket = v.last();
			socket.serverOpen();
			v.handshake(socket);
			const before = m.page_last_edited({ time: versionStamp(row.edited_at, new Date(), getLocale()), name: 'Bea' });
			await expect.poll(() => v.container.querySelector('[data-page-meta]')?.textContent, { timeout: 5000 }).toBe(before);
			vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 1));
			const after = m.page_last_edited({ time: versionStamp(row.edited_at, new Date(), getLocale()), name: 'Bea' });
			expect(after).not.toBe(before); // the stamp gains its year
			await expect.poll(() => v.container.querySelector('[data-page-meta]')?.textContent, { timeout: 5000 }).toBe(after);
		} finally {
			vi.useRealTimers();
		}
	});

	it('no line while the tree does not hold the page', async () => {
		// Mutation caught: an empty line, or one reading `undefined`, drawn before the tree has answered.
		const v = mountView({ roomText: 'x', roomTitle: 'Plan', tree: null });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		expect(v.container.querySelector('[data-page-meta]')).toBeNull();
	});

	it('a page opened in the trash shows no line', async () => {
		// Mutation caught: the read-only editor of a page opened while gone given the line too.
		const v = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow('Gone title', 'Bea')]); // a cache from before the trashing
		await new Promise((resolve) => setTimeout(resolve, 5));
		v.last().serverClose(1006); // never opened: `check()` decides — and answers `gone`
		await expect.poll(() => v.title()?.textContent, { timeout: 5000 }).toBe('Gone title');
		expect(v.title()?.getAttribute('contenteditable')).toBe('false'); // the read-only version is what shows
		expect(v.container.querySelector('[data-page-meta]')).toBeNull();
	});

	it('the ⋯ offers Copy as Markdown and Export…', async () => {
		// Mutation caught: an old download or print row left beside *Export…*; *Export…* opening the dialog on another
		// page, or offered before the document has arrived.
		const v = mountView({ roomTitle: 'Room title' });
		await tick();
		const rows = (): MenuItemData[] => (pageMenu.entries?.() ?? []).filter(isRow);
		const exportRow = (): MenuItemData | undefined => rows().find((row) => row.label === m.tree_export());
		expect(exportRow()?.disabled).toBe(true);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		expect(rows().map((row) => row.label)).toEqual([
			m.page_font_default(),
			m.page_font_serif(),
			m.page_font_mono(),
			m.page_small_text(),
			m.page_full_width(),
			m.page_lock(),
			m.comments_title(),
			m.page_copy_markdown(),
			m.tree_export(),
			m.history_menu_open(),
			m.history_menu_name()
		]);
		expect(exportRow()?.disabled).toBe(false);
		expect(exportRow()?.hint).toBe('Markdown · HTML · PDF');
		exportRow()?.action?.();
		expect(exportDialog.open).toBe(true);
		expect(exportDialog.pageId).toBe('abc-123');
		closeExport();
	});

	it('the ⋯ ends with how long the page is, and who made and last edited it, read as it opens', async () => {
		// Mutation caught: the lines not at the foot, offered before the document has arrived, or read once instead of at
		// each open (an edit since not counted); the title or a block left out of the count; the creation or the last
		// edit not told from the tree.
		const v = mountView({ roomTitle: 'Plan', roomBlocks: [{ id: 'b-1', text: 'one two' }, { id: 'b-2', text: 'three' }] });
		const row = pageRow('Plan', 'Bea');
		v.client.setQueryData(api.pagesservice.tree.queryKey(), [row]);
		await tick();
		const notes = (): string[] => (pageMenu.entries?.() ?? []).flatMap((one) => (isNote(one) ? [one.note] : []));
		expect(notes()).toEqual([]);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		const entries = pageMenu.entries?.() ?? [];
		expect(entries.slice(-5).every(isNote)).toBe(true);
		expect(entries.filter(isNote)).toHaveLength(5);
		const now = new Date();
		expect(notes()).toEqual([
			`${m.page_stats_words({ count: 4, shown: '4' })} · ${m.page_stats_blocks({ count: 2, shown: '2' })}`,
			m.page_stats_chars({ count: 16, shown: '16', bare: '15' }),
			m.page_stats_read_short(),
			m.page_stats_created({ time: versionStamp(row.created_at, now, getLocale()), name: 'U' }),
			m.page_last_edited({ time: versionStamp(row.edited_at, now, getLocale()), name: 'Bea' })
		]);
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(v.room));
		const html = (peer.getMap('blocks').get('b-2') as Y.Map<unknown>).get('html') as Y.Text;
		html.insert(5, ' four');
		socket.serverSend(editFrame(Y.encodeStateAsUpdate(peer, Y.encodeStateVector(v.room))));
		await expect.poll(() => notes()[0]).toContain(m.page_stats_words({ count: 5, shown: '5' }));
	});

	it('the ⋯ tells the selection first: words selected in a block, or whole blocks selected as the ⋯ is pressed', async () => {
		// Mutation caught: the selection left out or put under the page's lines; words selected outside the page's text
		// counted; a block selection, which ends as the press takes the focus, lost before the menu is built.
		const v = mountView({ roomTitle: 'Plan', roomBlocks: [{ id: 'b-1', text: 'one two' }, { id: 'b-2', text: 'three' }] });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const text = (id: string): HTMLElement | null => v.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .txt`);
		await expect.poll(() => text('b-1'), { timeout: 5000 }).not.toBeNull();
		const notes = (): string[] => (pageMenu.entries?.() ?? []).flatMap((one) => (isNote(one) ? [one.note] : []));
		const words = text('b-1') as HTMLElement;
		const range = document.createRange();
		range.setStart(words.firstChild as Text, 4);
		range.setEnd(words.firstChild as Text, 7);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		const selectedTwo = m.page_stats_selected({
			stats: `${m.page_stats_words({ count: 1, shown: '1' })} · ${m.page_stats_chars({ count: 3, shown: '3', bare: '3' })}`
		});
		expect(notes()[0]).toBe(selectedTwo);
		expect(notes()).toHaveLength(6); // the tree's row of the page adds its creation and last edit
		// words selected in the status line above the page are not the page's
		const outside = document.createRange();
		outside.selectNodeContents(v.status());
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(outside);
		expect(notes()).toHaveLength(5);
		document.getSelection()?.removeAllRanges();

		const more = document.createElement('button');
		more.setAttribute('data-page-more', '');
		more.textContent = '⋯';
		document.body.append(more);
		const user = userEvent.setup();
		try {
			await focusAt(user, text('b-2') as HTMLElement, 0);
			await user.keyboard('{Escape}');
			await expect.poll(() => v.container.querySelector('.blk[data-id="b-2"]')?.hasAttribute('data-selected')).toBe(true);
			await user.click(more);
			// the press took the focus and ended the selection; the menu built after it still tells it
			await expect.poll(() => v.container.querySelector('.blk[data-selected]')).toBeNull();
			expect(notes()[0]).toBe(
				m.page_stats_selected({
					stats: [
						m.page_stats_words({ count: 1, shown: '1' }),
						m.page_stats_chars({ count: 5, shown: '5', bare: '5' }),
						m.page_stats_blocks({ count: 1, shown: '1' })
					].join(' · ')
				})
			);
		} finally {
			more.remove();
		}
	});

	it('the ⋯ opens with the page’s look: a pick writes it, the page shows it, and the menu stands again with its tick', async () => {
		// Mutation caught: the look rows offered below the others or before the document has arrived; a pick that writes
		// nothing, or closes the menu instead of standing it again with the new tick.
		const v = mountView({ roomTitle: 'Room title' });
		await tick();
		const rows = (): MenuItemData[] => (pageMenu.entries?.() ?? []).filter(isRow);
		expect(rows()[0]?.disabled).toBe(true);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		const serif = rows().find((row) => row.label === m.page_font_serif()) as MenuItemData;
		expect(serif.tile).toBeDefined();
		expect(serif.disabled).toBe(false);
		expect(rows().find((row) => row.label === m.page_font_default())?.checked).toBe(true);
		openMenu({ x: 10, y: 10 }, pageMenu.entries?.() ?? []);
		serif.action?.();
		await tick();
		expect(v.container.querySelector('.page')?.getAttribute('data-font')).toBe('serif');
		const shown = menuState.entries.filter(isRow);
		expect(shown.find((row) => row.label === m.page_font_serif())?.checked).toBe(true);
		expect(shown.find((row) => row.label === m.page_font_default())?.checked).toBe(false);
		rows().find((row) => row.label === m.page_full_width())?.action?.();
		await tick();
		expect(v.container.querySelector('.page')?.hasAttribute('data-wide')).toBe(true);
		expect(v.status().classList.contains('wide')).toBe(true);
	});

	it('a look row picked stands the menu again with the focus on that row', async () => {
		// Mutation caught: the menu shown again with the focus on its first row (a keyboard member loses the row they
		// picked), or the row picked not written.
		const host = mount(MenuHost, { target: document.body });
		try {
			const v = mountView({ roomTitle: 'Room title' });
			const socket = v.last();
			socket.serverOpen();
			v.handshake(socket);
			await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
			const anchor = document.createElement('button');
			document.body.append(anchor);
			openMenu(anchor, pageMenu.entries?.() ?? []);
			const items = (): HTMLElement[] => [
				...document.querySelectorAll<HTMLElement>('.menu[data-slot="menu-content"] [data-slot="menu-item"]')
			];
			const labelOf = (one: Element | null): string =>
				(one?.querySelector('.lb')?.firstChild?.textContent ?? '').trim();
			await expect.poll(() => labelOf(document.activeElement)).toBe(m.page_font_default());
			await userEvent.click(items().find((one) => labelOf(one) === m.page_small_text()) as HTMLElement);
			await expect.poll(() => v.container.querySelector('.page')?.hasAttribute('data-small')).toBe(true);
			await expect.poll(() => items().length).toBeGreaterThan(0);
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(labelOf(document.activeElement)).toBe(m.page_small_text());
			anchor.remove();
		} finally {
			closeMenu();
			void unmount(host);
		}
	});

	it('a lock from a peer while someone types: the text kept, the editor drawn locked, the ⋯ down to Lock page', async () => {
		// Mutation caught: the editor not made afresh on the lock (still taking keys), the typed words lost with the old
		// editor, or the look rows still offered on a locked page.
		const v = mountView({ roomTitle: 'Room title' });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		const title = v.title() as HTMLElement;
		title.focus();
		const range = document.createRange();
		range.selectNodeContents(title);
		range.collapse(false);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		document.execCommand('insertText', false, ' typed');
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(v.room));
		peer.getMap('page').set('locked', true);
		socket.serverSend(editFrame(Y.encodeStateAsUpdate(peer, Y.encodeStateVector(v.room))));
		await expect.poll(() => v.title()?.getAttribute('contenteditable')).toBe('false');
		expect(v.title()?.textContent).toBe('Room title typed');
		const rows = (pageMenu.entries?.() ?? []).filter(isRow);
		expect(rows[0]?.label).toBe(m.page_lock());
		expect(rows[0]?.checked).toBe(true);
		expect(rows.some((row) => row.label === m.page_small_text() || row.tile !== undefined)).toBe(false);
	});

	it("a lock arriving while the cover's picker stands and its upload runs: the picker goes, the upload lands as a block's", async () => {
		// Mutation caught: the cover's picker outliving the editor made afresh at the lock; the upload ended with the
		// editor, writing nothing and saying nothing (a picture block's upload lands); the locked page's cover still
		// offering its tools.
		const v = mountView({ roomTitle: 'Room title' });
		v.room.getMap('page').set('cover', 'preset:red');
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		const change = (): HTMLElement | null => v.container.querySelector<HTMLElement>('[data-cover-change]');
		const picker = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-cover-picker]');
		await expect.poll(() => change(), { timeout: 5000 }).not.toBeNull();
		let land: (asset: { src: string; size: number; mediaType: string }) => void = () => {};
		mediaStubs.uploadAsset.mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
		mediaStubs.pickFile.mockResolvedValueOnce(new File(['x'], 'sea.png', { type: 'image/png' }));
		await userEvent.click(change() as HTMLElement);
		await expect.poll(() => picker()).not.toBeNull();
		await userEvent.click([...(picker() as HTMLElement).querySelectorAll('[role="tab"]')][1] as HTMLElement);
		await userEvent.click((picker() as HTMLElement).querySelector('[data-cover-upload]') as HTMLElement);
		await expect.poll(() => mediaStubs.uploadAsset.mock.calls.length).toBe(1);
		await expect.poll(() => picker()).toBeNull();
		await userEvent.click(change() as HTMLElement);
		await expect.poll(() => picker()).not.toBeNull();
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(v.room));
		peer.getMap('page').set('locked', true);
		socket.serverSend(editFrame(Y.encodeStateAsUpdate(peer, Y.encodeStateVector(v.room))));
		await expect.poll(() => v.title()?.getAttribute('contenteditable')).toBe('false');
		await expect.poll(() => picker()).toBeNull();
		expect(change()).toBeNull();
		land({ src: `asset:${'f'.repeat(64)}`, size: 1, mediaType: 'image/png' });
		const cover = (): HTMLElement | null => v.container.querySelector<HTMLElement>('[data-page-cover]');
		await expect.poll(() => cover()?.querySelector('img')?.getAttribute('src') ?? '').toContain('f'.repeat(64));
		expect(cover()?.querySelector('.cover-tools')).toBeNull();
	});

	it('the badge stands while the page is locked; its click unlocks and offers to lock again, until clicked', async () => {
		// Mutation caught: no badge on a locked page; the badge gone after its own unlock (no way back in one click), or
		// still offering to lock again once it has; the badge left behind by a closed page.
		const v = mountView({ roomTitle: 'Room title' });
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		expect(pageLock.badge).toBeNull();
		const lockRowNow = (): MenuItemData | undefined =>
			(pageMenu.entries?.() ?? []).filter(isRow).find((one) => one.label === m.page_lock());
		const lockRow = lockRowNow() as MenuItemData;
		openMenu({ x: 10, y: 10 }, pageMenu.entries?.() ?? []);
		lockRow.action?.();
		await expect.poll(() => pageLock.badge?.relock).toBe(false);
		await expect.poll(() => v.title()?.getAttribute('contenteditable')).toBe('false');
		pageLock.badge?.click();
		await expect.poll(() => pageLock.badge?.relock).toBe(true);
		await expect.poll(() => v.title()?.getAttribute('contenteditable')).toBe('plaintext-only');
		pageLock.badge?.click();
		await expect.poll(() => pageLock.badge?.relock).toBe(false);
		await expect.poll(() => v.title()?.getAttribute('contenteditable')).toBe('false');
		// unlocked from the ⋯, not the badge: no offer to lock again
		lockRowNow()?.action?.();
		await expect.poll(() => pageLock.badge).toBeNull();
		const index = open.indexOf(v);
		open.splice(index, 1);
		lockRowNow()?.action?.();
		await expect.poll(() => pageLock.badge?.relock).toBe(false);
		await unmount(v.app);
		v.container.remove();
		expect(pageLock.badge).toBeNull();
	});
});

describe('the open page and templates (D-050)', () => {
	/** The templates' answer, seeded into the view's cache: `abc-123` a template when `template`, else none. */
	function seedTemplates(v: View, template: boolean): void {
		v.client.setQueryData(api.pagesservice.templates.queryKey(), template ? [{ ...pageRow('My plan'), template: true }] : []);
	}

	/** A peer's edit of the room, sent down the socket and kept in the room, so the next edit starts from it. */
	function peerEdit(v: View, socket: FakeSocket, change: (peer: Y.Doc) => void): void {
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(v.room));
		change(peer);
		const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(v.room));
		Y.applyUpdate(v.room, update);
		socket.serverSend(editFrame(update));
	}

	const hintOf = (v: View): HTMLElement | null => v.container.querySelector<HTMLElement>('[data-template-hint]');

	it('a blank page shows the hint, which a lock hides and the first character a peer types takes away', async () => {
		// Mutation caught: the hint on a locked page; the hint kept after someone typed (blankness read once at the
		// open); the hint waiting for no answer, or shown before the templates said the page is none of theirs.
		// one empty paragraph: blank, and the title does not count
		const v = mountView({ roomTitle: 'Titled', roomBlocks: [{ id: 'b-0', text: '' }] });
		seedTemplates(v, false);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => hintOf(v) !== null, { timeout: 5000 }).toBe(true);
		peerEdit(v, socket, (peer) => peer.getMap('page').set('locked', true));
		await expect.poll(() => hintOf(v)).toBeNull();
		peerEdit(v, socket, (peer) => peer.getMap('page').delete('locked'));
		await expect.poll(() => hintOf(v) !== null).toBe(true);
		peerEdit(v, socket, (peer) => {
			const block = new Y.Map<unknown>();
			block.set('type', 'p');
			block.set('pos', 'a1');
			block.set('html', new Y.Text('x'));
			peer.getMap('blocks').set('b-typed', block);
		});
		await expect.poll(() => hintOf(v)).toBeNull();
	});

	it('a template\'s page says so above its title with Use, and neither shows the hint nor offers Save as template', async () => {
		// Mutation caught: no line on a template's page; the hint offered inside a template; *Save as template* offered
		// on a template, or not offered on an ordinary page, or offered before the templates answered.
		const v = mountView();
		const rows = (): string[] => (pageMenu.entries?.() ?? []).filter(isRow).map((row) => row.label);
		expect(rows()).not.toContain(m.tpl_save_as());
		seedTemplates(v, true);
		const socket = v.last();
		socket.serverOpen();
		v.handshake(socket);
		await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
		const line = v.container.querySelector<HTMLElement>('[data-template-line]');
		expect(line?.textContent).toContain(m.tpl_line());
		expect(line?.querySelector('button')?.textContent?.trim()).toBe(m.tpl_use());
		expect(hintOf(v)).toBeNull();
		expect(rows()).not.toContain(m.tpl_save_as());
		seedTemplates(v, false);
		await expect.poll(() => v.container.querySelector('[data-template-line]')).toBeNull();
		const labels = rows();
		expect(labels.indexOf(m.tpl_save_as())).toBe(labels.indexOf(m.tree_export()) + 1);
	});
});
