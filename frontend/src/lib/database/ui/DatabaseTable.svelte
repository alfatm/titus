<!--
	The table of a database (offidia's `tableView`, db-view-table.css): the header with each property's mark and name, a
	press opening its menu and `+` a new property; a row a line, its handle in a gutter that stays put when the table
	scrolls sideways, *Open* over the title; when grouped, each group's heading that folds, its rows, its calculations
	and its *New*; the calculations of all, or the count when none shows. It shows what it is given and calls back: the
	owner searches, filters, sorts, groups and stores.

	Long tables: the lines are cut into chunks and only those near the scroller's window are drawn, each other run of
	chunks standing as a gap of its height; a chunk drawn once keeps its measured height, and one above the window that
	changes moves the scroller by as much. The line holding the focus or an editor is always drawn. Printing draws all.

	The keyboard is a grid's (one Tab stop, arrows, Home, End, PageUp, PageDown, Tab through the cells); Enter, F2, a
	press or typing begins an edit through `CellEditor`; Delete clears, Space ticks, Ctrl+C and Ctrl+V copy and paste one
	cell's text. In the trash (`readonly`) nothing is written and rows open; on a locked database (`edit: null`) rows and
	cells still change, the properties and the view do not.
-->
<script lang="ts">
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import type { DatabaseEdit } from '../edit';
	import type { Group } from '../group';
	import { COMPUTED_TYPES, WIDTH_MAX, WIDTH_MIN, fieldOf } from '../types';
	import type { Database, Field, Option, Property, ReadWords, Row, Sort, Value, View } from '../types';
	import { parseValue, rowValue, sameValue, shown } from '../values';
	import { nextOptionColor, typedCell } from './cell-ask';
	import type { CellAsk, CloseTo } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import { fieldName, kindLabel, typeLabel } from './labels';
	import { calcEntries } from './menus';
	import NewProperty from './NewProperty.svelte';
	import PropertyMenu from './PropertyMenu.svelte';
	import CalcFoot from './table/CalcFoot.svelte';
	import { cellAt, moveFor } from './table/grid-keys';
	import type { GridAt, GridShape } from './table/grid-keys';
	import { groupLabel } from './table/group-label';
	import GroupHead from './table/GroupHead.svelte';
	import { LINE_HEIGHT, columnsOf, tableLines } from './table/lines';
	import type { Line, LineCache } from './table/lines';
	import { scrollerOf, windowOf } from './table/scroller';
	import TableHead from './table/TableHead.svelte';
	import TableRow from './table/TableRow.svelte';
	import { CHUNK, anchorShift, chunkCount, chunkHeights, chunkOf, chunkTops, chunksIn, drawnChunks, segments, widened } from './table/window';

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
	}

	let {
		database,
		view,
		rows,
		groups,
		total,
		words,
		members,
		edit,
		readonly = false,
		unstored,
		folded,
		onfold,
		onset,
		onadd,
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		onsort,
		onfilter,
		ondeleted,
		onhold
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
	const groupField = $derived(view.group === undefined ? undefined : fieldOf(database, view.group));
	const cache: LineCache = new Map();
	const lines = $derived(
		tableLines(rows, groups, folded, { add: !readonly, groupFoot: anyCalc, foot: anyCalc || shaping }, cache)
	);
	const keyIndex = $derived(new Map(lines.map((line, i) => [line.key, i])));
	const byId = $derived(new Map(rows.map((row) => [row.id, row])));

	/** The cells a line holds: one a column, or one spanning them. */
	function cellsOf(line: Line | undefined): number {
		return line !== undefined && (line.kind === 'row' || line.kind === 'foot') ? columns.length : 1;
	}

	/** Lines a page is: the window's height in rows. */
	let pageLines = $state(20);
	const shape: GridShape = $derived({
		lines: lines.length,
		header: Math.max(1, columns.length + (shaping ? 1 : 0)),
		cells: (line: number) => cellsOf(lines[line]),
		page: pageLines
	});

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

	// ---- Editing -----------------------------------------------------------------------------------------------------

	let editing = $state<{ key: string; row: string; prop: string; col: number; seq: number } | null>(null);
	let editSeq = 0;
	let editAnchor = $state<HTMLElement | null>(null);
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

	function askFor(e: { row: string; prop: string; seq: number }, first: Field): CellAsk {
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
			set: (value: Value | null) => onset([{ row: e.row, field: fieldOf(database, e.prop) ?? field, value }]),
			close: (to: CloseTo) => closeEditor(e.seq, to)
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
		const line = lines[at.line];
		return line?.kind === 'row' ? line.row.id : null;
	});
	let held: string | null = null;
	$effect(() => {
		const row = holdRow;
		if (row === held) return;
		held = row;
		untrack(() => onhold(row));
	});

	// ---- The window --------------------------------------------------------------------------------------------------

	const count = $derived(chunkCount(lines.length));
	const estimates = $derived.by(() => {
		const out = new Array<number>(count).fill(0);
		for (let i = 0; i < lines.length; i++) out[chunkOf(i)] += LINE_HEIGHT[lines[i].kind];
		return out;
	});
	/** Heights measured, by chunk: kept while the columns' layout stands. */
	const measured = new Map<number, number>();
	let measures = $state(0);
	let layoutKey = '';
	const heights = $derived.by(() => {
		void measures;
		for (const index of [...measured.keys()]) if (index >= count) measured.delete(index);
		return chunkHeights(estimates, measured);
	});
	let range = $state<{ first: number; last: number } | null>({ first: 0, last: 1 });
	let printing = $state(false);
	const pinned = $derived([
		...(at.line >= 0 ? [chunkOf(at.line)] : []),
		...(editLineIndex === undefined ? [] : [chunkOf(editLineIndex)])
	]);
	const drawn = $derived(drawnChunks(range, pinned, count, printing));

	type Item =
		| { kind: 'gap'; key: string; height: number }
		| { kind: 'line'; key: string; line: Line; index: number; chunk: number };
	/** Items made before, by key: one is used again while its line and place are the same. */
	let itemCache = new Map<string, Item & { kind: 'line' }>();
	const items: Item[] = $derived.by(() => {
		const out: Item[] = [];
		const next = new Map<string, Item & { kind: 'line' }>();
		for (const s of segments(heights, drawn)) {
			if (s.kind === 'gap') {
				out.push({ kind: 'gap', key: `gap:${s.first}`, height: s.height });
				continue;
			}
			const to = Math.min(lines.length, (s.index + 1) * CHUNK);
			for (let i = s.index * CHUNK; i < to; i++) {
				const line = lines[i];
				const was = itemCache.get(line.key);
				const item = was !== undefined && was.line === line && was.index === i ? was : { kind: 'line' as const, key: line.key, line, index: i, chunk: s.index };
				next.set(line.key, item);
				out.push(item);
			}
		}
		itemCache = next;
		return out;
	});

	let scroller: Element | null = null;
	/** Whether the scroller stood at its end when last scrolled: a change of heights keeps it there. */
	let atEnd = false;
	let frame = 0;

	/** The window in the table's own height, before it is widened. */
	function viewSpan(): { from: number; to: number } | null {
		if (!body || scroller === null) return null;
		const b = body.getBoundingClientRect();
		const w = windowOf(scroller);
		return { from: w.top - b.top, to: w.bottom - b.top };
	}

	/** Draw what is near the scroller's window now; the scroller is found again, as the page around the table may change. */
	function updateWindow(): void {
		if (!grid) return;
		scroller = scrollerOf(grid);
		const span = viewSpan();
		if (span === null) return;
		pageLines = Math.max(1, Math.floor((span.to - span.from) / LINE_HEIGHT.row) - 1);
		const wide = widened(span.from, span.to, 1);
		const next = chunksIn(chunkTops(heights), wide.from, wide.to);
		if (next?.first !== range?.first || next?.last !== range?.last) range = next;
	}

	function scheduleWindow(): void {
		if (frame !== 0) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			updateWindow();
		});
	}

	/** A scroll of the page or of an element around the table (not the table's own, sideways). */
	function onScroll(event: Event): void {
		const target = event.target;
		const around = target === document || (target instanceof Element && target !== grid && grid?.contains(target) !== true && target.contains(grid ?? null));
		if (!around || !grid) return;
		const s = scrollerOf(grid);
		scroller = s;
		atEnd = s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
		scheduleWindow();
	}

	/** Measure the drawn chunks; a change above the window moves the scroller by as much, one at its end stays there. */
	function measure(): void {
		const el = body;
		if (!el || printing) return;
		const key = columns.map((c) => `${c.field.id}:${c.width}:${c.wrap ? 1 : 0}`).join(',');
		if (key !== layoutKey) {
			layoutKey = key;
			measured.clear();
		}
		const spans = new Map<number, { top: number; bottom: number }>();
		for (const child of el.children) {
			const chunk = (child as HTMLElement).dataset.chunk;
			if (chunk === undefined) continue;
			const c = Number(chunk);
			const top = (child as HTMLElement).offsetTop;
			const bottom = top + (child as HTMLElement).offsetHeight;
			const was = spans.get(c);
			spans.set(c, was === undefined ? { top, bottom } : { top: Math.min(was.top, top), bottom: Math.max(was.bottom, bottom) });
		}
		const before = heights;
		let changed = false;
		for (const [c, s] of spans) {
			const h = s.bottom - s.top;
			if (Math.abs((measured.get(c) ?? -1) - h) > 0.5) {
				measured.set(c, h);
				changed = true;
			}
		}
		if (!changed) return;
		const after = chunkHeights(estimates, measured);
		const span = viewSpan();
		const shift = span === null || atEnd ? 0 : anchorShift(before, after, span.from);
		const stick = atEnd;
		measures++;
		void tick().then(() => {
			const s = scroller;
			if (s === null) return;
			if (stick) s.scrollTop = s.scrollHeight;
			else if (shift !== 0) s.scrollTop += shift;
			updateWindow();
		});
	}

	// Each draw is measured once it stands.
	$effect(() => {
		void items;
		untrack(measure);
	});

	onMount(() => {
		const el = grid;
		if (el === undefined) return;
		scroller = scrollerOf(el);
		// Scroll events do not bubble: they are heard on their way down, from whichever scroller holds the table.
		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		const sizes = new ResizeObserver(() => {
			measure();
			scheduleWindow();
		});
		if (body !== undefined) sizes.observe(body);
		const before = (): void => {
			printing = true;
			flushSync();
		};
		const after = (): void => {
			printing = false;
		};
		window.addEventListener('resize', scheduleWindow);
		window.addEventListener('beforeprint', before);
		window.addEventListener('afterprint', after);
		// A cell is no field: the browser offers copy and paste on it only when the page says it takes them.
		const takes = (event: Event): void => {
			if (focusedCell() !== null) event.preventDefault();
		};
		el.addEventListener('beforecopy', takes);
		el.addEventListener('beforepaste', takes);
		updateWindow();
		return () => {
			document.removeEventListener('scroll', onScroll, { capture: true });
			sizes.disconnect();
			window.removeEventListener('resize', scheduleWindow);
			window.removeEventListener('beforeprint', before);
			window.removeEventListener('afterprint', after);
			el.removeEventListener('beforecopy', takes);
			el.removeEventListener('beforepaste', takes);
			if (frame !== 0) cancelAnimationFrame(frame);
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

	/** The row line at `line`, if it is one. */
	function rowLine(line: number): (Line & { kind: 'row' }) | undefined {
		const l = lines[line];
		return l?.kind === 'row' ? l : undefined;
	}

	function computed(field: Field): boolean {
		return field.type !== 'title' && COMPUTED_TYPES.has(field.type);
	}

	/** Begin editing the cell at `pos`: a checkbox ticks instead. False when nothing is edited there. */
	function startEdit(pos: GridAt): boolean {
		if (readonly) return false;
		const line = rowLine(pos.line);
		const col = cellAt(shape, pos);
		const field = columns[col]?.field;
		if (line === undefined || field === undefined || computed(field)) return false;
		if (field.type === 'checkbox') {
			toggle(line.row, field);
			return true;
		}
		active = { key: line.key, col, index: pos.line };
		// An edit begun elsewhere: a row made before and shown only later takes no focus from it.
		pendingTitle = null;
		editSeq++;
		editing = { key: line.key, row: line.row.id, prop: field.id, col, seq: editSeq };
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

	/** What stands in an open editor is written now, through `onset`, and the editor closes. */
	export function settle(): void {
		if (editing === null) return;
		editing = null;
		flushSync();
	}

	/** Focus the cell of `row` and `prop`, drawing it and scrolling to it; false when it is not in this table. */
	export function focusCell(row: string, prop: string): boolean {
		const line = lines.findIndex((l) => l.kind === 'row' && l.row.id === row);
		const col = columns.findIndex((c) => c.field.id === prop);
		if (line < 0 || col < 0) return false;
		focusAt({ line, col });
		cellEl(lines[line].key, col)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		return true;
	}

	/** Tick or untick `field` of `row`. */
	function toggle(row: Row, field: Field): void {
		onset([{ row: row.id, field, value: rowValue(field, row) === undefined ? { check: true } : null }]);
	}

	function clear(row: Row, field: Field): void {
		if (readonly || computed(field) || rowValue(field, row) === undefined) return;
		onset([{ row: row.id, field, value: null }]);
	}

	/** Paste `text` into `field` of `row`: read as the type reads it, the options it names made first; what cannot be read
	 * is said and nothing is written. */
	function paste(row: Row, field: Field, text: string): void {
		if (computed(field)) {
			toast(m.db_paste_computed({ name: fieldName(field) }));
			return;
		}
		const bad = (): void => toast(m.db_paste_bad({ text: text.length > 40 ? `${text.slice(0, 40)}…` : text, type: typeLabel(field.type) }));
		let value: Value | null;
		if (field.type === 'title') {
			const typed = typedCell(field, text, words);
			if ('wrong' in typed) return bad();
			value = typed.value;
		} else {
			const parsed = parseValue(field as Property, text, words);
			if (parsed === 'unreadable') return bad();
			value = parsed.value;
			if (parsed.newOptions.length > 0) {
				if (edit === null) {
					toast(m.db_paste_locked());
					return;
				}
				const made: Option[] = [];
				for (const name of parsed.newOptions) {
					const id = edit.addOption(field.id, name, nextOptionColor({ ...field, options: [...field.options, ...made] }));
					if (id === null) return bad();
					made.push({ id, name });
				}
				const ids = [...(value !== null && 'options' in value ? value.options : []), ...made.map((o) => o.id)];
				value = { options: field.type === 'multi_select' ? ids : ids.slice(0, 1) };
			}
		}
		if (sameValue(value ?? undefined, rowValue(field, row))) return;
		onset([{ row: row.id, field, value }]);
	}

	// ---- Menus and popovers ------------------------------------------------------------------------------------------

	let propMenu = $state<{ field: Field; anchor: HTMLElement } | null>(null);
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
	function add(group: Group | null): void {
		if (readonly) return;
		pendingTitle = onadd(group);
	}
	$effect(() => {
		const id = pendingTitle;
		if (id === null) return;
		const line = lines.findIndex((l) => l.kind === 'row' && l.row.id === id);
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

	// ---- Events of the grid ------------------------------------------------------------------------------------------

	/** The cell `target` is, when it is a cell of this grid itself. */
	function cellOf(target: EventTarget | null): HTMLElement | null {
		if (!(target instanceof HTMLElement) || !target.hasAttribute('data-cell')) return null;
		return grid?.contains(target) === true ? target : null;
	}

	function onKeydown(event: KeyboardEvent): void {
		const cell = cellOf(event.target);
		if (cell === null) return;
		const pos = posOf(cell);
		if (pos === null) return;
		const here: GridAt = cell.dataset.line === activeKey ? { line: pos.line, col: at.col } : pos;
		const line = pos.line < 0 ? undefined : lines[pos.line];
		const row = line?.kind === 'row' ? line : undefined;
		const field = row === undefined ? undefined : columns[pos.col]?.field;
		// A key of an input method's composition begins an edit, and the composition goes on in the editor.
		if (event.isComposing || event.keyCode === 229) {
			if (row !== undefined) startEdit(pos);
			return;
		}
		// AltGr types characters and reads as Ctrl+Alt on Windows: it is neither here.
		const altGraph = event.getModifierState('AltGraph');
		const ctrl = !altGraph && (event.ctrlKey || event.metaKey);
		if (event.altKey && !altGraph) return;
		// Copy and paste go to the focused cell: the selection is brought into it, so their events are fired there.
		if (ctrl && row !== undefined && (event.key === 'c' || event.key === 'v')) {
			const selection = document.getSelection();
			if (selection !== null && !cell.contains(selection.anchorNode)) selection.collapse(cell, 0);
			return;
		}
		if (!(ctrl && event.key === 'Tab')) {
			const move = moveFor(shape, here, { key: event.key, ctrl, shift: event.shiftKey });
			if (move === 'out') return;
			if (move !== null) {
				event.preventDefault();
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
				add(line.group);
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
		if (event.key === 'Enter' || event.key === 'F2') {
			event.preventDefault();
			if (readonly && field.type === 'title' && event.key === 'Enter') onopen(row.row.id);
			else startEdit(pos);
			return;
		}
		if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			clear(row.row, field);
			return;
		}
		if (event.key === ' ' && field.type === 'checkbox') {
			event.preventDefault();
			if (!readonly) toggle(row.row, field);
			return;
		}
		// A character typed begins an edit with it: the editor takes the focus before the character lands.
		if (event.key.length !== 1) return;
		const began = field.type !== 'checkbox' && startEdit(pos);
		if (!began && event.key === ' ') event.preventDefault();
	}

	function onClick(event: MouseEvent): void {
		const target = event.target as Element;
		if (target.closest('a, button, [data-rz]') !== null) return;
		const cell = target.closest<HTMLElement>('[data-cell]');
		if (cell === null || grid?.contains(cell) !== true) return;
		const pos = posOf(cell);
		if (pos === null) return;
		if (pos.line < 0) {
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

	function onCopy(event: ClipboardEvent): void {
		const at = focusedCell();
		const selection = document.getSelection();
		if (at === null || event.clipboardData === null) return;
		if (selection !== null && !selection.isCollapsed && grid?.contains(selection.anchorNode) === true) return;
		event.preventDefault();
		event.clipboardData.setData('text/plain', shown(at.field, at.row, words));
	}

	function onPaste(event: ClipboardEvent): void {
		const at = focusedCell();
		if (at === null || event.clipboardData === null) return;
		event.preventDefault();
		if (readonly) return;
		paste(at.row, at.field, event.clipboardData.getData('text/plain'));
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
		role="grid"
		aria-label={label}
		aria-rowcount={lines.length + 1}
		aria-colcount={columns.length + (shaping ? 1 : 0)}
		aria-readonly={readonly ? 'true' : undefined}
		style={colStyle}
		tabindex="-1"
		onkeydown={onKeydown}
		onclick={onClick}
		ondblclick={onDblclick}
		oncontextmenu={onContextmenu}
		oncopy={onCopy}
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
		/>
		<div class="body" role="rowgroup" bind:this={body}>
			{#each items as item (item.key)}
				{#if item.kind === 'gap'}
					<div class="gap" style:height={`${item.height}px`} aria-hidden="true"></div>
				{:else}
					{@const line = item.line}
					{@const mine = item.key === activeKey}
					<div class="ln" role="none" data-chunk={item.chunk}>
						{#if line.kind === 'row'}
							<TableRow
								{line}
								{columns}
								{words}
								index={item.index + 2}
								active={mine ? activeCell : -1}
								editing={editing !== null && editing.key === line.key ? editing.col : -1}
								faults={unstored?.get(line.row.id)}
								{readonly}
								idBase={uid}
								onrowmenu={(row, anchor) => openRowMenu(row, anchor)}
								{onopen}
								onfault={(row, prop, anchor) => (faultAt = { row, prop, anchor })}
							/>
						{:else if line.kind === 'head'}
							<GroupHead {line} field={groupField} {words} index={item.index + 2} span={columns.length} active={mine} {onfold} />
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
									{:else}
										{@const group = line.group}
										<button
											type="button"
											class="add"
											tabindex="-1"
											aria-label={group === null ? m.db_new() : m.db_new_in({ name: groupLabel(group, groupField, words) })}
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
	{#if editing !== null && ask !== null && editAnchor !== null && editRow !== undefined && editField !== undefined}
		{#key editing.seq}
			<CellEditor {ask} anchor={editAnchor} {ondeleted} />
		{/key}
	{/if}
</div>

{#if propMenu !== null}
	<PropertyMenu
		{database}
		{view}
		field={propMenu.field}
		edit={readonly ? null : edit}
		anchor={propMenu.anchor}
		{onsort}
		{onfilter}
		{ondeleted}
		onclose={() => (propMenu = null)}
		onopen={(id) => {
			propMenu = null;
			void tick().then(() => {
				const field = fieldOf(database, id);
				const col = columns.findIndex((c) => c.field.id === id);
				const anchor = cellEl('header', col);
				if (field !== undefined && anchor !== null) propMenu = { field, anchor };
			});
		}}
	/>
{/if}
{#if newProp !== null && edit !== null && !readonly}
	<NewProperty {edit} anchor={newProp} after={columns.at(-1)?.field.id} {view} onmade={() => {}} onclose={() => (newProp = null)} />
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

	.grid {
		overflow-x: auto;
		margin-left: -26px;
		padding-bottom: 2px;
		outline: none;
	}

	.body {
		position: relative;
		overflow-anchor: none;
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
		width: 26px;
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
		width: 100%;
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
		left: 26px;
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
		left: 26px;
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
		.grid :global(:is(.rh, .open, .tf .ch, .ghc .tg, .nc .add)) {
			display: none !important;
		}
	}
</style>
