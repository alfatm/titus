/**
 * The Chromium project (see `vitest.config.ts`): the member's Inbox at the sidebar's head (D-036), on the whole shell
 * mounted as `side-sections.browser.test.ts` mounts it, over the real `RpcClient` on a stand-in `fetch`. The cache is
 * the test's own, so a test can put an answer in it. Every test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage, userEvent } from 'vitest/browser';
import { createRawSnippet, mount, tick, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { goto } from '$app/navigation';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import * as m from '#lib/paraglide/messages.js';
import type { Inbox, InboxEntry, InboxReminder } from '#lib/api/generated';
import { threadJump } from '#lib/collab/thread-jump.svelte';
import { blockJump } from '#lib/editor/block-jump.svelte';
import { toast } from '#lib/ui/toast.svelte';
import '../../app.css';
import { inboxOptions, inboxPanel } from './inbox.svelte';
import { PEEK_OUT_MS, sidebar } from './sidebar.svelte';
import Shell from './Shell.svelte';

const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
// The toast passes through to the app's own, and its calls are counted: a toast that did not come can be told apart.
vi.mock('#lib/ui/toast.svelte', async (original) => {
	const real = await original<typeof import('#lib/ui/toast.svelte')>();
	return { ...real, toast: vi.fn(real.toast) };
});
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** An entry of page `p1`, on block `b1`: Grace named the member in a comment that names Ada. */
function entry(id: string, extra: Partial<InboxEntry> = {}): InboxEntry {
	return {
		id,
		comment_id: `c-${id}`,
		thread_id: `t-${id}`,
		page_id: 'p1',
		page_title: 'Plan',
		page_icon: null,
		block_id: 'b1',
		quote: null,
		author: { id: 'm2', name: 'Grace' },
		excerpt: 'see @[m1] here',
		mentions: [{ id: 'm1', name: 'Ada' }],
		mention: true,
		told_at: '2026-12-20T10:00:00.000Z',
		read: false,
		...extra
	};
}

/** A reminder's entry of page `p1`, on block `b9`, about 26 December 2026 at 15:00: nobody wrote it. */
function reminder(id: string, extra: Partial<InboxEntry> = {}): InboxEntry {
	return entry(id, {
		comment_id: null,
		thread_id: null,
		block_id: 'b9',
		author: null,
		mention: false,
		mentions: [],
		excerpt: 'call the printer',
		remind_date: '2026-12-26T15:00',
		...extra
	});
}

/** What the stand-in server answers for the Inbox, and for *Mark all as read*. */
let inboxAnswer: Inbox = { unread: 0, entries: [] };
let readAnswer: Inbox | null = null;
let upcomingAnswer: InboxReminder[] = [];

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;
let client: QueryClient;

function mountShell(): void {
	client = testQueryClient();
	const frame = ((anchor: unknown) => {
		setQueryClientContext(client);
		provideMember(() => undefined);
		const render = Shell as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
		render(anchor, { children: createRawSnippet(() => ({ render: () => '<div></div>' })) });
	}) as unknown as Component;
	container = document.createElement('div');
	document.body.append(container);
	app = mount(frame, { target: container });
}

/** Put `inbox` in the cache and in the server's mouth alike. */
function answer(inbox: Inbox): void {
	inboxAnswer = inbox;
	client.setQueryData(inboxOptions().queryKey, inbox);
}

const button = (): HTMLButtonElement | null => container?.querySelector<HTMLButtonElement>('.side-header .ib-btn') ?? null;
const count = (): string | null => button()?.querySelector('.ib-count')?.textContent ?? null;
const list = (): HTMLElement | null => document.querySelector<HTMLElement>('.inbox-list[data-slot="popover-content"]');
const rows = (): HTMLAnchorElement[] => [...(list()?.querySelectorAll<HTMLAnchorElement>('a.ib-row') ?? [])];
const markAll = (): HTMLButtonElement | null => list()?.querySelector<HTMLButtonElement>('.ib-top .ib-mark') ?? null;
/** The paths the stand-in server was asked, in order. */
const asked = (): string[] => fetchStub.mock.calls.map((call) => String(call[0]));
/** The inputs `path` was sent, in order. */
const sent = (path: string): unknown[] =>
	fetchStub.mock.calls
		.filter((call) => String(call[0]).endsWith(path))
		.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as unknown);

async function openList(): Promise<void> {
	await expect.poll(() => button()).not.toBeNull();
	await userEvent.click(button() as HTMLButtonElement);
	await expect.poll(() => list()).not.toBeNull();
}

