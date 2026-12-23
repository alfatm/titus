// The caret kept through a change to its table (D-031): a change from elsewhere that re-creates or moves the cell
// holding the caret (a header toggle turns its `td` into a `th`, a row move, an undo) drops the focus with the old
// element; the table's observer holds the caret before the view re-renders and puts it back after — in the same
// cell at the same offset, or, when that cell is gone, in the neighbour now standing at its row and column index.

import { caretOffset } from './caret';
import type { PageModel } from './model/page';
import type { EditorNav } from './nav';
import { cellKey } from './table-cell';

/** Where the caret stood in a table cell when a change arrived: the cell's ids, its row and column index as drawn,
 * and the caret's offset. */
export interface HeldCaret {
	row: string;
	col: string;
	r: number;
	c: number;
	offset: number;
}

/** The caret in a cell of table `id` as the DOM still draws it (called from the table's model observer, before the
 * view re-renders): the focused element must be a cell editable whose `data-table` is `id`; `r` / `c` are its
 * `<tr>`'s and its cell's index among the table body's rows and the row's cells. Null otherwise. */
export function holdCaret(id: string): HeldCaret | null {
	const el = document.activeElement;
	if (!(el instanceof HTMLElement) || el.dataset.table !== id) return null;
	const { row, col } = el.dataset;
	const td = el.closest('th,td');
	const tr = td?.parentElement;
	const body = tr?.parentElement;
	if (row === undefined || col === undefined || td == null || tr == null || body == null) return null;
	return {
		row,
		col,
		r: Array.prototype.indexOf.call(body.children, tr),
		c: Array.prototype.indexOf.call(tr.children, td),
		offset: caretOffset(el)
	};
}

/** After the view caught up (`await tick()`): when the focus fell out of the page (`document.activeElement` is
 * null or `document.body`), put it back — in the same cell at `held.offset` when that cell still stands, else in
 * the cell of the live grid at row `min(held.r, rows - 1)` and column `min(held.c, cols - 1)`, at its end. Nothing
 * when the focus went anywhere else, or the grid is empty. */
export function restoreCaret(nav: EditorNav, model: PageModel, id: string, held: HeldCaret): void {
	const active = document.activeElement;
	if (active !== null && active !== document.body) return;
	if (model.cell(id, held.row, held.col) !== undefined) {
		nav.focus(cellKey(id, held.row, held.col), held.offset);
		return;
	}
	const grid = model.block(id)?.table;
	if (grid === undefined || grid.rows.length === 0 || grid.cols.length === 0) return;
	const row = grid.rows[Math.min(held.r, grid.rows.length - 1)];
	const col = grid.cols[Math.min(held.c, grid.cols.length - 1)];
	nav.focus(cellKey(id, row.id, col.id), 'end');
}
