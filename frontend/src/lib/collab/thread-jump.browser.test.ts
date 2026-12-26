/**
 * The way from an Inbox entry to its thread (D-036) in real Chromium, over the whole open page as
 * `comments-panel.browser.test.ts` mounts it: the room is the fake of `#lib/test-support/fake-room`, and the API a
 * stand-in `fetch` that keeps every request, so the order of the thread's read and the entry's read shows. Each test
 * names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryObserver, setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import { goto } from '$app/navigation';
import { api } from '#lib/api';
import type { BlockResolved, CommentThread } from '#lib/api/generated';
import { blockJump, JUMP_TTL_MS, requestBlockJump } from '#lib/editor/block-jump.svelte';
import { revealBlock } from '#lib/editor/reveal';
import { clientFrame, FakeSocket, INBOX, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { inboxOptions } from '#lib/shell/inbox.svelte';
import { toast } from '#lib/ui/toast.svelte';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';
import { commentsOptions } from './comments.svelte';
import { requestThreadJump, threadJump } from './thread-jump.svelte';

const fetchStub = vi.hoisted(() => vi.fn());

// The view's own `beforeNavigate` listener, for a test to say how an address was reached.
const nav = vi.hoisted(() => ({ before: ((_navigation: unknown): void => {}) as (navigation: unknown) => void }));
vi.mock('$app/navigation', () => ({
	beforeNavigate: (listener: (navigation: unknown) => void) => {
		nav.before = listener;
	},
	goto: vi.fn(async () => {})
}));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));
// The real reveal, watched: how often a block is revealed shows, and one test makes a block's row missing.
vi.mock('#lib/editor/reveal', async (importOriginal) => {
	const real = await importOriginal<typeof import('#lib/editor/reveal')>();
	return { ...real, revealBlock: vi.fn(real.revealBlock) };
});
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

interface View {
	room: Y.Doc;
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	client: QueryClient;
	last: () => FakeSocket;
	/** The address's hash moved, as a hash-only navigation moves it. */
	setHash: (next: string) => void;
}

interface RoomBlock {
	id: string;
	text: string;
	type?: string;
	indent?: number;
	open?: boolean;
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: 'u-1', name: 'U' }));
	(LivePageView as unknown as (anchor: unknown, props: Record<string, never>) => void)(
		anchor,
		props.viewProps as Record<string, never>
	);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const open: View[] = [];
const extras: HTMLElement[] = [];
const stops: (() => void)[] = [];

/** What the stand-in server answers for the page's threads; a rejection while `threadsFail`. */
let threadsAnswer: CommentThread[] = [];
/** What the stand-in server answers when asked where blocks stand now. */
let blocksAnswer: BlockResolved[] = [];

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function stubServer(): void {
	fetchStub.mockReset();
	fetchStub.mockImplementation(async (url: unknown) => {
		const path = String(url);
		if (path.endsWith('/api/pages/page/comments')) return envelope({ data: threadsAnswer });
		if (
			path.endsWith('/api/pages/inbox') ||
			path.endsWith('/api/pages/thread/read/set') ||
			path.endsWith('/api/pages/block/read/set')
		) {
			return envelope({ data: { unread: 0, entries: [] } });
		}
		if (path.endsWith('/api/pages/blocks')) return envelope({ data: blocksAnswer });
		if (path.endsWith('/api/pages/page/backlinks')) return envelope({ data: { links: [] } });
		return envelope({ data: [] });
	});
}

