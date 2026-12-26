/**
 * The client project (see `vitest.config.ts`): *Move to* over the fake page of
 * `block-actions.svelte.test.ts` with a fake `nav.ops` — the picker's entries, the write-then-remove order,
 * what a failed write leaves untouched, and where the row stands in the block menu. Each test names in a
 * comment the mutation it catches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { isRow, isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import type { ActionCtx } from './block-actions';
import { blockMenuEntries } from './block-menu';
import { moveBlocks, moveToEntries } from './move-to';
import { PageModel } from './model/page';
import type { BlockData } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import type { AppendResult, PageTarget } from './page-ops';

/** The toasts are stubbed: what these tests pin is which word each answer shows. */
const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** The page of `block-actions.svelte.test.ts`: `a` p "A", `b` p "B", `c` p "C" indent 1, `d` p "D", over
 * the same fake nav — `ops` null until a test wires a fake in, alive until `destroy` is called. */
function page(): { model: PageModel; undo: PageUndo; ctx: ActionCtx; ids: string[]; destroy: () => void } {
	const blocks: NewBlock[] = [
		{ type: 'p', indent: 0, html: 'A' },
		{ type: 'p', indent: 0, html: 'B' },
		{ type: 'p', indent: 1, html: 'C' },
		{ type: 'p', indent: 0, html: 'D' }
	];
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	let alive = true;
	const nav: EditorNav = {
		pageId: 'P',
		ops: null,
		alive: () => alive,
		neighbor: (id, dir) => {
			const order = model.blocks();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return undefined;
			return order[i + dir]?.id;
		},
		el: () => undefined,
		focus: () => {}
	};
	return {
		model,
		undo,
		ctx: { model, undo, nav },
		ids,
		destroy: () => {
			alive = false;
		}
	};
}

const target = (id: string, title = '', icon: string | null = null, parentTitle = ''): PageTarget => ({
	id,
	title,
	icon,
	parentTitle
});

const texts = (model: PageModel): string[] => model.blocks().map((b) => b.html ?? '');

/** The fake `append` answer `result`, wired into `p`'s nav; each call records the page standing at the
 * moment of the write — a removal made before the answer cannot hide from the test. */
function appendOps(
	p: { model: PageModel; ctx: ActionCtx },
	result: AppendResult
): { calls: Array<{ id: string; blocks: BlockData[]; live: string[]; from?: readonly string[] }> } {
	const calls: Array<{ id: string; blocks: BlockData[]; live: string[]; from?: readonly string[] }> = [];
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks, _title, from) => {
			calls.push({ id, blocks, live: texts(p.model), from });
			return result;
		},
		createChild: async () => null,
		createDatabase: async () => null,
		pages: () => undefined,
		watchPages: () => () => {}
	};
	return { calls };
}

/** A fake `append` whose answer the test hands over at its own moment: the move waits until `settle`. */
function heldOps(p: { model: PageModel; ctx: ActionCtx }): {
	calls: Array<{ id: string; blocks: BlockData[]; live: string[] }>;
	settle: (result: AppendResult) => void;
} {
	const calls: Array<{ id: string; blocks: BlockData[]; live: string[] }> = [];
	let settle!: (result: AppendResult) => void;
	const answer = new Promise<AppendResult>((resolve) => {
		settle = resolve;
	});
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks) => {
			calls.push({ id, blocks, live: texts(p.model) });
			return answer;
		},
		createChild: async () => null,
		createDatabase: async () => null,
		pages: () => undefined,
		watchPages: () => () => {}
	};
	return { calls, settle };
}

beforeEach(() => {
	toastStub.mockReset();
});

/** The rows' labels, the section headings left out. */
const labels = (entries: MenuEntry[]): string[] =>
	entries.filter((entry) => isRow(entry)).map((entry) => (isRow(entry) ? entry.label : ''));
/** The entries as one list, sections and labels alike. */
const shown = (entries: MenuEntry[]): string[] =>
	entries.map((entry) => (isSection(entry) ? entry.section : isRow(entry) ? entry.label : entry.note));

