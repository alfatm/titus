// The geometry of the gutter's row search and of the block drag's drop (offidia's `rowAt` and `rowNear`,
// ui-gutter.js:9-35, and `blockDropAt`, drag-blocks.js:141-171): the rows are found by a bounded binary search over
// their boxes, with 2px of slack above and below; in a row of columns (D-049) the column under the pointer's x is
// searched, the gap at a column's left belonging to it, or under its y when a narrow window stacks the columns. A drop
// beside a block or at a row's edge or gap makes a new column there (offidia's `sideLeftAt` and the side cases of
// `blockDropAt`, drag-blocks.js:96-140). Databases and containers are not in yet.

import type { ColumnPlace } from './model/page';
import { MAX_COLUMNS } from './model/columns';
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
 * is that column's box; a whole row of columns read as one (`fullLane`) carries `last`, the id of its last row. */
export interface DropRow extends RowBox {
	left: number;
	right: number;
	indent: number;
	col?: string;
	box?: { left: number; right: number; top: number; bottom: number };
	last?: string;
}

/** Where a drop between rows lands, as `PageModel.move` and `insert` take it: before a row, after a row (the caller
 * takes the end of its subtree), or at the page's end; `col: null` lands at full width, before a row that stands in a
 * column. */
export interface LinePlace {
	before?: string;
	after?: string;
	col?: null;
}

/** Where a drop lands: between rows, or in a new column (`PageModel.newColumn`). */
export type DropPlace = LinePlace | ColumnPlace;

/** The drop line, in viewport pixels: lying between rows, or standing upright (`height`) for a new column. */
export interface DropLine {
	top: number;
	left: number;
	width: number;
	height?: number;
}

/** Where a drag drops: `place`; the row below the gap (`before`, `null`: none or a new column), the row above it
 * (`after`), the depth, whether it went into the row above, and the line. */
export interface Drop<P extends DropPlace = DropPlace> {
	place: P;
	before: string | null;
	after: string | null;
	indent: number;
	inside: boolean;
	line: DropLine;
}

/** The block the place names, beside which or before or after which the drop lands; undefined at the page's end. */
export function anchorOf(place: DropPlace): string | undefined {
	return 'beside' in place ? place.beside : (place.before ?? place.after);
}

/** The rows a drop that lands at full width only chooses among, top to bottom: every full-width row, and each row of
 * columns as one, under the id of its first row in page order, with `last` the id of its last; a row of columns none
 * of whose rows is left is no row. */
export function fullLane(parts: readonly PartBox<DropRow>[]): DropRow[] {
	const out: DropRow[] = [];
	for (const part of parts) {
		if (!isCols(part)) {
			out.push(part);
			continue;
		}
		const rows = part.cols.flatMap((c) => c.rows);
		const first = rows[0];
		const last = rows[rows.length - 1];
		if (first === undefined || last === undefined) continue;
		const left = part.cols[0]?.left ?? first.left;
		const right = part.cols[part.cols.length - 1]?.right ?? first.right;
		out.push({ id: first.id, top: part.top, bottom: part.bottom, left, right, indent: 0, last: last.id });
	}
	return out;
}

/** How a drag reads the side of a block: from the sidebar or the desktop (`fromSide`) it has no start of its own in the
 * page; `edge` is the left of the page's box, so a narrow window still has room left of a block. */
export interface SideOptions {
	fromSide: boolean;
	edge: number;
}

/** offidia's `sideLeftAt` (drag-blocks.js:96-100): the pointer more than 30px left of a box (or within 10px of the
 * page's left edge, when the box stands closer to it), and, for a drag begun in the page, more than 20px left of
 * where it began, so a block dragged up or down by its handle does not make a column. */
function sideLeft(left: number, x: number, x0: number, opts: SideOptions): boolean {
	return x < Math.max(left - 30, opts.edge + 10) && (opts.fromSide || x < x0 - 20);
}

/** An upright line `x` - 2 to `x` + 2, from `top` to `bottom`, for a new column. */
function upright(x: number, top: number, bottom: number): DropLine {
	return { top, left: x - 2, width: 4, height: bottom - top };
}

/** A drop that makes a new column at `place`, the line upright at `x` over `top`..`bottom`. */
function columnDropOf(place: ColumnPlace, x: number, top: number, bottom: number): Drop<ColumnPlace> {
	return { place, before: null, after: null, indent: 0, inside: false, line: upright(x, top, bottom) };
}

/** offidia's side cases of `blockDropAt` (drag-blocks.js:105-131): whether a drag at (`x`, `y`), begun at `x0`, makes a
 * new column, among `parts` (the rendered parts but the dragged rows, top to bottom).
 * - Over a full-width block at depth 0, or a deeper full-width row under it: its last 40px, or left of it (`sideLeft`),
 *   make a row of two of that block, its subtree and the dragged ones, the line standing as high as all of them.
 * - Over a row of columns that the drag leaves with fewer than five: left of it (`sideLeft`), in a gap between two
 *   columns once the pointer went 30px sideways from where it began (offidia's gap, drag-blocks.js:122-126: so never
 *   from the sidebar or the desktop, whose start is the pointer itself), or in its last 12px: a new column there, the
 *   line as high as the row. The place names a block of the column the new one
 *   stands beside, never the row's name.
 * - A narrow window's stacked columns have no gap and no side: nothing.
 * Undefined anywhere else, and between the rows. */
