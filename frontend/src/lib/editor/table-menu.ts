// offidia's table menus (`openTblMenu`, `tblOptionItems`, block-table.js:37-66) over `TableEdit`: every row one
// `structural` step anchored at the caret the menu opened with, the caret placed after it as D-031 says — an insert
// in the new row's (column's) cell, a move with the moved row (column), every other row back where it stood.

import {
	ArrowDown,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	Copy,
	Eraser,
	MoveDown,
	MoveLeft,
	MoveRight,
	MoveUp,
	PanelLeft,
	PanelTop,
	Palette,
	Trash2
} from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { colorEntries } from './color';
import type { PageModel } from './model/page';
import type { TableView } from './model/schema';
import type { TableEdit } from './model/table';
import type { PageUndo, Restore } from './model/undo';
import type { EditorNav } from './nav';
import { cellKey } from './table-cell';
import type { CellHost } from './table-cell';

/** What a table menu acts on: the table's cells, and the caret its steps restore — `cellCaret(host.id)` read when
 * the menu opened (null when the caret was not in this table). */
export interface TableMenuCtx {
	host: CellHost;
	before: Restore;
}

/** The live grid of the table the menu acts on, or undefined when it is no table now. */
function gridOf(host: CellHost): TableView | undefined {
	return host.model.block(host.id)?.table;
}

/** One undo step over the table, anchored at the caret the menu opened with. */
function step(ctx: TableMenuCtx, change: (table: TableEdit) => void): void {
	const { model, undo, id } = ctx.host;
	undo.structural(ctx.before, () => {
		model.editTable(id, change);
	});
}

/** The caret at the end of cell (`row`, `col`); nothing when that cell is not drawn. */
function focusEnd(host: CellHost, row: string, col: string): void {
	host.nav.focus(cellKey(host.id, row, col), 'end');
}

/** The row menu's rows for row `i` of `grid`, without its section. */
function rowRows(ctx: TableMenuCtx, grid: TableView, i: number, col: string): MenuItemData[] {
	const { host } = ctx;
	const row = grid.rows[i].id;
	const prev = grid.rows[i - 1]?.id;
	const next = grid.rows[i + 1]?.id;
	const insert = (at: { before: string } | { after: string }): void => {
		let added = '';
		step(ctx, (t) => {
			added = t.addRow(at);
		});
		if (added !== '') focusEnd(host, added, col);
	};
	const back = (change: (t: TableEdit) => void): void => {
		step(ctx, change);
		backTo(host.nav, host.model, ctx.before);
	};
	const items: MenuItemData[] = [
		{ label: m.table_insert_above(), icon: ArrowUp, action: () => insert({ before: row }) },
		{ label: m.table_insert_below(), icon: ArrowDown, action: () => insert({ after: row }) },
		{ label: m.table_duplicate_row(), icon: Copy, action: () => back((t) => void t.duplicateRow(row)) }
	];
	if (prev !== undefined) {
		items.push({
			label: m.table_move_up(),
			icon: MoveUp,
			action: () => {
				step(ctx, (t) => void t.moveRow(row, { before: prev }));
				focusEnd(host, row, col);
			}
		});
	}
	if (next !== undefined) {
		items.push({
			label: m.table_move_down(),
			icon: MoveDown,
			action: () => {
				step(ctx, (t) => void t.moveRow(row, { after: next }));
				focusEnd(host, row, col);
			}
		});
	}
	items.push(
		{
			label: m.table_row_color(),
			icon: Palette,
			hint: m.table_color_hint(),
			submenu: colorEntries((color) => {
				const cols = gridOf(host)?.cols ?? [];
				back((t) => {
					t.setRowColor(row, color === '' ? null : color);
					for (const x of cols) t.setCellColor(row, x.id, null);
				});
			})
		},
		{
			label: m.table_clear(),
			icon: Eraser,
			action: () => {
				const cols = gridOf(host)?.cols ?? [];
				back((t) => t.clearCells(cols.map((x) => [row, x.id] as const)));
			}
		}
	);
	if (grid.rows.length > 1) {
		items.push({ label: m.table_delete_row(), icon: Trash2, danger: true, action: () => back((t) => void t.removeRow(row)) });
	}
	return items;
}

