// offidia's table drags (`tblHandleDown`, `tblResizeDown`, `tblFitCol`, `tblAddDown`, block-table.js:100-294): a
// press under 4 px of travel is a click (the handle's menu, the bar's one row or column), a drag is one `structural`
// step on release anchored at `cellCaret(id)`, Escape and `pointercancel` cancel with nothing written. While one
// runs, `document.body` wears `tbl-resizing` and `tbl-resizing-<row|col|both>` (the cursor, no text selection) and
// `drag.active` is up. Every press is prevented, so the caret stays in its cell through the drag.

import { closeMenu } from '#lib/ui/menu-state.svelte';
import { htmlToText } from './model/sanitize';
import { TABLE_MAX_COLS, TABLE_MAX_ROWS, TABLE_MAX_WIDTH, TABLE_MIN_WIDTH } from './model/schema';
import type { TableEdit } from './model/table';
import { addFromBar, cellCaret } from './table-cell';
import type { CellHost } from './table-cell';

/** Whether a table drag runs now (offidia's `tblDragging`): the hover handles and the border line stay put. */
export const drag: { active: boolean } = { active: false };

/** The travel, px, past which a press is a drag. */
const TRAVEL = 4;
/** The least step, px, of a bar drag per row and per column. */
const ROW_STEP = 24;
const COL_STEP = 60;
/** The travel, px, under which a border drag writes nothing. */
const RESIZE_MIN = 2;

type Axis = 'row' | 'col' | 'both';

/** The drag is up: the body classes and `drag.active`. */
function begin(axis: Axis): void {
	drag.active = true;
	document.body.classList.add('tbl-resizing', `tbl-resizing-${axis}`);
}

/** The drag is down: the body classes and `drag.active` put back. */
function finish(axis: Axis): void {
	drag.active = false;
	document.body.classList.remove('tbl-resizing', `tbl-resizing-${axis}`);
}

/** One press followed on `window`: `move` on each `pointermove`; `end(true)` on `pointerup`, `end(false)` on
 * `pointercancel` and on Escape while `escapes()` answers true (the key then goes no further). Every listener is
 * removed before `end` runs. */
function follow(handlers: { move: (event: PointerEvent) => void; end: (ok: boolean) => void; escapes: () => boolean }): void {
	const move = (event: PointerEvent): void => handlers.move(event);
	const done = (ok: boolean): void => {
		window.removeEventListener('pointermove', move);
		window.removeEventListener('pointerup', up);
		window.removeEventListener('pointercancel', cancel);
		window.removeEventListener('keydown', esc, true);
		handlers.end(ok);
	};
	const up = (): void => done(true);
	const cancel = (): void => done(false);
	const esc = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape' || !handlers.escapes()) return;
		event.preventDefault();
		event.stopPropagation();
		done(false);
	};
	window.addEventListener('pointermove', move);
	window.addEventListener('pointerup', up);
	window.addEventListener('pointercancel', cancel);
	window.addEventListener('keydown', esc, true);
}

/** One undo step over the table, anchored at the caret as it stands. */
function step(host: CellHost, change: (table: TableEdit) => void): void {
	host.undo.structural(cellCaret(host.id), () => {
		host.model.editTable(host.id, change);
	});
}

/** Whether a cell's stored HTML reads empty. */
function blank(html: string | undefined): boolean {
	return htmlToText(html ?? '').trim() === '';
}

function clampWidth(width: number): number {
	return Math.max(TABLE_MIN_WIDTH, Math.min(TABLE_MAX_WIDTH, width));
}

/** The drawn rows of `table`, ghosts left out. */
function drawnRows(table: HTMLTableElement): HTMLElement[] {
	return [...table.querySelectorAll<HTMLElement>(':scope > tbody > tr[data-row]')];
}

/** The drawn cells of `table`'s first row, ghosts left out. */
function firstRowCells(table: HTMLTableElement): HTMLElement[] {
	const first = drawnRows(table)[0];
	return first === undefined ? [] : [...first.querySelectorAll<HTMLElement>(':scope > [data-col]')];
}

