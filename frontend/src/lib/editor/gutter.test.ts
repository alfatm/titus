/**
 * The row search under the gutter (`rowAtY`, `rowAt`, `rowNear`), the band's rows (`rowsInBand`) and the drop's
 * geometry (`laneOf`, `dropTarget`), on the boxes the browser tests measure: a row holds the pointer's y with 2px of
 * slack above and below, the gaps and the ends of the page find nothing; in a row of columns the column under the
 * pointer's x is searched, the gap at a column's left its own; the drop picks the gap by the rows' middles, the depth
 * by the drag's sideways distance, and at a column's border the side the pointer stands on.
 */
import { describe, expect, it } from 'vitest';

import { colAt, dropTarget, laneOf, rowAt, rowAtY, rowNear, rowsInBand } from './gutter';
import type { ColBox, DropRow, PartBox, RowBox } from './gutter';

/** Three rows: `[0,20] [24,44] [60,80]`, with gaps between. */
const rows: readonly RowBox[] = [
	{ id: 'a', top: 0, bottom: 20 },
	{ id: 'b', top: 24, bottom: 44 },
	{ id: 'c', top: 60, bottom: 80 }
];

describe('rowAtY', () => {
	it('finds the row holding y, slack and all; the gaps and the ends find nothing', () => {
		// Mutation caught: no slack; the gap read as a row; the search's bounds off by one.
		expect(rowAtY(rows, 10)).toBe('a');
		expect(rowAtY(rows, 21)).toBe('a'); // slack below `a`
		expect(rowAtY(rows, -3)).toBeUndefined(); // above the first
		expect(rowAtY(rows, 30)).toBe('b');
		expect(rowAtY(rows, 59)).toBe('c'); // slack above `c`
		expect(rowAtY(rows, 81)).toBe('c'); // slack below the last
		expect(rowAtY(rows, 52)).toBeUndefined(); // the first gap, far from both
		expect(rowAtY(rows, 83)).toBeUndefined(); // below the last, past its slack
		expect(rowAtY([], 10)).toBeUndefined(); // no rows at all
	});
});

/** Three rows as the drop reads them: `a` (0–20, depth 0), `b` (24–44, depth 0), `c` (48–68, depth 1); the box is
 * the page's (left 100, 600 wide) and the handle was pressed at x0 80. */
const dropRows: readonly DropRow[] = [
	{ id: 'a', top: 0, bottom: 20, left: 100, right: 700, indent: 0 },
	{ id: 'b', top: 24, bottom: 44, left: 100, right: 700, indent: 0 },
	{ id: 'c', top: 48, bottom: 68, left: 100, right: 700, indent: 1 }
];
const box = { top: 0, left: 100, width: 600 };
const x0 = 80;

describe('dropTarget', () => {
	it('picks the gap by the rows\u2019 middles, and the tail falls to the page\u2019s end at the last row\u2019s depth', () => {
		// Mutation caught: the middle rule off; the tail case reading a row instead of the end; the line's depth.
		const at = dropTarget(dropRows, box, x0, 30, x0); // y 30, above b\u2019s middle (34)
		expect([at.before, at.after, at.indent]).toEqual(['b', 'a', 0]);
		expect(at.line.top).toBe(21); // b\u2019s top \u2212 3
		const end = dropTarget(dropRows, box, x0, 60, x0); // past c\u2019s middle (58)
		expect([end.before, end.after, end.indent]).toEqual([null, 'c', 1]); // max(0, min(2, 1 + 0))
		expect(end.line.top).toBe(69); // c\u2019s bottom + 1
		expect(end.line.left).toBe(126); // 100 + 1\u00D726
	});

	it('steps the depth by the sideways distance and clamps it at the row above\u2019s depth plus one', () => {
		// Mutation caught: the step thresholds off; hi not clamping the far right.
		expect(dropTarget(dropRows, box, 141, 26, x0).indent).toBe(1); // dx 61 > 60: one step deeper
		expect(dropTarget(dropRows, box, 220, 26, x0).indent).toBe(1); // dx 140: three steps, but hi is 1
		expect(dropTarget(dropRows, box, 49, 60, x0).indent).toBe(0); // dx \u221231: one step out, to 0
	});

	it('a drag past 30px right, over the row\u2019s text and inside its band, drops after the row as its child', () => {
		// Mutation caught: the inside rule missing \u2014 the drop would go before b, not after it.
		const at = dropTarget(dropRows, box, 137, 30, x0); // dx 57, past b\u2019s left + 26, in b\u2019s band (29\u201339)
		expect([at.inside, at.after, at.before, at.indent]).toEqual([true, 'b', 'c', 1]);
	});

	it('the depth never goes below the row under the gap, taking a nested row out from under its parent', () => {
		// Mutation caught: lo ignored \u2014 the drop before c would come out at indent 0, from under b\u2019s shadow.
		const at = dropTarget(dropRows, box, -120, 47, x0); // before c (above b\u2019s middle), dragged far left
		expect([at.before, at.after, at.indent]).toEqual(['c', 'b', 1]);
	});

	it('a subtree two levels deep is offered no depth at which its deepest row passes the limit', () => {
		// Mutation caught: the cap left at `MAX_INDENT` whatever the depth (7 offered under a row at 6, the
		// grandchild clamped flat at 8); the cap applied below `lo` the wrong way round (the row under the gap winning).
		const deep: readonly DropRow[] = [
			{ id: 'p', top: 0, bottom: 20, left: 100, right: 700, indent: 6 },
			{ id: 'q', top: 24, bottom: 44, left: 100, right: 700, indent: 7 }
		];
		expect(dropTarget(deep, box, 400, 60, x0).indent).toBe(8); // nothing below: the limit, as before
		expect(dropTarget(deep, box, 400, 60, x0, 2).indent).toBe(6); // dx 320 asks 8, the grandchild fits at 6
		expect(dropTarget(deep, box, 400, 60, x0, 2).line.left).toBe(256); // the line shows that depth: 100 + 6×26
		expect(dropTarget(deep, box, x0, 30, x0, 2).indent).toBe(6); // before q (7): q is taken in, no level lost
	});
});
/** `top` (0–20), a row of two columns at 30–90 — `a1` (30–50), `a2` (54–74) at x 100–300 | `b1` (30–50) at x 346–546
 * —, then `end` (100–120). */