describe('the picker', () => {
	it('cuts the targets to the section and 30 rows, finds by title and by “Untitled”, gives the mark and the parent hint, runs pick, and offers one disabled row when none stands', () => {
		// Mutations caught: the cap; an untitled page unfindable.
		const many = Array.from({ length: 35 }, (_, i) => target(`p${i}`, `Page ${i}`));
		const all = moveToEntries(many, '', () => {});
		expect(all.length).toBe(31); // the section and the first 30 rows
		expect(all[0]).toEqual({ section: 'Move block to' });
		expect(labels(all)[0]).toBe('Page 0');

		const two = [target('x', 'One'), target('y', 'Two Pages', '🌿', 'Under R'), target('z')];
		expect(labels(moveToEntries(two, 'two', () => {}))).toEqual(['Two Pages']);
		expect(labels(moveToEntries(two, 'untit', () => {}))).toEqual(['Untitled']);

		let picked: PageTarget | null = null;
		const rows = moveToEntries(two, '', (t) => {
			picked = t;
		});
		const second = rows[2];
		if (second === undefined || !isRow(second)) throw new Error('no second row');
		expect(second.label).toBe('Two Pages');
		expect(second.icon).toBe('🌿');
		expect(second.hint).toBe('Under R');
		second.action?.();
		expect(picked).toBe(two[1]);

		const none = moveToEntries([], 'anything', () => {});
		expect(none.length).toBe(2);
		expect(none[0]).toEqual({ section: 'Move block to' });
		const disabled = none[1];
		if (disabled === undefined || !isRow(disabled)) throw new Error('no disabled row');
		expect(disabled.label).toBe('No pages to move to');
		expect(disabled.disabled).toBe(true);
	});
});

