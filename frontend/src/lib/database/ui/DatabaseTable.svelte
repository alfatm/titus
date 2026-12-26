<!--
	The table of a database (offidia's `tableView`, db-view-table.css): the header with each property's mark and name, a
	press opening its menu and `+` a new property; a row a line, its handle in a gutter that stays put when the table
	scrolls sideways, *Open* over the title; when grouped, each group's heading that folds, its rows, its calculations
	and its *New*; the calculations of all, or the count when none shows. It shows what it is given and calls back: the
	owner searches, filters, sorts, groups and stores.

	Long tables: only the lines near the scroller's window are drawn (`LinesWindow`), and the line holding the focus or
	an editor; printing draws all.

	A row's handle dragged moves the row (`dragItem`): behind the row it lands after where no sort stands, into another
	group by `movedCells` (in two levels each level whose group changes, as one step), onto a folded heading into that
	group alone; a group that takes no row says why in its
	heading's title; a press on the handle without a drag opens the row's menu. A header dragged moves its column, a
	press on it opens the property's menu. Alt+Shift+↑ ↓ on a cell moves its row, Alt+Shift+← → on a header its column,
	the focus with them, said in a live region.

	The keyboard is a grid's (one Tab stop, arrows, Home, End, PageUp, PageDown, Tab through the cells); Enter, F2, a
	press or typing begins an edit through `CellEditor`; Delete clears, Space ticks, Ctrl+C and Ctrl+V copy and paste one
	cell's text (files pasted into a cell of a row's files are uploaded into it). In the trash (`readonly`) nothing is written and rows open; on a locked database (`edit: null`) rows and
	cells still change, the properties and the view do not.

	A range of cells runs from an anchor to the focused cell over the lines drawn, headings and *New* skipped, whether
	drawn or not: a drag, Shift with a press, Shift with the arrows, Home or End make it, Ctrl+A takes the column and
	then all, an arrow alone or Escape leaves one cell. Copied and cut as tab-separated text and an HTML table, pasted
	through `paste.ts`, cleared by Delete (the title and computed cells left), and an edit begun in it goes into every
	cell of its column within it: each one step of the owner's undo.

	Rows are ticked by a checkbox in the gutter, shown on hover, on the focused row and while any row is ticked (Shift with
	a press ticks the run between), by the header's for all shown, by Shift+Space on any cell of the row; the checkbox is
	no cell of the grid, the row wears `aria-selected`. The owner keeps the ticks. Ticking drops the range, and a range
	made clears the ticks: cells and rows are never selected at once.

	Nested (`sub`, D-064), the grid is a tree grid: each row under its parent, indented, a toggle in its title cell
	(Alt+→ opens, Alt+← folds), a parent the filter hides drawn dimmed and left out of edits, ranges and ticks, and
	*+ New sub-item* under an open parent's children. A row dragged onto another's middle goes under it, near its
	edges beside it; Alt+Shift+→ on a title moves the row under the row above, Alt+Shift+← out to its parent's level.
