// The stored shape of a table block, the contract its readers and writers share:
//
// | Where        | Key                      | Holds                                                                  |
// |--------------|--------------------------|------------------------------------------------------------------------|
// | block map    | `type`                   | `'table'`                                                              |
// |              | `hrow`, `hcol`           | `true`, or absent                                                      |
// |              | `cols`                   | `Y.Map<Y.Map>`: column id → column map; created with the block, never later |
// |              | `rows`                   | `Y.Map<Y.Map>`: row id → row map; created with the block, never later  |
// |              | `html`                   | the hidden `Y.Text` every block carries (D-011), empty                 |
// | column map   | `pos`                    | its order key; ascending `(pos, id)` over the live columns             |
// |              | `width`                  | a number, px; read clamped to 60..1200; absent: automatic              |
// |              | `color`                  | a colour name (`validColor`)                                           |
// |              | `deleted`                | `true` while deleted; never removed from `cols`; cleared only by the history's preview, on its own copy |
// | row map      | `pos`, `color`, `deleted`| as a column's                                                          |
// |              | `cells`                  | `Y.Map<Y.Text>`: column id → the cell's inline HTML; created with the row |
// |              | `colors`                 | `Y.Map<string>`: column id → the cell's own colour; created with the row |
//
// Ids of rows and columns are 10 base62 characters, unique within their table only. A row is born with a cell for
// every column entry, deleted ones included, and a column with a cell in every row entry, deleted ones included, so
// an undo of a deletion finds its cells; the one cell neither creator saw (a row and a column added at once) is
// missing until someone types in it and reads as `''`. A table whose block lacks `cols` or `rows` (only a peer's
// broken data) reads as an empty grid, and every change of it does nothing.

import { generateNKeysBetween } from 'fractional-indexing';
import * as Y from 'yjs';

import { filterMarks } from './comment-marks';
import { byPos, drawKeys, rekeyed } from './order';
import type { Keyed } from './order';
import { sanitizeInline } from './sanitize';
import { applyStringDiff } from './text-diff';
import { TABLE_MAX_COLS, TABLE_MAX_ROWS, TABLE_MAX_WIDTH, TABLE_MIN_WIDTH, validColor } from './schema';
import type { TableData, TableView } from './schema';

type EntryMap = Y.Map<Y.Map<unknown>>;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Where to place a row or column, or at the end with neither. */
export interface Place {
	before?: string;
	after?: string;
}

/** A fresh 10-character base62 id from the CSPRNG. */
export function freshTableId(): string {
	const bytes = new Uint8Array(10);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => BASE62.charAt(b % BASE62.length)).join('');
}

/** Whether a grid fits the row and column limits without truncation. */
export function tableFits(data: TableData): boolean {
	return data.cols.length <= TABLE_MAX_COLS && data.rows.length <= TABLE_MAX_ROWS &&
		data.rows.every((row) => row.cells.length <= data.cols.length);
}

function maps(block: Y.Map<unknown>): { cols: EntryMap; rows: EntryMap } | undefined {
	const cols = block.get('cols');
	const rows = block.get('rows');
	return cols instanceof Y.Map && rows instanceof Y.Map ? { cols, rows } : undefined;
}

function ordered(map: EntryMap): Keyed[] {
	const out: Keyed[] = [];
	map.forEach((m, id) => {
		if (!(m instanceof Y.Map) || m.get('deleted') === true) return;
		const pos = m.get('pos');
		out.push({ id, pos: typeof pos === 'string' ? pos : '' });
	});
	return out.sort(byPos);
}

function widthOf(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value)
		? Math.max(TABLE_MIN_WIDTH, Math.min(TABLE_MAX_WIDTH, value))
		: undefined;
}

function colorInto(target: Y.Map<unknown>, key: string, value: unknown): void {
	const color = validColor(value);
	if (color === undefined) target.delete(key);
	else target.set(key, color);
}

