// The geometry of the gutter's row search and of the block drag's drop (offidia's `rowAt` and `rowNear`,
// ui-gutter.js:9-35, and `blockDropAt`, drag-blocks.js:141-171): the rows are found by a bounded binary search over
// their boxes, with 2px of slack above and below; in a row of columns (D-049) the column under the pointer's x is
// searched, the gap at a column's left belonging to it, or under its y when a narrow window stacks the columns.
// Databases and containers are not in yet; making columns by dragging is not either.

import { MAX_INDENT } from './model/schema';

/** A rendered row's id and its vertical extent, in viewport pixels. */
export interface RowBox {
	id: string;
	top: number;
	bottom: number;
}

/** offidia's `rowAt` (ui-gutter.js:18-28) without columns: the row whose box holds `y`, 2px of slack above and
 * below, found by binary search over rows laid out top to bottom; undefined between rows that far apart, above the
 * first and below the last. */
export function rowAtY(rows: readonly RowBox[], y: number): string | undefined {
	let lo = 0;
	let hi = rows.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const row = rows[mid];
		if (y < row.top - 2) hi = mid - 1;
		else if (y >= row.bottom + 2) lo = mid + 1;
		else return row.id;
	}
	return undefined;
}

/** A column of a drawn row of columns, its box and its rows, in viewport pixels. */
export interface ColBox<R extends RowBox = RowBox> {
	left: number;
	right: number;
	top: number;
	bottom: number;
	rows: R[];
}

/** A drawn row of columns: its vertical extent and its columns, left to right. */
export interface ColsBox<R extends RowBox = RowBox> {
	top: number;
	bottom: number;
	cols: ColBox<R>[];
}

/** A drawn part of the page: a full-width row, or a row of columns. The parts stand top to bottom. */
export type PartBox<R extends RowBox = RowBox> = R | ColsBox<R>;

/** Whether a part is a row of columns. */
export function isCols<R extends RowBox>(part: PartBox<R>): part is ColsBox<R> {
	return 'cols' in part;
}

/** Whether a narrow window stacks the columns one under another. */
export function stacked(cols: readonly ColBox<RowBox>[]): boolean {
	return cols.length > 1 && cols[1].top >= cols[0].bottom - 1;
}

/** offidia's `boxAtX` (ui-gutter.js:11-15): the column under `x`, a column owning the gap at its left, the first one
 * left of them all; stacked, the last whose top is at `y` (2px of slack), else the first. */
export function colAt<R extends RowBox>(cols: readonly ColBox<R>[], x: number, y: number): ColBox<R> | undefined {
	let hit = cols[0];
	if (stacked(cols)) {
		for (const c of cols) if (c.top - 2 <= y) hit = c;
		return hit;
	}
	for (let i = 1; i < cols.length; i++) if (x >= cols[i - 1].right) hit = cols[i];
	return hit;
}

/** The part whose box holds `y` (2px of slack), by binary search. */
function partAtY<R extends RowBox>(parts: readonly PartBox<R>[], y: number): PartBox<R> | undefined {
	let lo = 0;
	let hi = parts.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const part = parts[mid];
		if (y < part.top - 2) hi = mid - 1;
		else if (y >= part.bottom + 2) lo = mid + 1;
		else return part;
	}
	return undefined;
}

/** offidia's `rowAt` (ui-gutter.js:18-28): the row under (`x`, `y`), in a row of columns the one in the column under
 * the pointer; undefined between rows far apart, above the first, below the last, and under a column's empty end. */
export function rowAt(parts: readonly PartBox[], x: number, y: number): string | undefined {
	const part = partAtY(parts, y);
	if (part === undefined) return undefined;
	if (!isCols(part)) return part.id;
	const col = colAt(part.cols, x, y);
	return col === undefined ? undefined : rowAtY(col.rows, y);
}

/** offidia's `rowNear` (ui-gutter.js:30-35): the last row whose top is at `y` (2px of slack), the first one above
 * them all; in a row of columns the one in the column under `x`. */
export function rowNear(parts: readonly PartBox[], x: number, y: number): string | undefined {
	let best: PartBox | undefined = parts[0];
	for (const part of parts) {
		if (part.top - 2 <= y) best = part;
		else break;
	}
	if (best === undefined || !isCols(best)) return best?.id;
	const col = colAt(best.cols, x, y);
	let row: RowBox | undefined = col?.rows[0];
	for (const r of col?.rows ?? []) {
		if (r.top - 2 <= y) row = r;
		else break;
	}
	return row?.id;
}

/** offidia's band scan (select-blocks.js:390-399): the rows a band from `top` to `bottom` and `left` to `right`
 * touches, in page order. A row of columns the band covers from top to bottom is taken whole; one it covers in part
 * gives the rows it touches in the columns it touches. A full-width row is touched by its height alone. */
export function rowsInBand(
	parts: readonly PartBox[],
	band: { top: number; bottom: number; left: number; right: number }
): string[] {
	const ids: string[] = [];
	for (const part of parts) {
		if (part.bottom < band.top || part.top > band.bottom) continue;
		if (!isCols(part)) {
			ids.push(part.id);
			continue;
		}
		const whole = band.top <= part.top && band.bottom >= part.bottom;
		for (const col of part.cols) {
			const across = col.right >= band.left && col.left <= band.right;
			for (const row of col.rows) {
				if (whole || (across && row.bottom >= band.top && row.top <= band.bottom)) ids.push(row.id);
			}
		}
	}
	return ids;
}

