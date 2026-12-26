/** Sidebar-to-body drags in Chromium; each test names the mutation it should catch. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import type { Page } from '#lib/api/generated';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import PageTreeProbe from '#lib/test-support/PageTreeProbe.svelte';
import { folds } from '#lib/shell/page-tree-folds.svelte';
import PageEditor from './PageEditor.svelte';
import { columnsOf, isRow } from './model/columns';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { PageOps } from './page-ops';
import { bodyDrop, registerBodyDrop } from './page-drop';
import type { BodyDrop } from './page-drop';

const fetchStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({ page: { params: { id: 'open' } } }));
vi.mock('#lib/api', async () => {
		const generated = await import('#lib/api/generated');
		return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;
let doc: Y.Doc | null = null;
let undo: PageUndo | null = null;
let unregister: (() => void) | null = null;
let fakeBody: HTMLElement | null = null;

const ops: PageOps = {
	targets: async () => [],
	append: async () => ({ ok: false, reason: 'failed' }),
	createChild: async () => null,
	createDatabase: async () => null,
	pages: () => undefined,
	watchPages: () => () => {}
};

function editor(existing = false) {
	doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, existing ? [
		{ type: 'page', page: 'child', indent: 0 },
		{ type: 'p', html: 'nested', indent: 1 },
		{ type: 'p', html: 'A', indent: 0 },
		{ type: 'p', html: 'B', indent: 0 }
	] : [
		{ type: 'p', html: 'A', indent: 0 },
		{ type: 'p', html: 'B', indent: 0 }
	]);
	undo = new PageUndo(model);
	container = document.createElement('div');
	document.body.append(container);
	app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'open', ops } });
	return { model, ids };
}

function point(id: string, bottom = false): { x: number; y: number } {
	const row = container?.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (row === null || row === undefined) throw new Error(`missing row ${id}`);
	const r = row.getBoundingClientRect();
	return { x: r.left + r.width / 2, y: bottom ? r.bottom - 1 : r.top + 1 };
}

function wire(id: string, parent: string | null = null): Page {
	return {
		id, parent_id: parent, position: `pos-${id}`, title: id, icon: null, template: false, database: false,
		created_by: { id: 'm1', name: 'Ada' },
		edited_by: { id: 'm1', name: 'Ada' },
		created_at: '2026-12-17T08:00:00.000Z', edited_at: '2026-12-17T08:00:00.000Z'
	};
}
const pages = [wire('ancestor'), wire('open', 'ancestor'), wire('last', 'open'), wire('dragged')];

function event(type: string, x: number, y: number, target: EventTarget = window): void {
	target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
}

async function treeDrag(id: string): Promise<void> {
	const row = document.querySelector<HTMLElement>(`.tnode[data-id="${id}"]`);
	if (row === null || fakeBody === null) throw new Error(`missing ${id} or body`);
	const r = row.getBoundingClientRect();
	event('pointerdown', r.left + 60, r.top + 15, row);
	const b = fakeBody.getBoundingClientRect();
	event('pointermove', b.left + 20, b.top + 20);
	await tick();
}

beforeEach(() => {
	fetchStub.mockReset();
});

afterEach(async () => {
	unregister?.();
	unregister = null;
	if (app !== null) await unmount(app);
	app = null;
	undo?.destroy();
	undo = null;
	doc?.destroy();
	doc = null;
	container?.remove();
	container = null;
	fakeBody?.remove();
	fakeBody = null;
});

describe('the editor body seam', () => {
	it('inserts at the line as one undo step', async () => {
		// Mutation caught: insert at the end instead of before the second row, or skip structural undo.
		const ed = editor();
		await tick();
		const seam = bodyDrop();
		if (seam === null) throw new Error('no seam');
		const p = point(ed.ids[1]);
		expect(seam.over(p.x, p.y, 'child')).toBe(true);
		expect(document.querySelector('.drop-line')).not.toBeNull();
		expect(seam.drop('child')).toBe(true);
		expect(ed.model.blocks().map((b) => b.page ?? b.id)).toEqual([ed.ids[0], 'child', ed.ids[1]]);
		expect(undo?.canUndo()).toBe(true);
		undo?.undo();
		expect(ed.model.blocks().map((b) => b.id)).toEqual(ed.ids);
		expect(undo?.canUndo()).toBe(false);
	});

	it('a page dropped at the right edge of a block makes a row of two with it, as one undo step', async () => {
		// Mutation caught: a sidebar page never offered a new column; the column written in two steps.
		const ed = editor();
		await tick();
		const seam = bodyDrop();
		if (seam === null) throw new Error('no seam');
		const row = container?.querySelector<HTMLElement>(`.blk[data-id="${ed.ids[1]}"]`)?.getBoundingClientRect();
		if (row === undefined) throw new Error('no row');
		expect(seam.over(row.right - 10, row.top + row.height / 2, 'child')).toBe(true);
		expect(document.querySelector<HTMLElement>('.drop-line')?.style.width).toBe('4px');
		expect(seam.drop('child')).toBe(true);
		const read = (): unknown =>
			columnsOf(ed.model.blocks()).map((part) =>
				isRow(part) ? part.cols.map((c) => c.blocks.map((b) => b.page ?? b.id)) : (part.block.page ?? part.block.id));
		expect(read()).toEqual([ed.ids[0], [[ed.ids[1]], ['child']]]);
		undo?.undo();
		expect(read()).toEqual(ed.ids);
		expect(undo?.canUndo()).toBe(false);
	});

	it('the page’s empty area below the last block takes the page block after it', async () => {
		// Mutation caught: the body's hit test kept to the rows' box — the padding below them refused.
		const ed = editor();
		await tick();
		const seam = bodyDrop();
		if (seam === null) throw new Error('no seam');
		const pageEl = container?.querySelector<HTMLElement>('.page');
		const rows = pageEl?.querySelector<HTMLElement>(':scope > .blocks')?.getBoundingClientRect();
		if (pageEl === undefined || pageEl === null || rows === undefined) throw new Error('no page');
		const area = pageEl.getBoundingClientRect();
		expect(seam.over(area.left + 4, rows.bottom + 40, 'child')).toBe(true);
		expect(seam.drop('child')).toBe(true);
		expect(ed.model.blocks().map((b) => b.page ?? b.id)).toEqual([ed.ids[0], ed.ids[1], 'child']);
	});

	it('moves an existing page block with its subtree instead of duplicating it', async () => {
		// Mutation caught: insert a duplicate or move only the page block.
		const ed = editor(true);
		await tick();
		const seam = bodyDrop();
		if (seam === null) throw new Error('no seam');
		const p = point(ed.ids[3], true);
		expect(seam.over(p.x, p.y, 'child')).toBe(true);
		expect(seam.drop('child')).toBe(true);
		expect(ed.model.blocks().map((b) => b.id)).toEqual([ed.ids[2], ed.ids[3], ed.ids[0], ed.ids[1]]);
		expect(ed.model.blocks().filter((b) => b.page === 'child')).toHaveLength(1);
		undo?.undo();
		expect(ed.model.blocks().map((b) => b.id)).toEqual(ed.ids);
	});

	it('leaving the body hides the line and forgets the place', async () => {
		// Mutation caught: an outside pointer keeping the previous target.
		const ed = editor();
		await tick();
		const seam = bodyDrop();
		if (seam === null) throw new Error('no seam');
		const p = point(ed.ids[1]);
		expect(seam.over(p.x, p.y, 'child')).toBe(true);
		expect(seam.over(-10, -10, 'child')).toBe(false);
		expect(document.querySelector('.drop-line')).toBeNull();
		expect(seam.drop('child')).toBe(false);
	});

	it('a place whose row was deleted before the drop inserts nothing', async () => {
		// Mutation caught: the drop not checking that the row it goes before still stands (the page block
		// inserted before a deleted row, which throws or lands at the end).
		const ed = editor();
		await tick();
		const seam = bodyDrop();
		if (seam === null) throw new Error('no seam');
		const p = point(ed.ids[1]);
		expect(seam.over(p.x, p.y, 'child')).toBe(true);
		ed.model.remove([ed.ids[1]]);
		expect(seam.drop('child')).toBe(false);
		expect(ed.model.blocks().map((b) => b.page ?? b.id)).toEqual([ed.ids[0]]);
	});

	it('near the scroller’s bottom edge runs the page on, the place following the rows, and stops with the drag', async () => {
		// Mutation caught: no autoscroll for a page dragged from the sidebar; the place not read again as the page runs
		// (the page block lands by the row first under the pointer); the run outliving the drop, the drag's end (Escape,
		// leaving the body) or the editor.
		for (const end of ['drop', 'clear', 'destroy'] as const) {
			doc = new Y.Doc();
			const model = new PageModel(doc);
			const ids = model.insert({}, Array.from({ length: 40 }, (_, i) => ({ type: 'p' as const, html: `R${i}`, indent: 0 })));
			undo = new PageUndo(model);
			container = document.createElement('div');
			container.style.cssText = 'height:400px;overflow-y:auto';
			document.body.append(container);
			app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'open', ops } });
			await tick();
			const seam = bodyDrop();
			if (seam === null) throw new Error('no seam');
			const box = container.getBoundingClientRect();
			const x = point(ids[0]).x;
			const y = box.bottom - 4;
			const first = document.elementFromPoint(x, y)?.closest<HTMLElement>('.blk[data-id]')?.dataset.id ?? '';
			expect(seam.over(x, y, 'child')).toBe(true);
			const scroller = container;
			await expect.poll(() => scroller.scrollTop, { timeout: 3000 }).toBeGreaterThan(300);
			if (end === 'drop') expect(seam.drop('child')).toBe(true);
			else if (end === 'clear') seam.clear();
			else {
				await unmount(app);
				app = null;
			}
			const stopped = scroller.scrollTop;
			await new Promise((resolve) => setTimeout(resolve, 150));
			expect(scroller.scrollTop).toBe(stopped);
			expect(document.querySelector('.drop-line')).toBeNull();
			const at = model.blocks().findIndex((b) => b.page === 'child');
			if (end === 'drop') expect(at).toBeGreaterThan(ids.indexOf(first) + 5);
			else expect(at).toBe(-1);
			if (app !== null) await unmount(app);
			app = null;
			undo.destroy();
			undo = null;
			doc.destroy();
			doc = null;
			container.remove();
			container = null;
		}
	});

	it('unregisters when the editor is unmounted', async () => {
		// Mutation caught: a destroyed editor remaining registered.
		editor();
		await tick();
		expect(bodyDrop()).not.toBeNull();
		if (app === null) throw new Error('no editor');
		await unmount(app);
		app = null;
		expect(bodyDrop()).toBeNull();
	});
});

describe('the tree body drag', () => {
	async function setup(refuse = false) {
		localStorage.clear();
		folds.openAll(['ancestor', 'open']);
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return { ok: true, status: 200, json: async () => ({ data: pages }) };
			if (path.endsWith('/page/place/set')) return {
				ok: true, status: 200,
				json: async () => refuse ? { errors: [{ code: 'page_cycle' }] } : { data: pages[3] }
			};
			throw new Error(`unexpected request: ${path}`);
		});
		const seam: BodyDrop = {
			pageId: 'open',
			over: vi.fn(() => true),
			drop: vi.fn(() => true),
			clear: vi.fn()
		};
		unregister = registerBodyDrop(seam);
		fakeBody = document.createElement('div');
		fakeBody.style.cssText = 'position:fixed;left:350px;top:20px;width:300px;height:200px';
		document.body.append(fakeBody);
		container = document.createElement('div');
		document.body.append(container);
		app = mount(PageTreeProbe, { target: container, props: { client: testQueryClient() } });
		await expect.poll(() => document.querySelectorAll('.tnode').length).toBe(4);
		return seam;
	}

	it('reparents after the last child before dropping the block', async () => {
		// Mutation caught: omitting or misordering setPlace and drop, or picking the wrong parent or sibling.
		const seam = await setup();
		await treeDrag('dragged');
		expect(seam.over).toHaveBeenCalledWith(370, 40, 'dragged');
		event('pointerup', 370, 40);
		await expect.poll(() => vi.mocked(seam.drop).mock.calls.length).toBe(1);
		const place = fetchStub.mock.calls.find(([url]) => String(url).endsWith('/page/place/set'));
		expect(JSON.parse(String((place?.[1] as { body: string }).body))).toEqual({
			id: 'dragged', parent_id: 'open', after_id: 'last'
		});
		expect(fetchStub.mock.invocationCallOrder[fetchStub.mock.calls.indexOf(place!)]).toBeLessThan(vi.mocked(seam.drop).mock.invocationCallOrder[0]);
	});

	it('a refused place never drops the block', async () => {
		// Mutation caught: dropping after a server refusal.
		const seam = await setup(true);
		await treeDrag('dragged');
		const clears = vi.mocked(seam.clear).mock.calls.length;
		event('pointerup', 370, 40);
		// The seam is cleared once the refusal has come back.
		await expect.poll(() => vi.mocked(seam.clear).mock.calls.length).toBeGreaterThan(clears);
		expect(seam.drop).not.toHaveBeenCalled();
	});

	it('the open page and its ancestor cannot target the body', async () => {
		// Mutation caught: the cycle guard omitted for self or ancestors.
		const seam = await setup();
		await treeDrag('open');
		event('pointerup', 370, 40);
		await treeDrag('ancestor');
		event('pointerup', 370, 40);
		expect(seam.over).not.toHaveBeenCalled();
		expect(seam.drop).not.toHaveBeenCalled();
	});

	it('a page already under the open one drops without a move, a cancelled pointer drops nothing, and a second drag waits for the first', async () => {
		// Mutation caught: a move sent for a page already under the open one (a needless request, a toast);
		// `pointercancel` dropping like `pointerup`; a press taken while a placement is on its way (two body
		// drops racing over one seam); a drop made into a seam that was replaced while the move was on its way.
		const seam = await setup();
		await treeDrag('last');
		event('pointerup', 370, 40);
		await expect.poll(() => vi.mocked(seam.drop).mock.calls).toEqual([['last']]);
		expect(fetchStub.mock.calls.some(([url]) => String(url).endsWith('/page/place/set'))).toBe(false);

		await treeDrag('dragged');
		const clears = vi.mocked(seam.clear).mock.calls.length;
		event('pointercancel', 370, 40);
		expect(vi.mocked(seam.clear).mock.calls.length).toBeGreaterThan(clears);
		event('pointerup', 370, 40);
		await tick();
		expect(seam.drop).toHaveBeenCalledTimes(1);

		let answer: (() => void) | undefined;
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return { ok: true, status: 200, json: async () => ({ data: pages }) };
			if (path.endsWith('/page/place/set')) {
				await new Promise<void>((resolve) => { answer = resolve; });
				return { ok: true, status: 200, json: async () => ({ data: pages[3] }) };
			}
			throw new Error(`unexpected request: ${path}`);
		});
		await treeDrag('dragged');
		event('pointerup', 370, 40);
		await expect.poll(() => answer !== undefined).toBe(true);
		const overs = vi.mocked(seam.over).mock.calls.length;
		await treeDrag('dragged');
		event('pointerup', 370, 40);
		expect(vi.mocked(seam.over).mock.calls.length).toBe(overs);
		const other: BodyDrop = { pageId: 'open', over: vi.fn(() => true), drop: vi.fn(() => true), clear: vi.fn() };
		const unregisterOther = registerBodyDrop(other);
		answer?.();
		await expect.poll(() => fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/api/pages/tree')).length).toBeGreaterThan(1);
		await tick();
		expect(seam.drop).toHaveBeenCalledTimes(1);
		expect(other.drop).not.toHaveBeenCalled();
		expect(fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/page/place/set'))).toHaveLength(1);
		unregisterOther();
	});

	it('Escape clears the body target', async () => {
		// Mutation caught: cancellation leaving the line or performing a drop.
		const seam = await setup();
		await treeDrag('dragged');
		window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
		expect(seam.clear).toHaveBeenCalled();
		event('pointerup', 370, 40);
		expect(seam.drop).not.toHaveBeenCalled();
	});
});
