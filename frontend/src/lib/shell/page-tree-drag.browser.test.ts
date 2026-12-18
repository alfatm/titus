/**
 * The Chromium project (see `vitest.config.ts`): the tree's drag where layout is real — zones measured
 * off live rects, `elementFromPoint` answering what the pointer stands over, and one test driven by a
 * real Playwright mouse. jsdom has neither, which is why this behaviour is pinned here and not in
 * `page-tree.svelte.test.ts`. The wire is stubbed the way that test stubs it: the real `RpcClient` over
 * a stand-in `fetch`, `$app/navigation` and `$app/state` mocked. Each test names in a comment the
 * mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';

import * as m from '#lib/paraglide/messages.js';
import type { Page } from '#lib/api/generated';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import PageTreeProbe from '#lib/test-support/PageTreeProbe.svelte';
import { folds } from './page-tree-folds.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string; title?: string; icon?: string } = {}): Page {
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

/** The tree the stub answers: `t1` (with `k1`, `k2`; `g1` under `k1`) and `t2`. With `t1` open and
 * `k1` closed the rows read `t1 k1 k2 t2`. */
const TREE: Page[] = [
	wire('t1', { title: 'Top one', icon: '📄' }),
	wire('k1', { parent: 't1', title: '' }),
	wire('g1', { parent: 'k1', title: 'Deep down' }),
	wire('k2', { parent: 't1', title: 'Second child' }),
	wire('t2', { title: 'Top two' })
];
const IDS = ['t1', 'k1', 'k2', 'g1', 't2'];

/** The tree the stub currently answers; the place call edits it, the way the server would. */
let pages: Page[];

let app: ReturnType<typeof mount> | null = null;
let container: HTMLDivElement | null = null;

/** One pointer event at a viewport point, thrown at whatever stands under it — the way a real
 * press finds its target. */
async function pointer(type: string, x: number, y: number): Promise<void> {
	const hit = document.elementFromPoint(x, y);
	if (hit === null) throw new Error(`nothing under the pointer at ${x},${y}`);
	hit.dispatchEvent(
		new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: 'mouse' })
	);
	await tick();
}

const rowIds = (): string[] =>
	[...document.querySelectorAll('.tnode')].map((row) => (row as HTMLElement).dataset.id ?? '');
const rowEl = (id: string): HTMLElement => {
	const row = document.querySelector<HTMLElement>(`.tnode[data-id="${id}"]`);
	if (row === null) throw new Error(`no row for ${id}`);
	return row;
};
const rectOf = (id: string): DOMRect => rowEl(id).getBoundingClientRect();
const centerOf = (id: string): { x: number; y: number } => {
	const rect = rectOf(id);
	return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
};
const ghostEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.tree-ghost');
const lineEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.drop-line');
const dragging = (): boolean => document.body.classList.contains('block-dragging');
const treeCalls = (): number =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/api/pages/tree')).length;
const placeBodies = (): Array<Record<string, unknown>> =>
	fetchStub.mock.calls
		.filter(([url]) => String(url).endsWith('/page/place/set'))
		.map(([, init]) => JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>);

/** Press the middle of a row and move 8px: past the 5px threshold, so the drag has started. */
async function startDrag(id: string): Promise<{ x: number; y: number }> {
	const start = centerOf(id);
	await pointer('pointerdown', start.x, start.y);
	await pointer('pointermove', start.x + 8, start.y);
	return start;
}