/** The rows a drop at (`x`, `y`) chooses among, top to bottom: every full-width row, and of each row of columns the
 * rows of the column under `x` (all of them, in order, while the window stacks the columns). */
export function laneOf<R extends RowBox>(parts: readonly PartBox<R>[], x: number, y: number): R[] {
	const out: R[] = [];
	for (const part of parts) {
		if (!isCols(part)) {
			out.push(part);
			continue;
		}
		if (stacked(part.cols)) {
			for (const col of part.cols) out.push(...col.rows);
			continue;
		}
		out.push(...(colAt(part.cols, x, y)?.rows ?? []));
	}
	return out;
}

/** A rendered row as the drop reads it, in viewport pixels: in a row of columns, `col` names its column and `box`
 * is that column's box. */
export interface DropRow extends RowBox {
	left: number;
	right: number;
	indent: number;
	col?: string;
	box?: { left: number; right: number; top: number; bottom: number };
}

/** Where a drop lands, as `PageModel.move` and `insert` take it: before a row, after a row (the caller takes the end
 * of its subtree), or at the page's end; `col: null` lands at full width, before a row that stands in a column. */
export interface DropPlace {
	before?: string;
	after?: string;
	col?: null;
}

/** Where a drag at (`x`, `y`), started at `x0`, drops among `rows` (the rendered rows but the dragged ones, top to
 * bottom, as `laneOf` gives them): `place`, where it lands; the row below the gap (`before`, `null`: none), the row
 * above it (`after`), the depth, and the drop line. offidia's `blockDropAt` (drag-blocks.js:155-176) without making
 * columns, databases and containers. `depth` is how many levels the dragged rows reach below the first one: the
 * deepest depth offered is the one at which the deepest of them still fits `MAX_INDENT`, even where that takes the
 * row under the gap in as a child, so no level is lost.
 *
 * At a column's border (the rows above and below the gap stand in different places) the pointer decides: inside the
 * row of columns above, the drop lands after the row above, in its column; inside the one below, before the row
 * below, at the top of its column and at depth 0; between them, at full width. Within one column or at full width
 * it lands before the row below, as ever. */
export function dropTarget(
	rows: readonly DropRow[],
	box: { top: number; left: number; width: number },
	x: number,
	y: number,
	x0: number,
	depth = 0
): {
	place: DropPlace;
	before: string | null;
	after: string | null;
	indent: number;
	inside: boolean;
	line: { top: number; left: number; width: number };
} {
	const dx = x - x0;
	let g = rows.length;
	let inside = false;
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		const height = row.bottom - row.top;
		const edge = Math.min(8, height / 4);
		// dragged into the row (past 30px right, over its text, inside its band): the gap goes after it
		if (
			dx > 30 &&
			x >= row.left + row.indent * 26 + 26 &&
			x < row.right &&
			y >= row.top + edge &&
			y < row.bottom - edge
		) {
			g = i + 1;
			inside = true;
			break;
		}
		if (y < row.top + height / 2) {
			g = i;
			break;
		}
	}
	const above = g > 0 ? rows[g - 1] : undefined;
	const below = g < rows.length ? rows[g] : undefined;
	const ia = above === undefined ? 0 : above.indent;
	const border = above?.col !== below?.col;
	const inAbove = border && above?.col !== undefined && above.box !== undefined && y < above.box.bottom;
	const inBelow = border && !inAbove && below?.col !== undefined && below.box !== undefined && y >= below.box.top;
	let hi: number;
	let lo: number;
	let place: DropPlace;
	let lineBox: { left: number; width: number } = box;
	if (!border) {
		hi = above === undefined ? 0 : ia + 1;
		lo = below === undefined ? 0 : Math.max(0, Math.min(below.indent, hi));
		place = below === undefined ? {} : { before: below.id };
		const cb = (below ?? above)?.box;
		if (cb !== undefined) lineBox = { left: cb.left, width: cb.right - cb.left };
	} else if (inAbove && above !== undefined && above.box !== undefined) {
		hi = ia + 1;
		lo = 0;
		place = { after: above.id };
		lineBox = { left: above.box.left, width: above.box.right - above.box.left };
	} else if (inBelow && below !== undefined && below.box !== undefined) {
		hi = 0;
		lo = 0;
		place = { before: below.id };
		lineBox = { left: below.box.left, width: below.box.right - below.box.left };
	} else {
		hi = above !== undefined && above.col === undefined ? ia + 1 : 0;
		lo = 0;
		place = below === undefined ? {} : { before: below.id, col: null };
	}
	const step = dx > 60 ? 1 + Math.floor((dx - 60) / 40) : dx < -30 ? -(1 + Math.floor((-dx - 30) / 30)) : 0;
	const indent = Math.max(0, Math.min(MAX_INDENT - depth, Math.max(lo, Math.min(hi, ia + (inside ? 1 : step)))));
	let top: number;
	if (inAbove && above !== undefined) top = above.bottom + 1;
	else if (below !== undefined) top = below.top - 3;
	else if (above !== undefined) top = (above.box?.bottom ?? above.bottom) + 1;
	else top = box.top;
	const line = {
		top,
		left: lineBox.left + indent * 26,
		width: Math.max(40, lineBox.width - indent * 26)
	};
	return { place, before: below === undefined ? null : below.id, after: above === undefined ? null : above.id, indent, inside, line };
}
