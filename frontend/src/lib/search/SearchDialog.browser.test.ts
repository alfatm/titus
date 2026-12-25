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
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { Page, PageHit, RecentPage } from '#lib/api/generated';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import SearchDialogProbe from '#lib/test-support/SearchDialogProbe.svelte';
import { blockJump } from '#lib/editor/block-jump.svelte';
import { PageModel } from '#lib/editor/model/page';
import { commentsOptions } from '#lib/collab/comments.svelte';
import { openDocument } from '#lib/collab/open-document.svelte';
import { threadJump } from '#lib/collab/thread-jump.svelte';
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

function wire(
	id: string,
	opts: { parent?: string; title?: string; icon?: string | null; author?: Page['created_by'] } = {}
): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: opts.author ?? { id: 'm1', name: 'Ada Lovelace' },
		edited_by: opts.author ?? { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

function hit(page: Page, title: Array<[string, boolean]>, blocks: PageHit['blocks'] = []): PageHit {
	return {
		page,
		title_parts: title.map(([text, h]) => ({ text, hit: h })),
		blocks,
		edited_at: page.created_at,
		tags: []
	};
}

const NOTES = wire('g1', { parent: 'c1', title: 'Meeting notes', icon: '📝' });
const TOP = wire('t1', { title: 'Top', icon: '🗂' });
// Grace keeps a page of the tree so the author list has two members to offer.
const CHILD = wire('c1', { parent: 't1', title: 'Child', author: { id: 'm2', name: 'Grace Hopper' } });
const EXTRA = wire('r1', { title: 'Recent only' });
const TREE: Page[] = [TOP, CHILD, NOTES];
/**
 * What the empty query answers: every page, this stub's server order. Each hit's last edit stands
 * apart from its page's creation, so a row's date can be traced to one moment or the other.
 */
const ALL = [NOTES, TOP, CHILD].map((one, i) => ({
	...hit(one, [[one.title, false]]),
	edited_at: `2026-11-0${i + 1}T05:00:00.000Z`
}));
/** Fifty of a hundred and twenty: the line under the rows counts them. */
const MANY = Array.from({ length: 50 }, (_one, i) => hit(wire(`m${i}`, { title: `Many ${i}` }), [[`Many ${i}`, false]]));
/** A page of the caller's Recent list, as the server answers it. */
function recentOf(page: Page): RecentPage {
	return { page: { ...page }, opened_at: '2026-12-18T08:00:00.000Z' };
}

const searchBody = (init: unknown): Record<string, unknown> =>
	JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;

let app: ReturnType<typeof mount> | null = null;
/** The query client the probe mounts under, made afresh every test. */
let client = testQueryClient();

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
/** What `/api/pages/tags` answers for the next test: none unless a test says. Reset every test. */
const tagState = vi.hoisted(() => ({ tags: [] as Array<{ name: string; count: number }> }));
/** The *Tags* button in the bar, or null. */
const tagsBtn = (): HTMLElement | null => document.querySelector<HTMLElement>('.search-dialog .sf [data-search-tags]');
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
/** The bar's selects, in order: scope, date, the date's field while a window is set, sort. */
const barSelects = (): HTMLSelectElement[] => [
	...document.querySelectorAll<HTMLSelectElement>('.search-dialog .sf select')
];
/** The bar's two day fields, shown only for *Custom…*. */
const barDates = (): HTMLInputElement[] => [
	...document.querySelectorAll<HTMLInputElement>('.search-dialog .sf input[type="date"]')
];
/** The date each row ends with, or null for a row that shows none. */
const rowDates = (): (string | null)[] =>
	rowEls().map((one) => one.querySelector('.rd')?.textContent ?? null);
/** The body of the last search sent. */
const lastSearchBody = (): Record<string, unknown> => {
	const call = fetchStub.mock.calls
		.filter(([url]) => String(url).endsWith('/api/pages/search'))
		.at(-1);
	if (call === undefined) throw new Error('no search was sent');
	return searchBody(call[1]);
};
/** Move a native control the way the member's choice does: set its value, then `change`. */
async function chooseControl(el: HTMLSelectElement | HTMLInputElement, value: string): Promise<void> {
	el.value = value;
	el.dispatchEvent(new Event('change', { bubbles: true }));
	await tick();
}
/** The day a moment reads as on the member's screen — what a row's date must equal. */
const dayText = (iso: string): string => new Date(iso).toLocaleDateString(getLocale());

/** The bar's two picker buttons, in order: location, author. */
const pickBtns = (): HTMLButtonElement[] => [
	...document.querySelectorAll<HTMLButtonElement>('.search-dialog .sf .pick-btn')
];
/** The bar's direction button, shown only while the sort has a direction to flip. */
const dirBtn = (): HTMLButtonElement | null =>
	document.querySelector<HTMLButtonElement>('.search-dialog .sf .dir');
/** The open picker's panel, field, and rows. */
const popEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.search-pick');
const popField = (): HTMLInputElement => {
	const el = document.querySelector<HTMLInputElement>('.search-pick .pq');
	if (el === null) throw new Error('no picker field');
	return el;
};
const popRows = (): HTMLElement[] => [
	...document.querySelectorAll<HTMLElement>('.search-pick .pl .oi')
];
/** The row's own words — a page's title, a member's name — without its path or count. */
const popRowTitle = (row: HTMLElement): string => row.querySelector('.pt')?.textContent ?? '';
/** The row named `title`, wherever it stands in the open list. */
const popRow = (title: string): HTMLElement => {
	const row = popRows().find((one) => popRowTitle(one) === title);
	if (row === undefined) throw new Error(`no picker row: ${title}`);
	return row;
};

/** Open the dialog and wait for the field. */
async function open(): Promise<HTMLInputElement> {
	openSearch();
	await expect.poll(() => dialogEl() !== null).toBe(true);
	const input = inputEl();
	await expect.poll(() => document.activeElement === input).toBe(true);
	return input;
}

/** The page for *In current page*: three paragraphs over a real `PageModel`, as `editor-test-utils.ts` builds one. */
function openPageModel(): PageModel {
	const model = new PageModel(new Y.Doc());
	model.insert({}, [
		{ type: 'p', html: 'the needle in a haystack', indent: 0 },
		{ type: 'p', html: 'another haystack of words', indent: 0 },
		{ type: 'p', html: 'nothing here', indent: 0 }
	]);
	return model;
}

describe('the search dialog', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		gotoStub.mockReset();
		recentState.pages = [];
		recentState.fail = false;
		tagState.tags = [];
		blockJump.pending = null;
		threadJump.pending = null;
		openDocument.id = null;
		openDocument.model = null;
		for (const key of Object.keys(pageParams)) delete pageParams[key];
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/recent')) {
				if (recentState.fail) throw new TypeError('Failed to fetch');
				return envelope({ data: recentState.pages.map((one) => ({ ...one })) });
			}
			if (path.endsWith('/api/pages/tags')) return envelope({ data: tagState.tags.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/search')) {
				const query = String(searchBody(init).query);
				const asked = searchBody(init).tags;
				if (Array.isArray(asked) && asked.length > 10)
					return envelope({ errors: [{ code: 'too_many_tags', message: 'too many tags' }] });
				if (query === 'tagged')
					return envelope({ data: { pages: [{ ...hit(NOTES, [['Meeting notes', false]]), tags: ['a', 'b', 'c', 'd', 'e'] }], total: 1 } });
				if (query === 'boom') throw new TypeError('Failed to fetch');
				if (query === 'long') return envelope({ errors: [{ code: 'query_too_long', message: 'too long' }] });
				if (query === 'none') return envelope({ data: { pages: [], total: 0 } });
				if (query === 'said')
					return envelope({
						data: {
							pages: [
								hit(NOTES, [['Meeting notes', false]], [
									{ block_id: null, thread_id: 'th1', snippet: [{ text: 'said', hit: true }, { text: ' by @Ann', hit: false }] }
								])
							],
							total: 1
						}
					});
				if (query === 'many') return envelope({ data: { pages: MANY, total: 120 } });
				if (query === 'dated')
					return envelope({
						data: {
							pages: [
								hit(
									{ ...NOTES, title: '2031-03-05 plan' },
									[['2031-03-05 plan', false]],
									[{ block_id: 'b1', snippet: [{ text: 'by 2031-03-05 15:00 ', hit: false }, { text: 'dated', hit: true }] }]
								)
							],
							total: 1
						}
					});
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
		client = testQueryClient();
		app = mount(SearchDialogProbe, { target: document.body, props: { client } });
	});

	afterEach(async () => {
		closeSearch();
		if (app !== null) await unmount(app);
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

	it('says a stored date of a snippet in words, and leaves a title as it is', async () => {
		// Mutation caught: the snippet's date shown as it is stored (the digits the editor never shows); a title, which
		// holds no date, rewritten as one.
		const input = await open();
		await userEvent.type(input, 'dated');
		await expect.poll(() => rowEls().length).toBe(1);
		const row = rowEls()[0] as HTMLElement;
		expect(row.querySelector('.rs')?.textContent?.replace(/\s/gu, ' ')).toBe('by March 5, 2031 3:00 PM dated');
		expect(row.querySelector('.rb')?.textContent).toContain('2031-03-05 plan');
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

	it('a hit in a comment wears the comments glyph and opens its thread on its page', async () => {
		// Mutation caught: a comment's row drawn as a block's (no glyph); its press asking a block jump, or none, so the
		// page opens with the thread closed; no navigation to the page.
		await open();
		await userEvent.type(inputEl(), 'said');
		await expect.poll(() => rowEls().length).toBe(1);
		const row = rowEls()[0] as HTMLElement;
		expect(row.querySelector('.rs .rc')).not.toBeNull();
		expect(row.querySelector('.rs')?.textContent).toContain('said by @Ann');
		await userEvent.click(row);
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual([`/p/${NOTES.id}`]);
		expect(threadJump.pending).toMatchObject({ pageId: NOTES.id, threadId: 'th1' });
		expect(blockJump.pending).toBeNull();
	});

	it('*In current page* lists the loaded comments after the blocks, and a comment opens its thread', async () => {
		// Mutation caught: the page's comments left out of the in-page scope; a comment's mention matched or shown as
		// its id; a comment row's press asking a block jump instead of its thread.
		const model = openPageModel();
		openDocument.id = 'open-page';
		openDocument.model = model;
		client.setQueryData(commentsOptions('open-page').queryKey, [
			{
				id: 'th9',
				block_id: null,
				comments: [
					{
						id: 'c9',
						author: { id: 'm1', name: 'Ada Lovelace' },
						body: 'hay for @[u1]',
						mentions: [{ id: 'u1', name: 'Ann' }],
						created_at: '2026-12-17T08:00:00.000Z'
					}
				]
			}
		]);
		await open();
		await chooseControl(barSelects()[0] as HTMLSelectElement, 'page');
		await userEvent.type(inputEl(), 'hay ann');
		await expect.poll(() => rowEls().length).toBe(1);
		expect(rowEls()[0]?.querySelector('.ri svg')).not.toBeNull();
		expect(rowEls()[0]?.querySelector('.rb')?.textContent).toContain('hay for @Ann');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => dialogEl() === null).toBe(true);
		expect(gotoStub).not.toHaveBeenCalled();
		expect(threadJump.pending).toMatchObject({ pageId: 'open-page', threadId: 'th9' });
		expect(blockJump.pending).toBeNull();

		await open();
		await chooseControl(barSelects()[0] as HTMLSelectElement, 'page');
		await userEvent.type(inputEl(), 'hay');
		await expect.poll(() => rowEls().length).toBe(3);
		expect(rowEls().map((one) => one.querySelector('.ri')?.textContent)).toEqual(['¶', '¶', '']);
	});

	it('the scope select narrows the search and wears on, and the field keeps the focus', async () => {
		// Mutation caught: the change leaving the search unrun (the list never narrows); the focus
		// stranded on the select; a control set but wearing nothing.
		const input = await open();
		await expect.poll(() => rowEls().length).toBe(3);
		const scope = barSelects()[0] as HTMLSelectElement;
		await chooseControl(scope, 'titles');
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, titles_only: true });
		expect(scope.classList.contains('on')).toBe(true);
		await expect.poll(() => document.activeElement === input).toBe(true);
	});

	it('*Custom…* opens the two days and the field select; *Any date* closes them and drops both bounds', async () => {
		// Mutation caught: controls shown for the wrong range (day fields under *Today*, the field
		// select always open); `since` and `until` left in the query after *Any date* returns.
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		expect(barSelects()).toHaveLength(3); // scope, date, sort — no field select with no window
		expect(barDates()).toHaveLength(0);
		await chooseControl(barSelects()[1] as HTMLSelectElement, 'custom');
		await expect.poll(() => barSelects()).toHaveLength(4);
		expect(barDates()).toHaveLength(2);
		await chooseControl(barDates()[0] as HTMLInputElement, '2026-12-01');
		await chooseControl(barDates()[1] as HTMLInputElement, '2026-12-03');
		await expect.poll(() => lastSearchBody()).toEqual({
			query: '',
			limit: 50,
			since: new Date(2026, 11, 1).toISOString(),
			until: new Date(2026, 11, 4).toISOString()
		});
		await chooseControl(barSelects()[1] as HTMLSelectElement, '');
		await expect.poll(() => barDates()).toHaveLength(0);
		await expect.poll(() => barSelects()).toHaveLength(3);
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50 });
	});

	it('the row dates follow the sort: each hit reads its edited_at under *Last edited*, nothing under *Best match*', async () => {
		// Mutation caught: the dates shown always, or read from `created_at` — the row tells a day
		// other than the one the sort ranked it by.
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		expect(rowDates()).toEqual([null, null, null]); // no sort, no window: no dates
		const sort = barSelects().at(-1) as HTMLSelectElement;
		await chooseControl(sort, 'edited');
		await expect.poll(() => rowDates()).toEqual(ALL.map((one) => dayText(one.edited_at)));
		// The fixture keeps the two moments apart: the dates are the edits, not the creations.
		expect(rowDates()).not.toEqual(ALL.map((one) => dayText(one.page.created_at)));
		await chooseControl(barSelects().at(-1) as HTMLSelectElement, 'relevance');
		await expect.poll(() => rowDates()).toEqual([null, null, null]);
	});

	it('the direction button reverses a sort, names its way, and a new sort starts the right way round', async () => {
		// Mutation caught: the sort change keeping `reverse` — the new sort starts flipped from the
		// first answer, reversed by a click nobody made; the label not following the sort — the
		// button promising *Z to A* over a date sort.
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		expect(dirBtn()).toBeNull(); // *Best match* has no direction to flip
		await chooseControl(barSelects().at(-1) as HTMLSelectElement, 'title');
		const btn = dirBtn() as HTMLButtonElement;
		expect(btn.getAttribute('aria-label')).toBe(m.search_sort_az());
		expect(btn.getAttribute('aria-pressed')).toBe('false');
		await userEvent.click(btn);
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, sort: 'title', reverse: true });
		expect((dirBtn() as HTMLButtonElement).getAttribute('aria-label')).toBe(m.search_sort_za());
		expect((dirBtn() as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
		await chooseControl(barSelects().at(-1) as HTMLSelectElement, 'edited');
		const after = dirBtn() as HTMLButtonElement;
		expect(after.getAttribute('aria-label')).toBe(m.search_sort_newest());
		expect(after.getAttribute('aria-pressed')).toBe('false');
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, sort: 'edited' });
	});

	it('a filter set with nothing typed shows the listing alone, and a fresh open starts with the bar at rest', async () => {
		// Mutation caught: Recent mixed into a filtered list (its pages stand outside the window
		// the rest obey); filters kept between opens (yesterday's window filters today's dialog).
		recentState.pages = [recentOf(EXTRA)];
		await open();
		await expect.poll(() => rowEls().length).toBe(4);
		expect(headTexts()).toEqual([m.search_recent(), m.search_all()]);
		await chooseControl(barSelects().at(-1) as HTMLSelectElement, 'edited');
		await expect.poll(() => headTexts()).toEqual([]);
		await expect.poll(() => rowEls().length).toBe(3); // the server's listing, no Recent row among them
		expect(rowDates()).toEqual(ALL.map((one) => dayText(one.edited_at)));
		await chooseControl(barSelects().at(-1) as HTMLSelectElement, 'relevance');
		await expect.poll(() => headTexts()).toEqual([m.search_recent(), m.search_all()]);
		await expect.poll(() => rowEls().length).toBe(4);

		await userEvent.keyboard('{Escape}');
		await expect.poll(() => dialogEl() === null).toBe(true);
		const again = await open();
		expect(again.value).toBe('');
		await expect.poll(() => barSelects().map((one) => one.value)).toEqual(['all', '', 'relevance']);
		expect(barSelects().filter((one) => one.classList.contains('on'))).toEqual([]);
		await expect.poll(() => rowDates()).toEqual([null, null, null, null]);
	});

	it('the location button opens its list, a pick narrows the search, and the focus comes back', async () => {
		// Mutation caught: the pick not reaching the search (`under_id` never sent); the focus lost
		// inside the popover; the button never wearing the place it holds.
		const input = await open();
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.click(pickBtns()[0] as HTMLButtonElement);
		await expect.poll(() => popEl() !== null).toBe(true);
		expect(popEl()?.dataset.slot).toBe('popover-content');
		const field = popField();
		await expect.poll(() => document.activeElement === field).toBe(true);

		// The words narrow the list: 'o' leaves *Top* and *Meeting notes*, depth-first.
		await userEvent.type(field, 'o');
		await expect.poll(() => popRows().map(popRowTitle)).toEqual(['Top', 'Meeting notes']);
		await userEvent.keyboard('{ArrowDown}{Enter}'); // ↓ onto *Meeting notes*, Enter picks it
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, under_id: NOTES.id });
		const btn = pickBtns()[0] as HTMLButtonElement;
		expect(btn.textContent).toContain(m.search_loc_under({ title: 'Meeting notes' }));
		expect(btn.classList.contains('on')).toBe(true);
		await expect.poll(() => popEl() === null).toBe(true);
		await expect.poll(() => document.activeElement === input).toBe(true);
	});

	it('reopening the location list wakes on the chosen page; *All locations* drops the limit', async () => {
		// Mutation caught: offidia's `fill(true)` missing — the reopened list wakes on *All
		// locations* instead of the chosen place; the check missing on the chosen row.
		await open();
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.click(pickBtns()[0] as HTMLButtonElement);
		await expect.poll(() => popRows().map(popRowTitle)).toEqual([
			m.search_loc_all(),
			'Top',
			'Child',
			'Meeting notes'
		]);
		await userEvent.click(popRow('Child'));
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, under_id: CHILD.id });
		await expect.poll(() => popEl() === null).toBe(true);

		await userEvent.click(pickBtns()[0] as HTMLButtonElement);
		await expect.poll(() => popRows().map(popRowTitle)).toEqual([
			m.search_loc_all(),
			'Child',
			'Top',
			'Meeting notes'
		]); // the chosen place stands right after *All*
		const chosen = popRow('Child');
		expect(chosen.classList.contains('active')).toBe(true); // and the list wakes on it
		expect(chosen.getAttribute('aria-selected')).toBe('true');
		expect(chosen.querySelector('.ck')).not.toBeNull();

		await userEvent.click(popRow(m.search_loc_all()));
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50 });
		const btn = pickBtns()[0] as HTMLButtonElement;
		expect(btn.textContent).toContain(m.search_loc_all());
		expect(btn.classList.contains('on')).toBe(false);
	});

	it('the author list toggles without closing; Escape leaves the dialog standing', async () => {
		// Mutation caught: the list closing on a toggle (several members cannot be chosen); Escape
		// closing the whole dialog with its list.
		const input = await open();
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.click(pickBtns()[1] as HTMLButtonElement);
		await expect.poll(() => popRows().map(popRowTitle)).toEqual(['Ada Lovelace', 'Grace Hopper']);
		expect(popRow('Grace Hopper').querySelector('small')?.textContent).toBe('1');

		await userEvent.click(popRow('Ada Lovelace'));
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, created_by: ['m1'] });
		expect(popEl()).not.toBeNull(); // the list stays open for a second pick
		expect(popRow('Ada Lovelace').querySelector('.ck')).not.toBeNull();

		await userEvent.click(popRow('Grace Hopper'));
		await expect.poll(() => lastSearchBody()).toEqual({
			query: '',
			limit: 50,
			created_by: ['m1', 'm2']
		});
		expect((pickBtns()[1] as HTMLButtonElement).textContent).toContain(
			m.search_by_more({ name: 'Ada Lovelace', n: 1 })
		);

		await userEvent.click(popRow('Ada Lovelace')); // and off again
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, created_by: ['m2'] });

		await userEvent.keyboard('{Escape}');
		await expect.poll(() => popEl() === null).toBe(true);
		expect(dialogEl()).not.toBeNull(); // the dialog keeps standing
		await expect.poll(() => document.activeElement === input).toBe(true);
	});

	it('offers *In current page* only while a page is open, and hides the other controls under it', async () => {
		// Mutation caught: the server asked; the option offered with no page open.
		await open();
		const scope = barSelects()[0] as HTMLSelectElement;
		expect([...scope.options].map((one) => one.value)).toEqual(['all', 'titles']); // no page open
		closeSearch();

		openDocument.id = 'open-page';
		openDocument.model = openPageModel();
		await open();
		const withPage = barSelects()[0] as HTMLSelectElement;
		expect([...withPage.options].map((one) => one.value)).toEqual(['all', 'titles', 'page']);
		await chooseControl(withPage, 'page');
		expect(barSelects()).toHaveLength(1); // the date and the sort are gone
		expect(pickBtns()).toHaveLength(0); // and so are the two pickers
		expect(inputEl().placeholder).toBe(m.search_in_page());
		fetchStub.mockClear(); // from here on, nothing may reach the server
		await userEvent.type(inputEl(), 'hay');
		await expect.poll(() => rowEls().length).toBe(2); // the in-page hits, after the pause
		expect(searchQueries()).toEqual([]); // the server was not asked
	});

	it('*In current page* lists the matching blocks, and Enter jumps within the open page', async () => {
		// Mutation caught: a navigation; the jump aimed at the wrong page.
		const model = openPageModel();
		openDocument.id = 'open-page';
		openDocument.model = model;
		await open();
		await chooseControl(barSelects()[0] as HTMLSelectElement, 'page');
		await expect.poll(() => msgText()).toBe(m.search_type_something());
		await userEvent.type(inputEl(), 'hay');
		await expect.poll(() => rowEls().length).toBe(2);
		expect(rowEls().map((one) => one.querySelector('.ri')?.textContent)).toEqual(['¶', '¶']);
		expect(rowEls()[0]?.querySelector('mark')?.textContent).toBe('hay');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => dialogEl() === null).toBe(true);
		expect(gotoStub).not.toHaveBeenCalled();
		expect(blockJump.pending).toMatchObject({ pageId: 'open-page', blockId: model.blocks()[0]?.id });
	});
	it("takes `#name`, `#\"two words\"` and `-#name` out of the words and sends them as the search's tags", async () => {
		// Mutation caught: the tokens sent among the words; `-#` sent as a tag to wear; a `#` with no name yet sent as a
		// tag, or narrowing the listing.
		const input = await open();
		await userEvent.type(input, '#Work plan -#done #"big plan"');
		await expect.poll(() => lastSearchBody()).toEqual({
			query: 'plan',
			limit: 50,
			tags: ['Work', 'big plan'],
			without_tags: ['done']
		});
		await userEvent.clear(input);
		await userEvent.type(input, '#');
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50 });
	});

	it('more than ten tags of a kind says so under the field', async () => {
		// Mutation caught: the refusal shown as a failed search, or as no results; the eleventh tag dropped unsaid.
		const input = await open();
		await userEvent.type(input, Array.from({ length: 11 }, (_one, i) => `#t${i}`).join(' '));
		await expect.poll(() => msgText()).toBe(m.search_too_many_tags());
	});

	it('a hit shows up to four of its page\'s tags', async () => {
		// Mutation caught: every tag drawn, or none; a tag drawn as markup.
		const input = await open();
		await userEvent.type(input, 'tagged');
		await expect.poll(() => rowEls().length).toBe(1);
		const shown = [...(rowEls()[0]?.querySelectorAll('[data-row-tags] [data-tag-pill]') ?? [])].map((one) => one.textContent);
		expect(shown).toEqual(['a', 'b', 'c', 'd']);
	});

	it('opened on a tag\'s token, the field holds it and the search narrows by it', async () => {
		// Mutation caught: the opener's query dropped by the clean start of every open; the tag sent among the words.
		openSearch('#Work ');
		await expect.poll(() => dialogEl() !== null).toBe(true);
		expect(inputEl().value).toBe('#Work ');
		await expect.poll(() => lastSearchBody()).toEqual({ query: '', limit: 50, tags: ['Work'] });
		closeSearch();
		await expect.poll(() => dialogEl() === null).toBe(true);
		await open();
		expect(inputEl().value).toBe('');
	});

	it('the Tags button lists the workspace\'s tags with their counts; a pick puts its token in, a second takes it out', async () => {
		// Mutation caught: the button shown with no tag in the workspace; the counts dropped; the list unranked; the
		// pick not written into the query, or added twice; the tick missing; the list asked while the dialog is shut.
		await open();
		await tick();
		expect(tagsBtn()).toBeNull();
		closeSearch();
		await expect.poll(() => dialogEl() === null).toBe(true);
		tagState.tags = [
			{ name: 'Plan', count: 2 },
			{ name: 'big plan', count: 4 },
			{ name: 'Work', count: 7 }
		];
		const input = await open();
		await expect.poll(() => tagsBtn() !== null).toBe(true);
		expect(input.placeholder).toBe(m.search_placeholder_tags());
		await userEvent.type(input, 'notes');
		await userEvent.click(tagsBtn() as HTMLElement);
		await expect.poll(() => popRows().length).toBe(3);
		expect(popRows().map((one) => one.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Work 7', 'big plan 4', 'Plan 2']);
		await userEvent.type(popField(), 'plan');
		await expect.poll(() => popRows().map((one) => one.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Plan 2', 'big plan 4']);
		await userEvent.keyboard('{ArrowDown}{Enter}');
		await expect.poll(() => popEl()).toBeNull();
		expect(inputEl().value).toBe('#"big plan" notes ');
		await expect.poll(() => document.activeElement === inputEl()).toBe(true);
		await expect.poll(() => lastSearchBody()).toEqual({ query: 'notes', limit: 50, tags: ['big plan'] });
		expect(tagsBtn()?.classList.contains('on')).toBe(true);
		await userEvent.click(tagsBtn() as HTMLElement);
		await expect.poll(() => popRows().length).toBe(3);
		const ticked = popRows().find((one) => one.getAttribute('aria-selected') === 'true');
		expect(ticked?.textContent).toContain('big plan');
		await userEvent.click(ticked as HTMLElement);
		expect(inputEl().value).toBe('notes ');
	});

	it('*In current page* reads a tag token as a plain word', async () => {
		// Mutation caught: the token taken out in the page too, every block then matching an empty query.
		const model = new PageModel(new Y.Doc());
		model.insert({}, [
			{ type: 'p', html: 'fix #urgent now', indent: 0 },
			{ type: 'p', html: 'urgent but plain', indent: 0 }
		]);
		openDocument.id = 'open-page';
		openDocument.model = model;
		await open();
		await chooseControl(barSelects()[0] as HTMLSelectElement, 'page');
		await userEvent.type(inputEl(), '#urgent');
		await expect.poll(() => rowEls().length).toBe(1);
		expect(rowEls()[0]?.textContent).toContain('fix #urgent now');
	});
});