-->
<script lang="ts">
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import type { DatabaseEdit } from '../edit';
	import { SUB_MARK, leavesOf, levelsOf } from '../group';
	import type { Group } from '../group';
	import { WIDTH_MAX, WIDTH_MIN, fieldOf, isComputed } from '../types';
	import type { Database, Field, Option, Property, ReadWords, Row, Sort, Value, View } from '../types';
	import { rowValue, shown } from '../values';
	import type { CellAsk, CloseTo, Relations } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import { dragItem, onDragEnd } from './drag-items';
	import { fieldName, kindLabel, typeLabel } from './labels';
	import { calcEntries } from './menus';
	import NewProperty from './NewProperty.svelte';
	import PropertyMenu from './PropertyMenu.svelte';
	import CalcFoot from './table/CalcFoot.svelte';
	import { cellAt, moveFor } from './table/grid-keys';
	import type { GridAt, GridShape } from './table/grid-keys';
	import { leafLabel } from './group-label';
	import GroupHead from './GroupHead.svelte';
	import { LINE_HEIGHT, viewLines } from './lines';
	import type { Line, LineCache } from './lines';
	import { LinesWindow } from './lines-window.svelte';
	import { locateRow } from './row-drop';
	import type { RowTarget } from './row-drop';
	import { columnsOf } from './table/columns';
	import TableHead from './table/TableHead.svelte';
	import TableRow from './table/TableRow.svelte';
	import { clipGrid, keepRules, pasteSaid, readPaste, refusedOne, writeHtml, writePaste, writeTsv } from './paste';
	import type { Grid, PasteCell, PasteWrite } from './paste';
	import { refusalOf, rowMove, rowStep } from './view-rows';
	import { mayParent } from '../sub-items';
	import { keyParent, parentValue } from './sub-rows';
	import type { SubView } from './sub-rows';
	import { filesIn } from '../files';
	import { rowFiles } from './files-context';
	import type { MoveScope } from './view-rows';

	interface Props {
		database: Database;
		view: View;
		/** Already searched, filtered and sorted; a row unchanged keeps its identity. */
		rows: readonly Row[];
		/** `groupRows` of them; empty: not grouped. */
		groups: readonly Group[];
		/** The rows of the database: *No rows match* apart from *No rows yet*. */
		total: number;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		/** The related databases, read by the owner: a relation's rows to pick from, and its making; absent: none. */
		relations?: Relations | null;
		/** Null: locked; rows and cells still change (D-052). */
		edit: DatabaseEdit | null;
		/** In the trash: nothing changes, rows open. */
		readonly?: boolean;
		/** By row, then property: the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		/** Group keys. */
		folded: ReadonlySet<string>;
		onfold(key: string, folded: boolean): void;
		/** One step; never for no change. */
		onset(cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>): void;
		/** *New*: the owner makes the row and answers its id; the table then edits its title. */
		onadd(group: Group | null): string | null;
		/** Rows a paste lays past the last one: the owner makes them after it, in one creation, in `group` (null: not
		 * grouped), with what the filter and the group say under what was pasted. */
		onaddrows(group: Group | null, rows: ReadonlyArray<{ title: string; values: ReadonlyMap<string, Value> }>): void;
		/** What `write` changes (options made, then one `onset`) is one step of the owner's undo. */
		onstep(write: () => void): void;
		/** *Open*, Ctrl+Enter. */
		onopen(row: string): void;
		/** The row's menu, on its handle and a right click. */
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
		onsort(sort: Sort): void;
		onfilter(prop: string): void;
		ondeleted?(name: string): void;
		/** The row the focus or an editor is in: the owner keeps it shown though a filter or a sort would move it. */
		onhold(row: string | null): void;
		/** A sort stands (the member's own included): a row dragged or moved by the keys keeps its place, a grouped row
		 * still changes its group. */
		sorted: boolean;
		/** A row dragged or moved by the keys: its place among the rows, after `after` (null: first). */
		onplace(row: string, after: string | null): void;
		/** The rows ticked, by id; with `ontick`, each row has its checkbox. */
		ticked?: ReadonlySet<string>;
		/** A row's tick pressed or Shift+Space; `run`: with Shift, the rows between. */
		ontick?(row: string, run: boolean): void;
		/** The header's tick: all shown, or none when all are. */
		ontickall?(): void;
		/** A range of more than one cell was made while rows are ticked: the ticks go. */
		onrange?(): void;
		/** The rows nested under their parents (D-064); null or absent: flat. */
		sub?: SubView | null;
	}

	let {
		database,
		view,
		rows,
		groups,
		total,
		words,
		members,
		relations = null,
		edit,
		readonly = false,
		unstored,
		folded,
		onfold,
		onset,
		onadd,
		onaddrows,
		onstep,
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		onsort,
		onfilter,
		ondeleted,
		onhold,
		sorted,
		onplace,
		ticked = new Set<string>(),
		ontick,
		ontickall,
		onrange,
		sub = null
	}: Props = $props();

	const uid = $props.id();

	let root = $state<HTMLElement | undefined>(undefined);
	let grid = $state<HTMLElement | undefined>(undefined);
	let body = $state<HTMLElement | undefined>(undefined);

	// ---- What is drawn ---------------------------------------------------------------------------------------------

	const columns = $derived(columnsOf(database, view));
	/** Properties may be added and columns resized: not in the trash, not on a locked database. */
	const shaping = $derived(!readonly && edit !== null);
	const anyCalc = $derived(columns.some((c) => c.calc !== undefined));
	const groupLevels = $derived(levelsOf(view, database, words));
	/** The properties grouped by at each level. */
	const groupFields = $derived(groupLevels.map((level) => level.field));
	/** The groups that hold rows, in order: each group's own in two levels (D-072). */
	const leaves = $derived(leavesOf(groups));

	/** Where a row of group `group` (null: none) is focused while it is folded away: on its group's heading, or on the
	 * heading of the group of the first level it stands within (D-072); undefined while it is drawn. */
	function headOf(group: string | null): number | undefined {
		if (group === null) return undefined;
		if (folded.has(group)) return keyIndex.get(`h:${group}`);
		const top = group.split(SUB_MARK)[0];
		return top !== undefined && top !== group && folded.has(top) ? keyIndex.get(`h:${top}`) : undefined;
	}
	const cache: LineCache = new Map();
	const lines = $derived(
		viewLines(rows, groups, folded, { add: !readonly, groupFoot: anyCalc, foot: anyCalc || shaping }, cache, sub?.lines)
	);
	const keyIndex = $derived(new Map(lines.map((line, i) => [line.key, i])));
	const byId = $derived(new Map(rows.map((row) => [row.id, row])));

	/** The cells a line holds: one a column, or one spanning them. */
	function cellsOf(line: Line | undefined): number {
		return line !== undefined && (line.kind === 'row' || line.kind === 'foot') ? columns.length : 1;
	}

	/** A page is the window's height in rows. */
	const shape: GridShape = $derived.by(() => ({
		lines: lines.length,
		header: Math.max(1, columns.length + (shaping ? 1 : 0)),
		cells: (line: number) => cellsOf(lines[line]),
		page: win.pageLines
	}));

	// ---- The grid's one Tab stop -----------------------------------------------------------------------------------

	/** The cell that takes Tab: a line by its key ('header', or '' before any is chosen), the column asked for, and the
	 * line's place, kept for when its line is gone. */
	let active = $state<{ key: string; col: number; index: number }>({ key: '', col: 0, index: 0 });
	const at: GridAt = $derived.by(() => {
		if (active.key === 'header') return { line: -1, col: active.col };
		const found = keyIndex.get(active.key);
		if (found !== undefined) return { line: found, col: active.col };
		return { line: Math.min(Math.max(active.index, 0), lines.length - 1), col: active.col };
	});
	const activeKey = $derived(at.line < 0 ? 'header' : (lines[at.line]?.key ?? 'header'));
	const activeCell = $derived(cellAt(shape, at));
	/** Whether the focus is in the table. */
	let inside = $state(false);

	// ---- A range of cells -------------------------------------------------------------------------------------------

	/** The range's other end, the focus being the one end: its line's key, its row, its column's property; null: one
	 * cell. It holds a row, not a place: found again by its key, else by its row. */
	let anchor = $state<{ key: string; row: string; prop: string } | null>(null);

	/** The line of row `row` keyed `key`, or its first line when the key is gone; -1: not drawn. */
	function lineOfRow(key: string, row: string): number {
		const found = keyIndex.get(key);
		if (found !== undefined && lines[found]?.kind === 'row') return found;
		return lines.findIndex((l) => l.kind === 'row' && l.row.id === row);
	}

	/** The range: its first and last lines (both a row's), its first and last columns; 'gone' when an end no longer
	 * shows; null when there is none. */
	const rangeAt = $derived.by((): { top: number; bottom: number; left: number; right: number } | 'gone' | null => {
		const a = anchor;
		if (a === null) return null;
		const focusLine = keyIndex.get(active.key);
		const focusCol = cellAt(shape, at);
		const anchorLine = lineOfRow(a.key, a.row);
		const anchorCol = columns.findIndex((c) => c.field.id === a.prop);
		if (focusLine === undefined || rowLine(focusLine) === undefined || anchorLine < 0 || anchorCol < 0) return 'gone';
		return {
			top: Math.min(anchorLine, focusLine),
			bottom: Math.max(anchorLine, focusLine),
			left: Math.min(anchorCol, focusCol),
			right: Math.max(anchorCol, focusCol)
		};
	});
	/** The range when it holds more than one cell. */
	const range = $derived(rangeAt === null || rangeAt === 'gone' || (rangeAt.top === rangeAt.bottom && rangeAt.left === rangeAt.right) ? null : rangeAt);
	/** The row lines of the range, in the order drawn: headings, calculations and *New* skipped. */
	const rangeLines = $derived(range === null ? [] : rowLinesIn(range.top, range.bottom));

	// ---- Rows ticked ---------------------------------------------------------------------------------------------------

	/** The header's tick: every row shown ticked, or some. */
	const tickHead = $derived.by(() => {
		if (ontick === undefined) return null;
		// nested, the rows ticks act on are those drawn: a folded row's sub-items are not
		const drawn = sub === null ? rows : lines.flatMap((l) => (l.kind === 'row' && l.sub?.dimmed !== true ? [l.row] : []));
		let n = 0;
		for (const row of drawn) if (ticked.has(row.id)) n++;
		return { all: drawn.length > 0 && n === drawn.length, some: n > 0 };
	});

	/** Tick row `row` (with `run`, the rows between): the range goes. */
	function tickRow(row: string, run: boolean): void {
		anchor = null;
		ontick?.(row, run);
	}

	function tickAll(): void {
		anchor = null;
		ontickall?.();
	}

	// A range made while rows are ticked: the ticks go.
	$effect(() => {
		if (range === null) return;
		untrack(() => {
			if (ticked.size > 0) onrange?.();
		});
	});

	// An end that no longer shows leaves the one cell.
	$effect(() => {
		if (rangeAt === 'gone') untrack(() => (anchor = null));
	});

	// The range's size is said as it changes.
	let saidSize = '';
	$effect(() => {
		const size = range === null ? '' : `${rangeLines.length}×${range.right - range.left + 1}`;
		if (size === saidSize) return;
		saidSize = size;
		if (range !== null) untrack(() => say(m.db_range_size({ rows: rangeLines.length, cols: range.right - range.left + 1 })));
	});

	/** The indices of the row lines from `top` to `bottom`. */
	function rowLinesIn(top: number, bottom: number): number[] {
		const out: number[] = [];
		for (let i = top; i <= bottom; i++) if (rowLine(i) !== undefined) out.push(i);
		return out;
	}

	/** What the range draws on line `index`: its columns and whether the line is its first or last; null: none. */
	function selOf(index: number): { from: number; to: number; top: boolean; bottom: boolean } | null {
		if (range === null || index < range.top || index > range.bottom) return null;
		return { from: range.left, to: range.right, top: index === range.top, bottom: index === range.bottom };
	}

	/** The cell at `pos`, as an end of a range. */
	function endAt(pos: GridAt): { key: string; row: string; prop: string } | null {
		const line = rowLine(pos.line);
		const field = columns[cellAt(shape, pos)]?.field;
		return line === undefined || field === undefined ? null : { key: line.key, row: line.row.id, prop: field.id };
	}

	/** The range from `from` (kept when one stands) to `to`, the focus going there. */
	function extendTo(from: GridAt, to: GridAt): void {
		if (anchor === null || rangeAt === null || rangeAt === 'gone') anchor = endAt(from);
		focusAt(to);
		cellEl(lines[to.line]?.key ?? '', to.col)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	/** The next row line from `line` in direction `dir`, past headings, calculations and *New*; null: none. */
	function nextRowLine(line: number, dir: -1 | 1): number | null {
		for (let i = line + dir; i >= 0 && i < lines.length; i += dir) if (rowLine(i) !== undefined) return i;
		return null;
	}

	const firstRowLine = (): number | null => nextRowLine(-1, 1);
	const lastRowLine = (): number | null => nextRowLine(lines.length, -1);

	/** Shift with an arrow, Home or End on a row's cell: the range grows or shrinks; true when the key was taken. */
	function rangeKey(pos: GridAt, key: string, ctrl: boolean): boolean {
		const col = cellAt(shape, pos);
		let to: GridAt | null = null;
		if (key === 'ArrowUp' || key === 'ArrowDown') {
			const line = nextRowLine(pos.line, key === 'ArrowUp' ? -1 : 1);
			to = line === null ? null : { line, col };
		} else if (key === 'ArrowLeft') to = col > 0 ? { line: pos.line, col: col - 1 } : null;
		else if (key === 'ArrowRight') to = col < columns.length - 1 ? { line: pos.line, col: col + 1 } : null;
		else if (key === 'Home' || key === 'End') {
			const line = ctrl ? (key === 'Home' ? firstRowLine() : lastRowLine()) : pos.line;
			to = line === null ? null : { line, col: key === 'Home' ? 0 : columns.length - 1 };
		} else return false;
		if (to !== null) extendTo(pos, to);
		return true;
	}

	/** Ctrl+A on a row's cell: its column, and once the column is ranged, every cell. */
	function rangeAll(pos: GridAt): void {
		const first = firstRowLine();
		const last = lastRowLine();
		if (first === null || last === null) return;
		const col = cellAt(shape, pos);
		const column = range !== null && range.left === col && range.right === col && rangeLines[0] === first && rangeLines.at(-1) === last;
		anchor = endAt(column ? { line: first, col: 0 } : { line: first, col });
		focusAt(column ? { line: last, col: columns.length - 1 } : { line: last, col });
	}

	/** The cells of the range, or the focused one, as rows of `{ row, field }` in the order drawn. */
	function rangeCells(): Array<Array<{ row: Row; field: Field }>> {
		if (range === null) {
			const one = focusedCell();
			return one === null ? [] : [[one]];
		}
		const fields = columns.slice(range.left, range.right + 1).map((c) => c.field);
		return rangeLines.flatMap((i) => {
			const line = rowLine(i);
			return line === undefined ? [] : [fields.map((field) => ({ row: line.row, field }))];
		});
	}

	/** Clear the range: computed cells and the title are left; a row in two groups is written once. Said when the range
	 * holds nothing else. */
	function clearRange(): void {
		if (readonly) return;
		const cells = rangeCells().flat();
		const writable = cells.filter((c) => c.field.type !== 'title' && !computed(c.field));
		if (writable.length === 0) {
			say(m.db_range_kept());
			return;
		}
		const seen = new Set<string>();
		const out: Array<{ row: string; field: Field; value: Value | null }> = [];
		for (const { row, field } of writable) {
			const key = `${row.id}/${field.id}`;
			if (seen.has(key) || rowValue(field, row) === undefined) continue;
			seen.add(key);
			out.push({ row: row.id, field, value: null });
		}
		if (out.length > 0) onset(out);
	}

	/** The range as a spreadsheet takes it: tab-separated text and an HTML table, each cell as shown. */
	function copyRange(data: DataTransfer): void {
		const grid = rangeCells().map((cells) => cells.map(({ row, field }) => shown(field, row, words)));
		data.setData('text/plain', writeTsv(grid));
		data.setData('text/html', writeHtml(grid));
	}

	/** Paste `grid` from the range's first cell (or the focused cell): one value fills the range, a range a whole number
	 * of times larger repeats it, else it is laid once, rows past the last made after it and columns past the last left
	 * out. Every cell is read before one is written; the options named are made with the cells in one step; what is not
	 * pasted is said in one message. */
	function pasteGrid(grid: Grid): void {
		const first = range === null ? (rowLine(at.line) === undefined ? null : at.line) : range.top;
		if (first === null || grid.length === 0) return;
		const left = range === null ? cellAt(shape, at) : range.left;
		const rangeRows = range === null ? 1 : rangeLines.length;
		const rangeCols = range === null ? 1 : range.right - range.left + 1;
		const gridRows = grid.length;
		const gridCols = Math.max(...grid.map((cells) => cells.length));
		const one = gridRows === 1 && gridCols === 1;
		const tiles = !one && rangeRows % gridRows === 0 && rangeCols % gridCols === 0 && rangeRows * rangeCols > gridRows * gridCols;
		const outRows = one || tiles ? rangeRows : gridRows;
		const outCols = one || tiles ? rangeCols : gridCols;
		const textAt = (i: number, j: number): string | undefined => (one ? grid[0][0] : tiles ? grid[i % gridRows]?.[j % gridCols] : grid[i]?.[j]);

		const rowLines = rowLinesIn(0, lines.length - 1);
		const start = rowLines.indexOf(first);
		const targets: PasteCell[] = [];
		const seen = new Set<string>();
		let leftOut = 0;
		const leftColumns = Math.max(0, left + outCols - columns.length);
		for (let i = 0; i < outRows; i++) {
			const line = rowLine(rowLines[start + i] ?? -1);
			for (let j = 0; j < outCols; j++) {
				const text = textAt(i, j);
				if (text === undefined) continue;
				const field = columns[left + j]?.field;
				if (field === undefined) {
					leftOut++;
					continue;
				}
				if (line === undefined) {
					targets.push({ row: start + i - rowLines.length, field, text, now: undefined });
					continue;
				}
				const key = `${line.row.id}/${field.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				targets.push({ row: line.row.id, field, text, now: rowValue(field, line.row) });
			}
		}
		const read = keepRules(readPaste(targets, words, edit === null), (field, row) => relations?.rule?.(field, [row]));
		let out: PasteWrite | null = null;
		onstep(() => {
			out = writePaste(read, edit);
			if (out.sets.length > 0) onset(out.sets);
		});
		const done = out as PasteWrite | null;
		if (done === null) return;
		if (done.made.size > 0) {
			const count = Math.max(...done.made.keys()) + 1;
			const lastRow = rowLine(rowLines.at(-1) ?? -1);
			const group = lastRow === undefined || lastRow.group === null ? null : (leaves.find((g) => g.key === lastRow.group) ?? null);
			onaddrows(group, Array.from({ length: count }, (_, k) => done.made.get(k) ?? { title: '', values: new Map<string, Value>() }));
		}
		if (targets.length + leftOut === 1 && done.refused.length === 1) {
			toast(refusedOne(done.refused[0]));
			return;
		}
		const said = pasteSaid(done.pasted, done.refused, { cells: leftOut, columns: leftColumns });
		if (said !== null) toast(said);
		else if (targets.length > 1) say(m.db_range_pasted({ n: done.pasted }));
		// The cells pasted into, those of rows standing, are the range now.
		const lastLine = rowLines[Math.min(start + outRows, rowLines.length) - 1];
		const lastCol = Math.min(left + outCols, columns.length) - 1;
		if (targets.length > 1 && lastLine !== undefined && lastCol >= 0) {
			anchor = endAt({ line: first, col: left });
			focusAt({ line: lastLine, col: lastCol });
		}
	}

	// ---- Editing -----------------------------------------------------------------------------------------------------

	let editing = $state<{ key: string; row: string; prop: string; col: number; seq: number; spread: readonly string[] } | null>(null);
	let editSeq = 0;
	let editAnchor = $state<HTMLElement | null>(null);
	let cellEditor = $state<CellEditor | undefined>(undefined);
	/** The edited row as last seen, so an editor closing on a row gone still compares with what it showed. */
	let editSeen: Row | undefined;
	const editRow = $derived.by(() => {
		const row = editing === null ? undefined : byId.get(editing.row);
		if (row !== undefined) editSeen = row;
		return row;
	});
	const editField = $derived(editing === null ? undefined : fieldOf(database, editing.prop));
	const editLineIndex = $derived(editing === null ? undefined : keyIndex.get(editing.key));

	/** What the open editor is given: `value` follows the row, `set` hands the owner one step. It outlives the edit, so an
	 * editor taken down (the edit settled, the row gone) still hands on what was typed as it goes. */
	let ask = $state.raw<CellAsk | null>(null);

	function askFor(e: { row: string; prop: string; seq: number; spread: readonly string[] }, first: Field): CellAsk {
		let field = first;
		return {
			get field() {
				field = fieldOf(database, e.prop) ?? field;
				return field;
			},
			get value() {
				const row = byId.get(e.row) ?? (editSeen?.id === e.row ? editSeen : undefined);
				return row === undefined ? undefined : rowValue(fieldOf(database, e.prop) ?? field, row);
			},
			get words() {
				return words;
			},
			get members() {
				return members;
			},
			get edit() {
				return edit;
			},
			get related() {
				return relations;
			},
			get unseen() {
				return relations?.unseen(fieldOf(database, e.prop) ?? field, [e.row, ...e.spread]) ?? 0;
			},
			get rule() {
				return relations?.rule?.(fieldOf(database, e.prop) ?? field, [e.row, ...e.spread]);
			},
			set: (value: Value | null) => {
				const now = fieldOf(database, e.prop) ?? field;
				onset([e.row, ...e.spread].map((row) => ({ row, field: now, value })));
			},
			close: (to: CloseTo) => closeEditor(e.seq, to),
			row: e.row
		};
	}

	// The edited row moved to another group (its line's key changed): the editor follows it there.
	$effect(() => {
		const e = editing;
		if (e === null || keyIndex.has(e.key)) return;
		const other = lines.find((line) => line.kind === 'row' && line.row.id === e.row);
		if (other !== undefined) untrack(() => (editing = { ...e, key: other.key }));
	});

	// The edited row gone, or its property: the editor has closed (what was typed was handed on as it went).
	$effect(() => {
		if (editing !== null && (editRow === undefined || editField === undefined)) untrack(() => (editing = null));
	});

	// The editor stands at its cell, wherever the cell is drawn now.
	$effect(() => {
		const e = editing;
		void items;
		if (e === null) return;
		const el = cellEl(e.key, e.col);
		if (el !== null && el !== untrack(() => editAnchor)) editAnchor = el;
	});

	// ---- The row held: the focus's or the editor's -----------------------------------------------------------------

	const holdRow = $derived.by(() => {
		if (editing !== null) return editing.row;
		if (!inside || at.line < 0) return null;
		return rowLine(at.line)?.row.id ?? null;
	});
	let held: string | null = null;
	$effect(() => {
		const row = holdRow;
		if (row === held) return;
		held = row;
		untrack(() => onhold(row));
	});

	// ---- The window --------------------------------------------------------------------------------------------------

	const win = new LinesWindow<Line>({
		lines: () => lines,
		estimate: (line) => LINE_HEIGHT[line.kind],
		pinned: () => [...(at.line >= 0 ? [at.line] : []), ...(editLineIndex === undefined ? [] : [editLineIndex])],
		layout: () => columns.map((c) => `${c.field.id}:${c.width}:${c.wrap ? 1 : 0}`).join(','),
		host: () => grid,
		body: () => body,
		lineHeight: LINE_HEIGHT.row
	});
	const items = $derived(win.items);

	onMount(() => {
		const el = grid;
		if (el === undefined) return;
		const stop = win.attach();
		// A cell is no field: the browser offers copy and paste on it only when the page says it takes them.
		const takes = (event: Event): void => {
			if (focusedCell() !== null) event.preventDefault();
		};
		el.addEventListener('beforecopy', takes);
		el.addEventListener('beforecut', takes);
		el.addEventListener('beforepaste', takes);
		return () => {
			stop();
			el.removeEventListener('beforecopy', takes);
			el.removeEventListener('beforecut', takes);
			el.removeEventListener('beforepaste', takes);
		};
	});

	// ---- Cells -------------------------------------------------------------------------------------------------------

	function cellEl(key: string, col: number): HTMLElement | null {
		return grid?.querySelector<HTMLElement>(`[data-cell][data-line="${CSS.escape(key)}"][data-col="${col}"]`) ?? null;
	}

	/** Where cell `el` stands in the grid. */
	function posOf(el: HTMLElement): GridAt | null {
		const key = el.dataset.line ?? '';
		const col = Number(el.dataset.col ?? '0');
		if (key === 'header') return { line: -1, col };
		const line = keyIndex.get(key);
		return line === undefined ? null : { line, col };
	}

	/** Make `to` the grid's Tab stop, draw it, focus it. */
	function focusAt(to: GridAt, options: FocusOptions = {}): void {
		const key = to.line < 0 ? 'header' : (lines[to.line]?.key ?? 'header');
		active = { key, col: to.col, index: to.line };
		flushSync();
		cellEl(key, cellAt(shape, to))?.focus(options);
	}

	/** The row line at `line`, if it is one: a parent drawn dimmed for its sub-item is none, never edited, ranged,
	 * held or copied. */
	function rowLine(line: number): (Line & { kind: 'row' }) | undefined {
		const l = lines[line];
		return l?.kind === 'row' && l.sub?.dimmed !== true ? l : undefined;
	}

	function computed(field: Field): boolean {
		return isComputed(field);
	}

	/** Begin editing the cell at `pos`: a checkbox ticks instead. False when nothing is edited there. */
	function startEdit(pos: GridAt): boolean {
		if (readonly) return false;
		const line = rowLine(pos.line);
		const col = cellAt(shape, pos);
		const field = columns[col]?.field;
		if (line === undefined || field === undefined || computed(field)) return false;
		// In a range, what is stored goes into every cell of its column within it, a row in two groups once.
		const spread = range === null ? [] : [...new Set(rangeLines.map((i) => rowLine(i)?.row.id ?? line.row.id))].filter((id) => id !== line.row.id);
		anchor = null;
		if (field.type === 'checkbox') {
			toggle(line.row, field, spread);
			return true;
		}
		active = { key: line.key, col, index: pos.line };
		// An edit begun elsewhere: a row made before and shown only later takes no focus from it.
		pendingTitle = null;
		editSeq++;
		editing = { key: line.key, row: line.row.id, prop: field.id, col, seq: editSeq, spread };
		ask = askFor(editing, field);
		editAnchor = cellEl(line.key, col);
		flushSync();
		return true;
	}

	/** The editor `seq` closed towards `to`: the focus goes to its cell, below it, or the next or the last cell. */
	function closeEditor(seq: number, to: CloseTo): void {
		const e = editing;
		if (e === null || e.seq !== seq) return;
		// The focus comes back to the grid: the row stays held meanwhile.
		inside = true;
		editing = null;
		const line = keyIndex.get(e.key);
		if (line === undefined) return;
		let next: GridAt = { line, col: e.col };
		if (to === 'down') {
			const down = moveFor(shape, next, { key: 'ArrowDown', ctrl: false, shift: false });
			if (down !== null && down !== 'out') next = down;
		} else if (to === 'next' || to === 'back') {
			const walked = moveFor(shape, next, { key: 'Tab', ctrl: false, shift: to === 'back' });
			if (walked !== null && walked !== 'out') next = walked;
		}
		// The cell is found again by its line's key: the rows may move as what was written is stored.
		const nextKey = lines[next.line]?.key;
		const col = next.col;
		void tick().then(() => {
			// A press elsewhere took the focus as the editor closed: it stays there.
			const now = document.activeElement;
			if (to === 'stay' && now !== null && now !== document.body) {
				inside = root?.contains(now) === true;
				return;
			}
			const found = nextKey === undefined ? undefined : keyIndex.get(nextKey);
			focusAt({ line: found ?? next.line, col }, { preventScroll: to === 'stay' });
		});
	}

	/** What stands in an open editor is written now, through `onset`, and the editor closes. False: it is no value (a
	 * number that is none, a text past its limit), and the editor stays open on it. */
	export function settle(): boolean {
		// a property's menu holding a formula that cannot be stored keeps it, as an editor holding no value does
		if (propMenu !== null && menuEl?.settle() === false) return false;
		if (editing === null) return true;
		const free = cellEditor?.settle() !== false;
		if (!free) return false;
		editing = null;
		flushSync();
		return true;
	}

	/** Whether an editor of a cell is open: it may hold what was typed and not yet handed on. */
	export function isEditing(): boolean {
		return editing !== null || menuEl?.holding() === true;
	}

	/** Focus the cell of `row` and `prop`, drawing it and scrolling to it, one cell; false when it is not in this table. */
	export function focusCell(row: string, prop: string): boolean {
		const line = lines.findIndex((l) => l.kind === 'row' && l.row.id === row && l.sub?.dimmed !== true);
		const col = columns.findIndex((c) => c.field.id === prop);
		if (line < 0 || col < 0) return false;
		anchor = null;
		focusAt({ line, col });
		cellEl(lines[line].key, col)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		return true;
	}

	/** Tick or untick `field` of `row`, and of the rows `spread` the same. */
	function toggle(row: Row, field: Field, spread: readonly string[] = []): void {
		const value: Value | null = rowValue(field, row) === undefined ? { check: true } : null;
		onset([row.id, ...spread].map((id) => ({ row: id, field, value })));
	}

	function clear(row: Row, field: Field): void {
		if (readonly || computed(field) || rowValue(field, row) === undefined) return;
		onset([{ row: row.id, field, value: null }]);
	}

	// ---- Menus and popovers ------------------------------------------------------------------------------------------

	let propMenu = $state<{ field: Field; anchor: HTMLElement } | null>(null);
	let menuEl = $state<PropertyMenu | undefined>(undefined);

	/** Property `id`'s menu at its header, once both are drawn. */
	function openPropMenu(id: string): void {
		propMenu = null;
		void tick().then(() => {
			const field = fieldOf(database, id);
			const col = columns.findIndex((c) => c.field.id === id);
			const anchor = cellEl('header', col);
			if (field !== undefined && anchor !== null) propMenu = { field, anchor };
		});
	}
	let newProp = $state<HTMLElement | null>(null);
	let faultAt = $state<{ row: string; prop: string; anchor: HTMLElement } | null>(null);
	const faultWords = $derived(faultAt === null ? null : (unstored?.get(faultAt.row)?.get(faultAt.prop)?.fault ?? null));
	let resizedAt = 0;

	/** The row's menu, a cell's *Try again* and *Give up* first when its edit was not stored. */
	function rowMenu(row: string, prop: string | undefined): MenuEntry[] {
		const fault = prop === undefined ? null : (unstored?.get(row)?.get(prop)?.fault ?? null);
		const own: MenuEntry[] =
			fault === null || prop === undefined
				? []
				: [
						{ label: m.db_cell_retry(), action: () => onretry(row, prop) },
						{ label: m.db_cell_giveup(), action: () => ongiveup(row, prop) }
					];
		return [...own, ...rowEntries(row)];
	}

	function openRowMenu(row: string, anchor: HTMLElement | { x: number; y: number }, prop?: string): void {
		openMenu(anchor, rowMenu(row, prop));
	}

	/** A press or a key on header cell `col`: the property's menu, or a new property's at `+`. */
	function openHeader(col: number, anchor: HTMLElement): void {
		const field = columns[col]?.field;
		if (field !== undefined) {
			propMenu = { field, anchor };
			return;
		}
		if (shaping) newProp = anchor;
	}

	function openCalc(col: number, anchor: HTMLElement): void {
		const c = columns[col];
		const e = edit;
		if (c === undefined || e === null || readonly) return;
		openMenu(anchor, calcEntries(c.field, c.calc, (calc) => e.setCalc(view.id, c.field.id, calc)));
	}

	/** *New* in `group` (null: not grouped); the row made has its title edited once it shows. */
	let pendingTitle = $state<string | null>(null);
	function add(group: Group | null, parent?: string): void {
		if (readonly) return;
		pendingTitle = parent !== undefined && sub !== null ? sub.add(parent, group) : onadd(group);
	}
	$effect(() => {
		const id = pendingTitle;
		if (id === null) return;
		const line = lines.findIndex((l) => l.kind === 'row' && l.row.id === id && l.sub?.dimmed !== true);
		if (line < 0) return;
		untrack(() => (pendingTitle = null));
		const col = Math.max(0, columns.findIndex((c) => c.field.type === 'title'));
		void tick().then(() => {
			if (columns[col]?.field.type === 'title') startEdit({ line, col });
			else focusAt({ line, col });
		});
	});

	// ---- Widths --------------------------------------------------------------------------------------------------------

	let drag = $state<{ col: number; width: number } | null>(null);
	const colStyle = $derived(columns.map((c, i) => `--cw${i}:${drag !== null && drag.col === i ? drag.width : c.width}px`).join(';'));
	const clampWidth = (w: number): number => Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, w));

	/** A drag of column `col`'s edge: the column follows the pointer, one width is written at the drop; a drag under 2 px
	 * or a cancelled one writes nothing. */
	function resize(col: number, event: PointerEvent, header: HTMLElement): void {
		const c = columns[col];
		const e = edit;
		if (event.button !== 0 || c === undefined || e === null || !shaping) return;
		event.preventDefault();
		event.stopPropagation();
		const x0 = event.clientX;
		const w0 = header.offsetWidth;
		let width = w0;
		const move = (ev: PointerEvent): void => {
			width = clampWidth(w0 + ev.clientX - x0);
			drag = { col, width };
		};
		const end = (store: boolean) => (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
			document.body.classList.remove('db-resizing');
			resizedAt = Date.now();
			drag = null;
			if (store && Math.abs(width - w0) >= 2) e.setWidth(view.id, c.field.id, Math.round(width));
		};
		const up = end(true);
		const cancel = end(false);
		document.body.classList.add('db-resizing');
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
	}

	/** A double click on column `col`'s edge: the column fits the widest of what is drawn in it. */
	function fit(col: number, header: HTMLElement): void {
		const c = columns[col];
		if (c === undefined || edit === null || !shaping || grid === undefined) return;
		const cells = [header, ...grid.querySelectorAll<HTMLElement>(`[data-cell][data-col="${col}"][data-prop="${CSS.escape(c.field.id)}"]`)];
		const was = cells.map((cell) => cell.style.width);
		for (const cell of cells) cell.style.width = 'max-content';
		const need = cells.reduce((most, cell) => Math.max(most, cell.getBoundingClientRect().width), 0);
		cells.forEach((cell, i) => (cell.style.width = was[i]));
		const width = clampWidth(Math.ceil(need));
		resizedAt = Date.now();
		if (width !== c.width) edit.setWidth(view.id, c.field.id, width);
	}

	// ---- Rows and columns moved --------------------------------------------------------------------------------------

	/** What the live region says. */
	let said = $state('');
	function say(text: string): void {
		// The same words twice are said twice: the region is emptied first.
		said = '';
		void tick().then(() => (said = text));
	}

	const moveScope = $derived<MoveScope>({ rows, groups: leaves, levels: groupLevels, sorted });
	/** Rows are dragged by their handle: not in the trash, nor where a sort stands and nothing is grouped. */
	const rowsMove = $derived(!readonly && (groups.length > 0 || !sorted || sub !== null));
	/** The row being dragged and its group, once the drag has begun. */
	let rowDrag = $state<{ row: Row; from: string | null } | null>(null);
	/** What ends the drag under way. */
	let endDrag: (() => void) | null = null;
	onDestroy(() => endDrag?.());

	/** Whether `row` of group `from` may land in group `to`. */
	function takes(row: Row, from: string | null, to: string): boolean {
		return groupLevels.length > 0 && refusalOf(moveScope, row, from, to, 'row') === undefined;
	}

	/** Hand the owner what moving `row` from `from` to `to` at `index` writes, nested under `parent` (null: the top level;
	 * absent: as it is) with the group's value in one step; answers what came of it. */
	function moveRow(row: Row, from: string | null, to: string | null, index: number | null, parent?: string | null): 'moved' | 'refused' | null {
		const move = rowMove(moveScope, row, from, to, index);
		if (move === 'refused') return move;
		const cells: Array<{ row: string; field: Field; value: Value | null }> = [];
		for (const cell of move?.cells ?? []) cells.push({ row: row.id, ...cell });
		const reparent = sub !== null && parent !== undefined && (sub.tree.parent.get(row.id) ?? null) !== parent;
		if (reparent && sub !== null && parent !== undefined) {
			if (parent !== null && !mayParent(sub.tree, row.id, parent)) return 'refused';
			cells.push({ row: row.id, field: sub.field, value: parentValue(parent) });
		}
		if (cells.length === 0 && move?.after === undefined) return null;
		if (cells.length > 0) onset(cells);
		if (move?.after !== undefined) onplace(row.id, move.after);
		if (reparent && parent !== null && parent !== undefined) sub?.toggle(parent, true);
		return 'moved';
	}

	/** A press on the handle of row line `line`: a drag past 5 px, else the row's menu. */
	function handleDown(line: Line & { kind: 'row' }, event: PointerEvent): void {
		const handle = event.currentTarget as HTMLElement;
		const el = grid;
		const b = body;
		if (!rowsMove || el === undefined || b === undefined) return;
		endDrag?.();
		const { row, group: from } = line;
		endDrag = dragItem<RowTarget | null>(event, {
			ghost: row.title === '' ? words.untitled : row.title,
			scroller: win.scroller,
			locate: (_x, y) => {
				if (rowDrag === null) rowDrag = { row, from };
				return locateRow(
					{ body: b, clip: el, inset: ontick === undefined ? 26 : 48, lines, keyIndex, rows, groups: leaves, sorted, takes: (to) => takes(row, from, to), tree: sub?.tree },
					row,
					y
				);
			},
			drop: (target) => {
				if (target !== null) moveRow(row, from, target.group, target.index, target.parent);
			},
			click: () => openRowMenu(row.id, handle)
		});
		onDragEnd(() => {
			rowDrag = null;
			endDrag = null;
		});
	}

	/** A row moved by the keys, to be focused at column `col` once drawn: in group `group`, or on its heading when the
	 * group is folded. */
	let pendingRow = $state<{ row: string; group: string | null; col: number } | null>(null);
	$effect(() => {
		const p = pendingRow;
		if (p === null) return;
		const key = p.group === null ? `r:${p.row}` : `g:${p.group}:r:${p.row}`;
		const found = keyIndex.get(key) ?? headOf(p.group);
		if (found === undefined) return;
		untrack(() => (pendingRow = null));
		const col = lines[found]?.kind === 'row' ? p.col : 0;
		void tick().then(() => focusAt({ line: found, col }));
	});

	/** Alt+Shift+↑ or ↓ on a cell of row line `line`: the row one place up or down, or into the next group. */
	function keyMoveRow(line: Line & { kind: 'row' }, col: number, dir: -1 | 1): void {
		const step = rowStep(moveScope, line.row, line.group, dir);
		if (step === null) return;
		const done = moveRow(line.row, line.group, step.to, step.index);
		if (done === 'refused') say(refusalOf(moveScope, line.row, line.group, step.to ?? '', 'row') ?? m.db_row_drop_none());
		if (done !== 'moved') return;
		pendingRow = { row: line.row.id, group: step.to, col };
		const group = step.to === null ? undefined : leaves.find((g) => g.key === step.to);
		if (group === undefined) say(m.db_row_moved_place({ n: (step.index ?? 0) + 1, count: rows.length }));
		else if (step.to !== line.group) say(m.db_board_moved({ group: leafLabel(group, groupFields) }));
		else say(m.db_board_moved_place({ n: (step.index ?? 0) + 1, count: group.rows.length, group: leafLabel(group, groupFields) }));
	}

	/** Columns move by their header: not in the trash, not on a locked database. */
	const columnsMove = $derived(shaping);

	/** What column `prop` is placed after among all the view's columns, the hidden ones too, when it stands right
	 * before shown column `ref` (`after`: right after it); null: first. */
	function columnAfter(prop: string, ref: string, after: boolean): string | null {
		if (after) return ref;
		const order = view.columns.map((c) => c.prop).filter((p) => p !== prop);
		return order[order.indexOf(ref) - 1] ?? null;
	}

	/** Where column `prop` stands now: the column it is after, as `columnAfter` says it. */
	function columnStands(prop: string): string | null {
		const order = view.columns.map((c) => c.prop);
		return order[order.indexOf(prop) - 1] ?? null;
	}

	/** A press on header `col`: a drag past 5 px moves the column, else the property's menu. */
	function headerDown(col: number, event: PointerEvent, header: HTMLElement): void {
		const c = columns[col];
		const e = edit;
		const el = grid;
		if (!columnsMove || c === undefined || e === null || el === undefined) return;
		if (event.target instanceof Element && event.target.closest('[data-rz]') !== null) return;
		const prop = c.field.id;
		endDrag?.();
		endDrag = dragItem<string | null>(event, {
			ghost: fieldName(c.field),
			across: el,
			locate: (x) => {
				const heads = Array.from(el.querySelectorAll<HTMLElement>('[role="columnheader"][data-prop]'));
				let ref = heads.at(-1);
				let after = true;
				for (const h of heads) {
					const box = h.getBoundingClientRect();
					if (x < box.left + box.width / 2) {
						ref = h;
						after = false;
						break;
					}
				}
				const refProp = ref?.dataset.prop;
				if (ref === undefined || refProp === undefined) return null;
				const to = columnAfter(prop, refProp, after);
				if (refProp === prop || to === columnStands(prop)) return { target: null };
				const box = ref.getBoundingClientRect();
				const grid = el.getBoundingClientRect();
				const height = Math.max(box.height, Math.min(grid.bottom, window.innerHeight) - box.top);
				return { target: to, line: new DOMRect((after ? box.right : box.left) - 1, box.top, 3, height) };
			},
			drop: (to) => void e.moveColumn(view.id, prop, to),
			click: () => openHeader(col, header)
		});
		onDragEnd(() => (endDrag = null));
		header.focus({ preventScroll: true });
	}

	/** Alt+Shift+← or → on header `col`: the column one place left or right among those shown, the focus with it. */
	function keyMoveColumn(col: number, dir: -1 | 1): void {
		const c = columns[col];
		const next = columns[col + dir];
		if (!columnsMove || edit === null || c === undefined || next === undefined) return;
		const prop = c.field.id;
		if (!edit.moveColumn(view.id, prop, columnAfter(prop, next.field.id, dir > 0))) return;
		say(m.db_col_moved({ name: fieldName(c.field), n: col + dir + 1, count: columns.length }));
		void tick().then(() => {
			const at = columns.findIndex((x) => x.field.id === prop);
			if (at >= 0) focusAt({ line: -1, col: at });
		});
	}

	// ---- Events of the grid ------------------------------------------------------------------------------------------

	/** The cell `target` is, when it is a cell of this grid itself. */
	function cellOf(target: EventTarget | null): HTMLElement | null {
		if (!(target instanceof HTMLElement) || !target.hasAttribute('data-cell')) return null;
		return grid?.contains(target) === true ? target : null;
	}

	/** Alt+→ or Alt+← (`right`) on the title of a nested row: opens or folds it; with `shift`, moves it under the row
	 * above at its level or out to its parent's level, the focus with it. False when the key is none of this table's. */
	function subKey(pos: GridAt, right: boolean, shift: boolean): boolean {
		const l = lines[pos.line];
		if (sub === null || l?.kind !== 'row' || l.sub === undefined || columns[pos.col]?.field.type !== 'title') return false;
		if (!shift) {
			if (l.sub.children > 0 && l.sub.open !== right && !l.sub.dimmed) sub.toggle(l.row.id, right);
			return true;
		}
		if (readonly || l.sub.dimmed) return true;
		const to = keyParent(sub.tree, l.row.id, right ? 'in' : 'out', lines, pos.line);
		if (to === null) return true;
		onset([{ row: l.row.id, field: sub.field, value: parentValue(to.parent) }]);
		if (to.parent !== null) sub.toggle(to.parent, true);
		if (to.after !== undefined && !sorted) onplace(l.row.id, to.after);
		const parent = to.parent;
		if (parent === null) say(m.db_sub_moved_top());
		else {
			const drawn = lines.find((one): one is Line & { kind: 'row' } => one.kind === 'row' && one.row.id === parent);
			const name = (byId.get(parent) ?? drawn?.row)?.title ?? '';
			say(m.db_sub_moved_in({ name: name === '' ? words.untitled : name }));
		}
		pendingRow = { row: l.row.id, group: l.group, col: pos.col };
		return true;
	}

	function onKeydown(event: KeyboardEvent): void {
		const cell = cellOf(event.target);
		if (cell === null) return;
		const pos = posOf(cell);
		if (pos === null) return;
		const here: GridAt = cell.dataset.line === activeKey ? { line: pos.line, col: at.col } : pos;
		const line = pos.line < 0 ? undefined : lines[pos.line];
		const row = rowLine(pos.line);
		const field = row === undefined ? undefined : columns[pos.col]?.field;
		// A key of an input method's composition begins an edit, and the composition goes on in the editor.
		if (event.isComposing || event.keyCode === 229) {
			if (row !== undefined) startEdit(pos);
			return;
		}
		// AltGr types characters and reads as Ctrl+Alt on Windows: it is neither here.
		const altGraph = event.getModifierState('AltGraph');
		const ctrl = !altGraph && (event.ctrlKey || event.metaKey);
		// Nested, Alt+→ and Alt+← on a title open and fold its row; with Shift they move it under the row above and out.
		const sideways = event.altKey && !altGraph && !ctrl && (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
		const nested = sideways ? subKey(pos, event.key === 'ArrowRight', event.shiftKey) : false;
		if (nested) {
			event.preventDefault();
			return;
		}
		// Alt+Shift+arrows move the row of a cell up and down, a header's column left and right.
		if (event.altKey && event.shiftKey && !altGraph && !ctrl && event.key.startsWith('Arrow')) {
			const dir = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
			const across = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
			if (across ? pos.line >= 0 : row === undefined) return;
			event.preventDefault();
			if (across) keyMoveColumn(pos.col, dir);
			else if (row !== undefined && rowsMove) keyMoveRow(row, pos.col, dir);
			return;
		}
		if (event.altKey && !altGraph) return;
		// Shift+Space ticks the row of the cell.
		if (row !== undefined && ontick !== undefined && event.shiftKey && !ctrl && event.key === ' ') {
			event.preventDefault();
			tickRow(row.row.id, false);
			return;
		}
		// Copy, cut and paste go to the focused cell: the selection is brought into it, so their events are fired there.
		const letter = event.key.toLowerCase();
		if (ctrl && row !== undefined && (letter === 'c' || letter === 'x' || letter === 'v')) {
			const selection = document.getSelection();
			if (selection !== null && !cell.contains(selection.anchorNode)) selection.collapse(cell, 0);
			return;
		}
		// Shift with an arrow, Home or End grows the range from a row's cell; Ctrl+A takes the column, then all.
		if (row !== undefined && event.shiftKey && rangeKey(pos, event.key, ctrl)) {
			event.preventDefault();
			return;
		}
		if (row !== undefined && ctrl && !event.shiftKey && letter === 'a') {
			event.preventDefault();
			rangeAll(pos);
			return;
		}
		if (event.key === 'Escape' && range !== null) {
			event.preventDefault();
			anchor = null;
			return;
		}
		if (!(ctrl && event.key === 'Tab')) {
			const move = moveFor(shape, here, { key: event.key, ctrl, shift: event.shiftKey });
			if (move === 'out') return;
			if (move !== null) {
				event.preventDefault();
				anchor = null;
				focusAt(move);
				return;
			}
		}
		if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
			if (row === undefined) return;
			event.preventDefault();
			openRowMenu(row.row.id, cell, field?.id);
			return;
		}
		const press = event.key === 'Enter' || event.key === ' ';
		if (pos.line < 0) {
			if (press) {
				event.preventDefault();
				openHeader(pos.col, cell);
			}
			return;
		}
		if (line?.kind === 'head') {
			if (press) {
				event.preventDefault();
				onfold(line.group.key, !line.folded);
			}
			return;
		}
		if (line?.kind === 'add') {
			if (press) {
				event.preventDefault();
				add(line.group, line.parent);
			}
			return;
		}
		if (line?.kind === 'foot') {
			if (press) {
				event.preventDefault();
				openCalc(pos.col, cell);
			}
			return;
		}
		if (row === undefined || field === undefined) return;
		if (event.key === 'Enter' && ctrl) {
			event.preventDefault();
			onopen(row.row.id);
			return;
		}
		if (ctrl) return;
		// a button's cell presses its button (D-071)
		if (press && field.type === 'button') {
			event.preventDefault();
			cell.querySelector<HTMLButtonElement>('[data-db-button]')?.click();
			return;
		}
		if (event.key === 'Enter' || event.key === 'F2') {
			event.preventDefault();
			if (readonly && field.type === 'title' && event.key === 'Enter') onopen(row.row.id);
			else startEdit(pos);
			return;
		}
		if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			if (range === null) clear(row.row, field);
			else clearRange();
			return;
		}
		if (event.key === ' ' && field.type === 'checkbox') {
			event.preventDefault();
			if (!readonly) startEdit(pos);
			return;
		}
		// A character typed begins an edit with it: the editor takes the focus before the character lands.
		if (event.key.length !== 1) return;
		const began = field.type !== 'checkbox' && startEdit(pos);
		if (!began && event.key === ' ') event.preventDefault();
	}

	/** The press just ended made a range: its click begins no edit. */
	let ranged = false;

	/** A press on a row's cell: with Shift, the range from the focused cell to it; else the range goes, and a drag from
	 * it to another cell makes one. */
	function onPointerdown(event: PointerEvent): void {
		ranged = false;
		const target = event.target as Element;
		if (event.button !== 0 || target.closest('a, button, input, [data-rz]') !== null) return;
		const el = cellOf(target.closest('[data-cell]'));
		const pos = el === null ? null : posOf(el);
		if (pos === null || rowLine(pos.line) === undefined) return;
		if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			ranged = true;
			extendTo(inside && rowLine(at.line) !== undefined ? at : pos, pos);
			return;
		}
		anchor = null;
		watchDrag(pos);
	}

	/** Follow a press begun on the cell at `start`: once it reaches another row's cell the range runs from `start` to
	 * there, until it is let go. */
	function watchDrag(start: GridAt): void {
		const move = (ev: PointerEvent): void => {
			if ((ev.buttons & 1) === 0) {
				stop();
				return;
			}
			const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-cell]') ?? null;
			const el = cellOf(over);
			const pos = el === null ? null : posOf(el);
			if (pos === null || rowLine(pos.line) === undefined) return;
			const same = pos.line === start.line && cellAt(shape, pos) === cellAt(shape, start);
			if (same && !ranged) return;
			ranged = true;
			if (anchor === null) anchor = endAt(start);
			if (keyIndex.get(active.key) !== pos.line || cellAt(shape, at) !== cellAt(shape, pos)) focusAt(pos, { preventScroll: true });
		};
		const stop = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', stop);
			window.removeEventListener('pointercancel', stop);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', stop);
		window.addEventListener('pointercancel', stop);
	}

	function onClick(event: MouseEvent): void {
		const target = event.target as Element;
		if (target.closest('a, button, input, [data-rz]') !== null) return;
		if (ranged || event.shiftKey) {
			ranged = false;
			return;
		}
		const cell = target.closest<HTMLElement>('[data-cell]');
		if (cell === null || grid?.contains(cell) !== true) return;
		const pos = posOf(cell);
		if (pos === null) return;
		if (pos.line < 0) {
			// A header that moves opens its menu on its press without a drag (`headerDown`); a screen reader's own click,
			// which no pointer made (`detail` 0), opens it here.
			if (columnsMove && event.detail !== 0 && columns[pos.col] !== undefined) return;
			if (Date.now() - resizedAt > 300) openHeader(pos.col, cell);
			return;
		}
		const line = lines[pos.line];
		if (line?.kind === 'foot') {
			openCalc(pos.col, cell);
			return;
		}
		if (line?.kind !== 'row') return;
		if (readonly) {
			if (columns[pos.col]?.field.type === 'title') onopen(line.row.id);
			return;
		}
		startEdit(pos);
	}

	function onDblclick(event: MouseEvent): void {
		const cell = cellOf((event.target as Element).closest('[data-cell]'));
		if (cell === null || editing !== null) return;
		const pos = posOf(cell);
		const field = pos === null ? undefined : columns[pos.col]?.field;
		if (pos === null || field === undefined || field.type === 'checkbox' || rowLine(pos.line) === undefined) return;
		startEdit(pos);
	}

	function onContextmenu(event: MouseEvent): void {
		const target = event.target as Element;
		const rowEl = target.closest<HTMLElement>('[data-row]');
		if (rowEl === null || grid?.contains(rowEl) !== true) return;
		event.preventDefault();
		const prop = target.closest<HTMLElement>('[data-cell]')?.dataset.prop;
		openRowMenu(rowEl.dataset.row ?? '', { x: event.clientX, y: event.clientY }, prop);
	}

	/** The row and the field of the focused cell, when it is a row's and no editor stands. */
	function focusedCell(): { row: Row; field: Field } | null {
		const cell = cellOf(document.activeElement);
		const pos = cell === null ? null : posOf(cell);
		if (pos === null || editing !== null) return null;
		const line = rowLine(pos.line);
		const field = columns[pos.col]?.field;
		return line === undefined || field === undefined ? null : { row: line.row, field };
	}

	/** A copy or a cut of the range, or of the focused cell's shown text; a cut then clears what it copied. */
	function onCopy(event: ClipboardEvent, cut = false): void {
		const at = focusedCell();
		const selection = document.getSelection();
		if (at === null || event.clipboardData === null) return;
		if (selection !== null && !selection.isCollapsed && grid?.contains(selection.anchorNode) === true) return;
		event.preventDefault();
		if (range === null) event.clipboardData.setData('text/plain', shown(at.field, at.row, words));
		else copyRange(event.clipboardData);
		if (!cut || readonly) return;
		if (range === null) clear(at.row, at.field);
		else clearRange();
	}

	const files = rowFiles();

	function onPaste(event: ClipboardEvent): void {
		const at = focusedCell();
		if (at === null || event.clipboardData === null) return;
		event.preventDefault();
		if (readonly) return;
		// Files pasted into one cell of a row's files are uploaded into it; text goes as text.
		const pasted = filesIn(event.clipboardData);
		if (pasted.length > 0 && range === null && files?.takes(at.row.id, at.field.id) === true) {
			files.add(at.row.id, at.field.id, pasted);
			return;
		}
		pasteGrid(clipGrid(event.clipboardData.getData('text/html'), event.clipboardData.getData('text/plain')));
	}

	function onFocusin(event: FocusEvent): void {
		inside = true;
		const cell = cellOf(event.target);
		const pos = cell === null ? null : posOf(cell);
		if (cell === null || pos === null) return;
		if (cell.dataset.line === activeKey && cellAt(shape, at) === pos.col) return;
		active = { key: cell.dataset.line ?? '', col: pos.col, index: pos.line };
	}

	function onFocusout(event: FocusEvent): void {
		const to = event.relatedTarget;
		if (!(to instanceof Node) || root?.contains(to) !== true) inside = false;
	}

	// Links in cells are not Tab stops: the grid is one.
	$effect(() => {
		void items;
		for (const a of body?.querySelectorAll<HTMLElement>('a[href]:not([tabindex])') ?? []) a.tabIndex = -1;
	});

	const label = $derived(view.name === '' ? kindLabel(view.kind) : view.name);
</script>

<div class="dbt" bind:this={root}>
	<div
		bind:this={grid}
		class="grid"
		class:wrap={columns.some((c) => c.wrap)}
		class:shaping
		class:ticks={ontick !== undefined}
		class:ticking={ticked.size > 0}
		role={sub === null ? 'grid' : 'treegrid'}
		aria-label={label}
		aria-rowcount={lines.length + 1}
		aria-colcount={columns.length + (shaping ? 1 : 0)}
		aria-readonly={readonly ? 'true' : undefined}
		style={colStyle}
		tabindex="-1"
		aria-multiselectable="true"
		onkeydown={onKeydown}
		onpointerdown={onPointerdown}
		onclick={onClick}
		ondblclick={onDblclick}
		oncontextmenu={onContextmenu}
		oncopy={(event) => onCopy(event)}
		oncut={(event) => onCopy(event, true)}
		onpaste={onPaste}
		onfocusin={onFocusin}
		onfocusout={onFocusout}
	>
		<TableHead
			{columns}
			sorts={view.sorts}
			active={activeKey === 'header' ? activeCell : -1}
			plus={shaping}
			resizable={shaping}
			onresize={resize}
			onfit={fit}
			movable={columnsMove}
			ondrag={headerDown}
			tick={tickHead}
			ontickall={tickAll}
			fault={words.fault}
		/>
		<div class="body" role="rowgroup" bind:this={body}>
			{#each items as item (item.key)}
				{#if item.kind === 'gap'}
					<div class="gap" style:height={`${item.height}px`} aria-hidden="true"></div>
				{:else}
					{@const line = item.line}
					{@const mine = item.key === activeKey}
					{@const refuses = rowDrag !== null && line.kind === 'head' && groupLevels.length > 0 && !takes(rowDrag.row, rowDrag.from, line.group.key)}
					{@const subRefuses = rowDrag !== null && sub !== null && line.kind === 'row' && !mayParent(sub.tree, rowDrag.row.id, line.row.id)}
					<div
						class="ln"
						role="none"
						data-chunk={item.chunk}
						data-key={item.key}
						data-refuses={refuses || subRefuses ? '' : undefined}
						title={refuses && rowDrag !== null ? refusalOf(moveScope, rowDrag.row, rowDrag.from, line.group.key, 'row') : subRefuses ? m.db_sub_refused() : undefined}
					>
						{#if line.kind === 'row'}
							<TableRow
								{line}
								{columns}
								{words}
								index={item.index + 2}
								active={mine ? activeCell : -1}
								sel={selOf(item.index)}
								editing={editing !== null && editing.key === line.key ? editing.col : -1}
								faults={unstored?.get(line.row.id)}
								{readonly}
								idBase={uid}
								movable={rowsMove && line.sub?.dimmed !== true}
								onrowmenu={(row, anchor) => openRowMenu(row, anchor)}
								onhandle={(event) => handleDown(line, event)}
								{onopen}
								onfault={(row, prop, anchor) => (faultAt = { row, prop, anchor })}
								ticked={ontick === undefined || line.sub?.dimmed === true ? null : ticked.has(line.row.id)}
								ontick={(run) => tickRow(line.row.id, run)}
								ontoggle={sub === null ? undefined : (open) => sub?.toggle(line.row.id, open)}
							/>
						{:else if line.kind === 'head'}
							<GroupHead {line} field={groupFields[line.depth ?? 0]} {words} index={item.index + 2} span={columns.length} active={mine} {onfold} />
						{:else if line.kind === 'foot'}
							<CalcFoot {line} {columns} {database} {words} index={item.index + 2} active={mine ? activeCell : -1} pickable={shaping} />
						{:else}
							<div role="row" class="tr note" aria-rowindex={item.index + 2}>
								<div class="gut" role="none"></div>
								<div
									role="gridcell"
									class="nc"
									class:empty={line.kind === 'empty'}
									tabindex={mine ? 0 : -1}
									aria-colspan={Math.max(1, columns.length)}
									aria-colindex={1}
									data-cell
									data-line={line.key}
									data-col={0}
								>
									{#if line.kind === 'empty'}
										{total > 0 ? m.db_rows_no_match() : m.db_rows_none()}
									{:else if line.parent !== undefined}
										{@const parent = line.parent}
										{@const named = byId.get(parent)?.title ?? ''}
										<button
											type="button"
											class="add sub-add"
											tabindex="-1"
											style:--sd={line.depth ?? 1}
											aria-label={m.db_sub_new_in({ name: named === '' ? words.untitled : named })}
											onclick={() => add(line.group, parent)}
											data-sub-add>+ {m.db_sub_new()}</button
										>
									{:else}
										{@const group = line.group}
										<button
											type="button"
											class="add"
											tabindex="-1"
											aria-label={group === null ? m.db_new() : m.db_new_in({ name: leafLabel(group, groupFields) })}
											onclick={() => add(group)}>+ {m.db_new()}</button
										>
									{/if}
								</div>
							</div>
						{/if}
					</div>
				{/if}
			{/each}
		</div>
	</div>
	{#if !anyCalc}
		<p class="count">{m.db_count({ n: new Intl.NumberFormat(words.locale).format(rows.length) })}</p>
	{/if}
	<div class="sr-only" aria-live="polite" data-table-said>{said}</div>
	{#if editing !== null && ask !== null && editAnchor !== null && editRow !== undefined && editField !== undefined}
		{#key editing.seq}
			<CellEditor bind:this={cellEditor} {ask} anchor={editAnchor} {ondeleted} />
		{/key}
	{/if}
</div>

{#if propMenu !== null}
	<PropertyMenu
		bind:this={menuEl}
		{relations}
		{database}
		{view}
		{words}
		{members}
		sample={rows[0]}
		field={propMenu.field}
		edit={readonly ? null : edit}
		anchor={propMenu.anchor}
		{onsort}
		{onfilter}
		{ondeleted}
		onclose={() => (propMenu = null)}
		onopen={openPropMenu}
	/>
{/if}
{#if newProp !== null && edit !== null && !readonly}
	<NewProperty
		{edit}
		{relations}
		anchor={newProp}
		after={columns.at(-1)?.field.id}
		{view}
		onmade={(id, type) => {
			if (type === 'formula' || type === 'rollup' || type === 'button') openPropMenu(id);
		}}
		onclose={() => (newProp = null)}
	/>
{/if}
{#if faultAt !== null && faultWords !== null}
	{@const f = faultAt}
	<Popover
		bind:open={() => true, () => {}}
		onOpenChange={(next) => {
			if (!next) faultAt = null;
		}}
	>
		<PopoverContent class="db-pop" anchor={f.anchor} side="bottom" align="start" sideOffset={4} aria-label={m.db_cell_unstored({ fault: faultWords })}>
			<div class="fp" data-fault-pop>
				<p>{faultWords}</p>
				<div class="fa">
					<button
						type="button"
						onclick={() => {
							const { row, prop } = f;
							faultAt = null;
							onretry(row, prop);
						}}>{m.db_cell_retry()}</button
					>
					<button
						type="button"
						onclick={() => {
							const { row, prop } = f;
							faultAt = null;
							ongiveup(row, prop);
						}}>{m.db_cell_giveup()}</button
					>
				</div>
			</div>
		</PopoverContent>
	</Popover>
{/if}

<style>
	/* offidia's table (db-view-table.css, db-base.css, db-filter-group-calc.css). */
	.dbt {
		font-size: 14px;
		min-width: 0;
	}

	/* The gutter: the handle, and before it the tick where rows are ticked (offidia's `.db-ck`). */
	.grid {
		--gw: 26px;
		overflow-x: auto;
		margin-left: calc(-1 * var(--gw));
		padding-bottom: 2px;
		outline: none;
	}

	.grid.ticks {
		--gw: 48px;
	}

	.body {
		position: relative;
		overflow-anchor: none;
	}

	/* A row dragged over a group's heading: the group it lands in; one that takes no row is crossed by a dashed edge, not
	 * by a colour alone, and its title says why. */
	.ln:global([data-drop-on]) :global(.ghc) {
		background: var(--hover);
	}

	/* A row dragged onto another's middle goes under it: that row is marked; one it may not go under, dashed. */
	.ln:global([data-drop-on]) :global(.tr.row .td) {
		background: color-mix(in srgb, var(--accent) 16%, var(--bg));
	}

	.ln[data-refuses]:global([data-drop-on]) :global(.tr.row) {
		outline: 2px dashed var(--line);
		outline-offset: -2px;
		cursor: not-allowed;
	}

	.ln[data-refuses]:global([data-drop-on]) :global(.tr.row .td) {
		background: none;
	}

	.ln[data-refuses]:global([data-drop-on]) :global(.ghc) {
		background: none;
		outline: 2px dashed var(--line);
		outline-offset: -2px;
		cursor: not-allowed;
	}

	.gap {
		width: 1px;
	}

	.ln {
		width: fit-content;
		min-width: 100%;
	}

	.grid :global(.tr) {
		display: flex;
		position: relative;
		width: fit-content;
		min-width: 100%;
	}

	.grid :global(.tr.head) {
		color: var(--muted);
	}

	.grid :global(.tr.head::after) {
		content: '';
		flex: 1;
		border-bottom: 1px solid var(--line);
	}

	.grid :global(.gut) {
		flex: none;
		display: flex;
		justify-content: flex-end;
		width: var(--gw);
		position: sticky;
		left: 0;
		z-index: 3;
		background: var(--bg);
	}

	.grid :global(:is(.th, .td)) {
		flex: none;
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 34px;
		padding: 5px 8px;
		line-height: 22px;
		border-right: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
		position: relative;
		min-width: 0;
		outline: none;
	}

	.grid :global(.tr > :is(.th, .td):last-child) {
		border-right: 0;
	}

	.grid :global(.th) {
		white-space: nowrap;
		user-select: none;
		cursor: pointer;
	}

	.grid :global(.th:hover) {
		background: var(--hover);
	}

	.grid :global(.th .pi) {
		display: inline-flex;
		flex: none;
		color: var(--faint);
	}

	.grid :global(.th .pn) {
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}

	.grid :global(.th.add) {
		width: 44px;
		border-right: 0;
		justify-content: center;
		color: var(--faint);
	}

	.grid :global(.th .rz) {
		position: absolute;
		right: -4px;
		top: 0;
		bottom: 0;
		width: 8px;
		cursor: col-resize;
		z-index: 2;
	}

	.grid :global(.th .rz:hover) {
		background: var(--accent);
		opacity: 0.45;
	}

	:global(body.db-resizing),
	:global(body.db-resizing *) {
		cursor: col-resize !important;
		user-select: none !important;
	}

	.grid :global(.td) {
		overflow: hidden;
		white-space: nowrap;
		user-select: none;
	}

	.grid:not(.wrap) :global(.tr.row > .td) {
		height: 34px;
	}

	.grid :global(.td.wrapped) {
		align-items: flex-start;
		white-space: normal;
		overflow-wrap: anywhere;
	}

	.grid :global(.td:not([aria-readonly]):hover) {
		background: var(--hover);
	}

	.grid :global(:is(.th, .td, .tf, .ghc, .nc):focus) {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.grid :global(.td.editing) {
		box-shadow: inset 0 0 0 2px var(--accent);
		background: var(--bg);
	}

	.grid :global(.td.title) {
		font-weight: 500;
	}

	/* A range of cells (offidia's `.csel`): filled, its edge drawn round it, so it reads by its shape too. */
	.grid :global(.td.sel),
	.grid :global(.td.sel:not([aria-readonly]):hover) {
		background: var(--sel);
	}

	.grid :global(.td.sel::after) {
		content: '';
		position: absolute;
		inset: 0;
		border: 0 solid var(--accent);
		pointer-events: none;
		z-index: 1;
	}

	.grid :global(.td.sel.st::after) {
		border-top-width: 2px;
	}

	.grid :global(.td.sel.sb::after) {
		border-bottom-width: 2px;
	}

	.grid :global(.td.sel.sl::after) {
		border-left-width: 2px;
	}

	.grid :global(.td.sel.sr::after) {
		border-right-width: 2px;
	}

	.grid :global(.td.t-number) {
		justify-content: flex-end;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	/* *Open* stands on the title's line, the title cut before it while the row is pointed at. */
	.grid :global(.td .open) {
		flex: none;
		margin-left: auto;
		display: none;
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		font-size: 12px;
		line-height: 20px;
		padding: 0 6px;
		color: var(--muted);
		cursor: pointer;
		font-weight: 400;
	}

	.grid :global(.tr:hover .td .open) {
		display: block;
	}

	.grid :global(.td .open:hover) {
		background: var(--hover);
	}

	/* A cell not stored: a mark by its shape, not its colour alone. */
	.grid :global(.td .fault) {
		flex: none;
		margin-left: auto;
		display: inline-grid;
		place-items: center;
		width: 22px;
		height: 22px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--danger);
		cursor: pointer;
	}

	.grid :global(.td .fault:hover) {
		background: var(--hover);
	}

	.grid :global(.td.unstored) {
		box-shadow: inset 0 -2px 0 var(--danger);
	}

	.grid :global(.rh) {
		display: grid;
		place-items: center;
		flex: none;
		width: 26px;
		height: 100%;
		padding: 0;
		border: 0;
		background: none;
		color: transparent;
		cursor: pointer;
		font-size: 12px;
		letter-spacing: -2px;
		border-radius: 4px;
		user-select: none;
	}

	.grid :global(.tr:hover .rh) {
		color: var(--faint);
	}

	.grid :global(.rh:hover) {
		background: var(--hover);
	}

	/* A row's tick: on hover, on the focused row, while any row is ticked, and checked. */
	.grid :global(.ck) {
		flex: none;
		align-self: center;
		width: 14px;
		height: 14px;
		margin: 0 4px;
		accent-color: var(--accent);
		cursor: pointer;
		opacity: 0;
	}

	.grid :global(:is(.tr:hover, .tr:focus-within) .ck),
	.grid.ticking :global(.ck),
	.grid :global(.ck:checked),
	.grid :global(.ck:indeterminate) {
		opacity: 1;
	}

	.grid :global(.tr.ticked > .td),
	.grid :global(.tr.ticked > .td:not([aria-readonly]):hover) {
		background: var(--sel);
	}

	/* A group's heading: it stays in view when the table scrolls sideways. */
	.grid :global(.tr.gh) {
		min-width: 0;
	}

	.grid :global(.ghc) {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 12px 0 4px;
		position: sticky;
		left: var(--gw);
		font-weight: 500;
		outline: none;
		border-radius: 4px;
	}

	.grid :global(.ghc .tg) {
		display: inline-grid;
		place-items: center;
		width: 22px;
		height: 22px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}

	.grid :global(.ghc .tg:hover) {
		background: var(--hover);
		color: var(--fg);
	}

	.grid :global(.ghc .gl.faint),
	.grid :global(.ghc .cnt) {
		color: var(--faint);
	}

	.grid :global(.ghc .cnt) {
		font-size: 13px;
		font-weight: 400;
	}

	.grid :global(.tr.note) {
		min-width: 0;
	}

	.grid :global(.nc) {
		position: sticky;
		left: var(--gw);
		outline: none;
		border-radius: 4px;
	}

	.grid :global(.nc.empty) {
		padding: 14px 8px;
		color: var(--faint);
	}

	.grid :global(.nc .add) {
		border: 0;
		background: none;
		color: var(--faint);
		padding: 6px 8px;
		cursor: pointer;
		border-radius: 4px;
		user-select: none;
		font: inherit;
	}

	.grid :global(.nc .add:hover) {
		background: var(--hover);
		color: var(--muted);
	}

	/* offidia's `.db-sub-add`: under the children it adds to, at their depth. */
	.grid :global(.nc .add.sub-add) {
		padding-left: calc(8px + var(--sd, 1) * 18px + 22px);
		font-size: 13px;
	}

	.grid :global(.tf) {
		flex: none;
		min-height: 32px;
		padding: 6px 8px;
		text-align: right;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 13px;
		color: var(--muted);
		user-select: none;
		outline: none;
	}

	.grid :global(.tr.calc.grp .tf) {
		min-height: 28px;
		padding: 3px 8px;
	}

	.grid :global(.tf .cl) {
		color: var(--faint);
		font-size: 11px;
		margin-right: 6px;
	}

	.grid :global(.tf b) {
		font-weight: 500;
		color: var(--fg);
		font-variant-numeric: tabular-nums;
	}

	.grid :global(.tf .ch) {
		color: var(--faint);
		opacity: 0;
	}

	.grid :global(.tr.calc:hover .tf .ch),
	.grid :global(.tf:focus .ch) {
		opacity: 1;
	}

	.grid :global(.tf.pick) {
		cursor: pointer;
	}

	.grid :global(.tf.pick:hover) {
		background: var(--hover);
	}

	.count {
		margin: 0;
		font-size: 12px;
		color: var(--faint);
		padding: 6px 8px;
	}

	.fp {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		max-width: 320px;
		font-size: 13px;
	}

	.fp p {
		margin: 0;
		color: var(--danger);
	}

	.fa {
		display: flex;
		gap: 6px;
	}

	.fa button {
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		padding: 2px 10px;
		cursor: pointer;
		font: inherit;
	}

	.fa button:hover {
		background: var(--hover);
	}

	@media print {
		.grid :global(:is(.rh, .ck, .open, .tf .ch, .ghc .tg, .nc .add)) {
			display: none !important;
		}
	}
</style>