function uniqueId(cols: EntryMap, rows: EntryMap): string {
	let id = freshTableId();
	while (cols.has(id) || rows.has(id)) id = freshTableId();
	return id;
}

/** Read the live grid, clamping widths and validating colours; missing maps read as an empty grid. */
export function readTable(block: Y.Map<unknown>): TableView {
	const grid: TableView = { cols: [], rows: [] };
	if (block.get('hrow') === true) grid.hrow = true;
	if (block.get('hcol') === true) grid.hcol = true;
	const pair = maps(block);
	if (pair === undefined) return grid;
	grid.cols = ordered(pair.cols).map(({ id }) => {
		const m = pair.cols.get(id)!;
		const col: TableView['cols'][number] = { id };
		const width = widthOf(m.get('width'));
		const color = validColor(m.get('color'));
		if (width !== undefined) col.width = width;
		if (color !== undefined) col.color = color;
		return col;
	});
	grid.rows = ordered(pair.rows).map(({ id }) => {
		const m = pair.rows.get(id)!;
		const cells = m.get('cells');
		const colors = m.get('colors');
		const row: TableView['rows'][number] = {
			id,
			cells: grid.cols.map((col) => {
				const text = cells instanceof Y.Map ? cells.get(col.id) : undefined;
				const color = validColor(colors instanceof Y.Map ? colors.get(col.id) : undefined);
				const cell: TableView['rows'][number]['cells'][number] = {
					col: col.id, html: text instanceof Y.Text ? text.toString() : ''
				};
				if (color !== undefined) cell.color = color;
				return cell;
			})
		};
		const color = validColor(m.get('color'));
		if (color !== undefined) row.color = color;
		return row;
	});
	return grid;
}

/** The grid a copy carries (D-022): `hrow`/`hcol` only when true, each live column's `width`/`color` when set,
 * each live row's `color` and one cell per live column, `html` as stored (never sanitised here) and its own
 * `color` when set. */
export function tableData(view: TableView): TableData {
	const data: TableData = { cols: [], rows: [] };
	if (view.hrow) data.hrow = true;
	if (view.hcol) data.hcol = true;
	data.cols = view.cols.map((col) => {
		const copy: TableData['cols'][number] = {};
		if (col.width !== undefined) copy.width = col.width;
		if (col.color !== undefined) copy.color = col.color;
		return copy;
	});
	data.rows = view.rows.map((row) => {
		const copy: TableData['rows'][number] = { cells: row.cells.map((cell) => {
			const next: { html: string; color?: string } = { html: cell.html };
			if (cell.color !== undefined) next.color = cell.color;
			return next;
		}) };
		if (row.color !== undefined) copy.color = row.color;
		return copy;
	});
	return data;
}

/** A cell's colour, preferring its own, then its row's, then its column's. */
export function cellColor(table: TableView, row: number, col: number): string | undefined {
	return table.rows[row]?.cells[col]?.color ?? table.rows[row]?.color ?? table.cols[col]?.color;
}

/** Write a checked grid into a fresh block, sanitising cell HTML. */
export function writeTable(block: Y.Map<unknown>, data: TableData): void {
	if (data.hrow) block.set('hrow', true);
	if (data.hcol) block.set('hcol', true);
	const cols: EntryMap = new Y.Map();
	const rows: EntryMap = new Y.Map();
	block.set('cols', cols);
	block.set('rows', rows);
	const colKeys = generateNKeysBetween(null, null, data.cols.length);
	const colIds = data.cols.map((col, i) => {
		const id = uniqueId(cols, rows);
		const m = new Y.Map<unknown>();
		cols.set(id, m);
		m.set('pos', colKeys[i]);
		const width = widthOf(col.width);
		if (width !== undefined) m.set('width', Math.round(width));
		colorInto(m, 'color', col.color);
		return id;
	});
	const rowKeys = generateNKeysBetween(null, null, data.rows.length);
	data.rows.forEach((row, i) => {
		const id = uniqueId(cols, rows);
		const m = new Y.Map<unknown>();
		rows.set(id, m);
		m.set('pos', rowKeys[i]);
		colorInto(m, 'color', row.color);
		const cells = new Y.Map<Y.Text>();
		const colors = new Y.Map<string>();
		m.set('cells', cells);
		m.set('colors', colors);
		colIds.forEach((col, j) => {
			const cell = row.cells[j];
			cells.set(col, new Y.Text(sanitizeInline(cell?.html ?? '')));
			const color = validColor(cell?.color);
			if (color !== undefined) colors.set(col, color);
		});
	});
}