/** The drawn cells of column `col`. */
function columnCells(table: HTMLTableElement, col: string): HTMLElement[] {
	return [...table.querySelectorAll<HTMLElement>(`:scope > tbody > tr > [data-col="${CSS.escape(col)}"]`)];
}

/** A press on a row or column handle. Under 4 px of travel at release: `open()` (the menu). Past it: `closeMenu()`,
 * a `.drop-line` in `document.body` at the gap nearest the pointer among the table's rows (columns) — a row's gap
 * by its vertical middle, a column's by its horizontal one —, and at release, when the gap is not on either side of
 * the moved entry, one step: `moveRow(id, { before: <live row at the gap> })`, or `{ after: <last live row> }` past
 * the end (columns alike). Escape cancels. */
export function handleDown(
	host: CellHost,
	kind: 'row' | 'col',
	id: string,
	table: HTMLTableElement,
	event: PointerEvent,
	open: () => void
): void {
	if (event.button !== 0) return;
	event.preventDefault();
	const x0 = event.clientX;
	const y0 = event.clientY;
	const across = kind === 'row';
	let line: HTMLDivElement | null = null;
	let gap = -1;
	let order: string[] = [];
	follow({
		move: (ev) => {
			if (line === null) {
				if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < TRAVEL) return;
				closeMenu();
				begin(kind);
				line = document.createElement('div');
				line.className = 'drop-line';
				document.body.append(line);
			}
			const els = across ? drawnRows(table) : firstRowCells(table);
			order = els.map((el) => (across ? el.dataset.row : el.dataset.col) ?? '');
			const rects = els.map((el) => el.getBoundingClientRect());
			const at = across ? ev.clientY : ev.clientX;
			const g = rects.findIndex((q) => at < (across ? q.top + q.height / 2 : q.left + q.width / 2));
			gap = g < 0 ? rects.length : g;
			if (rects.length === 0) return;
			const t = table.getBoundingClientRect();
			const next = rects[gap];
			const prev = rects[gap - 1];
			const edge = next !== undefined ? (across ? next.top : next.left) : across ? prev.bottom : prev.right;
			Object.assign(
				line.style,
				across
					? { left: `${t.left}px`, top: `${edge - 2}px`, width: `${t.width}px`, height: '4px' }
					: { left: `${edge - 2}px`, top: `${t.top}px`, width: '4px', height: `${t.height}px` }
			);
		},
		escapes: () => line !== null,
		end: (ok) => {
			if (line === null) {
				if (ok) open();
				return;
			}
			line.remove();
			finish(kind);
			const from = order.indexOf(id);
			if (!ok || from < 0 || gap === from || gap === from + 1) return;
			const grid = host.model.block(host.id)?.table;
			const last = (across ? grid?.rows : grid?.cols)?.at(-1)?.id;
			const before = order[gap];
			const place = before !== undefined ? { before } : last !== undefined ? { after: last } : undefined;
			if (place === undefined) return;
			step(host, (t) => void (across ? t.moveRow(id, place) : t.moveCol(id, place)));
		}
	});
}

/** A press on the border line of column `col`: the drag sets `preview(width)` on every move (the pointer's travel
 * added to the column's drawn width at the press, rounded, clamped to `TABLE_MIN_WIDTH`..`TABLE_MAX_WIDTH`); the
 * release writes `setWidth(col, width)` as one step when it differs from the drawn width by 2 px or more; then
 * `preview(null)`. Escape and `pointercancel`: `preview(null)`, nothing written. */
