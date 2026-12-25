// offidia's range clipboard (block-table-sel.js:186-270): what a range copies — one table of its box as Titus's own
// JSON, that table as HTML, its rows as tab-separated text —, how a clipboard reads as a grid of cells, and how a
// grid is written into a table: from one cell, the table grown at its end to fit, as one step. A grid's write is one
// edit, so it is bound by D-022's 1 MiB: measured as one table before the step and refused whole past it.

import { BLOCKS_MIME, readBlocks } from './block-clipboard';
import { texSpanHtml } from './math-chip';
import { filterMarks } from './model/comment-marks';
import type { MarkFilter } from './model/comment-marks';
import { escHtml, tableHtml } from './model/html';
import { htmlToText } from './model/sanitize';
import { TABLE_MAX_COLS, TABLE_MAX_ROWS, TEXT_TYPES } from './model/schema';
import type { BlockType, TableData, TableView } from './model/schema';
import { tableData } from './model/table';
import type { Restore } from './model/undo';
import { PASTE_MAX_BYTES, pasteTooLarge } from './paste-blocks';
import { readPaste } from './paste-html';
import { setRange } from './table-range.svelte';
import type { CellId, RangeBox, RangeHost } from './table-range.svelte';

/** A grid of cells' inline HTML, rows of cells; rows may be short. */
export type Grid = readonly (readonly string[])[];

/** The part of `view` that `box` covers as a grid of its own (offidia's `tselBlock`): the box's columns (width,
 * colour) and rows (colour, the cells of those columns with their own colours); `hrow` only when `box.r0 === 0`,
 * `hcol` only when `box.c0 === 0`. */
export function rangeView(view: TableView, box: RangeBox): TableView {
	const part: TableView = {
		cols: view.cols.slice(box.c0, box.c1 + 1),
		rows: view.rows.slice(box.r0, box.r1 + 1).map((row) => ({ ...row, cells: row.cells.slice(box.c0, box.c1 + 1) }))
	};
	if (view.hrow === true && box.r0 === 0) part.hrow = true;
	if (view.hcol === true && box.c0 === 0) part.hcol = true;
	return part;
}

/** Write the range to `dt`: `BLOCKS_MIME` as `{ titus: 1, blocks: [{ type: 'table', indent: 0, html: '', table:
 * tableData(rangeView(view, box)) }] }`, `text/html` `tableHtml(rangeView(view, box))`, `text/plain` the rows joined
 * by `\n`, each row's cells by `\t`, each cell `htmlToText(html)` with every run of tabs and line breaks one space. */
export function writeRange(dt: DataTransfer, view: TableView, box: RangeBox): void {
	const part = rangeView(view, box);
	dt.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks: [{ type: 'table', indent: 0, html: '', table: tableData(part) }] }));
	dt.setData('text/html', tableHtml(part));
	const text = part.rows
		.map((row) => row.cells.map((cell) => htmlToText(cell.html).replace(/[\t\r\n]+/g, ' ')).join('\t'))
		.join('\n');
	dt.setData('text/plain', text);
}

/** A pasted block as `clipGrid` reads it: own `BlockData` or a foreign `NewBlock`. */
interface ClipBlock {
	type: BlockType;
	html?: string;
	text?: string;
	table?: TableData;
}

/** A block's one cell: its `html`; a code block's text escaped; an equation block's TeX an equation inside the cell
 * (D-040). */
function blockCell(b: ClipBlock): string {
	if (b.type === 'code') return escHtml(b.text ?? htmlToText(b.html ?? ''));
	if (b.type === 'equation') {
		const tex = (b.text ?? htmlToText(b.html ?? '')).trim();
		return tex === '' ? '' : texSpanHtml(tex);
	}
	return b.html ?? '';
}

/** Whether `b` is a text block holding no text. */
function emptyText(b: ClipBlock): boolean {
	return TEXT_TYPES.has(b.type) && htmlToText(b.html ?? '').trim() === '';
}

/** The grid `dt` holds (offidia's `tblClipGrid`), or null:
 * - own blocks (`readBlocks`), else foreign HTML read into blocks (`readPaste`'s `blocks`): exactly one table, alone
 *   or with only empty text blocks around it → its cells' HTML, row by row; else with `loose` one row of one cell per
 *   block (its `html`; a code block's text through `escHtml`); without `loose` → null;
 * - else the plain text: `\r\n?` → `\n`, trailing line breaks dropped; '' → null; without `loose` and without a tab
 *   → null; split by `\n` into rows and by `\t` into cells, each through `escHtml`.
 * Without `loose`, a clipboard carrying `text/html` that read as no blocks (a code editor's) is null too, as
 * offidia's: formatted text holding tabs stays text in one cell. Both block readers get `keep`: without it, no
 * comment mark of the clipboard stays (D-035). */
export function clipGrid(dt: DataTransfer, loose: boolean, keep?: MarkFilter): Grid | null {
	const own = readBlocks(dt, keep);
	const read = own === null ? readPaste(dt, keep) : null;
	const blocks: readonly ClipBlock[] | null = own ?? (read !== null && 'blocks' in read ? read.blocks : null);
	if (blocks !== null && blocks.length > 0) {
		const tables = blocks.filter((b) => b.type === 'table');
		const table = tables.length === 1 ? tables[0].table : undefined;
		if (table !== undefined && blocks.every((b) => b.type === 'table' || emptyText(b))) {
			return table.rows.map((row) => row.cells.map((cell) => cell.html));
		}
		return loose ? blocks.map((b) => [blockCell(b)]) : null;
	}
	if (!loose && dt.getData('text/html') !== '') return null;
	const text = dt.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
	if (text === '') return null;
	if (!loose && !text.includes('\t')) return null;
	return text.split('\n').map((line) => line.split('\t').map(escHtml));
}

