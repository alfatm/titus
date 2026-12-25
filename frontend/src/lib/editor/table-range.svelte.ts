// offidia's cell range (block-table-sel.js:1-150): a box of cells in one table, screen state only, never in the
// document. One range stands on the page at a time, kept as its anchor's and focus's row and column ids, so a peer's
// row or column move keeps it on the same cells, and it goes once an anchor's or focus's row or column stops being
// live. While it stands, the table's own off-screen sink (`TableBlock.svelte`) holds the focus and takes the keys; a
// block selection and a text selection never stand beside it. A clear of the range is one step anchored at a caret
// in the focus cell at 0.

import { Eraser, Palette } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import { isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import { menuKeydown, menuState, openMenu } from '#lib/ui/menu-state.svelte';
import { colorEntries } from './color';
import type { TableView } from './model/schema';
import type { Restore } from './model/undo';
import { cellKey } from './table-cell';
import type { CellHost } from './table-cell';
import type { CellCtx } from './table-keys';
import { cellMenu, optionEntries, paintCells } from './table-menu';

/** A cell by its row's and column's ids. */
export type CellId = readonly [row: string, col: string];

/** What a range acts through: the table's own `CellHost` (`TableBlock`'s `host`), as T6a's menus take it. */
export type RangeHost = CellHost;

/** The page's one cell range (offidia's `TSEL`). */
class TableRange {
	/** The table block's id; `''` while no range stands. */
	id = $state('');
	anchor = $state.raw<CellId | null>(null);
	focus = $state.raw<CellId | null>(null);
}

/** The page's one cell range. */
export const range: TableRange = new TableRange();

/** The range's box over the live grid: row and column indexes, inclusive. */
export interface RangeBox {
	r0: number;
	r1: number;
	c0: number;
	c1: number;
}

/** The box of the range standing on table `id`, over `grid`; null when no range stands there, or the anchor's or
 * the focus's row or column is not in `grid`. */
export function rangeBox(id: string, grid: TableView): RangeBox | null {
	const { anchor, focus } = range;
	if (range.id !== id || anchor === null || focus === null) return null;
	const ar = grid.rows.findIndex((row) => row.id === anchor[0]);
	const ac = grid.cols.findIndex((col) => col.id === anchor[1]);
	const fr = grid.rows.findIndex((row) => row.id === focus[0]);
	const fc = grid.cols.findIndex((col) => col.id === focus[1]);
	if (ar < 0 || ac < 0 || fr < 0 || fc < 0) return null;
	return { r0: Math.min(ar, fr), r1: Math.max(ar, fr), c0: Math.min(ac, fc), c1: Math.max(ac, fc) };
}

/** The ids of `box`'s cells in reading order. */
export function boxCells(grid: TableView, box: RangeBox): CellId[] {
	const cells: CellId[] = [];
	for (let r = box.r0; r <= box.r1; r++) {
		for (let c = box.c0; c <= box.c1; c++) cells.push([grid.rows[r].id, grid.cols[c].id]);
	}
	return cells;
}

/** The sink of table `id`'s editable under the editor root holding `from` (`from.closest('.blk')`'s `.tbl-sink`),
 * or null. */
export function sinkOf(from: HTMLElement): HTMLElement | null {
	return from.closest('.blk')?.querySelector<HTMLElement>('.tbl-sink') ?? null;
}

/** Stand a range on `host.id` from `anchor` to `focus` (offidia's `tselSet`): the block selection cleared
 * (`nav.selection?.clear()`), the document's selection removed, `sink` focused (`preventScroll`). */
export function setRange(host: Pick<RangeHost, 'nav' | 'id'>, sink: HTMLElement, anchor: CellId, focus: CellId): void {
	host.nav.selection?.clear();
	document.getSelection()?.removeAllRanges();
	range.id = host.id;
	range.anchor = anchor;
	range.focus = focus;
	if (document.activeElement !== sink) sink.focus({ preventScroll: true });
}

/** Put the range down; true when one stood. */
export function clearRange(): boolean {
	if (range.id === '') return false;
	range.id = '';
	range.anchor = null;
	range.focus = null;
	return true;
}

/** The caret a step over the range is anchored at: in the focus cell at 0. */
function focusCaret(id: string, focus: CellId): Restore {
	return { caret: { id, offset: 0, cell: [focus[0], focus[1]] } };
}

/** One step emptying `box`'s cells over `grid`, anchored at a caret in the range's focus cell at 0 (offidia's range
 * Delete); the box's top-left cell stands for the focus when no range stands on this table. */
export function clearBox(host: RangeHost, grid: TableView, box: RangeBox): void {
	const { model, undo, id } = host;
	const focus: CellId =
		range.id === id && range.focus !== null ? range.focus : [grid.rows[box.r0].id, grid.cols[box.c0].id];
	const cells = boxCells(grid, box);
	undo.structural(focusCaret(id, focus), () => {
		model.editTable(id, (t) => t.clearCells(cells));
	});
}

/** The cell `dr` rows and `dc` columns from (`r`, `c`), clamped to `grid`. */
function cellNear(grid: TableView, r: number, c: number, dr: number, dc: number): CellId {
	const row = Math.max(0, Math.min(grid.rows.length - 1, r + dr));
	const col = Math.max(0, Math.min(grid.cols.length - 1, c + dc));
	return [grid.rows[row].id, grid.cols[col].id];
}

/** Whether `event` asks for a menu from the keyboard: the ContextMenu key, or Shift+F10. */
export function isMenuKey(event: KeyboardEvent): boolean {
	if (event.ctrlKey || event.metaKey || event.altKey) return false;
	return (event.key === 'ContextMenu' && !event.shiftKey) || (event.key === 'F10' && event.shiftKey);
}

/** A menu key's menu just opened from its prevented keydown: some browsers still send the key's own `contextmenu`
 * after it, which must not open the menu again as a pointer menu at the event's point. That next `contextmenu` is
 * swallowed — unless a pointer press comes first, as a right-click's own press does before its `contextmenu`. */
let menuKeyEcho = false;

function pointerPressed(): void {
	menuKeyEcho = false;
}

/** Note that the menu key opened its menu from its keydown: the `contextmenu` that follows it is its echo. */
export function menuKeyOpened(): void {
	menuKeyEcho = true;
	window.addEventListener('pointerdown', pointerPressed, { capture: true, once: true });
}

/** Whether a `contextmenu` now is the echo of the menu key that just opened its menu; taken: true once. */
export function takeMenuKeyEcho(): boolean {
	const echo = menuKeyEcho;
	menuKeyEcho = false;
	window.removeEventListener('pointerdown', pointerPressed, { capture: true });
	return echo;
}

/** `entries` made fit for a keyboard menu, whose keys run a row's `action` only: a row with a submenu opens it as a
 * keyboard menu of its own at the same place, as the range menu's Cell colour does. */
export function keyboardEntries(entries: MenuEntry[]): MenuEntry[] {
	return entries.map((entry) => {
		if (isSection(entry) || entry.submenu === undefined) return entry;
		const { submenu, ...row } = entry;
		return {
			...row,
			action: () => openMenu(menuState.anchor ?? { x: 0, y: 0 }, keyboardEntries(submenu), { keyboard: true })
		};
	});
}

/** The keys on the table's sink while its range stands (offidia's `tselKeydown`); true when handled (and
 * prevented). An open keyboard menu (`menuKeydown`) takes its keys first. The ContextMenu key and Shift+F10 open, as
 * a keyboard menu under the focus cell, the menu a right-click on the range opens: the range's over two cells or
 * more, the cell's over one; the focus stays on the sink, so Escape gives the range back. */
export function rangeKeydown(host: RangeHost, sink: HTMLElement, event: KeyboardEvent): boolean {
	if (event.isComposing || event.keyCode === 229) return false;
	const menuKey = menuKeydown(event);
	if (menuKey) return true;
	const { model, nav, id } = host;
	const grid = model.block(id)?.table;
	const box = grid === undefined ? null : rangeBox(id, grid);
	const { anchor, focus } = range;
	if (grid === undefined || box === null || anchor === null || focus === null) {
		clearRange();
		return false;
	}
	const mod = event.ctrlKey || event.metaKey;
	const k = event.key.toLowerCase();
	if (mod && !event.altKey && (k === 'c' || k === 'x' || k === 'v')) return false; // the clipboard events
	if (isMenuKey(event)) {
		event.preventDefault();
		const at = nav.el(cellKey(id, focus[0], focus[1]))?.closest<HTMLElement>('th,td') ?? sink;
		const many = (box.r1 - box.r0 + 1) * (box.c1 - box.c0 + 1) >= 2;
		const entries = many
			? rangeMenu(host, grid, box)
			: cellMenu({ host, before: focusCaret(id, focus) }, focus[0], focus[1]);
		openMenu(at, keyboardEntries(entries), { keyboard: true });
		return true;
	}
	if (mod && !event.altKey && k === 'a') {
		event.preventDefault();
		const last = grid.rows.length - 1;
		setRange(host, sink, [grid.rows[0].id, grid.cols[0].id], [grid.rows[last].id, grid.cols[grid.cols.length - 1].id]);
		return true;
	}
	// the undo keys, and every other chord, go on to `PageEditor`'s route
	if (mod || event.altKey) return false;
	switch (event.key) {
		case 'Escape':
			event.preventDefault();
			clearRange();
			nav.selection?.select([id]);
			return true;
		case 'Delete':
		case 'Backspace':
			event.preventDefault();
			clearBox(host, grid, box);
			return true;
		case 'Enter':
			event.preventDefault();
			clearRange();
			nav.focus(cellKey(id, focus[0], focus[1]), 'end');
			return true;
		case 'ArrowUp':
		case 'ArrowDown':
		case 'ArrowLeft':
		case 'ArrowRight':
		case 'Tab': {
			event.preventDefault();
			const r = grid.rows.findIndex((row) => row.id === focus[0]);
			const c = grid.cols.findIndex((col) => col.id === focus[1]);
			let next: CellId;
			if (event.key === 'Tab') {
				const width = grid.cols.length;
				const at = Math.max(0, Math.min(grid.rows.length * width - 1, r * width + c + (event.shiftKey ? -1 : 1)));
				next = [grid.rows[Math.floor(at / width)].id, grid.cols[at % width].id];
			} else {
				const dr = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
				const dc = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
				next = cellNear(grid, r, c, dr, dc);
			}
			const extend = event.shiftKey && event.key !== 'Tab';
			setRange(host, sink, extend ? anchor : next, next);
			nav.el(cellKey(id, next[0], next[1]))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			return true;
		}
		default:
			if (event.key.length !== 1) return false;
			// a printable key types nothing over a range
			event.preventDefault();
			return true;
	}
}

/** Shift+arrow in a cell (offidia's `tselArrowFromCell`): when the selection's focus sits at the cell's text start
 * (↑ ←) or end (↓ →), prevented, and a range from this cell to its neighbour in the arrow's direction (clamped to
 * the table) stands; true. Else false: the browser extends the text selection. */
export function rangeFromCell(ctx: CellCtx, event: KeyboardEvent): boolean {
	const sel = document.getSelection();
	const focusNode = sel?.focusNode ?? null;
	if (sel === null || focusNode === null || sel.rangeCount === 0 || !ctx.el.contains(focusNode)) return false;
	const before = document.createRange();
	before.selectNodeContents(ctx.el);
	before.setEnd(focusNode, sel.focusOffset);
	const back = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
	const edge = back ? 0 : (ctx.el.textContent ?? '').length;
	if (before.toString().length !== edge) return false;
	const grid = ctx.model.block(ctx.id)?.table;
	const sink = sinkOf(ctx.el);
	if (grid === undefined || sink === null) return false;
	const r = grid.rows.findIndex((row) => row.id === ctx.row);
	const c = grid.cols.findIndex((col) => col.id === ctx.col);
	if (r < 0 || c < 0) return false;
	const dr = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
	const dc = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
	event.preventDefault();
	setRange(ctx, sink, [ctx.row, ctx.col], cellNear(grid, r, c, dr, dc));
	return true;
}

/** The cell of `table` that `target` sits in, by its ids, or null. */
function cellIdAt(table: HTMLTableElement, target: EventTarget | null): CellId | null {
	if (!(target instanceof Element)) return null;
	const td = target.closest<HTMLElement>('th,td');
	if (td === null || !table.contains(td)) return null;
	const row = td.parentElement?.dataset.row;
	const col = td.dataset.col;
	return row === undefined || col === undefined ? null : [row, col];
}

/** Whether `cell` lies inside `box` over `grid`. */
function inBox(grid: TableView, box: RangeBox, cell: CellId): boolean {
	const r = grid.rows.findIndex((row) => row.id === cell[0]);
	const c = grid.cols.findIndex((col) => col.id === cell[1]);
	return r >= box.r0 && r <= box.r1 && c >= box.c0 && c <= box.c1;
}

/** Whether two cells are one. */
function same(a: CellId, b: CellId): boolean {
	return a[0] === b[0] && a[1] === b[1];
}

/** The Svelte action on a table's `<table>` while editing: a press (button 0, no modifier) in a cell then a pointer
 * move over another cell of this table stands a range from the first to that one, following the pointer until
 * release, `body.tbl-cell-dragging` worn meanwhile; a Shift+press on a cell stands a range from this table's range
 * anchor, else from the focused cell editable of this table, to it — prevented — unless there is no range and the
 * two are one cell (the browser's text selection). While a range stands on this table, a press anywhere else in
 * the document (capture phase) that is not inside an open menu, nor a Shift+press or a right-click on this
 * table's range cells, puts it down. A press it takes also has its `mousedown` prevented, so the caret and the
 * focus stay put. */
export function rangePointer(node: HTMLTableElement, host: RangeHost): { destroy(): void } {
	/** Whether the press now running is this action's: its `mousedown` is prevented. */
	let claimed = false;
	/** The window listeners of a press being followed, removed on release. */
	let stopFollow: (() => void) | null = null;

	const sink = (): HTMLElement | null => sinkOf(node);
	const grid = (): TableView | undefined => host.model.block(host.id)?.table;

	/** Follow a plain press from cell `start` until release. */
	const follow = (start: CellId): void => {
		let started = false;
		const move = (event: PointerEvent): void => {
			const cell = cellIdAt(node, event.target);
			const to = sink();
			if (cell === null || to === null) return;
			if (!started && same(cell, start)) return;
			if (!started) {
				started = true;
				document.body.classList.add('tbl-cell-dragging');
			}
			const focus = range.focus;
			if (range.id === host.id && focus !== null && same(focus, cell)) return;
			setRange(host, to, start, cell);
		};
		const done = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', done);
			window.removeEventListener('pointercancel', done);
			document.body.classList.remove('tbl-cell-dragging');
			stopFollow = null;
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', done);
		window.addEventListener('pointercancel', done);
		stopFollow = done;
	};

	/** A press on this table's cells: a drag's start, or a Shift+press. */
	const onDown = (event: PointerEvent): void => {
		const cell = cellIdAt(node, event.target);
		if (event.button !== 0 || cell === null) return;
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (!event.shiftKey) {
			stopFollow?.();
			follow(cell);
			return;
		}
		const to = sink();
		const active = document.activeElement;
		const standing = range.id === host.id ? range.anchor : null;
		const caret: CellId | null =
			active instanceof HTMLElement &&
			active.dataset.table === host.id &&
			active.dataset.row !== undefined &&
			active.dataset.col !== undefined
				? [active.dataset.row, active.dataset.col]
				: null;
		const from = standing ?? caret;
		if (to === null || from === null || (standing === null && same(from, cell))) return;
		event.preventDefault();
		claimed = true;
		setRange(host, to, from, cell);
	};

	/** Any press while this table's range stands: put it down unless it is in an open menu, a Shift+press on a cell
	 * of this table, or a right-click on the range's cells (one over two cells or more keeps the focus on the sink,
	 * for the range menu). */
	const onDocDown = (event: PointerEvent): void => {
		claimed = false;
		if (range.id !== host.id) return;
		const target = event.target;
		if (target instanceof Element && target.closest('[data-slot="menu-content"]') !== null) return;
		const cell = cellIdAt(node, target);
		if (cell !== null && event.shiftKey && event.button === 0) return;
		const g = grid();
		const box = g === undefined ? null : rangeBox(host.id, g);
		if (cell !== null && event.button === 2 && g !== undefined && box !== null && inBox(g, box, cell)) {
			claimed = (box.r1 - box.r0 + 1) * (box.c1 - box.c0 + 1) >= 2;
			return;
		}
		clearRange();
	};

	const onMouseDown = (event: MouseEvent): void => {
		if (!claimed) return;
		claimed = false;
		event.preventDefault();
	};

	node.addEventListener('pointerdown', onDown);
	node.addEventListener('mousedown', onMouseDown);
	document.addEventListener('pointerdown', onDocDown, true);
	return {
		destroy: () => {
			stopFollow?.();
			node.removeEventListener('pointerdown', onDown);
			node.removeEventListener('mousedown', onMouseDown);
			document.removeEventListener('pointerdown', onDocDown, true);
		}
	};
}

/** The cells and focus of the range standing on table `host.id` now, read from the model; null when none stands
 * there. The range menu's actions read it when they run, not when the menu opened: keys outside the menu still move
 * the range under it, and a peer can delete its rows meanwhile, so the cells seen at the open may no longer be the
 * ones shown selected. */
function liveRange(host: RangeHost): { grid: TableView; box: RangeBox; cells: CellId[]; focus: CellId } | null {
	const grid = host.model.block(host.id)?.table;
	const box = grid === undefined ? null : rangeBox(host.id, grid);
	const focus = range.focus;
	if (grid === undefined || box === null || focus === null) return null;
	return { grid, box, cells: boxCells(grid, box), focus };
}

/** The right-click menu over a range of two cells or more (offidia's `tselContextMenu`): section
 * `m.table_cells_n({ n })`, Cell colour (its action opens a second keyboard menu of colours at the same point),
 * Clear contents (the step `rangeKeydown`'s Delete runs) — both acting on the range standing when picked
 * (`liveRange`), nothing if it is gone —, then
 * `optionEntries(host, host.id, before)` — `before` a caret in the focus cell at 0 (`{ caret: { id, offset: 0,
 * cell: focus } }`). */
export function rangeMenu(host: RangeHost, grid: TableView, box: RangeBox): MenuEntry[] {
	const focus = range.focus;
	if (focus === null) return [];
	const cells = boxCells(grid, box);
	const before = focusCaret(host.id, focus);
	return [
		{ section: m.table_cells_n({ n: cells.length }) },
		{
			label: m.table_cell_color(),
			icon: Palette,
			hint: m.table_color_hint(),
			action: () => {
				const at = menuState.anchor ?? { x: 0, y: 0 };
				openMenu(
					at,
					colorEntries((c) => {
						const live = liveRange(host);
						if (live !== null) paintCells({ host, before: focusCaret(host.id, live.focus) }, live.cells, c);
					}),
					{ keyboard: true }
				);
			}
		},
		{
			label: m.table_clear(),
			icon: Eraser,
			action: () => {
				const live = liveRange(host);
				if (live !== null) clearBox(host, live.grid, live.box);
			}
		},
		...optionEntries(host, host.id, before)
	];
}