const colA: ColBox<DropRow> = {
	left: 100, right: 300, top: 30, bottom: 90,
	rows: [
		{ id: 'a1', top: 30, bottom: 50, left: 100, right: 300, indent: 0, col: 'r/a', box: { left: 100, right: 300, top: 30, bottom: 90 } },
		{ id: 'a2', top: 54, bottom: 74, left: 100, right: 300, indent: 0, col: 'r/a', box: { left: 100, right: 300, top: 30, bottom: 90 } }
	]
};
const colB: ColBox<DropRow> = {
	left: 346, right: 546, top: 30, bottom: 90,
	rows: [{ id: 'b1', top: 30, bottom: 50, left: 346, right: 546, indent: 0, col: 'r/b', box: { left: 346, right: 546, top: 30, bottom: 90 } }]
};
const parts: PartBox<DropRow>[] = [
	{ id: 'top', top: 0, bottom: 20, left: 100, right: 546, indent: 0 },
	{ top: 30, bottom: 90, cols: [colA, colB] },
	{ id: 'end', top: 100, bottom: 120, left: 100, right: 546, indent: 0 }
];

describe('rows of columns', () => {
	it('finds the row in the column under x, the gap at a column’s left being its own', () => {
		// Mutation caught: the column picked by y alone (always the first); the gap read as the left column's; a
		// column's empty end read as its last row.
		expect(rowAt(parts, 200, 40)).toBe('a1');
		expect(rowAt(parts, 400, 40)).toBe('b1');
		expect(rowAt(parts, 310, 40)).toBe('b1'); // in the gap: the right column's
		expect(rowAt(parts, 200, 60)).toBe('a2');
		expect(rowAt(parts, 400, 60)).toBeUndefined(); // under `b1`, the column's empty end
		expect(rowAt(parts, 400, 10)).toBe('top');
		expect(rowNear(parts, 400, 80)).toBe('b1');
		expect(rowNear(parts, 200, 80)).toBe('a2');
	});

	it('reads stacked columns by y', () => {
		// Mutation caught: a narrow window's columns read by x, which then always finds the first.
		const stackedCols: ColBox[] = [
			{ left: 100, right: 500, top: 0, bottom: 40, rows: [] },
			{ left: 100, right: 500, top: 40, bottom: 80, rows: [] }
		];
		expect(colAt(stackedCols, 400, 10)).toBe(stackedCols[0]);
		expect(colAt(stackedCols, 150, 60)).toBe(stackedCols[1]);
	});

	it('a band takes a row it covers whole, else the rows it touches in the columns it touches', () => {
		// Mutation caught: the columns' x ignored (both columns taken by a band over one); a covered row not whole.
		expect(rowsInBand(parts, { top: 40, bottom: 60, left: 360, right: 400 })).toEqual(['b1']);
		expect(rowsInBand(parts, { top: 10, bottom: 60, left: 120, right: 140 })).toEqual(['top', 'a1', 'a2']);
		expect(rowsInBand(parts, { top: 10, bottom: 110, left: 0, right: 20 })).toEqual(['top', 'a1', 'a2', 'b1', 'end']);
	});

	it('a drop chooses among the rows of the column under the pointer, and at a border by the side it stands on', () => {
		// Mutation caught: a drop below a column's last row landing before the next block (another column or full
		// width); a drop at a column's top landing deeper (read in the place before); the space between the row and
		// the block after it landing in the column.
		const box = { top: 0, left: 100, width: 446 };
		const lane = laneOf(parts, 200, 80);
		expect(lane.map((r) => r.id)).toEqual(['top', 'a1', 'a2', 'end']);
		const inA = dropTarget(lane, box, 200, 80, 200);
		expect(inA.place).toEqual({ after: 'a2' });
		expect(inA.line).toEqual({ top: 75, left: 100, width: 200 });
		const atB = dropTarget(laneOf(parts, 400, 32), box, 400, 32, 300); // dragged 100px right: deeper asked
		expect(atB.place).toEqual({ before: 'b1' });
		expect(atB.indent).toBe(0);
		const between = dropTarget(laneOf(parts, 200, 95), box, 200, 95, 200);
		expect(between.place).toEqual({ before: 'end', col: null });
		expect(dropTarget(laneOf(parts, 200, 25), box, 200, 25, 200).place).toEqual({ before: 'a1', col: null });
		expect(dropTarget(laneOf(parts, 200, 62), box, 200, 62, 200).place).toEqual({ before: 'a2' });
	});
});