/** Write `grid` into table `host.id` (offidia's `tblPutGrid`), one step anchored at `before`:
 * - `fill` given and `grid` 1 × 1: its value into every cell of `fill`, without its comment marks when `fill` is more
 *   than one cell: a thread stands in one place (D-035);
 * - else from the cell at `at` (row, column indexes in the live grid): `nr = min(grid rows, TABLE_MAX_ROWS - at.row)`
 *   rows and `nc = min(longest grid row, TABLE_MAX_COLS - at.col)` columns; the rows, then the columns missing for
 *   that are added at the table's end (`addRow({})`, `addCol({})`, in that order, so every new cell exists); each
 *   grid value written to its cell; a value a short grid row lacks leaves its cell as it is.
 * Before the step: refused (false, nothing changes) when the box written, as one table holding those values, would
 * be one edit past the bound (`pasteTooLarge`); and every target cell among the rows and columns live now is made
 * (`model.makeCell`), outside the step. The writes are one `editTable` with `setCells`. After it, with `sink`, the
 * range stands over the cells written (`setRange`). An empty grid, or nr < 1 or nc < 1: false, nothing. */
export function putGrid(
	host: RangeHost,
	sink: HTMLElement | null,
	at: readonly [row: number, col: number],
	grid: Grid,
	fill: RangeBox | null,
	before: Restore
): boolean {
	const { model, undo, id } = host;
	const view = model.block(id)?.table;
	if (view === undefined || grid.length === 0) return false;
	const one = fill !== null && grid.length === 1 && grid[0].length === 1;
	let box: RangeBox;
	if (fill !== null && one) {
		box = fill;
	} else {
		const nr = Math.min(grid.length, TABLE_MAX_ROWS - at[0]);
		const nc = Math.min(grid.reduce((n, row) => Math.max(n, row.length), 0), TABLE_MAX_COLS - at[1]);
		if (nr < 1 || nc < 1) return false;
		box = { r0: at[0], c0: at[1], r1: at[0] + nr - 1, c1: at[1] + nc - 1 };
	}
	// one value over many cells loses its comment marks, whoever asked to keep them: a thread stands in one place
	const many = one && (box.r1 > box.r0 || box.c1 > box.c0);
	const filled = !one ? '' : many ? filterMarks(grid[0][0]) : grid[0][0];
	/** The value for cell (`r`, `c`) of the live grid, or undefined where the grid has none. */
	const value = (r: number, c: number): string | undefined => (one ? filled : grid[r - box.r0]?.[c - box.c0]);

	// a fill repeats one value over every cell of the box: refused on its byte count before a document of its
	// copies is built (Ctrl+A on a full table and a large value would build gigabytes)
	if (one) {
		const cells = (box.r1 - box.r0 + 1) * (box.c1 - box.c0 + 1);
		const bytes = new TextEncoder().encode(filled).length * cells;
		if (bytes > PASTE_MAX_BYTES) return false;
	}
	// D-022: the box written, measured as one table of its values
	const data: TableData = { cols: [], rows: [] };
	for (let c = box.c0; c <= box.c1; c++) data.cols.push({});
	for (let r = box.r0; r <= box.r1; r++) {
		const cells: Array<{ html: string }> = [];
		for (let c = box.c0; c <= box.c1; c++) cells.push({ html: value(r, c) ?? '' });
		data.rows.push({ cells });
	}
	const tooLarge = pasteTooLarge([{ type: 'table', indent: 0, table: data }]);
	if (tooLarge) return false;

	// a crossing cell is made before the step, under its own origin: an undo of the paste must not take it away
	for (let r = box.r0; r <= Math.min(box.r1, view.rows.length - 1); r++) {
		for (let c = box.c0; c <= Math.min(box.c1, view.cols.length - 1); c++) {
			if (value(r, c) !== undefined) model.makeCell(id, view.rows[r].id, view.cols[c].id);
		}
	}

	const rows = view.rows.map((row) => row.id);
	const cols = view.cols.map((col) => col.id);
	undo.structural(before, () => {
		model.editTable(id, (t) => {
			while (rows.length <= box.r1) {
				const row = t.addRow({});
				if (row === '') break;
				rows.push(row);
			}
			while (cols.length <= box.c1) {
				const col = t.addCol({});
				if (col === '') break;
				cols.push(col);
			}
			const cells: Array<readonly [string, string, string]> = [];
			for (let r = box.r0; r <= box.r1 && r < rows.length; r++) {
				for (let c = box.c0; c <= box.c1 && c < cols.length; c++) {
					const v = value(r, c);
					if (v !== undefined) cells.push([rows[r], cols[c], v]);
				}
			}
			t.setCells(cells);
		});
	});
	if (sink !== null) {
		const r1 = Math.min(box.r1, rows.length - 1);
		const c1 = Math.min(box.c1, cols.length - 1);
		const anchor: CellId = [rows[box.r0], cols[box.c0]];
		const focus: CellId = [rows[r1], cols[c1]];
		setRange(host, sink, anchor, focus);
	}
	return true;
}
