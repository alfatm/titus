/** Selection and sidebar block drags in real Chromium. Each test names its mutation. */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import { claimBlocks } from './move-to';
import type { PageOps } from './page-ops';

let current: { app: ReturnType<typeof mount>; container: HTMLElement; doc: Y.Doc; undo: PageUndo } | null = null;
let tree: HTMLElement | null = null;

function page(ops: PageOps | null = null, child = false) {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, [
		{ type: 'p', html: 'A', indent: 0 },
		{ type: 'p', html: 'B', indent: 0 },
		{ type: 'p', html: 'C', indent: child ? 1 : 0 },
		{ type: 'p', html: 'D', indent: 0 }
	]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops } });
	current = { app, container, doc, undo };
	return { model, undo, container, ids };
}

type Editor = ReturnType<typeof page>;
function row(ed: Editor, id: string): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`missing row ${id}`);
	return el;
}
const order = (ed: Editor): string[] => ed.model.blocks().map((b) => b.id);
const selected = (ed: Editor): string[] =>
	[...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.dataset.id ?? '');
function toggle(el: HTMLElement): void {
	el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, altKey: true, shiftKey: true }));
}
async function press(ed: Editor, id: string): Promise<number> {
	const r = row(ed, id).getBoundingClientRect();
	ed.container.querySelector('.page')?.dispatchEvent(
		new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width / 2, clientY: (r.top + r.bottom) / 2 })
	);
	await tick();
	const grip = ed.container.querySelector<HTMLElement>('.gutter .grip');
	if (grip === null) throw new Error('missing grip');
	const rect = grip.getBoundingClientRect();
	const x = rect.left + rect.width / 2;
	grip.dispatchEvent(new PointerEvent('pointerdown', {
		bubbles: true, cancelable: true, button: 0, clientX: x, clientY: (rect.top + rect.bottom) / 2
	}));
	return x;
}
function move(x: number, y: number): void {
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
}
function release(x: number, y: number): void {
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y }));
}
function sidebar(): { x: number; y: number } {
	tree = document.createElement('div');
	tree.className = 'tnode';
	tree.dataset.id = 'p2';
	tree.style.cssText = 'position:fixed;left:4px;top:4px;width:120px;height:30px;z-index:100';
	const inner = document.createElement('span');
	inner.textContent = 'Destination';
	tree.append(inner);
	document.body.append(tree);
	const rect = inner.getBoundingClientRect();
	return { x: rect.left + 2, y: rect.top + 2 };
}
function operations(ok: boolean): PageOps {
	return {
		targets: vi.fn().mockResolvedValue([{ id: 'p2', title: 'Target', icon: null, parentTitle: '' }]),
		append: vi.fn().mockImplementation(async (_id, blocks) =>
			ok ? { ok: true, count: blocks.length } : { ok: false, reason: 'failed' }
		),
		createChild: vi.fn().mockResolvedValue(null),
		createDatabase: async () => null,
		pages: vi.fn().mockReturnValue(undefined),
		watchPages: vi.fn().mockReturnValue(() => {})
	};
}

afterEach(async () => {
	tree?.remove();
	tree = null;
	if (current !== null) {
		await unmount(current.app);
		current.undo.destroy();
		current.doc.destroy();
		current.container.remove();
		current = null;
	}
});

describe('a block dragged with its children', () => {
	it('dropped deep under a row keeps every level of its subtree, the line at the depth it lands', async () => {
		// Mutation caught: the drop's depth capped at the limit alone (the head landing at 7, its child and grandchild
		// both flattened to 8); the drag's depth measured from the page's left instead of from the head.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const ids = model.insert({}, [
			...Array.from({ length: 7 }, (_, i) => ({ type: 'p' as const, html: `L${i}`, indent: i })),
			{ type: 'p', html: 'S', indent: 0 },
			{ type: 'p', html: 'T', indent: 1 },
			{ type: 'p', html: 'U', indent: 2 }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops: null } });
		current = { app, container, doc, undo };
		const ed: Editor = { model, undo, container, ids };
		await tick();
		const s = ids[7] as string;
		const deepest = ids[6] as string;
		const x = await press(ed, s);
		const y = (row(ed, deepest).getBoundingClientRect().bottom + row(ed, s).getBoundingClientRect().top) / 2;
		move(x + 400, y); // far right: as deep as the drop allows
		const line = document.querySelector<HTMLElement>('.drop-line');
		const left = container.querySelector('.blocks')?.getBoundingClientRect().left ?? NaN;
		expect(parseFloat(line?.style.left ?? '')).toBeCloseTo(left + 6 * 26, 0);
		release(x + 400, y);
		await tick();
		expect(model.blocks().slice(7).map((b) => [b.html, b.indent])).toEqual([['S', 6], ['T', 7], ['U', 8]]);
	});

	it('a selection whose later head is shallower than the first, dropped shallow, keeps every level', async () => {
		// Mutation caught: every row shifted by the first head's change of depth alone (`b` clamped at 0 and its
		// child `d` flattened beside it); the line drawn at the depth asked for, not the one the first head lands at.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const ids = model.insert({}, [
			{ type: 'p', html: 'X', indent: 0 },
			{ type: 'p', html: 'A', indent: 1 },
			{ type: 'p', html: 'C', indent: 2 },
			{ type: 'p', html: 'B', indent: 0 },
			{ type: 'p', html: 'D', indent: 1 },
			{ type: 'p', html: 'Z', indent: 0 }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops: null } });
		current = { app, container, doc, undo };
		const ed: Editor = { model, undo, container, ids };
		await tick();
		const [, a, , b, , z] = ids as [string, string, string, string, string, string];
		toggle(row(ed, a));
		toggle(row(ed, b));
		await tick();
		const x = await press(ed, a);
		// just below z, the page's end: over z, this far left of it, the drop would make a column beside it (D-049)
		const y = row(ed, z).getBoundingClientRect().bottom + 2;
		move(x - 100, y); // far left: as shallow as the drop allows, depth 0 for the first head
		const line = document.querySelector<HTMLElement>('.drop-line');
		const left = container.querySelector('.blocks')?.getBoundingClientRect().left ?? NaN;
		expect(parseFloat(line?.style.left ?? '')).toBeCloseTo(left + 26, 0); // `b` holds `a` one level deep
		release(x - 100, y);
		await tick();
		expect(model.blocks().map((one) => [one.html, one.indent])).toEqual([
			['X', 0], ['Z', 0], ['A', 1], ['C', 2], ['B', 0], ['D', 1]
		]);
	});
});

