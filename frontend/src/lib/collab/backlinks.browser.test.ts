/**
 * The Chromium project (see `vitest.config.ts`): the backlinks bar of a page (D-034) — *Backlinks N* in the hover
 * row, the list it opens under the title, a row's click — over the real query cache. The wire is stubbed the way
 * `page-tree-drag.browser.test.ts` stubs it: the real `RpcClient` over a stand-in `fetch`, `$app/navigation`
 * mocked. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { QueryClient } from '@tanstack/svelte-query';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { api } from '#lib/api';
import type { Page, PageBacklink, PageBacklinks } from '#lib/api/generated';
import { blockJump } from '#lib/editor/block-jump.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import BacklinksProbe from '#lib/test-support/BacklinksProbe.svelte';
import { backlinksOpen, watchTreeForBacklinks } from './backlinks.svelte';

const gotoStub = vi.hoisted(() => vi.fn(async () => {}));
const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, title: string, icon: string | null = null): Page {
	return {
		id,
		parent_id: null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title,
		icon,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

function entry(page: Page, blockId: string, text: string, target?: string): PageBacklink {
	return { page, block_id: blockId, text, target_block_id: target ?? null };
}

const A = wire('A', 'Alpha', '📄');
const B = wire('B', 'Beta');

/** Three entries from two pages: block `a1` of A twice (the page, then its block `tb`), block `b1` of B, empty. */
const THREE: PageBacklinks = {
	links: [entry(A, 'a1', 'see the target', undefined), entry(A, 'a1', 'see the target', 'tb'), entry(B, 'b1', '')],
	total: 3,
	pages: 2
};
const NONE: PageBacklinks = { links: [], total: 0, pages: 0 };

/** What the stub answers per asked page id. */
let answers: Record<string, PageBacklinks>;

/** The backlinks calls made, by asked id. */
function calls(id: string): number {
	return fetchStub.mock.calls.filter(([url, init]) => {
		if (!String(url).endsWith('/api/pages/page/backlinks')) return false;
		const body = JSON.parse(String((init as { body: string }).body)) as { id: string };
		return body.id === id;
	}).length;
}

const mounted: Array<{ app: ReturnType<typeof mount>; container: HTMLElement }> = [];

function probe(id: string, client = testQueryClient()): HTMLElement {
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(BacklinksProbe, { target: container, props: { client, id } });
	mounted.push({ app, container });
	return container;
}

/** The default each window-level click saw, prevented or not; every click is then prevented so no navigation
 * leaves the test page. Registered on the window, so it runs after the app's own (delegated) handler. */
let seenPrevented: boolean[] = [];
function onWindowClick(event: MouseEvent): void {
	seenPrevented.push(event.defaultPrevented);
	event.preventDefault();
}

beforeEach(() => {
	answers = {};
	gotoStub.mockClear();
	fetchStub.mockReset();
	fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
		const path = String(url);
		if (path.endsWith('/api/pages/page/backlinks')) {
			const body = JSON.parse(String((init as { body: string }).body)) as { id: string };
			return envelope({ data: answers[body.id] ?? NONE });
		}
		throw new Error(`unexpected request: ${path}`);
	});
	backlinksOpen.clear();
	blockJump.pending = null;
	seenPrevented = [];
	window.addEventListener('click', onWindowClick);
});

afterEach(() => {
	window.removeEventListener('click', onWindowClick);
	while (mounted.length > 0) {
		const one = mounted.pop() as { app: ReturnType<typeof mount>; container: HTMLElement };
		void unmount(one.app);
		one.container.remove();
	}
});

