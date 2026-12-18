/**
 * The Chromium project (see `vitest.config.ts`): the search dialog where keys, focus and the portal are
 * real — the marked rows, the debounce, the arrow walk, Escape, and the messages, over a stubbed `fetch`
 * the way `page-tree-drag.browser.test.ts` stubs it: the real `RpcClient` and the real `RpcError` over a
 * stand-in `fetch`, `$app/navigation` mocked. The probe mounts the dialog under a `QueryClientProvider`;
 * `openSearch()` opens it. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import type { Page, PageHit, RecentPage } from '#lib/api/generated';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import SearchDialogProbe from '#lib/test-support/SearchDialogProbe.svelte';
import { blockJump } from '#lib/editor/block-jump.svelte';
import { closeSearch, openSearch, searchDialog } from '#lib/search/search-dialog.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());
/** `$app/state`'s page params over an object the test sets: which page the route says is open. */
const pageParams = vi.hoisted(() => ({} as Record<string, string | undefined>));

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: { params: pageParams } }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string; title?: string; icon?: string | null } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z'
	};
}

function hit(page: Page, title: Array<[string, boolean]>, blocks: PageHit['blocks'] = []): PageHit {
	return {
		page,
		title_parts: title.map(([text, h]) => ({ text, hit: h })),
		blocks,
		edited_at: page.created_at
	};
}

const NOTES = wire('g1', { parent: 'c1', title: 'Meeting notes', icon: '📝' });
const TOP = wire('t1', { title: 'Top', icon: '🗂' });
const CHILD = wire('c1', { parent: 't1', title: 'Child' });
const TREE: Page[] = [TOP, CHILD, NOTES];
/** What the empty query answers: every page, this stub's server order. */
const ALL = [NOTES, TOP, CHILD].map((one) => hit(one, [[one.title, false]]));
/** Fifty of a hundred and twenty: the line under the rows counts them. */
const MANY = Array.from({ length: 50 }, (_one, i) => hit(wire(`m${i}`, { title: `Many ${i}` }), [[`Many ${i}`, false]]));
/** A page of the caller's Recent list, as the server answers it. */
function recentOf(page: Page): RecentPage {
	return { page: { ...page }, opened_at: '2026-12-18T08:00:00.000Z' };
}

const searchBody = (init: unknown): Record<string, unknown> =>
	JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;

let app: ReturnType<typeof mount> | null = null;

const dialogEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.search-dialog');
const inputEl = (): HTMLInputElement => {
	const input = document.querySelector<HTMLInputElement>('.search-input');
	if (input === null) throw new Error('no search input');
	return input;
};
const rowEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.search-dialog .res')];
const activeRow = (): number => rowEls().findIndex((one) => one.classList.contains('active'));
const msgText = (): string => document.querySelector('.search-dialog .msg')?.textContent ?? '';
const secText = (): string => document.querySelector('.search-dialog .sec')?.textContent ?? '';
const searchQueries = (): unknown[] =>
	fetchStub.mock.calls
		.filter(([url]) => String(url).endsWith('/api/pages/search'))
		.map(([, init]) => searchBody(init).query);
/** What `/api/pages/recent` answers for the next test: pages, or a failure. Reset every test. */
const recentState = vi.hoisted(() => ({
	pages: [] as Array<{ page: unknown; opened_at: string }>,
	fail: false
}));
const headTexts = (): string[] =>
	[...document.querySelectorAll('.search-dialog .results .sec')].map((one) => one.textContent ?? '');
/** The words of a row's title: the text before its path, unmarked or inside `mark`s. */
const rowTitle = (row: HTMLElement): string =>
	[...(row.querySelector('.rb')?.childNodes ?? [])]
		.filter(
			(node) =>
				node.nodeName === 'MARK' || (node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== '')
		)
		.map((node) => node.textContent ?? '')
		.join('');

/** Open the dialog and wait for the field. */
async function open(): Promise<HTMLInputElement> {
	openSearch();
	await expect.poll(() => dialogEl() !== null).toBe(true);
	const input = inputEl();
	await expect.poll(() => document.activeElement === input).toBe(true);
	return input;
}

