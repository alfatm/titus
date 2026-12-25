/**
 * The client project (see `vitest.config.ts`): the block actions as plans — what each writes, where the
 * caret goes once its step is done, and that ONE `undo()` takes the page back. The page is a `PageModel`
 * over a fresh `Y.Doc` with a `PageUndo`; the nav is a fake: `neighbor` reads the `model.blocks()` order,
 * `el` shows no editable, and `focus` pushes into an array the test reads. Each test names in a comment
 * the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
	blockLink,
	planDelete,
	planDuplicate,
	planMove,
	planMoveRange,
	planPaint,
	planTurn,
	restoreAt,
	runPlan
} from './block-actions';
import type { ActionCtx } from './block-actions';
import { columnsOf, isRow } from './model/columns';
import { PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';

/** A page of `blocks` in page order, an undo starting empty, and the fake nav. */
function makePage(blocks: readonly NewBlock[]): {
	model: PageModel;
	undo: PageUndo;
	ctx: ActionCtx;
	focuses: Array<[string, number | 'end']>;
	ids: string[];
} {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, [...blocks]);
	const undo = new PageUndo(model);
	const focuses: Array<[string, number | 'end']> = [];
	const nav: EditorNav = {
		pageId: 'P',
		ops: null,
		alive: () => true,
		neighbor: (id, dir) => {
			const order = model.blocks();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return undefined;
			return order[i + dir]?.id;
		},
		el: () => undefined,
		focus: (key, at) => {
			focuses.push([key, at]);
		}
	};
	return { model, undo, ctx: { model, undo, nav }, focuses, ids };
}

const p = (html: string): NewBlock => ({ type: 'p', indent: 0, html });
/** `a` p "A", `b` p "B", `c` p "C" indent 1 (`b`'s child), `d` p "D". */
const four = () => makePage([p('A'), p('B'), { type: 'p', indent: 1, html: 'C' }, p('D')]);
const texts = (model: PageModel): string[] => model.blocks().map((b) => b.html ?? b.text ?? '');

/** A plan the test expects to exist. */
function need<T>(plan: T | null): T {
	if (plan === null) throw new Error('no plan');
	return plan;
}

describe('delete', () => {
	it('planDelete takes the block with its whole subtree in one step and sends the caret to the row above', () => {
		// Mutation caught: the subtree left behind; the caret not sent to the row above; two steps.
		const { model, undo, ctx, focuses, ids } = four();
		const [a, b] = ids;
		runPlan(ctx, { caret: { id: b, offset: 1 } }, need(planDelete(ctx, [b])));
		expect(texts(model)).toEqual(['A', 'D']);
		expect(focuses).toEqual([[a, 'end']]);
		expect(undo.undo()).toEqual({ caret: { id: b, offset: 1 } });
		expect(texts(model)).toEqual(['A', 'B', 'C', 'D']);
		expect(undo.canUndo()).toBe(false);
	});

	it('planDelete sends the caret to the start of the block that takes the place, refills an emptied page, and is null for nothing to delete', () => {
		// Mutation caught: an emptied page left empty; a crash with no row above; a plan for no live block.
		const { model, ctx, focuses, ids } = four();
		const [a, b] = ids;
		runPlan(ctx, null, need(planDelete(ctx, [a])));
		expect(texts(model)).toEqual(['B', 'C', 'D']);
		expect(focuses).toEqual([[b, 0]]);

		const one = makePage([p('X')]);
		const [x] = one.ids;
		runPlan(one.ctx, null, need(planDelete(one.ctx, [x])));
		expect(one.model.blocks().length).toBe(1);
		const [fresh] = one.model.blocks();
		expect(fresh?.type).toBe('p');
		expect(fresh?.html).toBe('');
		expect(one.focuses).toEqual([[fresh?.id, 0]]);

		expect(planDelete(ctx, [])).toBeNull();
		expect(planDelete(ctx, ['nope'])).toBeNull();
	});
});

describe('duplicate', () => {
	it('planDuplicate copies the block after its whole subtree and puts the caret at the copy’s end', () => {
		// Mutation caught: the copy placed inside the subtree; the caret on the original.
		const { model, undo, ctx, focuses, ids } = four();
		const [, b, c] = ids;
		runPlan(ctx, { caret: { id: b, offset: 0 } }, need(planDuplicate(ctx, [b])));
		expect(texts(model)).toEqual(['A', 'B', 'C', 'B', 'C', 'D']);
		const copies = model.blocks().slice(3, 5);
		expect(copies[0]?.indent).toBe(0);
		expect(copies[1]?.indent).toBe(1);
		expect(copies[0]?.id).not.toBe(b);
		expect(copies[1]?.id).not.toBe(c);
		expect(focuses).toEqual([[copies[0]?.id, 'end']]);
		undo.undo();
		expect(texts(model)).toEqual(['A', 'B', 'C', 'D']);
	});
});