export function columnAt(
	parts: readonly PartBox<DropRow>[],
	x: number,
	y: number,
	x0: number,
	opts: SideOptions
): Drop<ColumnPlace> | undefined {
	let head = -1;
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (!isCols(part)) {
			if (part.indent === 0) head = i;
			if (y < part.top || y >= part.bottom) continue;
			const first = head < 0 ? undefined : parts[head];
			if (first === undefined || isCols(first)) return undefined;
			let bottom = first.bottom;
			for (let j = head + 1; j < parts.length; j++) {
				const next = parts[j];
				if (isCols(next) || next.indent === 0) break;
				bottom = next.bottom;
			}
			if (x > first.right - 40) return columnDropOf({ beside: first.id, side: 'right' }, first.right, first.top, bottom);
			if (sideLeft(first.left, x, x0, opts)) {
				return columnDropOf({ beside: first.id, side: 'left' }, first.left - 4, first.top, bottom);
			}
			return undefined;
		}
		head = -1;
		if (y < part.top || y >= part.bottom) continue;
		if (stacked(part.cols)) return undefined;
		const filled = part.cols.filter((c) => c.rows.length > 0);
		if (filled.length === 0 || filled.length >= MAX_COLUMNS) return undefined;
		const left = part.cols[0].left;
		const right = part.cols[part.cols.length - 1].right;
		const firstFilled = filled[0];
		const lastFilled = filled[filled.length - 1];
		if (sideLeft(left, x, x0, opts)) {
			return columnDropOf({ beside: firstFilled.rows[0].id, side: 'left' }, left - 4, part.top, part.bottom);
		}
		for (let k = 1; k < part.cols.length; k++) {
			const l = part.cols[k - 1];
			const r = part.cols[k];
			if (x < l.right || x >= r.left || Math.abs(x - x0) <= 30) continue;
			// beside the nearest column the drag leaves standing: the one right of the gap, else the one left of it
			const after = part.cols.slice(k).find((c) => c.rows.length > 0);
			const before = part.cols.slice(0, k).reverse().find((c) => c.rows.length > 0);
			const mid = (l.right + r.left) / 2;
			if (after !== undefined) return columnDropOf({ beside: after.rows[0].id, side: 'left' }, mid, part.top, part.bottom);
			if (before !== undefined) return columnDropOf({ beside: before.rows[0].id, side: 'right' }, mid, part.top, part.bottom);
		}
		if (x > right - 12) return columnDropOf({ beside: lastFilled.rows[0].id, side: 'right' }, right + 2, part.top, part.bottom);
		return undefined;
	}
	return undefined;
}

/** Where a drag at (`x`, `y`), begun at `x0`, drops among `parts` (the rendered parts but the dragged rows): a new
 * column where `columnAt` finds one, else between the rows the lane gives (`dropTarget`). A set carried whole that
 * holds two or more columns of one row (`whole`) lands at full width only: never beside a block, never in a column. */
export function dropOn(
	parts: readonly PartBox<DropRow>[],
	box: { top: number; left: number; width: number },
	x: number,
	y: number,
	x0: number,
	depth: number,
	opts: SideOptions & { whole: boolean }
): Drop {
	if (opts.whole) return dropTarget(fullLane(parts), box, x, y, x0, depth);
	return columnAt(parts, x, y, x0, opts) ?? dropTarget(laneOf(parts, x, y), box, x, y, x0, depth);
}

/** Where a drag at (`x`, `y`), started at `x0`, drops among `rows` (the rendered rows but the dragged ones, top to
 * bottom, as `laneOf` or `fullLane` gives them): `place`, where it lands; the row below the gap (`before`, `null`:
 * none), the row above it (`after`), the depth, and the drop line. offidia's `blockDropAt` (drag-blocks.js:155-176)
 * without databases and containers. `depth` is how many levels the dragged rows reach below the first one: the
 * deepest depth offered is the one at which the deepest of them still fits `MAX_INDENT`, even where that takes the
 * row under the gap in as a child, so no level is lost. A whole row of columns read as one (`last`) is landed before
 * at full width, and after at depth 0, never in its last column.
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
): Drop<LinePlace> {
	const dx = x - x0;
	let g = rows.length;
	let inside = false;
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		const height = row.bottom - row.top;
		const edge = Math.min(8, height / 4);
		// dragged into the row (past 30px right, over its text, inside its band): the gap goes after it
		if (
			row.last === undefined &&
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
	let place: LinePlace;
	let lineBox: { left: number; width: number } = box;
	if (!border) {
		hi = above === undefined || above.last !== undefined ? 0 : ia + 1;
		lo = below === undefined ? 0 : Math.max(0, Math.min(below.indent, hi));
		if (below === undefined) place = {};
		else place = below.last === undefined ? { before: below.id } : { before: below.id, col: null };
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
