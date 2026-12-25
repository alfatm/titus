/**
 * The Chromium project (see `vitest.config.ts`): the Library dialog where the portal and the click
 * are real — the tabs and their counts, the tree's order, the filter with its marks, the sort, the
 * arrows and Enter, and the star over a stubbed `fetch` the way `TrashDialog.browser.test.ts`
 * stubs it: the real `RpcClient` over a stand-in `fetch`, `$app/navigation` mocked so `goto` is a
 * spy. The query client goes on context through `setQueryClientContext` in a plain function
 * component — the browser project mounts with plain Svelte, so there is no `wrapper` — and the
 * app's one `ToastHost` stands beside the dialog to speak the toasts. Each test names in a comment
 * the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Component } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import type { Page, RecentPage } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import ToastHost from '#lib/ui/ToastHost.svelte';
import LibraryDialog from './LibraryDialog.svelte';
import { closeLibrary, openLibrary } from './library-dialog.svelte';

const fetchStub = vi.hoisted(() => vi.fn());
const gotoStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string | null; title?: string; icon?: string | null; edited?: string } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-16T08:00:00.000Z',
		edited_at: opts.edited ?? '2026-12-16T08:00:00.000Z'
	};
}

/**
 * The tree's answer — *Alpha*, then its child *Beta notes*, then *Gamma* — listed with *Beta*'s seat
 * after *Gamma*'s, so the answer's own order is not the tree's. The moments the sort reads: *Beta*
 * newest, *Gamma* next, *Alpha* oldest.
 */
const ALPHA = wire('p1', { title: 'Alpha', icon: '📄', edited: '2026-12-16T08:00:00.000Z' });
const GAMMA = wire('p3', { title: 'Gamma', edited: '2026-12-17T08:00:00.000Z' });
const BETA = wire('p2', { parent: 'p1', title: 'Beta notes', edited: '2026-12-18T08:00:00.000Z' });
const TREE: Page[] = [ALPHA, GAMMA, BETA];

/** What the favourites and the Recent list answer next — per test. */
const lists = vi.hoisted(() => ({
	favs: [] as Page[],
	recent: [] as RecentPage[]
}));

const body = (init: unknown): Record<string, unknown> =>
	JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;

/** The dialog frame: sets the client on context as `QueryClientProvider` does, then renders the
 * component it is given — under this frame's context, which is where the client now stands. */
const frame = ((anchor: unknown, props: { client: QueryClient; component: unknown }) => {
	setQueryClientContext(props.client);
	const render = props.component as (anchor: unknown, props: Record<string, never>) => void;
	render(anchor, {});
}) as unknown as Component<{ client: QueryClient; component: unknown }>;

let app: ReturnType<typeof mount> | null = null;
let toastApp: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;

const dialogEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.library-dialog');
const inputEl = (): HTMLInputElement => {
	const input = document.querySelector<HTMLInputElement>('.library-dialog .lib-input');
	if (input === null) throw new Error('no library input');
	return input;
};
const sortEl = (): HTMLSelectElement => {
	const select = document.querySelector<HTMLSelectElement>('.library-dialog .lib-sort');
	if (select === null) throw new Error('no library sort');
	return select;
};
const tabEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.library-dialog .lib-tabs button')];
const tabCount = (tab: HTMLElement): string => (tab.querySelector('small')?.textContent ?? '').trim();
const rowEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.library-dialog .lib-row')];
const rowTitle = (row: HTMLElement): string => (row.querySelector('.lb b')?.textContent ?? '').trim();
const msgText = (): string => (document.querySelector('.library-dialog .msg')?.textContent ?? '').trim();
const starBtn = (row: HTMLElement): HTMLButtonElement => {
	const btn = row.querySelector<HTMLButtonElement>('button.lib-star');
	if (btn === null) throw new Error('no star button');
	return btn;
};
/** The bodies sent to `/api/pages/page/favorite/set`, in order. */
const setBodies = (): unknown[] =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/page/favorite/set')).map(([, init]) => body(init));

/** Open the dialog and wait for the field. */
async function open(): Promise<HTMLInputElement> {
	openLibrary();
	await expect.poll(() => dialogEl() !== null).toBe(true);
	const input = inputEl();
	await expect.poll(() => document.activeElement === input).toBe(true);
	return input;
}