describe('the search dialog', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		gotoStub.mockReset();
		recentState.pages = [];
		recentState.fail = false;
		blockJump.pending = null;
		for (const key of Object.keys(pageParams)) delete pageParams[key];
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/recent')) {
				if (recentState.fail) throw new TypeError('Failed to fetch');
				return envelope({ data: recentState.pages.map((one) => ({ ...one })) });
			}
			if (path.endsWith('/api/pages/search')) {
				const query = String(searchBody(init).query);
				if (query === 'boom') throw new TypeError('Failed to fetch');
				if (query === 'long') return envelope({ errors: [{ code: 'query_too_long', message: 'too long' }] });
				if (query === 'none') return envelope({ data: { pages: [], total: 0 } });
				if (query === 'many') return envelope({ data: { pages: MANY, total: 120 } });
				if (query === 'notes')
					return envelope({
						data: {
							pages: [
								hit(
									NOTES,
									[
										['Meeting ', false],
										['notes', true]
									],
									[
										{
											block_id: 'b1',
											snippet: [
												{ text: '… about the ', hit: false },
												{ text: 'notes', hit: true },
												{ text: ' app', hit: false }
											]
										}
									]
								)
							],
							total: 1
						}
					});
				return envelope({ data: { pages: ALL, total: ALL.length } });
			}
			throw new Error(`unexpected request: ${path}`);
		});
		app = mount(SearchDialogProbe, { target: document.body, props: { client: testQueryClient() } });
	});

	afterEach(() => {
		closeSearch();
		if (app !== null) void unmount(app);
		app = null;
	});

	it('marks the found words in the title and the snippet, and shows the path', async () => {
		// Mutation caught: parts drawn without marks (the found word lost in plain text); the path
		// missing; the answer asked for without the limit; the look lost because `popups.css` keys a
		// `data-slot` the SDK does not render.
		const input = await open();
		await userEvent.type(input, 'notes');

		await expect.poll(() => rowEls().length).toBe(1);
		const row = rowEls()[0] as HTMLElement;
		expect([...row.querySelectorAll('mark')].map((one) => one.textContent)).toEqual(['notes', 'notes']);
		expect(row.querySelector('.rb')?.textContent).toContain('Meeting notes');
		expect(row.querySelector('.rp')?.textContent).toBe('Top / Child');
		expect(row.querySelector('.rs')?.textContent).toBe('… about the notes app');
		expect(row.querySelector('.ri')?.textContent).toBe('📝');
		expect(dialogEl()?.dataset.slot).toBe('dialog-content');
		expect(document.querySelector('.search-back[data-slot="dialog-backdrop"]')).not.toBeNull();
		const last = searchQueries().at(-1);
		expect(last).toBe('notes');
		const bodies = fetchStub.mock.calls
			.filter(([url]) => String(url).endsWith('/api/pages/search'))
			.map(([, init]) => searchBody(init));
		expect(bodies.at(-1)).toEqual({ query: 'notes', limit: 50 });
	});

	it('sends one search after the typing pauses, not one per letter', async () => {
		// Mutation caught: the debounce missing — every letter hits the server ('a', 'ab', 'abc').
		const input = await open();
		await userEvent.type(input, 'abc');
		await expect.poll(() => searchQueries()).toContain('abc');
		expect(searchQueries().filter((one) => one === 'a' || one === 'ab')).toEqual([]);
	});

	it('walks the rows with the arrows, wrapping, and Enter opens the active row', async () => {
		// Mutation caught: no wrap (↓ on the last row stands still); Enter opening the first row
		// instead of the active one; the dialog left open over the page it opened.
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		expect(activeRow()).toBe(0);

		await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
		expect(activeRow()).toBe(0); // 0 → 1 → 2 → back to the first
		await userEvent.keyboard('{ArrowUp}');
		expect(activeRow()).toBe(2); // and back over the top to the last

		await userEvent.keyboard('{Enter}');
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual([`/p/${ALL[2]?.page.id}`]);
		await expect.poll(() => dialogEl() === null).toBe(true);
		expect(searchDialog.open).toBe(false);
	});

	it('a click opens the row clicked', async () => {
		// Mutation caught: any click opening the active row (offidia's `choose(i)` per row).
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.click(rowEls()[1] as HTMLElement);
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual([`/p/${ALL[1]?.page.id}`]);
		await expect.poll(() => dialogEl() === null).toBe(true);
	});

	it('leaves the arrows of an input method to the composition', async () => {
		// Mutation caught: the composition guard missing — ↓ mid-composition moves the row the IME
		// is still choosing.
		const input = await open();
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.keyboard('{ArrowDown}');
		expect(activeRow()).toBe(1);
		input.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', isComposing: true, bubbles: true, cancelable: true })
		);
		await tick();
		expect(activeRow()).toBe(1);
	});

	it('"Showing n of total" counts an answer the limit cut', async () => {
		// Mutation caught: the counts swapped (showing 120 of 50); the line never shown.
		const input = await open();
		await userEvent.type(input, 'many');
		await expect.poll(() => secText()).toBe(m.search_more({ n: 50, total: 120 }));
		expect(secText()).toBe('Showing 50 of 120 results');
	});

	it('an answer with no pages says so', async () => {
		// Mutation caught: the empty answer left blank — no word that nothing matched.
		const input = await open();
		await userEvent.type(input, 'none');
		await expect.poll(() => msgText()).toBe(m.menu_no_results());
	});

	it('a refused search says why, and a lost one says to try again', async () => {
		// Mutation caught: every error shown as the same line — a member keeps typing words the
		// server refuses instead of shortening the query.
		const input = await open();
		await userEvent.type(input, 'long');
		await expect.poll(() => msgText()).toBe(m.search_too_long());
		await userEvent.clear(input);
		await userEvent.type(input, 'boom');
		await expect.poll(() => msgText()).toBe(m.search_failed());
	});

	it('Escape closes; every open starts with a blank field and the first row active', async () => {
		// Mutation caught: the query kept between opens — the dialog reopens on yesterday's words.
		const input = await open();
		await userEvent.type(input, 'no');
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => dialogEl() === null).toBe(true);
		expect(searchDialog.open).toBe(false);

		const again = await open();
		expect(again.value).toBe('');
		await expect.poll(() => rowEls().length).toBe(3);
		expect(activeRow()).toBe(0);
	});

	it('with nothing typed, Recent pages head the list and the listing follows without them', async () => {
		// Mutation caught: a Recent page shown twice (not filtered out of the listing); Recent not
		// first; a head counted as a row by the arrows; both heads kept under a typed query.
		recentState.pages = [recentOf(CHILD), recentOf(NOTES)];
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		expect(headTexts()).toEqual([m.search_recent(), m.search_all()]);
		expect(rowEls().map(rowTitle)).toEqual(['Child', 'Meeting notes', 'Top']);
		// A Recent row carries its path and no snippet.
		expect(rowEls()[0]?.querySelector('.rp')?.textContent).toBe('Top');
		expect(rowEls()[0]?.querySelector('.rs')).toBeNull();

		// From the last Recent row ↓ lands on the first listed row — the heads are not rows.
		expect(activeRow()).toBe(0);
		await userEvent.keyboard('{ArrowDown}');
		expect(activeRow()).toBe(1);
		await userEvent.keyboard('{ArrowDown}');
		expect(activeRow()).toBe(2);
		expect(rowTitle(rowEls()[2] as HTMLElement)).toBe('Top');

		const input = inputEl();
		await userEvent.type(input, 'notes');
		await expect.poll(() => rowEls().length).toBe(1);
		expect(headTexts()).toEqual([]);
	});

	it('a Recent answer that failed leaves the listing alone, with no head and no error line', async () => {
		// Mutation caught: Recent's failure shown as the search's — the member is told the search
		// broke while it stands there showing every standing page.
		recentState.fail = true;
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		expect(headTexts()).toEqual([]);
		expect(msgText()).toBe('');
	});

	it('a hit with a block asks for the jump, and goes to the page unless it is the open one', async () => {
		// Mutation caught: offidia's rule (`if (id !== S.pageId || !block) go(id)`) inverted —
		// leaving the open page it named (its editor goes with the navigation) or staying put on a
		// page that is not open (the jump waits for a view that never mounts).
		await open();
		await userEvent.type(inputEl(), 'notes');
		await expect.poll(() => rowEls().length).toBe(1);

		// Another page: go, and leave the jump for its view.
		await userEvent.click(rowEls()[0] as HTMLElement);
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual([`/p/${NOTES.id}`]);
		await expect.poll(() => dialogEl() === null).toBe(true);
		expect(blockJump.pending).toMatchObject({ pageId: NOTES.id, blockId: 'b1' });

		// The open page: no go, the jump still asked.
		gotoStub.mockClear();
		blockJump.pending = null;
		pageParams.id = NOTES.id;
		await open();
		await userEvent.type(inputEl(), 'notes');
		await expect.poll(() => rowEls().length).toBe(1);
		await userEvent.click(rowEls()[0] as HTMLElement);
		await tick();
		expect(gotoStub).not.toHaveBeenCalled();
		expect(blockJump.pending).toMatchObject({ pageId: NOTES.id, blockId: 'b1' });

		// A row without a block on the open page: it goes as ever.
		gotoStub.mockClear();
		blockJump.pending = null;
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.click(rowEls()[0] as HTMLElement); // NOTES in the empty listing, no block
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual([`/p/${NOTES.id}`]);
		expect(blockJump.pending).toBeNull();
	});
});