/** The column menu's rows for column `x` of `grid`, without its section. */
function colRows(ctx: TableMenuCtx, grid: TableView, x: number, row: string): MenuItemData[] {
	const { host } = ctx;
	const col = grid.cols[x].id;
	const prev = grid.cols[x - 1]?.id;
	const next = grid.cols[x + 1]?.id;
	const insert = (at: { before: string } | { after: string }): void => {
		let added = '';
		step(ctx, (t) => {
			added = t.addCol(at);
		});
		if (added !== '') focusEnd(host, row, added);
	};
	const back = (change: (t: TableEdit) => void): void => {
		step(ctx, change);
		backTo(host.nav, host.model, ctx.before);
	};
	const items: MenuItemData[] = [
		{ label: m.table_insert_left(), icon: ArrowLeft, action: () => insert({ before: col }) },
		{ label: m.table_insert_right(), icon: ArrowRight, action: () => insert({ after: col }) },
		{ label: m.table_duplicate_col(), icon: Copy, action: () => back((t) => void t.duplicateCol(col)) }
	];
	if (prev !== undefined) {
		items.push({
			label: m.table_move_left(),
			icon: MoveLeft,
			action: () => {
				step(ctx, (t) => void t.moveCol(col, { before: prev }));
				focusEnd(host, row, col);
			}
		});
	}
	if (next !== undefined) {
		items.push({
			label: m.table_move_right(),
			icon: MoveRight,
			action: () => {
				step(ctx, (t) => void t.moveCol(col, { after: next }));
				focusEnd(host, row, col);
			}
		});
	}
	items.push(
		{
			label: m.table_col_color(),
			icon: Palette,
			hint: m.table_color_hint(),
			submenu: colorEntries((color) => {
				const rows = gridOf(host)?.rows ?? [];
				back((t) => {
					t.setColColor(col, color === '' ? null : color);
					for (const y of rows) t.setCellColor(y.id, col, null);
				});
			})
		},
		{
			label: m.table_clear(),
			icon: Eraser,
			action: () => {
				const rows = gridOf(host)?.rows ?? [];
				back((t) => t.clearCells(rows.map((y) => [y.id, col] as const)));
			}
		}
	);
	if (grid.cols.length > 1) {
		items.push({ label: m.table_delete_col(), icon: Trash2, danger: true, action: () => back((t) => void t.removeCol(col)) });
	}
	return items;
}

/** The menu a row handle opens: section `m.table_row_n({ n })`, then Insert above, Insert below, Duplicate row,
 * Move up (not on the first row), Move down (not on the last), Row colour (submenu `colorEntries`), Clear contents,
 * Delete row (danger; not on the only row), then `optionEntries`. `col`: the column the caret lands in after an
 * insert or a move. Empty when `row` is not a live row. */
export function rowMenu(ctx: TableMenuCtx, row: string, col: string): MenuEntry[] {
	const grid = gridOf(ctx.host);
	const i = grid === undefined ? -1 : grid.rows.findIndex((r) => r.id === row);
	if (grid === undefined || i < 0) return [];
	return [
		{ section: m.table_row_n({ n: i + 1 }) },
		...rowRows(ctx, grid, i, col),
		...optionEntries(ctx.host, ctx.host.id, ctx.before)
	];
}

/** The menu a column handle opens: section `m.table_col_n({ n })`, Insert left, Insert right, Duplicate column,
 * Move left, Move right, Column colour, Clear contents, Delete column, then `optionEntries`; `row`: the row the
 * caret lands in. Empty when `col` is not a live column. */