describe('the library dialog', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		gotoStub.mockReset();
		lists.favs = [GAMMA, BETA];
		lists.recent = [
			{ page: BETA, opened_at: '2026-12-18T10:00:00.000Z' },
			{ page: ALPHA, opened_at: '2026-12-17T10:00:00.000Z' }
		];
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: lists.favs.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/recent')) return envelope({ data: lists.recent.map((one) => ({ ...one })) });
			if (path.endsWith('/page/favorite/set')) {
				const id = String(body(init).page_id);
				const held = [ALPHA, GAMMA, BETA].find((one) => one.id === id);
				if (held === undefined) return envelope({ errors: [{ code: 'not_found', message: 'no page' }] });
				const next = lists.favs.some((one) => one.id === id)
					? lists.favs.filter((one) => one.id !== id)
					: [...lists.favs, held];
				lists.favs = next;
				return envelope({ data: next.map((one) => ({ ...one })) });
			}
			throw new Error(`unexpected request: ${path}`);
		});
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container, props: { client: testQueryClient(), component: LibraryDialog } });
		toastApp = mount(ToastHost, { target: container });
	});

	afterEach(() => {
		closeLibrary();
		if (toastApp !== null) void unmount(toastApp);
		if (app !== null) void unmount(app);
		app = null;
		toastApp = null;
		container?.remove();
	});

	it('opening shows the Pages tab with every page in tree order and the counts on all three tabs', async () => {
		// Mutation caught: the rows in the answer's own order (*Beta* last) or breadth first; the
		// counts reading the filtered rows or one tab's list on all three; the Pages tab not the one
		// shown at the open; the row's icon missing.
		await open();
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Alpha', 'Beta notes', 'Gamma']);
		expect(tabEls().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
		await expect.poll(() => tabEls().map(tabCount)).toEqual(['2', '2', '3']);
		expect(rowEls()[0]?.querySelector('.li')?.textContent).toBe('📄');
	});

	it('typing a word filters the rows and marks the word, and Recently edited reorders them', async () => {
		// Mutation caught: the marks missing (`<mark>` never drawn); the sort never applied (the
		// order unchanged); the select left at the last sort at a new open; the filter run on the
		// unsorted list with the sort dropped.
		const input = await open();
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Alpha', 'Beta notes', 'Gamma']);
		expect(sortEl().value).toBe('default');
		await userEvent.type(input, 'beta');
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Beta notes']);
		expect(rowEls()[0]?.querySelector('b mark')?.textContent).toBe('Beta');
		await userEvent.clear(input);
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Alpha', 'Beta notes', 'Gamma']);
		sortEl().value = 'edited';
		sortEl().dispatchEvent(new Event('change', { bubbles: true }));
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Beta notes', 'Gamma', 'Alpha']);
	});

	it('ArrowDown then Enter opens the second row\'s page and closes the dialog', async () => {
		// Mutation caught: the arrows not moving the active row (Enter opening the first); the
		// dialog left open after the choice; the wrong id in the path; `.active` not following.
		await open();
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Alpha', 'Beta notes', 'Gamma']);
		await userEvent.keyboard('{ArrowDown}');
		expect(rowEls()[1]?.classList.contains('active')).toBe(true);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual(['/p/p2']);
		await expect.poll(() => dialogEl() === null).toBe(true);
	});

	it('the star of a row that is no favourite sends set with favorite: true, fills, and does not open the page', async () => {
		// Mutation caught: the row opening too (the `stopPropagation` dropped); the flag inverted
		// (an unfavourite sent `favorite: false`); the wrong row's id; the answer not written into the
		// cache the dialog reads (the star stays hollow after the server marked the page). The dialog
		// stands on the app's one cache here, the one `setFavorite` writes, as it does in the app.
		if (app !== null) await unmount(app);
		queryClient.clear();
		app = mount(frame, { target: container!, props: { client: queryClient, component: LibraryDialog } });
		try {
			await open();
			await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Alpha', 'Beta notes', 'Gamma']);
			const alphaRow = rowEls()[0] as HTMLElement; // *Alpha* stands out of the favourites.
			expect(starBtn(alphaRow).querySelector('svg')?.getAttribute('fill')).toBe('none');
			await userEvent.click(starBtn(alphaRow));
			await expect.poll(() => setBodies()).toEqual([{ page_id: 'p1', favorite: true }]);
			await expect.poll(() => starBtn(rowEls()[0] as HTMLElement).querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
			expect(starBtn(rowEls()[0] as HTMLElement).title).toBe(m.tree_favorite_remove());
			expect(gotoStub).not.toHaveBeenCalled();
			await expect.poll(() => dialogEl() !== null).toBe(true);
		} finally {
			closeLibrary();
			if (app !== null) await unmount(app);
			app = null;
			queryClient.clear();
		}
	});

	it('the Favorites tab lists the favourites in their own order, and an empty Recent says so', async () => {
		// Mutation caught: the favourites in the tree's order (*Alpha*, *Beta notes*) instead of
		// theirs; the empty Recent shown as *No pages match* or as another tab's empty line; the
		// tab click not switching the rows.
		lists.recent = [];
		await open();
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Alpha', 'Beta notes', 'Gamma']);
		await userEvent.click(tabEls()[0] as HTMLElement); // Favorites
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Gamma', 'Beta notes']);
		await userEvent.click(tabEls()[1] as HTMLElement); // Recent
		await expect.poll(() => msgText()).toBe(m.library_empty_recent());
		expect(rowEls()).toHaveLength(0);
	});
});