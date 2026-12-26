/**
 * Every comment of a page in one panel (D-035) in real Chromium, over the whole open page: the ⋯'s *Comments* row and
 * its count, the two tabs, *go to*, the threads whose text was deleted, the shared drafts and the page in the trash.
 * The room is the fake of `#lib/test-support/fake-room`; the threads are seeded in the query cache and the writes
 * stubbed on the API. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import { api } from '#lib/api';
import type { CommentThread } from '#lib/api/generated';
import { clientFrame, editFrame, FakeSocket, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { pageMenu } from '#lib/shell/page-menu.svelte';
import { isSection } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';
import type { TrashedDeps } from './trashed-page.svelte';
import { commentsOptions } from './comments.svelte';

vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: vi.fn(async () => {}) }));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

interface View {
	room: Y.Doc;
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	client: QueryClient;
	sockets: FakeSocket[];
	last: () => FakeSocket;
	handshake: (socket: FakeSocket) => void;
	title: () => HTMLElement | null;
}

/** One block of the room: a paragraph unless said otherwise. */
interface RoomBlock {
	id: string;
	text: string;
	type?: string;
	indent?: number;
	open?: boolean;
}

/** The frame that sets the query client and the member on context, then renders the view under it (as
 * `page-discussion.browser.test.ts`). */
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

