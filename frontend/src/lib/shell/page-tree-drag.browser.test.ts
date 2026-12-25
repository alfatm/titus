/**
 * The Chromium project (see `vitest.config.ts`): the tree's drag where layout is real — zones measured
 * off live rects, `elementFromPoint` answering what the pointer stands over, and one test driven by a
 * real Playwright mouse — and the row menu's moves, which need the menu host mounted as
 * `Gutter.browser.test.ts` does. jsdom has neither, which is why this behaviour is pinned here and not in
 * `page-tree.svelte.test.ts`. The wire is stubbed the way that test stubs it: the real `RpcClient` over
 * a stand-in `fetch`, `$app/navigation` and `$app/state` mocked. Each test names in a comment the
 * mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import type { Page } from '#lib/api/generated';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import PageTreeProbe from '#lib/test-support/PageTreeProbe.svelte';
import { closeTemplates, templatesDialog } from '#lib/templates/templates-dialog.svelte';
import { folds } from './page-tree-folds.svelte';
import { sideSections } from './side-sections.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());
// What these tests pin is which words the tree hands the toast; the queue itself is another component's.
const toastStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('#lib/ui/toast.svelte', async (original) => ({
	...(await original<typeof import('#lib/ui/toast.svelte')>()),
	toast: toastStub
}));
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
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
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
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The open menu's row labels, in place; [] while none stands. */
function menuLabels(): string[] {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.item .lb')].map(
		(lb) => lb.firstChild?.textContent?.trim() ?? ''
	);
}
/** The open menu's row drawn with `label`, or null. */
function menuRow(label: string): HTMLElement | null {
	const box = menuBox();
	if (box === null) return null;
	return (
		[...box.querySelectorAll<HTMLElement>('.item')].find(
			(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === label
		) ?? null
	);
}
const filterEl = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.menu-filter');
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

/** Right-click the middle of a row: that page's menu opens at the pointer, and stands. */
async function rightClick(id: string): Promise<void> {
	const at = centerOf(id);
	rowEl(id).dispatchEvent(
		new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y })
	);
	await expect.poll(() => menuBox() !== null).toBe(true);
}

let host: ReturnType<typeof mount> | null = null;
let client: ReturnType<typeof testQueryClient> | null = null;