describe('the backlinks bar', () => {
	it('Backlinks N counts the pages, and a page nobody links shows nothing', async () => {
		// Mutations caught: the entries counted instead of the pages (3, not 2); two fetches for one page (the button
		// and the list each under its own key, or one of them never sharing the cache).
		answers = { p1: THREE, p2: NONE };
		const one = probe('p1');
		await expect.poll(() => one.querySelector('.bl-tool')?.textContent?.trim()).toBe(m.backlinks_count({ count: 2 }));
		expect(one.querySelector('.bl-tool')?.getAttribute('title')).toBe(m.backlinks_title());
		expect(calls('p1')).toBe(1);
		const two = probe('p2');
		await expect.poll(() => calls('p2')).toBe(1);
		await tick();
		expect(two.querySelector('.bl-tool')).toBeNull();
		expect(two.querySelector('.backlinks')).toBeNull();
	});

	it('the button opens the list and becomes its head; the head folds it again', async () => {
		// Mutation caught: one fold state for every page (the page beside opening with this one).
		answers = { p1: THREE, p3: THREE };
		const client = testQueryClient();
		const one = probe('p1', client);
		const beside = probe('p3', client);
		await expect.poll(() => one.querySelector('.bl-tool')).not.toBeNull();
		await expect.poll(() => beside.querySelector('.bl-tool')).not.toBeNull();
		(one.querySelector('.bl-tool') as HTMLElement).click();
		await tick();
		expect(one.querySelector('.bl-tool')).toBeNull();
		const toggle = one.querySelector<HTMLElement>('.backlinks .bl-toggle');
		expect(toggle?.textContent?.trim()).toBe(m.backlinks_count({ count: 2 }));
		expect(one.querySelectorAll('.backlinks .bl').length).toBe(2);
		expect(beside.querySelector('.backlinks')).toBeNull();
		expect(beside.querySelector('.bl-tool')).not.toBeNull();
		(toggle as HTMLElement).click();
		await tick();
		expect(one.querySelector('.backlinks')).toBeNull();
		expect(one.querySelector('.bl-tool')).not.toBeNull();
	});

	it('a row is the source page and the block, once per block, and opens the block', async () => {
		// Mutations caught: one row per entry (block `a1` twice); the jump not asked before the navigation; a
		// modified click hijacked (Ctrl+click opening in this tab instead of the browser's new tab).
		answers = { p1: THREE };
		backlinksOpen.add('p1');
		const one = probe('p1');
		await expect.poll(() => one.querySelectorAll('.bl').length).toBe(2);
		const [first, second] = [...one.querySelectorAll<HTMLAnchorElement>('.bl')];
		expect(first.getAttribute('href')).toBe('/p/A#a1');
		expect(first.querySelector('.bl-i')?.textContent).toBe('📄');
		expect(first.querySelector('.bl-t')?.textContent).toBe('Alpha');
		expect(first.querySelector('small')?.textContent).toBe('see the target');
		expect(second.getAttribute('href')).toBe('/p/B#b1');
		expect(second.querySelector('.bl-i svg')).not.toBeNull(); // the tree's page mark for a page with no icon
		expect(second.querySelector('.bl-t')?.textContent).toBe('Beta');
		expect(second.querySelector('small')).toBeNull();

		first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
		expect(gotoStub).not.toHaveBeenCalled();
		expect(seenPrevented).toEqual([false]);
		expect(blockJump.pending).toBeNull();

		first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
		expect(gotoStub).toHaveBeenCalledWith('/p/A#a1');
		expect(seenPrevented).toEqual([false, true]);
		expect(blockJump.pending?.pageId).toBe('A');
		expect(blockJump.pending?.blockId).toBe('a1');
	});

	it('a row says a stored date of its block in words', async () => {
		// Mutation caught: the block's date shown as it is stored, digits the editor never shows.
		answers = { p1: { links: [entry(A, 'a1', 'due 2031-03-05, see the target')], total: 1, pages: 1 } };
		backlinksOpen.add('p1');
		const one = probe('p1');
		await expect.poll(() => one.querySelector('.bl small')?.textContent).toBe('due March 5, 2031, see the target');
	});

	it('a second view of the page asks again under the app\'s default freshness', async () => {
		// Mutation caught: `staleTime: 0` dropped from `backlinksOptions` — under the app's 30 s default, a page opened
		// again (or beside itself) would show the list from its first view, missing links made since.
		answers = { p1: THREE };
		const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
		probe('p1', client);
		await expect.poll(() => calls('p1')).toBe(1);
		probe('p1', client);
		await expect.poll(() => calls('p1')).toBe(2);
	});

	it('a fresh tree answer asks again', async () => {
		// Mutation caught: the list stale until a reload (the tree's answers never invalidating the backlinks).
		answers = { p1: THREE };
		const client = testQueryClient();
		const stop = watchTreeForBacklinks(client);
		try {
			probe('p1', client);
			await expect.poll(() => calls('p1')).toBe(1);
			client.setQueryData(api.pagesservice.tree.queryKey(), [A, B]);
			await expect.poll(() => calls('p1')).toBe(2);
		} finally {
			stop();
		}
	});
});