describe('move', () => {
	it('planMove is null at the page’s edge, moves the subtree with its head, and leaves the caret alone for a null offset', () => {
		// Mutation caught: an edge move recorded; the subtree not moving with its head; a null caret focused.
		const { model, ctx, focuses, ids } = four();
		const [a, b] = ids;
		expect(planMove(ctx, a, -1, 0)).toBeNull();
		expect(planMove(ctx, 'nope', -1, 0)).toBeNull();

		runPlan(ctx, { caret: { id: b, offset: 3 } }, need(planMove(ctx, b, 1, 3)));
		expect(texts(model)).toEqual(['A', 'D', 'B', 'C']);
		expect(focuses).toEqual([[b, 3]]);

		const second = four();
		const [sd] = second.ids.slice(3);
		runPlan(second.ctx, null, need(planMove(second.ctx, sd, -1, null)));
		expect(texts(second.model)).toEqual(['A', 'D', 'B', 'C']);
		expect(second.focuses).toEqual([]);
	});
});

describe('move a selection beside a row of columns', () => {
	it('planMoveRange takes full-width blocks into the row at its last column’s bottom going up, its first one’s top going down', () => {
		// Mutation caught: the run put above the last column's last block, or below the first column's first one; a run
		// inside a column taken for a full-width one (it would stay where it stands).
		const col = (html: string, key: string): NewBlock => ({ ...p(html), col: `x/${key}` });
		const page = () => makePage([p('T1'), p('T2'), col('A1', 'a'), col('A2', 'a'), col('B1', 'b'), col('B2', 'b'), p('E1'), p('E2')]);
		const read = (model: PageModel) =>
			columnsOf(model.blocks()).map((part) => (isRow(part) ? part.cols.map((c) => c.blocks.map((b) => b.html)) : part.block.html));
		const down = page();
		const [t1, t2, a1, a2] = down.ids;
		runPlan(down.ctx, null, need(planMoveRange(down.ctx, [t1, t2], 1)));
		expect(read(down.model)).toEqual([[['T1', 'T2', 'A1', 'A2'], ['B1', 'B2']], 'E1', 'E2']);
		runPlan(down.ctx, null, need(planMoveRange(down.ctx, [a1, a2], 1)));
		expect(read(down.model)).toEqual([[['T1', 'T2'], ['B1', 'A1', 'A2', 'B2']], 'E1', 'E2']);
		const up = page();
		runPlan(up.ctx, null, need(planMoveRange(up.ctx, up.ids.slice(6), -1)));
		expect(read(up.model)).toEqual(['T1', 'T2', [['A1', 'A2'], ['B1', 'B2', 'E1', 'E2']]]);
	});
});

describe('turn into', () => {
	it('planTurn converts and focuses the turned block, skips one already of that kind, and writes the toggle either way', () => {
		// Mutation caught: a same-kind turn recorded as a step; the toggle kept on a plain heading; the
		// toggle heading branch lost.
		const { model, ctx, focuses, ids } = four();
		const [a] = ids;
		runPlan(ctx, null, need(planTurn(ctx, [a], 'h2')));
		expect(model.block(a)?.type).toBe('h2');
		expect(focuses).toEqual([[a, 'end']]);
		expect(planTurn(ctx, [a], 'h2')).toBeNull();

		const head = makePage([{ type: 'h1', indent: 0, html: 'T', toggle: true, open: true }]);
		const [t] = head.ids;
		runPlan(head.ctx, null, need(planTurn(head.ctx, [t], 'h1')));
		const plain = head.model.block(t);
		expect(plain?.type).toBe('h1');
		expect(plain?.toggle).toBeUndefined();
		expect(plain?.open).toBeUndefined();

		const other = makePage([p('N')]);
		const [n] = other.ids;
		runPlan(other.ctx, null, need(planTurn(other.ctx, [n], 'th2')));
		const turned = other.model.block(n);
		expect(turned?.type).toBe('h2');
		expect(turned?.toggle).toBe(true);
		expect(turned?.open).toBe(true);
	});
});

describe('colour', () => {
	it('planPaint paints, skips a block already wearing the colour, and Default clears', () => {
		// Mutation caught: a same colour recorded; Default not clearing.
		const { model, ctx, focuses, ids } = four();
		const [a] = ids;
		runPlan(ctx, null, need(planPaint(ctx, [a], 'red')));
		expect(model.block(a)?.color).toBe('red');
		expect(planPaint(ctx, [a], 'red')).toBeNull();
		runPlan(ctx, null, need(planPaint(ctx, [a], '')));
		expect(model.block(a)?.color).toBeUndefined();
		expect(focuses).toEqual([]); // the caret stays
	});
});

describe('the link and the anchor', () => {
	it('blockLink writes the address the seed writes, and restoreAt has nothing to restore for a block with no editable', () => {
		// Mutation caught: the link's form changed.
		expect(blockLink('https://x.test', 'P', 'B')).toBe('https://x.test/p/P#B');
		const { ctx, ids } = four();
		expect(restoreAt(ctx, ids[0])).toBeNull();
	});
});