describe('the Inbox', () => {
	beforeEach(async () => {
		await browserPage.viewport(1280, 800);
		await expect.poll(() => window.innerWidth).toBe(1280);
		localStorage.clear();
		sidebar.setOpen(true);
		inboxPanel.open = false;
		threadJump.pending = null;
		blockJump.pending = null;
		vi.mocked(goto).mockClear();
		inboxAnswer = { unread: 0, entries: [] };
		readAnswer = null;
		upcomingAnswer = [];
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: inboxAnswer });
			if (path.endsWith('/api/pages/inbox/upcoming')) return envelope({ data: upcomingAnswer });
			if (path.endsWith('/api/pages/inbox/read/set')) {
				if (readAnswer === null) return { ok: false, status: 500, json: async () => ({}) } as Response;
				inboxAnswer = readAnswer;
				return envelope({ data: readAnswer });
			}
			return envelope({ data: [] });
		});
	});

	afterEach(async () => {
		vi.useRealTimers();
		inboxPanel.open = false;
		if (app !== null) await unmount(app);
		app = null;
		container?.remove();
		container = null;
		threadJump.pending = null;
		blockJump.pending = null;
	});

	it('the button counts the unread and lists them first', async () => {
		// Mutation caught: the rows counted instead of `unread` (three rows, seven unread); `99+` missing; a number at
		// 0; the headings over no rows; the excerpt's mention shown as its id.
		inboxAnswer = {
			unread: 7,
			entries: [
				entry('u1'),
				entry('u2', { mention: false, quote: 'the words', told_at: '2026-12-20T09:00:00.000Z' }),
				entry('r1', { read: true, page_title: '', told_at: '2026-12-20T11:00:00.000Z' })
			]
		};
		mountShell();
		await expect.poll(() => count()).toBe('7');
		expect(button()?.getAttribute('aria-label')).toBe(m.inbox_unread({ count: 7 }));
		expect(button()?.querySelector('.ib-count')?.getAttribute('aria-hidden')).toBe('true');

		await openList();
		await expect.poll(() => rows().length).toBe(3);
		expect([...(list()?.querySelectorAll('.ib-section') ?? [])].map((one) => one.textContent)).toEqual([
			m.inbox_new(),
			m.inbox_earlier()
		]);
		const [first, second, third] = rows();
		expect(first.querySelector('.ib-page')?.textContent).toBe('Plan');
		expect(first.querySelector('.ib-words')?.textContent).toBe(m.inbox_mentioned({ name: 'Grace' }));
		expect(first.querySelector('.ib-excerpt')?.textContent).toBe('see @Ada here');
		expect(first.querySelector('.ib-person')?.textContent).toBe('@Ada');
		expect(first.classList.contains('unread')).toBe(true);
		expect(second.querySelector('.ib-words')?.textContent).toBe(m.inbox_replied({ name: 'Grace' }));
		expect(second.querySelector('.ib-quote')?.textContent).toBe('“the words”');
		expect(third.querySelector('.ib-page')?.textContent).toBe(m.editor_ph_title());
		expect(third.classList.contains('unread')).toBe(false);

		answer({ ...inboxAnswer, unread: 120 });
		await expect.poll(() => count()).toBe('99+');

		answer({ unread: 0, entries: [entry('r1', { read: true })] });
		await expect.poll(() => count()).toBeNull();
		expect(button()?.getAttribute('aria-label')).toBe(m.inbox_title());
		expect([...(list()?.querySelectorAll('.ib-section') ?? [])].map((one) => one.textContent)).toEqual([
			m.inbox_earlier()
		]);
		expect(markAll()).toBeNull();
	});

	it('a row leads to its thread and is not read by the press', async () => {
		// Mutations caught: the entry read at the click; the hash in `goto`, asking for a block that may be gone; the
		// list left open; a Ctrl+press taken from the browser.
		inboxAnswer = { unread: 1, entries: [entry('u1')] };
		mountShell();
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		expect(rows()[0].getAttribute('href')).toBe('/p/p1#b1');

		rows()[0].click();
		await expect.poll(() => list()).toBeNull();
		expect(threadJump.pending).toMatchObject({ pageId: 'p1', threadId: 't-u1' });
		expect(goto).toHaveBeenCalledWith('/p/p1');
		expect(inboxPanel.open).toBe(false);

		threadJump.pending = null;
		vi.mocked(goto).mockClear();
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		let prevented: boolean | null = null;
		const watch = (event: Event): void => {
			prevented = event.defaultPrevented;
			event.preventDefault(); // the test's frame stays where it is
		};
		window.addEventListener('click', watch);
		rows()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 }));
		window.removeEventListener('click', watch);
		expect(prevented).toBe(false);
		expect(threadJump.pending).toBeNull();
		expect(goto).not.toHaveBeenCalled();
		await tick();
		expect(list()).not.toBeNull();
		expect(asked().some((path) => path.includes('/read/set'))).toBe(false);
	});

	it('a middle-button press is the browser\'s, and a press on a narrow window puts the sidebar away', async () => {
		// Mutations caught: the `button !== 0` check dropped (a middle press, the browser's new tab, also leads this tab
		// away and closes the list); the narrow window's sidebar left open over the thread the row led to.
		inboxAnswer = { unread: 1, entries: [entry('u1')] };
		mountShell();
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		let prevented: boolean | null = null;
		const watch = (event: Event): void => {
			prevented = event.defaultPrevented;
			event.preventDefault(); // the test's frame stays where it is
		};
		window.addEventListener('click', watch);
		rows()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 }));
		window.removeEventListener('click', watch);
		expect(prevented).toBe(false);
		expect(goto).not.toHaveBeenCalled();
		expect(threadJump.pending).toBeNull();
		await tick();
		expect(list()).not.toBeNull();
		inboxPanel.open = false;
		await expect.poll(() => list()).toBeNull();

		await browserPage.viewport(700, 800);
		await expect.poll(() => sidebar.narrow).toBe(true);
		sidebar.setOpen(true);
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		rows()[0].click();
		await expect.poll(() => list()).toBeNull();
		expect(goto).toHaveBeenCalledWith('/p/p1');
		expect(sidebar.open).toBe(false);
	});

	it('a name in a page leads to its block', async () => {
		// Mutations caught: the entry read at the press; the jump asked without `told`, so the page never reads it; the
		// hash left out of `goto`; a comment's words on an entry with no thread.
		inboxAnswer = {
			unread: 1,
			entries: [
				entry('pg', { comment_id: null, thread_id: null, block_id: 'b7', excerpt: 'ask @Ada today', mentions: [] })
			]
		};
		mountShell();
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		const row = rows()[0];
		expect(row.getAttribute('href')).toBe('/p/p1#b7');
		expect(row.querySelector('.ib-words')?.textContent).toBe(m.inbox_mentioned_page({ name: 'Grace' }));
		expect(row.querySelector('.ib-excerpt')?.textContent).toBe('ask @Ada today');

		row.click();
		await expect.poll(() => list()).toBeNull();
		expect(blockJump.pending).toMatchObject({ pageId: 'p1', blockId: 'b7', told: true });
		expect(threadJump.pending).toBeNull();
		expect(goto).toHaveBeenCalledWith('/p/p1#b7');
		expect(asked().some((path) => path.includes('/read/set'))).toBe(false);
	});

	it('a reminder says so with a bell and its date in words, with no author, and leads to its block', async () => {
		// Mutations caught: a reminder's row read for an author it has not (the row throws, the list stays empty); a
		// reminder worded as a name in the page; the date shown as it is stored, in the row's words or in its block's
		// text; no bell; the jump asked without `told`, so the page never reads it.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
		inboxAnswer = { unread: 1, entries: [reminder('rm', { excerpt: 'call the printer by 2026-12-28' })] };
		mountShell();
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		const row = rows()[0];
		expect(row.getAttribute('href')).toBe('/p/p1#b9');
		expect(row.querySelector('.ib-words')?.textContent?.replace(/\s/gu, ' ')).toBe(
			m.inbox_reminder({ date: 'Tomorrow 3:00 PM' })
		);
		expect(row.querySelector('.ib-words svg')).not.toBeNull();
		expect(row.querySelector('.ib-excerpt')?.textContent).toBe('call the printer by December 28');
		row.click();
		await expect.poll(() => list()).toBeNull();
		expect(blockJump.pending).toMatchObject({ pageId: 'p1', blockId: 'b9', told: true });
		expect(goto).toHaveBeenCalledWith('/p/p1#b9');
	});

	it('Upcoming lists the reminders still to come, asked each time the list opens; a row opens its block', async () => {
		// Mutations caught: the section missing, or before *New*; the list not asked again at an opening; the moment or
		// the date shown as stored; a row asking the page to read an entry it has not (`told`).
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
		inboxAnswer = { unread: 1, entries: [entry('u1')] };
		upcomingAnswer = [
			{
				page_id: 'p2',
				page_title: 'Trip',
				page_icon: null,
				block_id: 'b3',
				date: '2026-12-28',
				remind_at: new Date(2026, 11, 27, 9, 0).toISOString(),
				excerpt: 'pack by 2026-12-28'
			}
		];
		mountShell();
		await openList();
		await expect.poll(() => rows().length).toBe(2);
		expect([...(list()?.querySelectorAll('.ib-section') ?? [])].map((one) => one.textContent)).toEqual([
			m.inbox_new(),
			m.inbox_upcoming()
		]);
		const soon = rows()[1];
		expect(soon.getAttribute('href')).toBe('/p/p2#b3');
		expect(soon.querySelector('.ib-page')?.textContent).toBe('Trip');
		expect(soon.querySelector('.ib-when')?.textContent?.replace(/\s/gu, ' ')).toBe('December 27 9:00 AM');
		expect(soon.querySelector('.ib-words')?.textContent).toBe(m.inbox_reminder({ date: 'December 28' }));
		expect(soon.querySelector('.ib-excerpt')?.textContent).toBe('pack by December 28');
		expect(asked().filter((path) => path.endsWith('/inbox/upcoming')).length).toBe(1);
		inboxPanel.open = false;
		await expect.poll(() => list()).toBeNull();
		await openList();
		await expect.poll(() => asked().filter((path) => path.endsWith('/inbox/upcoming')).length).toBe(2);
		await expect.poll(() => rows().length).toBe(2);
		rows()[1].click();
		await expect.poll(() => list()).toBeNull();
		expect(blockJump.pending).toMatchObject({ pageId: 'p2', blockId: 'b3', told: false });
		expect(goto).toHaveBeenCalledWith('/p/p2#b3');
	});

	it('a reminder that arrives says so in a toast with Open, several in one with Show; never one there at the start, never twice', async () => {
		// Mutations caught: a toast for what stood when the app opened; the same entry said again by the next answer; a
		// read entry said; several said one by one (the last alone left on screen); *Open* not leading to the block, or
		// *Show* not opening the list; a toast raised while the tab is hidden, or the held one never said once it shows.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
		const said = (): string[] => vi.mocked(toast).mock.calls.map((call) => String(call[0]).replace(/\s/gu, ' '));
		vi.mocked(toast).mockClear();
		inboxAnswer = { unread: 1, entries: [reminder('old')] };
		mountShell();
		await expect.poll(() => count()).toBe('1');
		expect(said()).toEqual([]);

		answer({ unread: 3, entries: [reminder('n1'), reminder('r1', { read: true }), reminder('old')] });
		await expect.poll(said).toEqual([m.inbox_reminder({ date: 'Tomorrow 3:00 PM' })]);
		const action = vi.mocked(toast).mock.calls[0]?.[1]?.action;
		expect(action?.label).toBe(m.inbox_toast_open());
		action?.run();
		expect(blockJump.pending).toMatchObject({ pageId: 'p1', blockId: 'b9', told: true });
		expect(goto).toHaveBeenCalledWith('/p/p1#b9');

		// Mutation caught: an entry older than the list was at the start said as it falls into the list.
		answer({ unread: 3, entries: [reminder('n1'), reminder('old'), reminder('older', { told_at: '2026-12-19T10:00:00.000Z' })] });
		await tick();
		expect(said().length).toBe(1);

		answer({ unread: 4, entries: [reminder('n2'), reminder('n3'), reminder('n1'), reminder('old')] });
		await expect.poll(() => said().length).toBe(2);
		expect(said()[1]).toBe(m.inbox_toast_reminders({ count: 2 }));
		const show = vi.mocked(toast).mock.calls[1]?.[1]?.action;
		expect(show?.label).toBe(m.inbox_toast_show());
		show?.run();
		await expect.poll(() => list()).not.toBeNull();
		inboxPanel.open = false;
		await expect.poll(() => list()).toBeNull();

		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
		try {
			answer({ unread: 5, entries: [reminder('n4'), reminder('n2'), reminder('n3'), reminder('n1'), reminder('old')] });
			await tick();
			expect(said().length).toBe(2);
		} finally {
			Reflect.deleteProperty(document, 'visibilityState');
		}
		document.dispatchEvent(new Event('visibilitychange'));
		await expect.poll(() => said().length).toBe(3);
		expect(said()[2]).toBe(m.inbox_reminder({ date: 'Tomorrow 3:00 PM' }));
	});

	it('a reminder another tab of this browser said is not said again here', async () => {
		// Mutation caught: the entries said by another tab (kept in the browser's storage) said in this one as well, or
		// the one said here not kept for the other tabs.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
		const said = (): string[] => vi.mocked(toast).mock.calls.map((call) => String(call[0]).replace(/\s/gu, ' '));
		vi.mocked(toast).mockClear();
		inboxAnswer = { unread: 0, entries: [] };
		mountShell();
		await expect.poll(() => button()).not.toBeNull();
		localStorage.setItem('titus:inbox-said', JSON.stringify(['n2']));

		answer({ unread: 2, entries: [reminder('n1'), reminder('n2')] });
		await expect.poll(said).toEqual([m.inbox_reminder({ date: 'Tomorrow 3:00 PM' })]);
		expect(JSON.parse(localStorage.getItem('titus:inbox-said') ?? '[]')).toEqual(['n2', 'n1']);
	});

	it('mark all reads up to the newest shown', async () => {
		// Mutation caught: the first row taken as the newest (a read row was told after the unread ones); the number
		// kept after the answer; a failure said nothing, or dropped the number; the focus the button held dropped to the
		// page as the button goes.
		inboxAnswer = {
			unread: 2,
			entries: [
				entry('u1'),
				entry('u2', { told_at: '2026-12-20T09:00:00.000Z' }),
				entry('r1', { read: true, told_at: '2026-12-20T11:00:00.000Z' })
			]
		};
		const allRead: Inbox = { unread: 0, entries: inboxAnswer.entries.map((one) => ({ ...one, read: true })) };
		readAnswer = allRead;
		mountShell();
		await expect.poll(() => count()).toBe('2');
		await openList();
		await expect.poll(() => markAll()?.textContent).toBe(m.inbox_mark_all());
		markAll()?.focus();
		markAll()?.click();
		await expect.poll(() => count()).toBeNull();
		expect(sent('/api/pages/inbox/read/set')).toEqual([{ through: 'r1' }]);
		expect(markAll()).toBeNull();
		await expect.poll(() => document.activeElement === rows()[0]).toBe(true);

		readAnswer = null;
		answer({ ...allRead, unread: 2, entries: [entry('u3'), ...allRead.entries] });
		await expect.poll(() => markAll()).not.toBeNull();
		markAll()?.click();
		await expect.poll(() => document.body.textContent?.includes(m.inbox_read_failed())).toBe(true);
		expect(count()).toBe('2');
	});

	it('the keys walk the rows and Escape returns to the button', async () => {
		// Mutations caught: the focus left on the page under the list; `finalFocus` `none` for every close (Escape gives
		// none back); a row's Tab leaving the list before *Mark all as read*.
		inboxAnswer = {
			unread: 2,
			entries: [entry('a'), entry('b'), entry('c', { read: true, told_at: '2026-12-19T10:00:00.000Z' })]
		};
		mountShell();
		await openList();
		await expect.poll(() => rows().length).toBe(3);
		await expect.poll(() => document.activeElement === rows()[0]).toBe(true);
		await userEvent.keyboard('{ArrowDown}');
		expect(document.activeElement).toBe(rows()[1]);
		await userEvent.keyboard('{End}');
		expect(document.activeElement).toBe(rows()[2]);
		await userEvent.keyboard('{ArrowUp}');
		expect(document.activeElement).toBe(rows()[1]);
		await userEvent.keyboard('{Home}');
		expect(document.activeElement).toBe(rows()[0]);
		await userEvent.keyboard('{Tab}');
		expect(document.activeElement).toBe(markAll());
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => list()).toBeNull();
		await expect.poll(() => document.activeElement === button()).toBe(true);
	});

	it('a peeking sidebar waits for the open list', async () => {
		// Mutation caught: `peekLater` asking `menuState` alone, so the peek leaves from under the open list.
		inboxAnswer = { unread: 1, entries: [entry('u1')] };
		sidebar.setOpen(false);
		mountShell();
		sidebar.setPeeking(true);
		await openList();
		await expect.poll(() => rows().length).toBe(1);
		vi.useFakeTimers();
		const row = rows()[0];
		const box = row.getBoundingClientRect();
		row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: box.right - 4, pointerType: 'mouse' }));
		vi.advanceTimersByTime(PEEK_OUT_MS * 3);
		await tick();
		expect(sidebar.peeking).toBe(true);

		inboxPanel.open = false;
		await tick();
		// The list gone, the pointer moves on over the page; in the same task, so no move the browser makes up for the
		// real cursor (resting on the button, in the sidebar) comes between.
		document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 900, pointerType: 'mouse' }));
		vi.advanceTimersByTime(PEEK_OUT_MS * 2);
		await tick();
		expect(sidebar.peeking).toBe(false);
	});
});