/** Copy a table's live entries with their ids and new independent cell texts, without comment marks: a thread
 * stands in one place (D-035). */
export function copyTable(from: Y.Map<unknown>, to: Y.Map<unknown>): void {
	const pair = maps(from);
	const cols: EntryMap = new Y.Map();
	const rows: EntryMap = new Y.Map();
	to.set('cols', cols);
	to.set('rows', rows);
	if (pair === undefined) return;
	const view = readTable(from);
	for (const col of view.cols) {
		const m = new Y.Map<unknown>();
		cols.set(col.id, m);
		m.set('pos', pair.cols.get(col.id)!.get('pos'));
		if (col.width !== undefined) m.set('width', col.width);
		if (col.color !== undefined) m.set('color', col.color);
	}
	for (const row of view.rows) {
		const m = new Y.Map<unknown>();
		rows.set(row.id, m);
		m.set('pos', pair.rows.get(row.id)!.get('pos'));
		if (row.color !== undefined) m.set('color', row.color);
		const cells = new Y.Map<Y.Text>();
		const colors = new Y.Map<string>();
		m.set('cells', cells);
		m.set('colors', colors);
		for (const cell of row.cells) {
			cells.set(cell.col, new Y.Text(filterMarks(cell.html)));
			if (cell.color !== undefined) colors.set(cell.col, cell.color);
		}
	}
}

/** Structural changes of one table, called inside the caller's transaction. */
export class TableEdit {
	constructor(private readonly block: Y.Map<unknown>) {}

	private place(map: EntryMap, at: Place, moving?: string): string | undefined {
		const initial = ordered(map).filter((entry) => entry.id !== moving);
		const anchor = at.before ?? at.after;
		if (anchor !== undefined && !initial.some((entry) => entry.id === anchor)) return undefined;
		const order = rekeyed(initial, (id, pos) => map.get(id)?.set('pos', pos));
		let i = order.length;
		if (at.before !== undefined) i = order.findIndex((entry) => entry.id === at.before);
		else if (at.after !== undefined) i = order.findIndex((entry) => entry.id === at.after) + 1;
		return drawKeys(i > 0 ? order[i - 1].pos : null, i < order.length ? order[i].pos : null, 1)[0];
	}

	/** Add an empty row and return its id, or an empty string if it cannot be placed. */
	addRow(at: Place): string {
		const pair = maps(this.block);
		if (pair === undefined || ordered(pair.rows).length >= TABLE_MAX_ROWS) return '';
		const pos = this.place(pair.rows, at);
		if (pos === undefined) return '';
		const id = uniqueId(pair.cols, pair.rows);
		const row = new Y.Map<unknown>();
		pair.rows.set(id, row);
		row.set('pos', pos);
		const cells = new Y.Map<Y.Text>();
		row.set('cells', cells);
		row.set('colors', new Y.Map<string>());
		pair.cols.forEach((col, colId) => {
			if (col instanceof Y.Map) cells.set(colId, new Y.Text());
		});
		return id;
	}