describe('block selection drag', () => {
	it('moves non-adjacent selected blocks in order and undo restores their selection', async () => {
		// Mutation caught: drag only the handled block, reorder the heads, or omit the selection restore.
		const ed = page();
		const [a, b, c, d] = ed.ids;
		await tick();
		toggle(row(ed, a));
		toggle(row(ed, c));
		await tick();
		const x = await press(ed, c);
		const y = row(ed, d).getBoundingClientRect().bottom - 2;
		move(x, y);
		expect(row(ed, a).hasAttribute('data-dragging')).toBe(true);
		expect(row(ed, c).hasAttribute('data-dragging')).toBe(true);
		release(x, y);
		await tick();
		expect(order(ed)).toEqual([b, d, a, c]);
		expect(selected(ed)).toEqual([a, c]);
		expect(document.activeElement).toBe(ed.container.querySelector('.sel-sink'));
		await userEvent.setup().keyboard('{Control>}z{/Control}');
		await expect.poll(() => order(ed)).toEqual([a, b, c, d]);
		expect(selected(ed)).toEqual([a, c]);
	});

	it('moves only an uncovered block and its subtree and clears the selection', async () => {
		// Mutation caught: carrying the unrelated selection or leaving its paint on.
		const ed = page(null, true);
		const [a, b, c, d] = ed.ids;
		await tick();
		toggle(row(ed, a));
		await tick();
		const x = await press(ed, b);
		const y = row(ed, d).getBoundingClientRect().bottom - 2;
		move(x, y);
		release(x, y);
		await tick();
		expect(order(ed)).toEqual([a, d, b, c]);
		expect(selected(ed)).toEqual([]);
	});

	it('records no undo step for a contiguous selection dropped in place', async () => {
		// Mutation caught: writing positions for an in-place selection.
		const ed = page();
		const [a, b, c, d] = ed.ids;
		await tick();
		toggle(row(ed, b));
		toggle(row(ed, c));
		await tick();
		const x = await press(ed, b);
		const y = (row(ed, c).getBoundingClientRect().bottom + row(ed, d).getBoundingClientRect().top) / 2;
		move(x, y);
		release(x, y);
		await tick();
		expect(order(ed)).toEqual([a, b, c, d]);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('does not mistake a non-adjacent selection for an in-place drop', async () => {
		// Mutation caught: checking only the next row and ignoring gaps in the carried blocks.
		const ed = page();
		const [a, b, c, d] = ed.ids;
		await tick();
		toggle(row(ed, a));
		toggle(row(ed, c));
		await tick();
		const x = await press(ed, c);
		const y = (row(ed, c).getBoundingClientRect().bottom + row(ed, d).getBoundingClientRect().top) / 2;
		move(x, y);
		release(x, y);
		await tick();
		expect(order(ed)).toEqual([b, a, c, d]);
		expect(ed.undo.canUndo()).toBe(true);
	});

	it('drops a selection on a sidebar page after its write succeeds', async () => {
		// Mutation caught: skipping the target write, carrying one head, leaving the row highlighted, or not telling the
		// server where each block came from, so links to it would not follow (D-022).
		const ops = operations(true);
		const ed = page(ops);
		const [a, b, c, d] = ed.ids;
		await tick();
		toggle(row(ed, a));
		toggle(row(ed, c));
		await tick();
		await press(ed, c);
		const { x, y } = sidebar();
		move(x, y);
		expect(tree?.classList.contains('block-drop')).toBe(true);
		expect(document.querySelector<HTMLElement>('.drop-line')?.hidden).toBe(true);
		release(x, y);
		expect(tree?.classList.contains('block-drop')).toBe(false);
		await expect.poll(() => order(ed)).toEqual([b, d]);
		const blocks = [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'C', indent: 0 }
		];
		expect(ops.append).toHaveBeenCalledWith('p2', blocks, undefined, [a, c]);
		expect(ed.undo.canUndo()).toBe(true);
	});

	it('a sidebar drop carries the blocks as pressed: one gone or on its way elsewhere is left out, none left sends nothing', async () => {
		// Mutation caught: a block another move claimed while the pages loaded not left out — the whole drop then
		// does nothing (`moveBlocks` refuses a claimed block) instead of moving the rest; a gone block sent; a drop
		// with nothing left still calling `append`.
		for (const meanwhile of ['gone', 'busy', 'none'] as const) {
			const ops = operations(true);
			let answer: (value: unknown) => void = () => {};
			vi.mocked(ops.targets).mockImplementation(
				() => new Promise((resolve) => (answer = () => resolve([{ id: 'p2', title: 'Target', icon: null, parentTitle: '' }])))
			);
			const ed = page(ops);
			const [a, b, c, d] = ed.ids;
			await tick();
			toggle(row(ed, a));
			toggle(row(ed, c));
			await tick();
			await press(ed, c);
			const { x, y } = sidebar();
			move(x, y);
			release(x, y);
			await expect.poll(() => vi.mocked(ops.targets).mock.calls.length).toBe(1);
			// while the pages are on their way: a peer deletes, or a *Move to* of `a` starts
			const unclaim = meanwhile === 'busy' ? claimBlocks(ed.model, [a]) : null;
			if (meanwhile !== 'busy') ed.model.remove(meanwhile === 'none' ? [a, c] : [a]);
			answer(undefined);
			await new Promise((resolve) => setTimeout(resolve, 50));
			if (meanwhile === 'none') {
				expect(ops.append).not.toHaveBeenCalled();
				expect(order(ed)).toEqual([b, d]);
			} else {
				expect(ops.append).toHaveBeenCalledWith('p2', [{ type: 'p', html: 'C', indent: 0 }], undefined, [c]);
				await expect.poll(() => order(ed)).toEqual(meanwhile === 'busy' ? [a, b, d] : [b, d]);
			}
			unclaim?.();
			tree?.remove();
			tree = null;
			await unmount(current?.app ?? {});
			current?.undo.destroy();
			current?.doc.destroy();
			current?.container.remove();
			current = null;
		}
	});

	it('keeps every block when the sidebar write fails', async () => {
		// Mutation caught: deleting source blocks before the target accepts the write.
		const ops = operations(false);
		const ed = page(ops);
		await tick();
		toggle(row(ed, ed.ids[0]));
		toggle(row(ed, ed.ids[2]));
		await tick();
		await press(ed, ed.ids[2]);
		const { x, y } = sidebar();
		move(x, y);
		release(x, y);
		await expect.poll(() => vi.mocked(ops.append).mock.calls.length).toBe(1);
		await tick();
		expect(order(ed)).toEqual(ed.ids);
		expect(ed.undo.canUndo()).toBe(false);
		expect(tree?.classList.contains('block-drop')).toBe(false);
	});

	it('a sidebar page the move may not take, or a pointercancel over it, moves nothing', async () => {
		// Mutation caught: the dropped row's page taken without finding it among `targets()` (a page the block may not
		// go to, the page's own child say, would get it), or a pointercancel ending the drag as a drop.
		for (const end of ['refused', 'cancel'] as const) {
			const ops = operations(true);
			vi.mocked(ops.targets).mockResolvedValue([{ id: 'p3', title: 'Other', icon: null, parentTitle: '' }]);
			const ed = page(ops);
			await tick();
			await press(ed, ed.ids[0]);
			const { x, y } = sidebar();
			move(x, y);
			if (end === 'cancel') window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
			release(x, y);
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(ops.append).not.toHaveBeenCalled();
			expect(order(ed)).toEqual(ed.ids);
			expect(tree?.classList.contains('block-drop')).toBe(false);
			tree?.remove();
			tree = null;
			await unmount(current?.app ?? {});
			current?.undo.destroy();
			current?.doc.destroy();
			current?.container.remove();
			current = null;
		}
	});

	it('Escape over a sidebar row cancels and removes its highlight', async () => {
		// Mutation caught: letting Escape write to the page or leave the highlight behind.
		const ops = operations(true);
		const ed = page(ops);
		await tick();
		await press(ed, ed.ids[0]);
		const { x, y } = sidebar();
		move(x, y);
		expect(tree?.classList.contains('block-drop')).toBe(true);
		window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
		release(x, y);
		expect(tree?.classList.contains('block-drop')).toBe(false);
		expect(order(ed)).toEqual(ed.ids);
		expect(ops.targets).not.toHaveBeenCalled();
		expect(ed.undo.canUndo()).toBe(false);
	});
});