describe('dragging a page in the tree', () => {
	beforeEach(async () => {
		localStorage.clear();
		for (const id of IDS) {
			const open = folds.isOpen(id);
			if (open) folds.toggle(id);
		}
		folds.openAll(['t1']);
		pages = TREE.map((one) => ({ ...one }));
		toastStub.mockReset();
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
		client = testQueryClient();
		app = mount(PageTreeProbe, { target: container, props: { client } });
		host = mount(MenuHost, { target: document.body });
		await expect.poll(rowIds).toEqual(['t1', 'k1', 'k2', 't2']);
	});

	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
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

	it('while *Recently edited* sorts the pages, a press that travels starts no drag and sends no place', async () => {
		// Mutation caught: the `pagesSort === 'edited'` guard dropped from the press (a drop among rows sorted by
		// date, whose order is not the tree's, would place the page beside the wrong neighbour).
		sideSections.setPagesSort('edited');
		try {
			await tick();
			const start = centerOf('t2');
			const over = centerOf('t1');
			await pointer('pointerdown', start.x, start.y);
			await pointer('pointermove', start.x + 8, start.y);
			await pointer('pointermove', over.x, over.y);
			expect(ghostEl()).toBeNull();
			expect(dragging()).toBe(false);
			await pointer('pointerup', over.x, over.y);
			expect(placeBodies()).toEqual([]);
		} finally {
			sideSections.setPagesSort('manual');
		}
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

	it('a refused move says so in a toast and refetches; a page gone meanwhile says that instead', async () => {
		// Mutation caught: a failure that shows nothing, a tree not refetched after a failure; `not_found`
		// told as the general words, or a refusal toasting a move that never happened.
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
		await expect.poll(() => toastStub.mock.calls.map((call) => call[0])).toEqual([m.tree_move_failed()]);
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		expect(rowIds()).toEqual(['t1', 'k1', 'k2', 't2']);
		// The page trashed by someone else meanwhile: the toast says it is gone, and the tree is read again.
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: pages.map((one) => ({ ...one })) });
			return envelope({ errors: [{ code: 'not_found' }] });
		});
		toastStub.mockReset();
		await startDrag('t2');
		await pointer('pointermove', over.x, over.y);
		const before = treeCalls();
		await pointer('pointerup', over.x, over.y);
		await expect.poll(() => toastStub.mock.calls.map((call) => call[0])).toEqual([m.tree_page_gone()]);
		await expect.poll(treeCalls).toBeGreaterThan(before);
	});

	it('a page dropped under another parent says where it went; a new order among its siblings says nothing', async () => {
		// Mutation caught: no toast after a re-parenting drop; the toast naming the old parent or the page
		// itself; a toast after an order change that kept the parent; the top-level words for a nested drop.
		const over = centerOf('k2');
		await startDrag('t2');
		await pointer('pointermove', over.x, over.y);
		await pointer('pointerup', over.x, over.y);
		await expect.poll(placeBodies).toStrictEqual([{ id: 't2', parent_id: 'k2' }]);
		await expect
			.poll(() => toastStub.mock.calls.map((call) => call[0]))
			.toEqual([m.tree_moved_under({ title: 'Second child' })]);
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

	it('the row menu stands in offidia\'s order, disabled at the end of the row it cannot leave', async () => {
		// Mutation caught: the three new rows dropped or reordered (the menu no longer reads as offidia's
		// 1-3-4-6-7-8-9-13); the disabled flag inverted, or taken from the neighbour rather than the page —
		// the first sibling could be told *Move up* (and would send a place that stands nowhere).
		await rightClick('t1');
		await expect.poll(menuLabels).toEqual([
			m.tree_add_inside(),
			m.db_new_database(),
			m.tpl_new_page(),
			m.tree_duplicate(),
			m.tpl_save_as(),
			m.tree_move_up(),
			m.tree_move_down(),
			m.tree_rename(),
			m.tree_move_to(),
			m.tree_favorite_add(),
			m.tree_copy_link(),
			m.tree_open_new_tab(),
			m.tree_export(),
			m.tree_move_to_trash()
		]);
		expect(menuRow(m.tree_move_up())?.hasAttribute('data-disabled')).toBe(true);
		expect(menuRow(m.tree_move_down())?.hasAttribute('data-disabled')).toBe(false);
		closeMenu();
		await expect.poll(() => menuBox()).toBeNull();
		await rightClick('t2');
		await expect
			.poll(() => menuRow(m.tree_move_down())?.hasAttribute('data-disabled'))
			.toBe(true);
		expect(menuRow(m.tree_move_up())?.hasAttribute('data-disabled')).toBe(false);
	});

	it('the menu\'s template rows open the dialog ticked for this page, and save the page as a template', async () => {
		// Mutation caught: *New page from template…* opening the dialog for the page open rather than the row's, or
		// unticked; *Save as template* sending another page, or saving without a word.
		const user = userEvent.setup();
		await rightClick('t1');
		await user.click(menuRow(m.tpl_new_page())!);
		expect(templatesDialog.open).toBe(true);
		expect(templatesDialog.mode).toEqual({ kind: 'new', under: { id: 't1', title: 'Top one' } });
		closeTemplates();
		const answer = fetchStub.getMockImplementation();
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			if (String(url).endsWith('/template/create')) return envelope({ data: { ...wire('tt', { title: 'Top one' }), template: true } });
			return answer?.(url, init);
		});
		await rightClick('t1');
		await user.click(menuRow(m.tpl_save_as())!);
		const sent = (): unknown[] =>
			fetchStub.mock.calls
				.filter(([url]) => String(url).endsWith('/template/create'))
				.map(([, init]) => JSON.parse(String((init as { body: string }).body)));
		await expect.poll(sent).toEqual([{ from: 't1' }]);
		await expect.poll(() => toastStub.mock.calls.map((call) => call[0])).toContain(m.tpl_saved({ name: 'Top one' }));
	});

	it('the menu\'s Move down sends one setPlace after the next sibling, with no parent_id key', async () => {
		// Mutation caught: `siblingPlace` down naming the page itself rather than its neighbour (the
		// move lands nowhere); `sendPlace` writing `parent_id` as a null-valued key for a top-level page
		// (strict equal catches it); the row that opened the menu being the one sent rather than moved.
		const user = userEvent.setup();
		await rightClick('t1');
		const down = menuRow(m.tree_move_down());
		if (down === null) throw new Error('no Move down row');
		const trees = treeCalls();
		await user.click(down);
		await expect.poll(placeBodies).toStrictEqual([{ id: 't1', after_id: 't2' }]);
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		await expect.poll(() => menuBox()).toBeNull();
		// Same parent, a new order: no word (mutation caught: every move toasting).
		expect(toastStub).not.toHaveBeenCalled();
	});

	it('*Move down* works its place out from the tree as it stands when picked, not when the menu opened', async () => {
		// Mutation caught: the place read when the menu opened (`after_id: t2` sent for a sibling that has since moved
		// under `k2`, or past the page that took its place); a page left with no sibling below still sending a move.
		const user = userEvent.setup();
		await rightClick('t1');
		const trees = treeCalls();
		// Another member puts a new page `n1` right below `t1` while the menu stands.
		pages.splice(4, 0, wire('n1', { title: 'New one' }));
		await client?.invalidateQueries();
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		await expect.poll(rowIds).toEqual(['t1', 'k1', 'k2', 'n1', 't2']);
		const down = menuRow(m.tree_move_down());
		if (down === null) throw new Error('no Move down row');
		await user.click(down);
		await expect.poll(placeBodies).toStrictEqual([{ id: 't1', after_id: 'n1' }]);
		// The menu opened again, then both pages below `t1` go under `k2`: *Move down* now does nothing.
		await rightClick('t1');
		for (const one of pages) if (one.id === 'n1' || one.id === 't2') one.parent_id = 'k2';
		const now = treeCalls();
		await client?.invalidateQueries();
		await expect.poll(treeCalls).toBeGreaterThan(now);
		await expect.poll(rowIds).toEqual(['t1', 'k1', 'k2']);
		const again = menuRow(m.tree_move_down());
		if (again === null) throw new Error('no Move down row');
		await user.click(again);
		await expect.poll(() => menuBox()).toBeNull();
		expect(placeBodies()).toStrictEqual([{ id: 't1', after_id: 'n1' }]); // the first move only
	});

	it('*Move to…* offers no page of the moved subtree, and Enter sends the picked one as parent', async () => {
		// Mutation caught: `moveTargets` leaving a descendant (or the page itself) in the picker — the
		// server refuses and the line under the head is all the page says; the input not refilling per
		// typed character (Enter picks a row that no longer stands); the pick sending its own row's id
		// as the moved page, or an `after_id` that is not the picked page's last child.
		const user = userEvent.setup();
		await rightClick('t1');
		const toRow = menuRow(m.tree_move_to());
		if (toRow === null) throw new Error('no Move to row');
		await user.click(toRow);
		await expect.poll(() => filterEl() !== null).toBe(true);
		// `t1` owns `k1`, `g1` and `k2`: of the tree it is offered only `t2` — and no *Top level*, for
		// it already stands there.
		await expect.poll(menuLabels).toEqual(['Top two']);
		const input = filterEl();
		if (input === null) throw new Error('no filter input');
		expect(document.activeElement).toBe(input);
		expect(input.getAttribute('aria-label')).toBe(m.tree_move_to_label());
		// A query of its own: of the four other pages only `t2` answers — `k2`'s picker had offered
		// *Top level* too, `t1`'s offers none.
		await user.keyboard('two');
		await expect.poll(menuLabels).toEqual(['Top two']);
		await user.keyboard('{Enter}');
		await expect.poll(placeBodies).toStrictEqual([{ id: 't1', parent_id: 't2' }]);
		await expect.poll(() => filterEl()).toBeNull();
	});

	it('*Move to…* on a nested page starts at *Top level* and lands the page as the picked page\'s last child', async () => {
		// Mutation caught: *Top level* shown for a page already there (or never); the pick not closing
		// the picker before the send (a second Enter would move again); a nested page losing its own id
		// on the way to `sendPlace`.
		const user = userEvent.setup();
		await rightClick('k2');
		const toRow = menuRow(m.tree_move_to());
		if (toRow === null) throw new Error('no Move to row');
		await user.click(toRow);
		await expect.poll(() => filterEl() !== null).toBe(true);
		// `k2` is not at the top: *Top level* heads the rows, then the pages outside its subtree —
		// `t1`, `k1` (*Untitled* — no child of `k2`), `g1`, `t2`.
		await expect.poll(menuLabels).toEqual([
			m.tree_move_to_top(),
			'Top one',
			m.editor_ph_title(),
			'Deep down',
			'Top two'
		]);
		await user.keyboard('two');
		await expect.poll(menuLabels).toEqual(['Top two']);
		const trees = treeCalls();
		await user.keyboard('{Enter}');
		// `t2` has no child: no `after_id` key at all — the page stands last by standing alone.
		await expect.poll(placeBodies).toStrictEqual([{ id: 'k2', parent_id: 't2' }]);
		await expect.poll(() => filterEl()).toBeNull();
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		await expect.poll(() => toastStub.mock.calls.map((call) => call[0])).toEqual([m.tree_moved_under({ title: 'Top two' })]);
	});

	it('*Move to…* *Top level* says the page went to the top level', async () => {
		// Mutation caught: the top-level move toasting *Moved under* (with an Untitled parent) or nothing.
		const user = userEvent.setup();
		await rightClick('k2');
		await user.click(menuRow(m.tree_move_to())!);
		await expect.poll(() => menuRow(m.tree_move_to_top()) !== null).toBe(true);
		await user.click(menuRow(m.tree_move_to_top())!);
		await expect.poll(placeBodies).toStrictEqual([{ id: 'k2', after_id: 't2' }]);
		await expect.poll(() => toastStub.mock.calls.map((call) => call[0])).toEqual([m.tree_moved_top()]);
	});
});