export function resizeDown(
	host: CellHost,
	col: string,
	table: HTMLTableElement,
	event: PointerEvent,
	preview: (width: number | null) => void
): void {
	if (event.button !== 0) return;
	const first = columnCells(table, col)[0];
	if (first === undefined) return;
	event.preventDefault();
	const w0 = Math.round(first.getBoundingClientRect().width);
	const x0 = event.clientX;
	let width = w0;
	begin('col');
	follow({
		move: (ev) => {
			width = clampWidth(Math.round(w0 + ev.clientX - x0));
			preview(width);
		},
		escapes: () => true,
		end: (ok) => {
			finish('col');
			if (ok && Math.abs(width - w0) >= RESIZE_MIN) step(host, (t) => t.setWidth(col, width));
			preview(null);
		}
	});
}

/** A double-click on the border line of column `col` (offidia's `tblFitCol`): each of the column's `.txt` measured
 * at `width: max-content` (restored right after), the widest plus the cell's frame (the cell's width minus its
 * `.txt`'s), rounded up and clamped, written with `setWidth` as one step; a column whose cells all read empty in the
 * model gets `setWidth(col, null)`; a width equal to the stored one writes nothing. */
export function fitCol(host: CellHost, col: string, table: HTMLTableElement): void {
	const grid = host.model.block(host.id)?.table;
	const x = grid === undefined ? -1 : grid.cols.findIndex((c) => c.id === col);
	const boxes = columnCells(table, col)
		.map((cell) => cell.querySelector<HTMLElement>('.txt'))
		.filter((box): box is HTMLElement => box !== null);
	if (grid === undefined || x < 0 || boxes.length === 0) return;
	const cell = boxes[0].closest('th,td') ?? boxes[0];
	const frame = cell.getBoundingClientRect().width - boxes[0].getBoundingClientRect().width;
	const orig = boxes.map((box) => box.style.width);
	for (const box of boxes) box.style.width = 'max-content';
	const need = boxes.reduce((widest, box) => Math.max(widest, box.getBoundingClientRect().width), 0);
	boxes.forEach((box, i) => {
		box.style.width = orig[i];
	});
	const empty = grid.rows.every((row) => blank(row.cells[x]?.html));
	const width = empty ? null : clampWidth(Math.ceil(need + frame));
	if ((grid.cols[x].width ?? null) === width) return;
	step(host, (t) => t.setWidth(col, width));
}

/** How many entries a bar drag's `travel` px (from the press, outward positive) adds or takes away: outward, one per
 * `step` px, rounded; inward, the trailing entries of `sizes` (their drawn heights or widths at the press, in order)
 * whose middle the pointer has passed once past the table's edge, `gap` px from the press, so a tall last row goes
 * only once the pointer is past half of it. Negative when taking away. */
function stepsOf(travel: number, step: number, sizes: number[], gap: number): number {
	if (travel >= 0) return Math.round(travel / step);
	let passed = 0;
	let edge = gap;
	for (let i = sizes.length - 1; i >= 0; i--) {
		if (-travel <= edge + sizes[i] / 2) break;
		edge += sizes[i];
		passed++;
	}
	return -passed;
}

/** A press on a `+` bar (`kind` as `addFromBar`'s). Under 4 px at release: `addFromBar(host, kind)`. Past it: the
 * target counts follow the pointer (`stepsOf`) — rows for `row` and `both`, columns for `col` and `both` —: outward
 * in steps of the last row's height (at least 24 px) and the last column's width (at least 60 px), inward by the
 * drawn rows (columns) passed, uneven ones too; never above the limits, never below the trailing empty rows
 * (columns) counted at the press (at least 1); `preview({ rows, cols })` on each change. Release: `regrid` by the
 * difference between the target and the counts at the press, so a peer adding or removing rows meanwhile changes
 * nothing of what the member saw added or taken away; then `preview(null)`. Escape cancels. */