describe('the move', () => {
	it('writes first and removes the source as ONE undo step only after the answer, restoring the caret it was given', async () => {
		// Mutations caught: the removal before the write (the page stands at `append`); the removal as
		// two steps (one undo brings both `b` and `c` back); the write to another page.
		const p = page();
		const { calls } = appendOps(p, { ok: true, count: 2 });
		const [a, b] = p.ids;
		const expected = p.model.blockData([b]);
		await moveBlocks(p.ctx, [b], target('T', 'Target'), { caret: { id: a, offset: 1 } });
		expect(calls.length).toBe(1);
		expect(calls[0]?.id).toBe('T');
		expect(calls[0]?.blocks).toEqual(expected);
		expect(calls[0]?.live).toEqual(['A', 'B', 'C', 'D']); // the write goes first
		expect(texts(p.model)).toEqual(['A', 'D']);
		expect(toastStub).toHaveBeenCalledWith('Moved to “Target”');
		expect(p.undo.undo()).toEqual({ caret: { id: a, offset: 1 } });
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']); // one step brought both back
		expect(p.undo.canUndo()).toBe(false);
	});

	it('removes nothing and records no step when the write answers gone or too-large', async () => {
		// Mutations caught: the source removed on a failure.
		for (const reason of ['gone', 'too-large'] as const) {
			const p = page();
			appendOps(p, { ok: false, reason });
			await moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
			expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']);
			expect(p.undo.canUndo()).toBe(false);
		}
	});

	it('copies a block that changed while the call ran: the copy toast, and the source stays', async () => {
		// Mutations caught: the comparison of the sent blocks with the page dropped — the edit is
		// removed with the block, and the mover is told nothing.
		const p = page();
		const { calls, settle } = heldOps(p);
		const move = moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
		p.model.setText(p.ids[1], 'typed meanwhile');
		settle({ ok: true, count: 2 });
		await move;
		expect(calls.length).toBe(1);
		expect(texts(p.model)).toEqual(['A', 'typed meanwhile', 'C', 'D']); // the source stands
		expect(toastStub).toHaveBeenCalledWith(
			'Copied to “Target”. The block changed meanwhile, so it stays here too.'
		);
		// the only step on the stack is the typing itself: undo takes the edit back and nothing else is left
		p.undo.undo();
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']);
		expect(p.undo.canUndo()).toBe(false);
	});

	it('answers nothing when the editor was destroyed before the answer: no removal, no step, no toast', async () => {
		// Mutations caught: the `alive` check dropped — a dead editor removes and toasts.
		const p = page();
		const { settle } = heldOps(p);
		const move = moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
		p.destroy();
		settle({ ok: true, count: 2 });
		await move;
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']);
		expect(p.undo.canUndo()).toBe(false);
		expect(toastStub).not.toHaveBeenCalled();
	});

	it('moves one block once: the second *Move to* before the first answer writes nothing', async () => {
		// Mutations caught: the in-flight set dropped — the same blocks land on the target twice.
		const p = page();
		const { calls, settle } = heldOps(p);
		const first = moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
		const second = moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
		settle({ ok: true, count: 2 });
		await Promise.all([first, second]);
		expect(calls.length).toBe(1);
		expect(texts(p.model)).toEqual(['A', 'D']);
	});

	it('covers the subtree: a move of a block holds its child — the child’s own *Move to* before the answer writes nothing', async () => {
		// Mutations caught: only the named ids added to the in-flight set — `b` moves with its child
		// `c`, and a concurrent move of `c` would run too, so `c` lands on the target twice.
		const p = page();
		const { calls, settle } = heldOps(p);
		const [, b, c] = p.ids;
		const first = moveBlocks(p.ctx, [b], target('T', 'Target'), null);
		const second = moveBlocks(p.ctx, [c], target('T', 'Target'), null);
		settle({ ok: true, count: 2 });
		await Promise.all([first, second]);
		expect(calls.length).toBe(1);
		expect(calls[0]?.blocks.map((d) => d.html)).toEqual(['B', 'C']); // the one write carried the pair
		expect(texts(p.model)).toEqual(['A', 'D']); // removed as one move — `c` never lands twice
	});

	it('a move names each block’s own id, a head’s children included', async () => {
		// Mutations caught: only the heads named (`b` without its child `c`); the order not `blockData`’s.
		const p = page();
		const { calls } = appendOps(p, { ok: true, count: 3 });
		const [, b, c, d] = p.ids;
		await moveBlocks(p.ctx, [d, b], target('T', 'Target'), null);
		expect(calls.length).toBe(1);
		expect(calls[0]?.blocks.map((data) => data.html)).toEqual(['B', 'C', 'D']);
		expect(calls[0]?.from).toEqual([b, c, d]); // the same length and order as the blocks sent
	});

	it('a move named by a child before its head, an id twice and an unknown one still names every block it sends', async () => {
		// Mutations caught: the forwards read apart from the walk that took the blocks and dropped whole when the two
		// disagree (`from` absent: no link to a moved block follows it); a forward per named id instead of per block.
		const p = page();
		const { calls } = appendOps(p, { ok: true, count: 3 });
		const [, b, c, d] = p.ids;
		await moveBlocks(p.ctx, [c, 'nope', d, b, c], target('T', 'Target'), null);
		expect(calls[0]?.blocks.map((data) => data.html)).toEqual(['B', 'C', 'D']);
		expect(calls[0]?.from).toEqual([b, c, d]);
	});

	it('keeps the source and names the failure when the answer says failed', async () => {
		// Mutations caught: `failed` read as success — the source removed under a moved toast.
		const p = page();
		appendOps(p, { ok: false, reason: 'failed' });
		await moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']);
		expect(p.undo.canUndo()).toBe(false);
		expect(toastStub).toHaveBeenCalledWith("Couldn't move the blocks.");
	});
});

describe('the row in the menu', () => {
	it('stands right after Copy link to block when the editor can reach other pages, and not when it cannot', () => {
		// Mutations caught: the row offered where nothing can answer it; the row out of its place.
		const without = page();
		expect(shown(blockMenuEntries(without.ctx, [without.ids[1]], 'P', null))).not.toContain('Move to');
		const withOps = page();
		appendOps(withOps, { ok: true, count: 0 });
		const names = shown(blockMenuEntries(withOps.ctx, [withOps.ids[1]], 'P', null));
		expect(names.indexOf('Move to')).toBe(names.indexOf('Copy link to block') + 1);
	});
});