function mountView(
	options: {
		roomTitle?: string;
		roomBlocks?: RoomBlock[];
		check?: () => Promise<CheckAnswer>;
		trashed?: Partial<TrashedDeps>;
	} = {}
): View {
	// The topbar's ⋯, which the panel stands under.
	const more = document.createElement('button');
	more.setAttribute('data-page-more', '');
	more.textContent = '⋯';
	document.body.append(more);
	extras.push(more);

	const room = new Y.Doc();
	room.transact(() => {
		if (options.roomTitle !== undefined) room.getText('title').insert(0, options.roomTitle);
		if (options.roomBlocks !== undefined) {
			const map = room.getMap('blocks');
			options.roomBlocks.forEach((one, i) => {
				const block = new Y.Map<unknown>();
				block.set('type', one.type ?? 'p');
				block.set('pos', `a${i}`);
				block.set('html', new Y.Text(one.text));
				if (one.indent !== undefined) block.set('indent', one.indent);
				if (one.open !== undefined) block.set('open', one.open);
				map.set(one.id, block);
			});
		}
	});
	const sockets: FakeSocket[] = [];
	const client = testQueryClient();
	// The tree holds the page, an ordinary one: what a page is has to be known before its blocks show.
	client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: {
			client,
			viewProps: {
				id: 'abc-123',
				hash: '',
				trashed: options.trashed,
				deps: {
					open: () => {
						const socket = new FakeSocket();
						sockets.push(socket);
						return socket;
					},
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
		title: () => container.querySelector<HTMLElement>('[data-edit="title"]')
	};
	open.push(view);
	return view;
}

/** The page row as `get`, `restore` and the tree answer one. */
function pageRow(title = 'Gone title') {
	return {
		id: 'abc-123',
		position: 'a0',
		template: false,
		database: false,
		title,
		created_by: { id: 'u-1', name: 'U' },
		edited_by: { id: 'u-1', name: 'U' },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

/** The deps of a gone page read: one version holds the title and the one block `a0`. */
function trashedDeps(): Partial<TrashedDeps> {
	const doc = new Y.Doc();
	doc.transact(() => {
		doc.getText('title').insert(0, 'Gone title');
		const block = new Y.Map<unknown>();
		block.set('type', 'p');
		block.set('pos', 'a0');
		block.set('html', new Y.Text('from the version'));
		doc.getMap('blocks').set('a0', block);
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
		restore: async () => pageRow('Restored page')
	};
}

const RESOLVED = { resolved_at: '2026-12-19T00:00:00.000Z', resolved_by: { id: 'u-2', name: 'Grace' } };

/** A thread on `block` (null: the page as a whole) with one comment by Grace saying `body`. */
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

function seedThreads(v: View, threads: CommentThread[]): void {
	v.client.setQueryData(commentsOptions('abc-123').queryKey, threads);
}

/** The view joined to its room. */
async function joined(v: View): Promise<void> {
	const socket = v.last();
	socket.serverOpen();
	v.handshake(socket);
	await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
}

/** A change to the room's document, sent to the view as a peer's edit. */
function roomEdit(v: View, change: (room: Y.Doc) => void): void {
	const before = Y.encodeStateVector(v.room);
	v.room.transact(() => change(v.room));
	v.last().serverSend(editFrame(Y.encodeStateAsUpdate(v.room, before)));
}

/** The ⋯'s rows, as the topbar builds them at a click. */
function menuRows(): MenuItemData[] {
	return (pageMenu.entries?.() ?? []).filter((one): one is MenuItemData => !isSection(one));
}

/** The ⋯'s *Comments* row, or undefined. */
function commentsRow(): MenuItemData | undefined {
	return menuRows().find((row) => row.label === m.comments_title());
}

function panel(): HTMLElement | null {
	return document.querySelector<HTMLElement>('.comments-panel');
}

/** The threads in the panel, in order. */
function panelIds(): (string | null)[] {
	return [...(panel()?.querySelectorAll('[data-thread]') ?? [])].map((el) => el.getAttribute('data-thread'));
}

/** The panel's tab buttons' texts. */
function tabTexts(): string[] {
	return [...(panel()?.querySelectorAll('.cm-tab') ?? [])].map((el) => el.textContent?.trim() ?? '');
}

/** The tab button reading `label`. */
function tab(label: string): HTMLButtonElement | null {
	const tabs = [...(panel()?.querySelectorAll<HTMLButtonElement>('.cm-tab') ?? [])];
	return tabs.find((one) => one.textContent?.trim() === label) ?? null;
}

/** The entry of thread `id` in the panel. */
function entry(id: string): HTMLElement | null {
	const box = panel()?.querySelector(`[data-thread="${id}"]`);
	return box?.closest<HTMLElement>('.cm-entry') ?? null;
}

/** The *go to* button above thread `id`. */
function goTo(id: string): HTMLButtonElement | null {
	return entry(id)?.querySelector<HTMLButtonElement>('button.cm-where') ?? null;
}

/** The panel opened from the ⋯ row, once the threads were answered. */
async function openPanel(): Promise<void> {
	await expect.poll(() => commentsRow()?.disabled, { timeout: 5000 }).toBe(false);
	commentsRow()?.action?.();
	await expect.poll(() => panel()).not.toBeNull();
}

/** Whether `el` stands inside the window's height. */
function inView(el: Element | null): boolean {
	if (el === null) return false;
	const box = el.getBoundingClientRect();
	return box.bottom > 0 && box.top < window.innerHeight;
}

afterEach(() => {
	while (open.length > 0) {
		const view = open.pop() as View;
		void unmount(view.app);
		view.container.remove();
	}
	while (extras.length > 0) extras.pop()?.remove();
	localStorage.clear(); // a draft typed and not sent is kept in this browser, and would show in the next test
	vi.restoreAllMocks();
});

const MARK = '0a0a0a0a-0000-4000-8000-000000000001';

describe("the page's comments panel", () => {
	it('the ⋯ row counts the open threads and opens them', async () => {
		// Mutations caught: the comments counted instead of the threads, or the resolved ones; the row after the export
		// rows, or enabled before the threads were answered; the menu taking the focus back (`finalFocus`, no
		// `initialFocus`); the page's thread not first.
		const v = mountView({
			roomTitle: 'Plan',
			roomBlocks: [
				{ id: 'a', text: 'first' },
				{ id: 'b', text: 'second' }
			]
		});
		expect(commentsRow()?.disabled).toBe(true);
		const two = wire('t-b', 'b', 'on the second');
		two.comments.push({ ...two.comments[0], id: 'c-t-b-2', body: 'and more' });
		seedThreads(v, [
			wire('t-b2', 'b', 'also the second'),
			two,
			wire('t-a', 'a', 'on the first', RESOLVED),
			wire('t-page', null, 'about the page')
		]);
		await joined(v);
		await expect.poll(() => commentsRow()?.disabled, { timeout: 5000 }).toBe(false);
		// first after the page's look and lock, which head the ⋯ (D-039)
		const labels = menuRows().map((row) => row.label);
		expect(labels.indexOf(m.comments_title())).toBe(labels.indexOf(m.page_lock()) + 1);
		expect(labels.indexOf(m.comments_title())).toBeLessThan(labels.indexOf(m.page_copy_markdown()));
		expect(commentsRow()?.hint).toBe(m.comments_tab_open({ count: 3 }));

		commentsRow()?.action?.();
		await expect.poll(() => panel()).not.toBeNull();
		expect(tabTexts()).toEqual([m.comments_tab_open({ count: 3 }), m.comments_tab_resolved({ count: 1 })]);
		expect(tab(m.comments_tab_open({ count: 3 }))?.getAttribute('aria-pressed')).toBe('true');
		expect(panelIds()).toEqual(['t-page', 't-b2', 't-b']);
		expect(goTo('t-page')?.textContent?.trim()).toBe(m.comments_where_page());
		expect(goTo('t-b')?.textContent?.trim()).toBe('second');
		await expect.poll(() => panel()?.contains(document.activeElement)).toBe(true);

		tab(m.comments_tab_resolved({ count: 1 }))?.click();
		await expect.poll(() => panelIds()).toEqual(['t-a']);
	});

	it('threads that cannot be read are said, with Retry', async () => {
		// Mutations caught: the row left disabled when the read failed (the member never learns why there is nothing);
		// the panel's empty tabs shown for a failed read (*No open comments*, which is not so); *Retry* asking nothing.
		const v = mountView({ roomTitle: 'Plan' });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await joined(v); // nothing seeded: the read reaches no server and fails
		await openPanel();
		await expect.poll(() => panel()?.querySelector('[role="alert"]')?.textContent).toBe(m.comments_load_failed());
		expect(tabTexts()).toEqual([]);
		const retry = (): HTMLButtonElement | null => panel()?.querySelector<HTMLButtonElement>('button.cm-retry') ?? null;
		await expect.poll(() => document.activeElement).toBe(retry());
		const failures = (): number => v.client.getQueryState(commentsOptions('abc-123').queryKey)?.errorUpdateCount ?? 0;
		const before = failures();
		retry()?.click();
		await expect.poll(failures).toBeGreaterThan(before); // asked again, and failed again

		seedThreads(v, [wire('t-page', null, 'about the page')]);
		await expect.poll(() => panelIds()).toEqual(['t-page']);
		expect(panel()?.querySelector('[role="alert"]')).toBeNull();
	});

	it('a thread leads to its place', async () => {
		// Mutations caught: the wrong undo, or none, handed to `revealBlock` (the fold left closed, the row not drawn);
		// the panel left open on *go to*; the page's thread leading nowhere.
		const v = mountView({
			roomTitle: 'Plan',
			roomBlocks: [
				{ id: 'fold', text: 'a fold', type: 'toggle', open: false },
				{ id: 'inner', text: 'hidden inside', indent: 1 }
			]
		});
		seedThreads(v, [wire('t-inner', 'inner', 'deep down'), wire('t-page', null, 'about the page')]);
		await joined(v);
		expect(v.container.querySelector('.blk[data-id="inner"]')).toBeNull();

		await openPanel();
		goTo('t-inner')?.click();
		await expect.poll(() => panel()).toBeNull();
		await expect.poll(() => v.container.querySelector('.blk[data-id="inner"]')).not.toBeNull();
		await expect.poll(() => inView(v.container.querySelector('.blk[data-id="inner"]'))).toBe(true);

		await openPanel();
		goTo('t-page')?.click();
		await expect.poll(() => panel()).toBeNull();
		await expect.poll(() => inView(v.container.querySelector('.page-discussion'))).toBe(true);
	});

	it('a thread whose text was deleted keeps its quote, and comes back with it', async () => {
		// Mutations caught: the thread hidden once its mark is gone; the places read once at the opening, not followed;
		// the quote dropped, or the reply field with it.
		const marked = `before <span data-comment="${MARK}">marked words</span> after`;
		const v = mountView({ roomTitle: 'Plan', roomBlocks: [{ id: 'a', text: marked }] });
		seedThreads(v, [wire(MARK, 'a', 'about these words', { quote: 'marked words' })]);
		await joined(v);
		await openPanel();
		await expect.poll(() => goTo(MARK)?.textContent?.trim()).toBe('“marked words”');
		expect(panel()?.querySelector('.cm-gone')).toBeNull();

		const setText = (html: string) =>
			roomEdit(v, (room) => {
				const text = (room.getMap('blocks').get('a') as Y.Map<unknown>).get('html') as Y.Text;
				text.delete(0, text.length);
				text.insert(0, html);
			});
		setText('before  after');
		await expect.poll(() => panel()?.querySelector('.cm-gone')?.textContent).toBe(m.comments_gone());
		expect(goTo(MARK)).toBeNull();
		expect(entry(MARK)?.querySelector('.cm-quote')?.textContent).toBe('marked words');
		expect(entry(MARK)?.querySelector(`textarea[aria-label="${m.comments_reply()}"]`)).not.toBeNull();

		setText(marked);
		await expect.poll(() => goTo(MARK)?.textContent?.trim()).toBe('“marked words”');
		expect(panel()?.querySelector('.cm-gone')).toBeNull();
	});

	it('a thread on words is named by the words its mark covers now, the quote under it when they differ', async () => {
		// Mutations caught: the title read from the quote alone (the words edited since would not show); the resolved
		// thread left out of the reading; the pieces of a mark split by a bold not joined; the *was* line shown when
		// nothing changed, or never; the whole words set against the quote, which the server folds and cuts at 120 characters.
		const other = '0a0a0a0a-0000-4000-8000-000000000002';
		const same = '0a0a0a0a-0000-4000-8000-000000000003';
		const long = '0a0a0a0a-0000-4000-8000-000000000004';
		const words = 'word '.repeat(40).trim();
		const v = mountView({
			roomTitle: 'Plan',
			roomBlocks: [
				{ id: 'a', text: `see <span data-comment="${MARK}">new <b>wor</b>ds</span> here` },
				{ id: 'b', text: `<span data-comment="${other}">settled now</span> and <span data-comment="${same}">kept</span>` },
				{ id: 'c', text: `<span data-comment="${long}">two  lines<br>${words}</span>` }
			]
		});
		seedThreads(v, [
			wire(MARK, 'a', 'about these words', { quote: 'old words' }),
			wire(other, 'b', 'done', { quote: 'settled then', ...RESOLVED }),
			wire(same, 'b', 'as it was', { quote: 'kept' }),
			wire(long, 'c', 'a long one', { quote: `two lines ${words}`.slice(0, 120).trimEnd() })
		]);
		await joined(v);
		await openPanel();
		await expect.poll(() => goTo(MARK)?.textContent?.trim()).toBe('“new words”');
		expect(entry(MARK)?.querySelector('.cm-was')?.textContent).toBe(m.comments_quote_was({ quote: 'old words' }));
		expect(goTo(same)?.textContent?.trim()).toBe('“kept”');
		expect(entry(same)?.querySelector('.cm-was')).toBeNull();
		expect(goTo(long)?.textContent).toContain(words);
		expect(entry(long)?.querySelector('.cm-was')).toBeNull();

		tab(m.comments_tab_resolved({ count: 1 }))?.click();
		await expect.poll(() => goTo(other)?.textContent?.trim()).toBe('“settled now”');
		expect(entry(other)?.querySelector('.cm-was')?.textContent).toBe(m.comments_quote_was({ quote: 'settled then' }));
	});

	it('a thread whose mark a split carried into the next blocks is named by all its words, in page order', async () => {
		// Mutations caught: the title read off the first block alone (the words after the split lost); the pieces of
		// two blocks joined without a space, or in another order; the *was* line shown for words that only split.
		const v = mountView({
			roomTitle: 'Plan',
			roomBlocks: [
				{ id: 'a', text: `see <span data-comment="${MARK}">the first</span>` },
				{ id: 'b', text: `<span data-comment="${MARK}">half and <b>the</b></span>` },
				{ id: 'c', text: `<span data-comment="${MARK}">rest</span> here` }
			]
		});
		seedThreads(v, [wire(MARK, 'a', 'about these words', { quote: 'the first half and the rest' })]);
		await joined(v);
		await openPanel();
		await expect.poll(() => goTo(MARK)?.textContent?.trim()).toBe('“the first half and the rest”');
		expect(entry(MARK)?.querySelector('.cm-was')).toBeNull();
	});

	it('resolved and reopened, a thread changes tabs', async () => {
		// Mutation caught: the panel closing on one's own resolve, as the popover does; the counts read once.
		const v = mountView({ roomTitle: 'Plan', roomBlocks: [{ id: 'a', text: 'first' }] });
		seedThreads(v, [wire('t-a', 'a', 'on the first'), wire('t-page', null, 'about the page')]);
		const setResolved = vi
			.spyOn(api.commentsservice.setResolved, 'call')
			.mockImplementation(async (input) =>
				wire(input.thread_id, input.thread_id === 't-a' ? 'a' : null, 'x', input.resolved ? RESOLVED : {})
			);
		await joined(v);
		await openPanel();
		const resolve = [...(entry('t-a')?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
			(one) => one.textContent?.trim() === m.comments_resolve()
		);
		resolve?.click();
		await expect.poll(() => panelIds()).toEqual(['t-page']);
		expect(setResolved).toHaveBeenCalledWith({ thread_id: 't-a', resolved: true });
		expect(tabTexts()).toEqual([m.comments_tab_open({ count: 1 }), m.comments_tab_resolved({ count: 1 })]);
		expect(panel()).not.toBeNull();

		tab(m.comments_tab_resolved({ count: 1 }))?.click();
		await expect.poll(() => panelIds()).toEqual(['t-a']);
		const reopen = [...(entry('t-a')?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
			(one) => one.textContent?.trim() === m.comments_reopen()
		);
		reopen?.click();
		await expect
			.poll(() => tabTexts())
			.toEqual([m.comments_tab_open({ count: 2 }), m.comments_tab_resolved({ count: 0 })]);
		expect(panelIds()).toEqual([]);
		expect(panel()?.querySelector('.cm-empty')?.textContent?.trim()).toBe(m.comments_none_resolved());
		expect(panel()).not.toBeNull();
	});

	it('an unsent reply is the same in both places', async () => {
		// Mutation caught: a draft per place (the panel's reply field keeping its own text).
		const v = mountView({ roomTitle: 'Plan' });
		seedThreads(v, [wire('t-page', null, 'about the page')]);
		await joined(v);
		const replyUnderTitle = (): HTMLTextAreaElement | null =>
			v.container.querySelector<HTMLTextAreaElement>(`.page-discussion textarea[aria-label="${m.comments_reply()}"]`);
		await expect.poll(replyUnderTitle, { timeout: 5000 }).not.toBeNull();
		await userEvent.fill(replyUnderTitle() as HTMLTextAreaElement, 'half a reply');

		await openPanel();
		const inPanel = (): HTMLTextAreaElement | null =>
			entry('t-page')?.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${m.comments_reply()}"]`) ?? null;
		await expect.poll(() => inPanel()?.value).toBe('half a reply');
		await userEvent.fill(inPanel() as HTMLTextAreaElement, 'half a reply, finished');
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => panel()).toBeNull();
		await expect.poll(() => replyUnderTitle()?.value).toBe('half a reply, finished');
	});

	it('in the trash it can be read and nothing written', async () => {
		// Mutations caught: the live model handed over while the page shows the trash's version (no place found);
		// `ops` handed to the panel.
		const v = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		seedThreads(v, [wire('t-a0', 'a0', 'on the version'), wire('t-page', null, 'about the page')]);
		v.last().serverClose(1006); // never opened: `check()` decides, and answers `gone`
		await expect.poll(() => v.container.querySelector('.blk[data-id="a0"]'), { timeout: 5000 }).not.toBeNull();
		await openPanel();
		expect(panelIds()).toEqual(['t-page', 't-a0']);
		expect(goTo('t-a0')?.textContent?.trim()).toBe('from the version');
		expect(panel()?.querySelector('textarea')).toBeNull();
		expect(panel()?.querySelector('.cm-thread button')).toBeNull();

		goTo('t-a0')?.click();
		await expect.poll(() => panel()).toBeNull();
		await expect.poll(() => inView(v.container.querySelector('.blk[data-id="a0"]'))).toBe(true);
	});
});