	/** Add an empty column and return its id, or an empty string if it cannot be placed. */
	addCol(at: Place): string {
		const pair = maps(this.block);
		if (pair === undefined || ordered(pair.cols).length >= TABLE_MAX_COLS) return '';
		const pos = this.place(pair.cols, at);
		if (pos === undefined) return '';
		const id = uniqueId(pair.cols, pair.rows);
		const col = new Y.Map<unknown>();
		pair.cols.set(id, col);
		col.set('pos', pos);
		pair.rows.forEach((row) => {
			if (!(row instanceof Y.Map)) return;
			const cells = row.get('cells');
			if (cells instanceof Y.Map) cells.set(id, new Y.Text());
		});
		return id;
	}

	/** A copy of the row right below it (before the next live row), under a fresh id: a new `Y.Text` per column
	 * entry, deleted ones included, holding the source cell's string (`''` when missing), the row's colour and its
	 * `colors` entries, each only as the reader takes a colour (a peer's shared type there is left out). Its id, or `''`
	 * at `TABLE_MAX_ROWS` live rows. */
	duplicateRow(row: string): string {
		const pair = maps(this.block);
		const source = this.live('rows', row);
		if (pair === undefined || source === undefined) return '';
		const id = this.addRow({ after: row });
		if (id === '') return '';
		const copy = pair.rows.get(id)!;
		colorInto(copy, 'color', source.get('color'));
		const fromCells = source.get('cells'), toCells = copy.get('cells');
		if (fromCells instanceof Y.Map && toCells instanceof Y.Map) {
			pair.cols.forEach((_col, colId) => {
				const from = fromCells.get(colId), to = toCells.get(colId);
				if (from instanceof Y.Text && to instanceof Y.Text) to.insert(0, from.toString());
			});
		}
		const fromColors = source.get('colors'), toColors = copy.get('colors');
		if (fromColors instanceof Y.Map && toColors instanceof Y.Map) {
			fromColors.forEach((color, colId) => {
				colorInto(toColors, colId, color);
			});
		}
		return id;
	}

	/** A copy of the column right after it: its width and colour, and in every row entry, deleted ones included, a
	 * new `Y.Text` holding the source cell's string and the source's `colors` entry; the width and the colours only as
	 * the reader takes them (a peer's shared type there is left out). Its id, or `''` at `TABLE_MAX_COLS` live columns. */
	duplicateCol(col: string): string {
		const pair = maps(this.block);
		const source = this.live('cols', col);
		if (pair === undefined || source === undefined) return '';
		const id = this.addCol({ after: col });
		if (id === '') return '';
		const copy = pair.cols.get(id)!;
		const width = widthOf(source.get('width'));
		if (width !== undefined) copy.set('width', Math.round(width));
		colorInto(copy, 'color', source.get('color'));
		pair.rows.forEach((row) => {
			if (!(row instanceof Y.Map)) return;
			const cells = row.get('cells'), colors = row.get('colors');
			if (cells instanceof Y.Map) {
				const from = cells.get(col), to = cells.get(id);
				if (from instanceof Y.Text && to instanceof Y.Text) to.insert(0, from.toString());
			}
			if (colors instanceof Y.Map && colors.has(col)) colorInto(colors, id, colors.get(col));
		});
		return id;
	}

	/** Empties each named cell that exists by deleting its characters (one delete over its whole length), so text a
	 * peer types at the same moment survives; a missing cell needs nothing. */
	clearCells(cells: ReadonlyArray<readonly [row: string, col: string]>): void {
		const pair = maps(this.block);
		if (pair === undefined) return;
		for (const [row, col] of cells) {
			const entry = pair.rows.get(row);
			const rowCells = entry instanceof Y.Map ? entry.get('cells') : undefined;
			const text = rowCells instanceof Y.Map ? rowCells.get(col) : undefined;
			if (text instanceof Y.Text && text.length > 0) text.delete(0, text.length);
		}
	}