/** The page's row as the tree answers it. */
function pageRow() {
	return {
		id: 'abc-123',
		position: 'a0',
		template: false,
		database: false,
		title: 'Plan',
		created_by: { id: 'u-1', name: 'U' },
		edited_by: { id: 'u-1', name: 'U' },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

function mountView(roomBlocks: RoomBlock[], hash = ''): View {
	const more = document.createElement('button');
	more.setAttribute('data-page-more', '');
	more.textContent = '⋯';
	document.body.append(more);
	extras.push(more);

	const room = new Y.Doc();
	room.transact(() => {
		room.getText('title').insert(0, 'Plan');
		const map = room.getMap('blocks');
		roomBlocks.forEach((one, i) => {
			const block = new Y.Map<unknown>();
			block.set('type', one.type ?? 'p');
			block.set('pos', `a${i}`);
			block.set('html', new Y.Text(one.text));
			if (one.indent !== undefined) block.set('indent', one.indent);
			if (one.open !== undefined) block.set('open', one.open);
			map.set(one.id, block);
		});
	});
	const sockets: FakeSocket[] = [];
	const address = new SvelteMap<'hash', string>([['hash', hash]]);
	const client = testQueryClient();
	// The tree holds the page, an ordinary one: what a page is has to be known before its blocks show.
	client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]);
	// The sidebar's Inbox, which the shell keeps watching: an invalidation asks it again.
	const observer = new QueryObserver(client, inboxOptions());
	stops.push(observer.subscribe(() => {}));
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: {
			client,
			viewProps: {
				id: 'abc-123',
				get hash() {
					return address.get('hash') ?? '';
				},
				deps: {
					open: () => {
						const socket = new FakeSocket();
						sockets.push(socket);
						return socket;
					},
					check: async (): Promise<CheckAnswer> => 'retry',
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
		last: () => sockets[sockets.length - 1],
		setHash: (next) => address.set('hash', next)
	};
	open.push(view);
	return view;
}

async function joined(v: View): Promise<void> {
	const socket = v.last();
	socket.serverOpen();
	const sync = clientFrame(socket.sent[0]);
	socket.serverSend(syncedFrame(v.room, sync.body));
	await expect.poll(() => v.container.querySelector('[data-edit="title"]'), { timeout: 5000 }).not.toBeNull();
}

const RESOLVED = { resolved_at: '2026-12-19T00:00:00.000Z', resolved_by: { id: 'u-2', name: 'Grace' } };

function wire(id: string, block: string | null, body: string, extra: Partial<CommentThread> = {}): CommentThread {
	return {
		id,
		block_id: block,
		comments: [
			{ id: `c-${id}`, author: { id: 'u-2', name: 'Grace' }, body, mentions: [], created_at: '2026-12-18T00:00:00.000Z' }
		],
		...extra
	};
}

/** The paths asked, in order. */
const asked = (): string[] => fetchStub.mock.calls.map((call) => String(call[0]));
const count = (suffix: string): number => asked().filter((path) => path.endsWith(suffix)).length;
const inputsOf = (suffix: string): unknown[] =>
	fetchStub.mock.calls
		.filter((call) => String(call[0]).endsWith(suffix))
		.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as unknown);
const readInputs = (): unknown[] => inputsOf('/api/pages/thread/read/set');
/** The reads of a page's text's entries, in order. */
const blockReads = (): unknown[] => inputsOf('/api/pages/block/read/set');

const popover = (): HTMLElement | null => document.querySelector<HTMLElement>('.comments-pop[data-slot="popover-content"]');
const panel = (): HTMLElement | null => document.querySelector<HTMLElement>('.comments-panel');
function panelEntry(id: string): HTMLElement | null {
	return panel()?.querySelector(`[data-thread="${id}"]`)?.closest<HTMLElement>('.cm-entry') ?? null;
}
/** Whether `el` stands inside the panel's visible box. */
function inPanelView(el: HTMLElement | null): boolean {
	const box = panel();
	if (el === null || box === null) return false;
	const outer = box.getBoundingClientRect();
	const inner = el.getBoundingClientRect();
	return inner.top >= outer.top - 1 && inner.top < outer.bottom && inner.bottom > outer.top;
}

afterEach(() => {
	while (open.length > 0) {
		const view = open.pop() as View;
		void unmount(view.app);
		view.container.remove();
	}
	while (extras.length > 0) extras.pop()?.remove();
	while (stops.length > 0) stops.pop()?.();
	threadJump.pending = null;
	blockJump.pending = null;
	blocksAnswer = [];
	vi.mocked(toast).mockClear();
	vi.mocked(goto).mockClear();
	vi.mocked(revealBlock).mockClear();
});

describe('a thread from the Inbox', () => {
	it('an entry opens its thread at the block and is read then', async () => {
		// Mutations caught: the entry read before the thread shows (before the threads' read); a stale cache placing it
		// (the cache holds none of the page's threads); the fold left closed; the block's other thread shown beside
		// it; the reply field not focused.
		stubServer();
		threadsAnswer = [wire('t-one', 'inner', 'the one asked'), wire('t-other', 'inner', 'another')];
		const v = mountView([
			{ id: 'fold', text: 'a fold', type: 'toggle', open: false },
			{ id: 'inner', text: 'hidden inside', indent: 1 }
		]);
		v.client.setQueryData(commentsOptions('abc-123').queryKey, []);
		requestThreadJump('abc-123', 't-one');
		await joined(v);

		await expect.poll(() => popover()?.querySelectorAll('[data-thread]').length, { timeout: 5000 }).toBe(1);
		expect(popover()?.querySelector('[data-thread]')?.getAttribute('data-thread')).toBe('t-one');
		expect(v.container.querySelector('.blk[data-id="inner"]')).not.toBeNull();
		await expect
			.poll(() => document.activeElement instanceof HTMLTextAreaElement && popover()?.contains(document.activeElement))
			.toBe(true);
		await expect.poll(() => readInputs()).toEqual([{ thread_id: 't-one' }]);
		const paths = asked();
		const listed = paths.findIndex((path) => path.endsWith('/api/pages/page/comments'));
		const read = paths.findIndex((path) => path.endsWith('/api/pages/thread/read/set'));
		expect(listed).toBeGreaterThanOrEqual(0);
		expect(read).toBeGreaterThan(listed);
		expect(threadJump.pending).toBeNull();
	});

	it('a resolved thread and one whose text is gone open in the panel', async () => {
		// Mutation caught: the thread opened at a block it no longer stands on, or on the *Open* tab while resolved; the
		// panel opened without its entry scrolled into view.
		stubServer();
		const many = Array.from({ length: 14 }, (_, i) => wire(`t-page-${i}`, null, `about the page, ${i}`));
		threadsAnswer = [
			...many,
			wire('t-done', 'a', 'settled', RESOLVED),
			wire('t-gone', 'a', 'on words since cut', { quote: 'cut words' })
		];
		const v = mountView([{ id: 'a', text: 'plain text, no mark' }]);
		await joined(v);

		requestThreadJump('abc-123', 't-done');
		await expect.poll(() => panelEntry('t-done'), { timeout: 5000 }).not.toBeNull();
		const resolvedTab = [...(panel()?.querySelectorAll<HTMLButtonElement>('.cm-tab') ?? [])].find(
			(one) => one.textContent?.trim() === m.comments_tab_resolved({ count: 1 })
		);
		expect(resolvedTab?.getAttribute('aria-pressed')).toBe('true');
		expect(popover()).toBeNull();
		await expect.poll(() => readInputs()).toEqual([{ thread_id: 't-done' }]);

		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await expect.poll(() => panel()).toBeNull();

		requestThreadJump('abc-123', 't-gone');
		await expect.poll(() => panelEntry('t-gone'), { timeout: 5000 }).not.toBeNull();
		const openTab = [...(panel()?.querySelectorAll<HTMLButtonElement>('.cm-tab') ?? [])].find(
			(one) => one.textContent?.trim() === m.comments_tab_open({ count: 15 })
		);
		expect(openTab?.getAttribute('aria-pressed')).toBe('true');
		await expect.poll(() => inPanelView(panelEntry('t-gone'))).toBe(true);
		await expect.poll(() => readInputs()).toEqual([{ thread_id: 't-done' }, { thread_id: 't-gone' }]);
	});

	it('a thread that is not here is said so and stays unread', async () => {
		// Mutation caught: the entry read before the thread was found; the Inbox not asked again, so a thread moved with
		// its block keeps leading here.
		stubServer();
		threadsAnswer = [wire('t-here', 'a', 'present')];
		const v = mountView([{ id: 'a', text: 'text' }]);
		await joined(v);
		await expect.poll(() => count('/api/pages/inbox')).toBeGreaterThan(0);
		const before = count('/api/pages/inbox');

		requestThreadJump('abc-123', 't-moved');
		await expect.poll(() => vi.mocked(toast).mock.calls.map((call) => call[0])).toEqual([m.inbox_gone()]);
		await expect.poll(() => count('/api/pages/inbox')).toBe(before + 1);
		expect(readInputs()).toEqual([]);
		expect(popover()).toBeNull();
		expect(panel()).toBeNull();
	});

	it('a change of the Inbox is asked for at once', async () => {
		// Mutation caught: the room's `INBOX` frame dropped by `LivePage`, or heard and never asked for.
		stubServer();
		threadsAnswer = [];
		const v = mountView([{ id: 'a', text: 'text' }]);
		await joined(v);
		await expect.poll(() => count('/api/pages/inbox')).toBeGreaterThan(0);
		const before = count('/api/pages/inbox');

		v.last().serverSend(INBOX);
		await expect.poll(() => count('/api/pages/inbox')).toBe(before + 1);
	});
});

/** A block id as a page's hash takes one. */
const NAMED = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';

describe("a page's text from the Inbox", () => {
	it("an entry about a page's text is read once its block shows", async () => {
		// Mutations caught: `told` lost to the hash's ask for the same block (nothing read); every block jump reading
		// (a search hit or a link would read the entry); the read sent before the block shows.
		stubServer();
		threadsAnswer = [];
		// The Inbox asks first, then the address it went to carries the block's hash, which asks again.
		requestBlockJump('abc-123', NAMED, true);
		const v = mountView(
			[
				{ id: 'fold', text: 'a fold', type: 'toggle', open: false },
				{ id: NAMED, text: 'ask Ada', indent: 1 }
			],
			`#${NAMED}`
		);
		expect(blockJump.pending).toMatchObject({ blockId: NAMED, told: true });
		await joined(v);

		await expect.poll(() => blockReads(), { timeout: 5000 }).toEqual([{ page_id: 'abc-123', block_id: NAMED }]);
		expect(v.container.querySelector(`.blk[data-id="${NAMED}"]`)).not.toBeNull();
		expect(blockJump.pending).toBeNull();

		// A jump that is not the Inbox's shows the block and reads nothing.
		requestBlockJump('abc-123', NAMED);
		await expect.poll(() => blockJump.pending).toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(blockReads()).toHaveLength(1);
	});

	it('a block that moved is read where it went', async () => {
		// Mutation caught: `told` dropped on the way to the page the block went to; the old place read.
		stubServer();
		threadsAnswer = [];
		blocksAnswer = [
			{
				page_id: 'abc-123',
				block_id: 'moved-away',
				current_page_id: 'p-2',
				current_block_id: 'b-2',
				state: 'moved',
				text: 'ask Ada'
			}
		];
		const v = mountView([{ id: 'a', text: 'text' }]);
		requestBlockJump('abc-123', 'moved-away', true);
		await joined(v);

		await expect.poll(() => vi.mocked(goto).mock.calls.length, { timeout: 5000 }).toBe(1);
		expect(goto).toHaveBeenCalledWith('/p/p-2#b-2', { replaceState: true });
		expect(blockJump.pending).toMatchObject({ pageId: 'p-2', blockId: 'b-2', told: true });
		expect(blockReads()).toEqual([]);
	});

	it('a block that is nowhere stays unread', async () => {
		// Mutation caught: the entry read before its block shows, or when it never does.
		stubServer();
		threadsAnswer = [];
		const v = mountView([{ id: 'a', text: 'text' }]);
		requestBlockJump('abc-123', 'gone', true);
		await joined(v);

		await expect
			.poll(() => vi.mocked(toast).mock.calls.map((call) => call[0]), { timeout: 5000 })
			.toEqual([m.search_block_missing()]);
		expect(blockReads()).toEqual([]);
		expect(goto).not.toHaveBeenCalled();
	});
});

/** Another block id a hash takes. */
const OTHER = '1c2d3e4f-5061-4728-899a-bbccddeeff00';

/** How often block `id` was revealed. */
const reveals = (id: string): number => vi.mocked(revealBlock).mock.calls.filter((call) => call[3] === id).length;

describe('the way to a comment, whatever the page does', () => {
	it('a page slower than the join budget still makes both jumps', async () => {
		// Mutations caught: the 30 s bound applied to a jump its page's view stands for (a slow page drops it silently,
		// the entry unread, the member on the page without its thread); only one of the two jumps held.
		stubServer();
		threadsAnswer = [wire('t-one', 'a', 'the one asked')];
		const v = mountView([
			{ id: 'a', text: 'first' },
			{ id: NAMED, text: 'ask Ada' }
		]);
		requestBlockJump('abc-123', NAMED, true);
		requestThreadJump('abc-123', 't-one');
		await expect.poll(() => blockJump.pending?.held === true && threadJump.pending?.held === true).toBe(true);
		const real = Date.now.bind(Date);
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + JUMP_TTL_MS + 5000);
		try {
			await joined(v);
			await expect.poll(() => blockReads(), { timeout: 5000 }).toEqual([{ page_id: 'abc-123', block_id: NAMED }]);
			await expect.poll(() => popover()?.querySelector('[data-thread]')?.getAttribute('data-thread')).toBe('t-one');
			await expect.poll(() => readInputs()).toEqual([{ thread_id: 't-one' }]);
		} finally {
			clock.mockRestore();
		}
	});

	it('a view left before its page shows drops its jump, and no other page\'s', async () => {
		// Mutations caught: a held jump kept after its view was left (opening the page later by hand would jump to the
		// block); the drop clearing a jump asked for another page.
		stubServer();
		const v = mountView([{ id: 'a', text: 'first' }]);
		requestBlockJump('abc-123', 'a', true);
		requestThreadJump('p-2', 't-other');
		await expect.poll(() => blockJump.pending?.held).toBe(true);
		open.splice(open.indexOf(v), 1);
		await unmount(v.app);
		v.container.remove();
		expect(blockJump.pending).toBeNull();
		expect(threadJump.pending).toMatchObject({ pageId: 'p-2', threadId: 't-other' });
	});

	it('a thread on a block no row shows opens in the panel at it, and is read then', async () => {
		// Mutation caught: the thread asked of a row that is not there — nothing opens, yet the entry is read.
		stubServer();
		threadsAnswer = [wire('t-one', 'a', 'the one asked')];
		const v = mountView([{ id: 'a', text: 'first' }]);
		await joined(v);
		vi.mocked(revealBlock).mockReturnValueOnce(false);

		requestThreadJump('abc-123', 't-one');
		await expect.poll(() => panelEntry('t-one'), { timeout: 5000 }).not.toBeNull();
		await expect.poll(() => inPanelView(panelEntry('t-one'))).toBe(true);
		expect(popover()).toBeNull();
		await expect.poll(() => readInputs()).toEqual([{ thread_id: 't-one' }]);
	});

	it("an entry about the open page's text reveals its block once", async () => {
		// Mutations caught: the hash that follows the Inbox's jump asking for a second one (the block flashed and
		// scrolled to twice); the hash left deaf after it (a later block link's hash would reveal nothing).
		stubServer();
		threadsAnswer = [];
		const v = mountView([
			{ id: 'a', text: 'first' },
			{ id: NAMED, text: 'ask Ada' },
			{ id: OTHER, text: 'another' }
		]);
		await joined(v);

		requestBlockJump('abc-123', NAMED, true);
		await expect.poll(() => blockReads(), { timeout: 5000 }).toEqual([{ page_id: 'abc-123', block_id: NAMED }]);
		// the Inbox goes to the block's address after its jump
		const url = (hash: string): URL => new URL(`http://localhost/p/abc-123${hash}`);
		nav.before({ type: 'goto', willUnload: false, from: { url: url('') }, to: { url: url(`#${NAMED}`) }, cancel: () => {} });
		v.setHash(`#${NAMED}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(blockJump.pending).toBeNull();
		expect(reveals(NAMED)).toBe(1);

		v.setHash(`#${OTHER}`);
		await expect.poll(() => reveals(OTHER)).toBe(1);
		expect(reveals(NAMED)).toBe(1);
	});
});
