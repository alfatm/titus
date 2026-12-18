// The geometry of the gutter's row search (offidia's `rowAt`, ui-gutter.js:18-28): the rows are found by a
// bounded binary search over their boxes, with 2px of slack above and below. Columns are not in yet.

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