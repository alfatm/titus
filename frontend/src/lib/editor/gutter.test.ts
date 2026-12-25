/**
 * The row search under the gutter (`rowAtY`, `rowAt`, `rowNear`), the band's rows (`rowsInBand`) and the drop's
 * geometry (`laneOf`, `dropTarget`, `columnAt`, `dropOn`), on the boxes the browser tests measure: a row holds the
 * pointer's y with 2px of slack above and below, the gaps and the ends of the page find nothing; in a row of columns
 * the column under the pointer's x is searched, the gap at a column's left its own; the drop picks the gap by the rows'
 * middles, the depth by the drag's sideways distance, and at a column's border the side the pointer stands on; beside a
 * block, or at a row's edge or gap, a new column, the line upright.
 */
import { describe, expect, it } from 'vitest';

import { colAt, columnAt, dropOn, dropTarget, fullLane, laneOf, rowAt, rowAtY, rowNear, rowsInBand } from './gutter';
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

/** A column of rows, each 20px high from `top`, `left`..`right` wide. */
function column(key: string, left: number, right: number, ids: string[], top = 50, bottom = 110): ColBox<DropRow> {
	const box = { left, right, top, bottom };
	const rows = ids.map((id, k) => {
		const y = top + k * 20;
		return { id, top: y, bottom: y + 20, left, right, indent: 0, col: `r/${key}`, box };
	});
	return { left, right, top, bottom, rows };
}

/** `top` (with its child `kid` under it) at full width, a row of two columns — `a1`, `a2` | `b1` —, then `end`. */
function sidePage(
	cols: ColBox<DropRow>[] = [column('a', 100, 300, ['a1', 'a2']), column('b', 346, 546, ['b1'])]
): PartBox<DropRow>[] {
	return [
		{ id: 'top', top: 0, bottom: 20, left: 100, right: 546, indent: 0 },
		{ id: 'kid', top: 20, bottom: 40, left: 100, right: 546, indent: 1 },
		{ top: 50, bottom: 110, cols },
		{ id: 'end', top: 120, bottom: 140, left: 100, right: 546, indent: 0 }
	];
}

const inPage = { fromSide: false, edge: 0 };
const fromSide = { fromSide: true, edge: 0 };

