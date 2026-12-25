// The geometry of the gutter's row search and of the block drag's drop (offidia's `rowAt`, ui-gutter.js:18-28,
// and `blockDropAt`, drag-blocks.js:141-171): the rows are found by a bounded binary search over their boxes,
// with 2px of slack above and below. Columns, databases and containers are not in yet.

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

/** A rendered row as the drop reads it, in viewport pixels. */
export interface DropRow {
	id: string;
	top: number;
	bottom: number;
	left: number;
	right: number;
	indent: number;
}

/** Where a drag at (`x`, `y`), started at `x0`, drops among `rows` (the rendered rows but the dragged ones, top to
 * bottom): the row it goes before (`null`: the page's end), the row above it, the depth, and the drop line.
 * offidia's `blockDropAt` (drag-blocks.js:155-176) without columns, databases and containers. `depth` is how many
 * levels the dragged rows reach below the first one: the deepest depth offered is the one at which the deepest of
 * them still fits `MAX_INDENT`, even where that takes the row under the gap in as a child, so no level is lost. */
export function dropTarget(
	rows: readonly DropRow[],
	box: { top: number; left: number; width: number },
	x: number,
	y: number,
	x0: number,
	depth = 0
): {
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
	const hi = above === undefined ? 0 : ia + 1;
	const lo = below === undefined ? 0 : Math.max(0, Math.min(below.indent, hi));
	const step = dx > 60 ? 1 + Math.floor((dx - 60) / 40) : dx < -30 ? -(1 + Math.floor((-dx - 30) / 30)) : 0;
	const indent = Math.max(0, Math.min(MAX_INDENT - depth, Math.max(lo, Math.min(hi, ia + (inside ? 1 : step)))));
	const line = {
		top: below === undefined ? (above === undefined ? box.top : above.bottom + 1) : below.top - 3,
		left: box.left + indent * 26,
		width: Math.max(40, box.width - indent * 26)
	};
	return { before: below === undefined ? null : below.id, after: above === undefined ? null : above.id, indent, inside, line };
}