export function barDown(
	host: CellHost,
	kind: Axis,
	table: HTMLTableElement,
	event: PointerEvent,
	preview: (grow: { rows: number; cols: number } | null) => void
): void {
	const grid = host.model.block(host.id)?.table;
	if (event.button !== 0 || grid === undefined) return;
	event.preventDefault();
	const nR = grid.rows.length;
	const nC = grid.cols.length;
	let minC = nC;
	while (minC > 1 && grid.rows.every((row) => blank(row.cells[minC - 1]?.html))) minC--;
	let minR = nR;
	while (minR > 1 && grid.rows[minR - 1].cells.every((cell) => blank(cell.html))) minR--;
	minC = Math.max(1, minC);
	minR = Math.max(1, minR);
	const rowBoxes = drawnRows(table).map((row) => row.getBoundingClientRect());
	const colBoxes = firstRowCells(table).map((cell) => cell.getBoundingClientRect());
	const heights = rowBoxes.map((box) => box.height);
	const widths = colBoxes.map((box) => box.width);
	const stepY = Math.max(ROW_STEP, heights.at(-1) ?? 0);
	const stepX = Math.max(COL_STEP, widths.at(-1) ?? 0);
	const x0 = event.clientX;
	const y0 = event.clientY;
	// the bars stand past the table's far edges; a column the table's scroll hides beyond the bar has no gap
	const gapY = Math.max(0, y0 - (rowBoxes.at(-1)?.bottom ?? y0));
	const gapX = Math.max(0, x0 - (colBoxes.at(-1)?.right ?? x0));
	let started = false;
	let rows = nR;
	let cols = nC;
	follow({
		move: (ev) => {
			const dx = ev.clientX - x0;
			const dy = ev.clientY - y0;
			if (!started) {
				if (Math.hypot(dx, dy) < TRAVEL) return;
				started = true;
				begin(kind);
				preview({ rows, cols });
			}
			const c = kind === 'row' ? nC : Math.max(minC, Math.min(TABLE_MAX_COLS, nC + stepsOf(dx, stepX, widths, gapX)));
			const r = kind === 'col' ? nR : Math.max(minR, Math.min(TABLE_MAX_ROWS, nR + stepsOf(dy, stepY, heights, gapY)));
			if (c === cols && r === rows) return;
			cols = c;
			rows = r;
			preview({ rows, cols });
		},
		escapes: () => started,
		end: (ok) => {
			if (!started) {
				if (ok) addFromBar(host, kind);
				return;
			}
			finish(kind);
			if (ok && (rows !== nR || cols !== nC)) regrid(host, rows - nR, cols - nC);
			preview(null);
		}
	});
}

/** One step adding `rows` (`cols`) entries at the end of table `host.id` as it stands now, up to the limits, or, when
 * negative, removing as many trailing ones — never the first, and none past the first that holds text (read from
 * the model now). Nothing written when nothing would change. */
function regrid(host: CellHost, rows: number, cols: number): void {
	const grid = host.model.block(host.id)?.table;
	if (grid === undefined) return;
	const addCols = Math.max(0, Math.min(cols, TABLE_MAX_COLS - grid.cols.length));
	const dropCols: string[] = [];
	for (let x = grid.cols.length - 1; x > 0 && dropCols.length < -cols; x--) {
		const empty = grid.rows.every((row) => blank(row.cells[x]?.html));
		if (!empty) break;
		dropCols.push(grid.cols[x].id);
	}
	const addRows = Math.max(0, Math.min(rows, TABLE_MAX_ROWS - grid.rows.length));
	const dropRows: string[] = [];
	for (let y = grid.rows.length - 1; y > 0 && dropRows.length < -rows; y--) {
		const empty = grid.rows[y].cells.every((cell) => blank(cell.html));
		if (!empty) break;
		dropRows.push(grid.rows[y].id);
	}
	if (addCols === 0 && dropCols.length === 0 && addRows === 0 && dropRows.length === 0) return;
	step(host, (t) => {
		for (let i = 0; i < addCols; i++) t.addCol({});
		for (const col of dropCols) t.removeCol(col);
		for (let i = 0; i < addRows; i++) t.addRow({});
		for (const row of dropRows) t.removeRow(row);
	});
}