	/** Writes each named cell's text to `sanitizeInline(html)` by a character diff (`applyStringDiff`), so text a peer
	 * types in the same cell survives where the diff leaves it; a cell not made yet, or a row or column not live, is
	 * skipped (the caller makes crossing cells before its step). */
	setCells(cells: ReadonlyArray<readonly [row: string, col: string, html: string]>): void {
		for (const [row, col, html] of cells) {
			const entry = this.live('rows', row);
			if (entry === undefined || this.live('cols', col) === undefined) continue;
			const rowCells = entry.get('cells');
			const text = rowCells instanceof Y.Map ? rowCells.get(col) : undefined;
			if (text instanceof Y.Text) applyStringDiff(text, sanitizeInline(html));
		}
	}

	private remove(which: 'rows' | 'cols', id: string): boolean {
		const pair = maps(this.block);
		if (pair === undefined) return false;
		const order = ordered(pair[which]);
		if (order.length <= 1 || !order.some((entry) => entry.id === id)) return false;
		pair[which].get(id)!.set('deleted', true);
		return true;
	}

	/** Mark a row deleted unless it is the last live row. */
	removeRow(row: string): boolean { return this.remove('rows', row); }
	/** Mark a column deleted unless it is the last live column. */
	removeCol(col: string): boolean { return this.remove('cols', col); }

	/** Clears the `deleted` mark of a row or a column (the history's preview writing back what a version removed, in
	 * its own throwaway model); false when it is absent or live. Never called on a page's model. */
	revive(which: 'rows' | 'cols', id: string): boolean {
		const entry = maps(this.block)?.[which].get(id);
		if (!(entry instanceof Y.Map) || entry.get('deleted') !== true) return false;
		entry.delete('deleted');
		return true;
	}

	private move(which: 'rows' | 'cols', id: string, at: Place): boolean {
		const pair = maps(this.block);
		if (pair === undefined || !ordered(pair[which]).some((entry) => entry.id === id)) return false;
		const pos = this.place(pair[which], at, id);
		if (pos === undefined) return false;
		pair[which].get(id)!.set('pos', pos);
		return true;
	}

	/** Move a live row without touching its cells. */
	moveRow(row: string, at: Place): boolean { return this.move('rows', row, at); }
	/** Move a live column without touching its cells. */
	moveCol(col: string, at: Place): boolean { return this.move('cols', col, at); }

	/** Set or clear the supplied header flags. */
	setHeader(flags: { hrow?: boolean; hcol?: boolean }): void {
		if (maps(this.block) === undefined) return;
		for (const key of ['hrow', 'hcol'] as const) {
			if (flags[key] === true) this.block.set(key, true);
			else if (flags[key] === false) this.block.delete(key);
		}
	}

	private live(which: 'rows' | 'cols', id: string): Y.Map<unknown> | undefined {
		const pair = maps(this.block);
		const entry = pair?.[which].get(id);
		return entry instanceof Y.Map && entry.get('deleted') !== true ? entry : undefined;
	}

	/** Set a column width, clamped and rounded; null clears it. */
	setWidth(col: string, width: number | null): void {
		const entry = this.live('cols', col);
		if (entry === undefined) return;
		const n = widthOf(width);
		if (n === undefined) entry.delete('width');
		else entry.set('width', Math.round(n));
	}

	/** Set or clear a row's colour. */
	setRowColor(row: string, color: string | null): void {
		const entry = this.live('rows', row);
		if (entry !== undefined) colorInto(entry, 'color', color);
	}

	/** Set or clear a column's colour. */
	setColColor(col: string, color: string | null): void {
		const entry = this.live('cols', col);
		if (entry !== undefined) colorInto(entry, 'color', color);
	}

	/** Set or clear a cell's own colour. */
	setCellColor(row: string, col: string, color: string | null): void {
		const entry = this.live('rows', row);
		if (entry === undefined || this.live('cols', col) === undefined) return;
		const colors = entry.get('colors');
		if (colors instanceof Y.Map) colorInto(colors, col, color);
	}
}