export function colMenu(ctx: TableMenuCtx, row: string, col: string): MenuEntry[] {
	const grid = gridOf(ctx.host);
	const x = grid === undefined ? -1 : grid.cols.findIndex((c) => c.id === col);
	if (grid === undefined || x < 0) return [];
	return [
		{ section: m.table_col_n({ n: x + 1 }) },
		...colRows(ctx, grid, x, row),
		...optionEntries(ctx.host, ctx.host.id, ctx.before)
	];
}

/** A cell's right-click menu: section `m.table_cell()` with Cell colour (submenu, `paintCells` over this cell),
 * section *Row n* with the row menu's rows, section *Column n* with the column menu's, then `optionEntries`. Empty
 * when the cell's row or column is not live. */
export function cellMenu(ctx: TableMenuCtx, row: string, col: string): MenuEntry[] {
	const grid = gridOf(ctx.host);
	const i = grid === undefined ? -1 : grid.rows.findIndex((r) => r.id === row);
	const x = grid === undefined ? -1 : grid.cols.findIndex((c) => c.id === col);
	if (grid === undefined || i < 0 || x < 0) return [];
	return [
		{ section: m.table_cell() },
		{
			label: m.table_cell_color(),
			icon: Palette,
			hint: m.table_color_hint(),
			submenu: colorEntries((color) => paintCells(ctx, [[row, col]], color))
		},
		{ section: m.table_row_n({ n: i + 1 }) },
		...rowRows(ctx, grid, i, col),
		{ section: m.table_col_n({ n: x + 1 }) },
		...colRows(ctx, grid, x, row),
		...optionEntries(ctx.host, ctx.host.id, ctx.before)
	];
}

/** Section `m.table_options()`, then Header row and Header column, each `checked` when on, each one step
 * `setHeader` flipping its flag, then the caret back (`backTo`). For the block menu too. Empty when `id` is no
 * table. */
export function optionEntries(
	ctx: { model: PageModel; undo: PageUndo; nav: EditorNav },
	id: string,
	before: Restore
): MenuEntry[] {
	const grid = ctx.model.block(id)?.table;
	if (grid === undefined) return [];
	const flip = (flags: { hrow?: boolean; hcol?: boolean }): void => {
		ctx.undo.structural(before, () => {
			ctx.model.editTable(id, (t) => t.setHeader(flags));
		});
		backTo(ctx.nav, ctx.model, before);
	};
	const hrow = grid.hrow === true;
	const hcol = grid.hcol === true;
	return [
		{ section: m.table_options() },
		{
			label: m.table_header_row(),
			icon: PanelTop,
			hint: m.table_header_row_hint(),
			checked: hrow,
			action: () => flip({ hrow: !hrow })
		},
		{
			label: m.table_header_col(),
			icon: PanelLeft,
			hint: m.table_header_col_hint(),
			checked: hcol,
			action: () => flip({ hcol: !hcol })
		}
	];
}

/** One step setting each named cell's own colour (`''` clears it), then the caret back. */
export function paintCells(ctx: TableMenuCtx, cells: ReadonlyArray<readonly [row: string, col: string]>, color: string): void {
	step(ctx, (t) => {
		for (const [row, col] of cells) t.setCellColor(row, col, color === '' ? null : color);
	});
	backTo(ctx.host.nav, ctx.host.model, ctx.before);
}

/** The caret back where `before` held it — `nav.focus(cellKey(...), offset)` when `before` is a caret with `cell`
 * whose cell still stands (`model.cell` defined) — else nothing. */
export function backTo(nav: EditorNav, model: PageModel, before: Restore): void {
	if (before === null || !('caret' in before)) return;
	const { id, offset, cell } = before.caret;
	if (cell === undefined) return;
	const [row, col] = cell;
	if (model.cell(id, row, col) === undefined) return;
	nav.focus(cellKey(id, row, col), offset);
}