describe('a new column by dragging', () => {
	it('beside a full-width block: its last 40px, or left of it past 30px and 20px left of the start, make a row of two', () => {
		// Mutation caught: the right edge measured from the left; the left offered while the pointer stays near where the
		// drag began (a block dragged up and down by its handle would make columns); a child row standing for itself, or
		// the line as high as the hovered row alone; the line lying flat.
		const parts = sidePage();
		const right = columnAt(parts, 520, 10, 300, inPage);
		expect(right?.place).toEqual({ beside: 'top', side: 'right' });
		expect(right?.line).toEqual({ top: 0, left: 544, width: 4, height: 40 }); // `top` and its child `kid`
		expect(columnAt(parts, 520, 30, 300, inPage)?.place).toEqual({ beside: 'top', side: 'right' }); // over the child
		expect(columnAt(parts, 500, 10, 300, inPage)).toBeUndefined(); // 46px from the right: a drop between rows
		const left = columnAt(parts, 60, 10, 200, inPage);
		expect(left?.place).toEqual({ beside: 'top', side: 'left' });
		expect(left?.line).toEqual({ top: 0, left: 94, width: 4, height: 40 });
		expect(columnAt(parts, 75, 10, 200, inPage)).toBeUndefined(); // only 25px left of the block
		expect(columnAt(parts, 60, 10, 70, inPage)).toBeUndefined(); // only 10px left of where the drag began
		expect(columnAt(parts, 60, 10, 60, fromSide)?.place).toEqual({ beside: 'top', side: 'left' }); // from the sidebar
		const narrow = { fromSide: false, edge: 95 }; // a narrow window: the page's edge close to the block
		expect(columnAt(parts, 102, 10, 200, narrow)?.place).toEqual({ beside: 'top', side: 'left' });
		expect(columnAt(parts, 520, 45, 300, inPage)).toBeUndefined(); // between the rows
	});

	it('a deeper full-width row with no block at depth 0 above it is beside nothing', () => {
		// Mutation caught: a page beginning with a deeper row taking it as a block at depth 0, the move then putting a
		// nested block into a column.
		const parts: PartBox<DropRow>[] = [{ id: 'deep', top: 0, bottom: 20, left: 100, right: 546, indent: 1 }];
		expect(columnAt(parts, 520, 10, 300, inPage)).toBeUndefined();
	});

	it('at a row of columns: left of it, in a gap once moved 30px sideways, or its last 12px make a column there', () => {
		// Mutation caught: a gap offered to a drag going straight down through it, or at once to a page from the sidebar
		// or a file from the desktop; the new column named by the row's
		// name instead of a block of its column; the right edge read as the last column's text; the line not as high as
		// the row.
		const parts = sidePage();
		const left = columnAt(parts, 60, 60, 200, inPage);
		expect(left?.place).toEqual({ beside: 'a1', side: 'left' });
		expect(left?.line).toEqual({ top: 50, left: 94, width: 4, height: 60 });
		const gap = columnAt(parts, 320, 60, 200, inPage);
		expect(gap?.place).toEqual({ beside: 'b1', side: 'left' });
		expect(gap?.line).toEqual({ top: 50, left: 321, width: 4, height: 60 });
		expect(columnAt(parts, 320, 60, 300, inPage)).toBeUndefined(); // 20px sideways: still a drop into the column
		// from the sidebar or the desktop the drag starts at the pointer: never a gap (offidia's), the edges still
		expect(columnAt(parts, 320, 60, 320, fromSide)).toBeUndefined();
		expect(columnAt(parts, 540, 60, 540, fromSide)?.place).toEqual({ beside: 'b1', side: 'right' });
		const right = columnAt(parts, 540, 60, 300, inPage);
		expect(right?.place).toEqual({ beside: 'b1', side: 'right' });
		expect(right?.line.left).toBe(546);
		expect(columnAt(parts, 530, 60, 300, inPage)).toBeUndefined();
	});

	it('a row of five takes no sixth, but a column the drag empties leaves room for its own blocks', () => {
		// Mutation caught: the limit counted on the drawn columns (a column's only block could never move inside a full
		// row); no limit at all.
		const five = (emptied: boolean): ColBox<DropRow>[] =>
			['a', 'b', 'c', 'd', 'e'].map((key, k) =>
				column(key, 100 + k * 90, 160 + k * 90, emptied && key === 'c' ? [] : [`${key}1`])
			);
		expect(columnAt(sidePage(five(false)), 520, 60, 300, inPage)).toBeUndefined();
		expect(columnAt(sidePage(five(false)), 60, 60, 300, inPage)).toBeUndefined();
		expect(columnAt(sidePage(five(true)), 520, 60, 300, inPage)?.place).toEqual({ beside: 'e1', side: 'right' });
	});

	it('a gap beside the column the drag empties names the next column left standing', () => {
		// Mutation caught: the place naming the emptied column's block, which the drag carries (a drop that writes
		// nothing), or nothing offered.
		const cols = [column('a', 100, 200, ['a1']), column('b', 246, 346, []), column('c', 392, 546, ['c1'])];
		expect(columnAt(sidePage(cols), 220, 60, 400, inPage)?.place).toEqual({ beside: 'c1', side: 'left' });
		expect(columnAt(sidePage(cols), 370, 60, 200, inPage)?.place).toEqual({ beside: 'c1', side: 'left' });
		const last = [column('a', 100, 300, ['a1']), column('b', 346, 546, [])];
		expect(columnAt(sidePage(last), 320, 60, 200, inPage)?.place).toEqual({ beside: 'a1', side: 'right' });
	});

	it('stacked columns have no gap, no edge and no side; a full-width block above them still has', () => {
		// Mutation caught: a narrow window's column taking a new column beside it, which it cannot draw.
		const cols = [column('a', 100, 546, ['a1'], 50, 80), column('b', 100, 546, ['b1'], 80, 110)];
		const parts = sidePage(cols);
		expect(columnAt(parts, 540, 60, 300, inPage)).toBeUndefined();
		expect(columnAt(parts, 60, 90, 300, inPage)).toBeUndefined();
		expect(columnAt(parts, 540, 10, 300, inPage)?.place).toEqual({ beside: 'top', side: 'right' });
	});

	it('a set carried whole that holds a row lands at full width only: never beside a block, never in a column', () => {
		// Mutation caught: a whole row offered a new column or a place inside another row's column; a drop after a row
		// read as one going deeper, into its last column.
		const parts = sidePage();
		const box = { top: 0, left: 100, width: 446 };
		const whole = { ...inPage, whole: true };
		expect(fullLane(parts).map((r) => [r.id, r.last])).toEqual([
			['top', undefined],
			['kid', undefined],
			['a1', 'b1'],
			['end', undefined]
		]);
		expect(dropOn(parts, box, 540, 10, 300, 0, whole).place).toEqual({ before: 'kid' });
		expect(dropOn(parts, box, 540, 55, 300, 0, whole).place).toEqual({ before: 'a1', col: null });
		const after = dropOn(parts, box, 540, 100, 100, 0, whole);
		expect(after.place).toEqual({ before: 'end' });
		expect(after.indent).toBe(0);
		expect(dropOn(parts, box, 400, 100, 100, 0, whole).indent).toBe(0); // 300px right: still not into the row
		expect(dropOn(parts, box, 540, 10, 300, 0, { ...inPage, whole: false }).place).toEqual({ beside: 'top', side: 'right' });
		expect(dropOn(parts, box, 200, 75, 200, 0, { ...inPage, whole: false }).place).toEqual({ before: 'a2' });
	});
});