describe('dragging a page in the tree', () => {
	beforeEach(async () => {
		localStorage.clear();
		for (const id of IDS) {
			const open = folds.isOpen(id);
			if (open) folds.toggle(id);
		}
		folds.openAll(['t1']);
		pages = TREE.map((one) => ({ ...one }));
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			const path = String(url);
			// A fresh array each call: react-query notices a new answer by value, and a place call
			// may have edited `pages` in place.
			const fresh = (): Page[] => pages.map((one) => ({ ...one }));
			if (path.endsWith('/api/pages/tree')) return envelope({ data: fresh() });
			if (path.endsWith('/page/place/set')) {
				const body = JSON.parse(String((init as { body: string }).body)) as {
					id: string;
					parent_id?: string;
				};
				const moved = pages.find((one) => one.id === body.id);
				if (moved === undefined) return envelope({ errors: [{ code: 'page_not_found' }] });
				moved.parent_id = body.parent_id ?? null;
				return envelope({ data: moved });
			}
			throw new Error(`unexpected request: ${path}`);
		});
		container = document.createElement('div');
		document.body.append(container);
		const client = testQueryClient();
		app = mount(PageTreeProbe, { target: container, props: { client } });
		await expect.poll(rowIds).toEqual(['t1', 'k1', 'k2', 't2']);
	});

	afterEach(() => {
		if (app !== null) void unmount(app);
		app = null;
		if (container !== null) container.remove();
		container = null;
	});

	it('a press that barely moves starts nothing, and so does one on the fold', async () => {
		// Mutation caught: the 5px threshold dropped (a click's wobble starts a drag), or the `.tw`/`.ta`
		// exclusion dropped (the fold's own press seeds a drag of its row).
		const start = centerOf('t2');
		await pointer('pointerdown', start.x, start.y);
		await pointer('pointermove', start.x + 4, start.y); // 4px: under the 5px threshold
		// Checked while the press still stands: only a started drag would show anything now.
		expect(ghostEl()).toBeNull();
		expect(dragging()).toBe(false);
		await pointer('pointerup', start.x + 4, start.y);
		expect(ghostEl()).toBeNull();
		expect(dragging()).toBe(false);
		expect(placeBodies()).toEqual([]);
		// A press on `t1`'s fold moved 40px: still no drag.
		const toggle = rowEl('t1').querySelector<HTMLElement>('.tw');
		if (toggle === null) throw new Error('no fold toggle on t1');
		const rect = toggle.getBoundingClientRect();
		const x = Math.round(rect.left + rect.width / 2);
		const y = Math.round(rect.top + rect.height / 2);
		await pointer('pointerdown', x, y);
		await pointer('pointermove', x, y + 40);
		expect(ghostEl()).toBeNull();
		expect(dragging()).toBe(false);
		await pointer('pointerup', x, y + 40);
		expect(ghostEl()).toBeNull();
		expect(dragging()).toBe(false);
		expect(placeBodies()).toEqual([]);
	});

	it('dropping a page in the middle of another sends one place, unfolds the parent and refetches', async () => {
		// Mutation caught: `in` sending the wrong parent, the new parent left folded, the tree not
		// refetched, or the ghost and the body's grabbing tone left behind.
		const over = centerOf('k2');
		await startDrag('t2');
		await pointer('pointermove', over.x, over.y);
		await expect.poll(() => rowEl('k2').classList.contains('drop-in')).toBe(true);
		expect(lineEl()).toBeNull();
		const ghost = ghostEl();
		if (ghost === null) throw new Error('no ghost');
		expect(ghost.textContent?.trim()).toBe('Top two');
		expect(ghost.style.transform).toBe(`translate(${over.x + 12}px, ${over.y + 8}px)`);
		// The ghost rides above the tree and must never catch the pointer: one that did would stand between
		// the pointer and every row it passes. Mutation caught: its `position: fixed` or `pointer-events: none` lost.
		const box = ghost.getBoundingClientRect();
		expect(getComputedStyle(ghost).position).toBe('fixed');
		expect(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('.tree-ghost')).toBeNull();
		expect(dragging()).toBe(true);
		const trees = treeCalls();
		await pointer('pointerup', over.x, over.y);
		// One call, `parent_id` and no `after_id` key at all (strict equal: a set `undefined` would pass
		// a plain equal).
		await expect.poll(placeBodies).toStrictEqual([{ id: 't2', parent_id: 'k2' }]);
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		await expect.poll(() => rowEl('t2').style.getPropertyValue('--d')).toBe('2');
		await expect
			.poll(() => JSON.parse(localStorage.getItem('titus:expanded') ?? '[]') as string[])
			.toContain('k2');
		expect(rowIds()).toEqual(['t1', 'k1', 'k2', 't2']);
		await expect.poll(ghostEl).toBeNull();
		expect(dragging()).toBe(false);
	});

	it('the top quarter shows the line at the row\'s top edge, and the drop stands before it', async () => {
		// Mutation caught: the line's geometry changed (−2px shift, the depth indent), or a `before`
		// zone mapped as an `after` when sending.
		const rect = rectOf('k2');
		const x = Math.round(rect.left + rect.width / 2);
		const y = Math.round(rect.top + rect.height * 0.1);
		await startDrag('t2');
		await pointer('pointermove', x, y);
		await expect.poll(() => lineEl()?.style.top).toBe(`${rect.top - 2}px`);
		const line = lineEl();
		if (line === null) throw new Error('no line');
		// The line marks a place and catches nothing. Mutation caught: its `pointer-events: none` lost.
		const bar = line.getBoundingClientRect();
		expect(document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2)?.closest('.drop-line')).toBeNull();
		expect(line.style.left).toBe(`${rect.left + 38}px`); // depth 1: left + 1·14 + 24
		expect(rowEl('k2').classList.contains('drop-in')).toBe(false);
		await pointer('pointerup', x, y);
		await expect.poll(placeBodies).toStrictEqual([{ id: 't2', parent_id: 't1', after_id: 'k1' }]);
	});

	it('a page dragged over its own child offers nothing and sends nothing', async () => {
		// Mutation caught: the descendant guard missing in the component — no lit row, no line, and the
		// release reaching no `dropPlace` call at all.
		await startDrag('t1');
		const over = centerOf('k2');
		await pointer('pointermove', over.x, over.y);
		await tick();
		expect(document.querySelector('.drop-in')).toBeNull();
		expect(lineEl()).toBeNull();
		await pointer('pointerup', over.x, over.y);
		expect(placeBodies()).toEqual([]);
	});

	it('Escape ends the drag at once, and the release after it sends nothing', async () => {
		// Mutation caught: Escape ignored, or the drag ended but the release dropping anyway.
		const over = centerOf('k2');
		await startDrag('t2');
		await pointer('pointermove', over.x, over.y);
		await expect.poll(() => rowEl('k2').classList.contains('drop-in')).toBe(true);
		const user = userEvent.setup();
		await user.keyboard('{Escape}');
		await expect.poll(ghostEl).toBeNull();
		expect(lineEl()).toBeNull();
		expect(dragging()).toBe(false);
		await pointer('pointerup', over.x, over.y);
		expect(placeBodies()).toEqual([]);
	});

	it('the click that follows a release over a row opens nothing', async () => {
		// Mutation caught: the 300ms click guard dropped — the drag letting go over a row's link then
		// navigates.
		const start = await startDrag('t2');
		await pointer('pointermove', start.x, start.y); // over its own row: no target
		await pointer('pointerup', start.x, start.y);
		let reached = false;
		const onDoc = (event: MouseEvent): void => {
			event.preventDefault(); // so the test page could never navigate by accident
			reached = true;
		};
		document.addEventListener('click', onDoc);
		const link = rowEl('t2').querySelector<HTMLElement>('.tt');
		if (link === null) throw new Error('no title link on t2');
		const handled = !link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		document.removeEventListener('click', onDoc);
		expect(handled).toBe(true); // the guard answered the click first
		expect(reached).toBe(false); // and it never bubbled
	});

	it('a refused move names itself under the head, refetches, and clears on the next drag', async () => {
		// Mutation caught: a failure that shows nothing, a tree not refetched after a failure, or a
		// failure line that never leaves.
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			// A fresh array each call: react-query notices a new answer by value, and a place call
			// may have edited `pages` in place.
			const fresh = (): Page[] => pages.map((one) => ({ ...one }));
			if (path.endsWith('/api/pages/tree')) return envelope({ data: fresh() });
			return envelope({ errors: [{ code: 'page_cycle' }] });
		});
		const over = centerOf('k2');
		await startDrag('t2');
		await pointer('pointermove', over.x, over.y);
		const trees = treeCalls();
		await pointer('pointerup', over.x, over.y);
		await expect
			.poll(() => document.querySelector('[role="alert"]')?.textContent?.trim())
			.toBe(m.tree_move_failed());
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		expect(rowIds()).toEqual(['t1', 'k1', 'k2', 't2']);
		// The next drag start takes the line away; the release, over its own row, sends nothing new.
		await startDrag('t2');
		await expect.poll(() => document.querySelector('[role="alert"]')).toBeNull();
		const places = placeBodies().length;
		const own = centerOf('t2');
		await pointer('pointerup', own.x, own.y);
		expect(placeBodies()).toHaveLength(places);
	});

	it('the real mouse drags a title link onto a row and the page lands inside it', async () => {
		// Mutation caught: `draggable="false"` dropped from the title link — the browser's own link drag
		// then takes the pointer stream away and the row's drag never starts.
		const user = userEvent.setup();
		const link = rowEl('t2').querySelector<HTMLElement>('.tt');
		if (link === null) throw new Error('no title link on t2');
		const target = { targetPosition: { x: 80, y: 15 } } as Parameters<typeof user.dragAndDrop>[2];
		await user.dragAndDrop(link, rowEl('k2'), target);
		await expect.poll(placeBodies).toStrictEqual([{ id: 't2', parent_id: 'k2' }]);
	});
});
