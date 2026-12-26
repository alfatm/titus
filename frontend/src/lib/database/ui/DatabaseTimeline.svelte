<!--
	@component
	A database as a timeline (D-063, offidia's `timelineView`, db-view-timeline.js): each row a bar over a scale of time,
	from its date to its end (`timeline.ts`). Over it the scale's buttons (what this member sees; the owner keeps the
	choice), ‹ *Today* ›; then the table at the left, a column for the title and each property the view puts there, which
	stays while the scale scrolls sideways, beside the two lines of the scale's labels, weekends shaded by day and today's
	line. Grouped, each group's heading folds its rows; *+ New* under the rows or each group makes a row on today, or on
	the day under the pointer in its track, a ghost showing where. Rows without a date are counted under the view, and a
	press in a row's empty track sets that day.

	A bar is its icon and title, written right of it when it does not fit, in its group's colour; its title says the
	title and the days. Its middle dragged moves it, an edge stretches it, the days said on it as it goes, the view
	scrolling by itself at the edges; Escape, or letting go where it was, writes nothing; a press opens the row. A date
	nobody may write keeps its bar still, saying why. Long views draw only the lines near the window (`LinesWindow`), and
	the labels near it sideways. With dependencies (D-065), arrows run from the end of a bar to the start of each
	bar that waits for it, red and dashed when that one starts before the first ends, for the lines drawn; they follow a
	bar while it is dragged. A dot at a bar's end, dragged onto another row's line, hands the owner a link; Escape cancels;
	a press on an arrow hands it the link to take apart.

	Nested (`sub`, D-064), the lines are laid as a table lays them: the title at its depth after a toggle (in the track's
	corner when there is no table at the left), *+ New sub-item* under an open parent's children on today or the day
	pressed, a parent the filter hides drawn dimmed, its bar never moved by hand. No arrow runs to a row folded away.

	The keyboard: one Tab stop, ↑ ↓ Home End PageUp PageDown over the lines, ← → over a row's cells, the track last; Enter
	on the track opens the row, on a side cell or F2 edits it through `CellEditor`, a checkbox ticks; Alt+← → moves the bar a
	day, Alt+Shift+← → its end, said in a live region; the menu key or Shift+F10 opens the row's menu; Enter on a heading
	folds it, on *New* makes a row; nested, Alt+→ and Alt+← on a title open and fold its row, with Shift move it under the
	row above and out to its parent's level (Alt+← → on the track still move the bar).
		folds it, on *New* makes a row. The place looked at is the owner's (`place`), kept through a redraw, a change of scale
	(its middle stays) and a row a peer edits. Nothing is stored here: the owner is handed what to write.
-->
<script lang="ts">
	import { ChevronLeft, ChevronRight, Plus } from '@lucide/svelte';
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { firstWeekday, todayOf, utcOf } from '../calendar';
	import type { DatabaseEdit } from '../edit';
	import type { Group } from '../group';
	import {
		SCALES,
		SCALE_SIZES,
		barBox,
		centred,
		dayNumber,
		dayOfNumber,
		drawnSpan,
		fixedBy,
		moveSpan,
		paged,
		rescaled,
		scaleTicks,
		spanOf,
		spanWrites,
		timelineKey
	} from '../timeline';
	import type { Grip, Place, Scale, Span } from '../timeline';
	import { arrowPath, rowsOf } from '../dependencies';
	import { TITLE, fieldOf, isComputed } from '../types';
	import type { Database, Field, ReadWords, Row, Value, View } from '../types';
	import { rowValue } from '../values';
	import type { CellAsk, CloseTo, Relations } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import CellValue from './CellValue.svelte';
	import { dragItem, onDragEnd } from './drag-items';
	import { groupLabel } from './group-label';
	import GroupHead from './GroupHead.svelte';
	import { fieldName, kindLabel, typeIcon, typeLabel, madeAs } from './labels';
	import { viewLines } from './lines';
	import type { Line, LineCache, SubPlace } from './lines';
	import { LinesWindow } from './lines-window.svelte';
	import RowFault from './RowFault.svelte';
	import { windowOf } from './scroller';
	import { keyParent, parentValue } from './sub-rows';
	import type { SubView } from './sub-rows';
	import { faultsOf } from './view-rows';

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
		/** The related databases, read by the owner: a relation's rows to pick from; absent: none. */
		relations?: Relations | null;
		/** null: locked; bars still move and rows are made (D-052), no property is added. */
		edit: DatabaseEdit | null;
		/** In the trash: bars open, nothing else. */
		readonly?: boolean;
		/** By row, then property: the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		/** Group keys. */
		folded: ReadonlySet<string>;
		onfold(key: string, folded: boolean): void;
		/** One step: a bar's cells together, or a side cell; never for no change. */
		onset(cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>): void;
		/** *+ New*: the owner makes a row in `group` (null: not grouped) on `day`. */
		onadd(group: Group | null, day: string): void;
		/** A press on a bar, Enter on its track, *Open* on its title. */
		onopen(row: string): void;
		/** The row's menu: a right click, the menu key. */
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
		/** The row the focus or an editor is in: the owner keeps it shown though a filter or a sort would move it. */
		onhold(row: string | null): void;
		/** The scale shown: the member's own, else the view's (`scaleShown`). */
		scale: Scale;
		/** A scale's button pressed: this member's own from now on. */
		onscale(scale: Scale): void;
		/** The place looked at, kept by the owner for the view while the page stands; written here. */
		place: Place;
		ondeleted?(name: string): void;
		/** Dependencies (D-065): the relation saying what a row waits for, and the owner's acts that link two rows (`to`
		 * waits for `from`) and take a link apart; null or absent: no arrows are drawn. */
		deps?: { field: Field; link(from: string, to: string): void; unlink(from: string, to: string): void } | null;
		/** Nested (D-064): the rows' lines and what opens, folds and moves them; null or absent: not nested. */
		sub?: SubView | null;
		/** *+ New sub-item* under `parent`, in `group`, on `day`. */
		onaddsub?(parent: string, group: Group | null, day: string): void;
		/** A row moved out to its parent's level by the keys goes right after `after` among the rows, unless `sorted`. */
		onplace?(row: string, after: string | null): void;
		sorted?: boolean;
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
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		onhold,
		scale,
		onscale,
		place,
		ondeleted,
		deps = null,
		sub = null,
		onaddsub,
		onplace,
		sorted = false
	}: Props = $props();

	/** A line's height: every line one, so the window counts them without measuring. */
	const LINE = 34;
	/** The title's column, and each other column, of the table at the left; the title's on a narrow screen. */
	const TITLE_W = 220;
	const COL_W = 130;
	const NARROW_TITLE_W = 120;
	/** The scale's two lines of labels. */
	const HEAD = 44;

	const field = $derived(view.date === undefined ? undefined : fieldOf(database, view.date));
	const endField = $derived(view.dateEnd === undefined ? undefined : fieldOf(database, view.dateEnd));
	const titleField = $derived(fieldOf(database, TITLE) as Field);
	const first = $derived(firstWeekday(words.locale));
	const today = $derived(todayOf(words.now));
	const ppd = $derived(SCALE_SIZES[scale].ppd);

	/** Each row's bar, by row; none without a date. */
	const spans = $derived.by(() => {
		const out = new Map<string, Span>();
		const f = field;
		if (f === undefined) return out;
		for (const row of [...rows, ...dimmedRows]) {
			const span = spanOf(f, endField, row);
			if (span !== undefined) out.set(row.id, span);
		}
		return out;
	});
	const undated = $derived(field === undefined ? 0 : rows.filter((row) => !spans.has(row.id)).length);

	/** How far ‹ › lengthened the span, as the owner keeps it. */
	// svelte-ignore state_referenced_locally
	let kept = $state({ from: place.from, to: place.to });
	/** The day at the left edge of what is looked at; undefined until first drawn, then today is centred. */
	// svelte-ignore state_referenced_locally
	let left: number | undefined = place.left;
	const drawn = $derived(drawnSpan([...spans.values()], today, scale, { ...kept, left: untrack(() => left) }, first));
	const width = $derived(Math.round((drawn.hi - drawn.lo + 1) * ppd));
	/** The x of day number `n` on a track. */
	const xOf = (n: number): number => (n - drawn.lo) * ppd;

	// ---- The table at the left -------------------------------------------------------------------------------------

	let narrow = $state(false);
	const sideOn = $derived(view.noSide !== true);
	const sideFields = $derived.by(() => {
		if (!sideOn || narrow) return [] as Field[];
		const out: Field[] = [];
		for (const column of view.columns) {
			const f = column.side === true && column.prop !== TITLE ? fieldOf(database, column.prop) : undefined;
			if (f !== undefined) out.push(f);
		}
		return out;
	});
	const titleW = $derived(narrow ? NARROW_TITLE_W : TITLE_W);
	const sideW = $derived(sideOn ? titleW + sideFields.length * COL_W : 0);
	/** The cells of a row's line: the side's (the title, then its columns), then the track. */
	const cols = $derived(sideOn ? sideFields.length + 2 : 1);
	const trackCol = $derived(cols - 1);

	/** The field of side cell `col` of a row. */
	function sideField(col: number): Field | undefined {
		if (!sideOn || col >= trackCol) return undefined;
		return col === 0 ? titleField : sideFields[col - 1];
	}

	// ---- The lines -------------------------------------------------------------------------------------------------

	const groupField = $derived(view.group === undefined ? undefined : fieldOf(database, view.group));
	const cache: LineCache = new Map();
	const lines = $derived(viewLines(rows, groups, folded, { add: !readonly && field !== undefined, groupFoot: false, foot: false }, cache, sub?.lines));
	/** The rows drawn only as the parent of a row shown (D-064): dimmed, their bars drawn but never moved by hand. */
	const dimmedRows = $derived(lines.flatMap((line) => (line.kind === 'row' && line.sub?.dimmed === true ? [line.row] : [])));
	const dimmed = $derived(new Set(dimmedRows.map((row) => row.id)));
	const keyIndex = $derived(new Map(lines.map((line, i) => [line.key, i])));
	/** A group's colour, by its key: its option's. */
	const colours = $derived.by(() => {
		const out = new Map<string, string>();
		for (const group of groups) {
			const c = group.of.kind === 'option' ? group.of.option.color : undefined;
			if (c !== undefined && COLOR_NAMES.includes(c)) out.set(group.key, c);
		}
		return out;
	});

	/** The cell that takes Tab: its line by key and place, its column (-1: the track). */
	let active = $state<{ key: string; index: number; col: number }>({ key: '', index: 0, col: -1 });
	const at = $derived.by(() => {
		if (lines.length === 0) return -1;
		return keyIndex.get(active.key) ?? Math.min(Math.max(active.index, 0), lines.length - 1);
	});
	const activeKey = $derived(lines[at]?.key ?? '');
	const activeCol = $derived(active.col < 0 || active.col > trackCol ? trackCol : active.col);
	let inside = $state(false);

	// ---- Editing a side cell ---------------------------------------------------------------------------------------

	let editing = $state<{ key: string; row: string; prop: string; col: number; seq: number } | null>(null);
	let editSeq = 0;
	let editAnchor = $state<HTMLElement | null>(null);
	let cellEditor = $state<CellEditor | undefined>(undefined);
	let ask = $state.raw<CellAsk | null>(null);
	const byId = $derived(new Map(rows.map((row) => [row.id, row])));
	let editSeen: Row | undefined;
	const editRow = $derived.by(() => {
		const row = editing === null ? undefined : byId.get(editing.row);
		if (row !== undefined) editSeen = row;
		return row;
	});
	const editField = $derived(editing === null ? undefined : fieldOf(database, editing.prop));
	const editLine = $derived(editing === null ? undefined : keyIndex.get(editing.key));

	let root = $state<HTMLElement | undefined>(undefined);
	/** Null once the view is gone: a scroll may still arrive then. */
	let scroller = $state<HTMLElement | null>(null);
	let body = $state<HTMLElement | undefined>(undefined);

	const win = new LinesWindow<Line>({
		lines: () => lines,
		estimate: () => LINE,
		pinned: () => [...(at >= 0 ? [at] : []), ...(editLine === undefined ? [] : [editLine])],
		layout: () => `${sideW}`,
		host: () => scroller ?? undefined,
		body: () => body,
		lineHeight: LINE
	});
	const items = $derived(win.items);

	function askFor(e: { row: string; prop: string; seq: number }, firstField: Field): CellAsk {
		let f = firstField;
		return {
			get field() {
				f = fieldOf(database, e.prop) ?? f;
				return f;
			},
			get value() {
				const row = byId.get(e.row) ?? (editSeen?.id === e.row ? editSeen : undefined);
				return row === undefined ? undefined : rowValue(fieldOf(database, e.prop) ?? f, row);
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
				return relations?.unseen(fieldOf(database, e.prop) ?? f, [e.row]) ?? 0;
			},
			set: (value: Value | null) => onset([{ row: e.row, field: fieldOf(database, e.prop) ?? f, value }]),
			close: (to: CloseTo) => closeEditor(e.seq, to),
			row: e.row
		};
	}

	/** Begin editing side cell `col` of row line `line`: a checkbox ticks instead. False when nothing is edited there. */
	function startEdit(line: Line & { kind: 'row' }, col: number): boolean {
		const f = sideField(col);
		if (readonly || f === undefined || isComputed(f) || line.sub?.dimmed === true) return false;
		if (f.type === 'checkbox') {
			onset([{ row: line.row.id, field: f, value: rowValue(f, line.row) === undefined ? { check: true } : null }]);
			return true;
		}
		const index = keyIndex.get(line.key) ?? 0;
		active = { key: line.key, index, col };
		editSeq++;
		editing = { key: line.key, row: line.row.id, prop: f.id, col, seq: editSeq };
		ask = askFor(editing, f);
		editAnchor = cellEl(line.key, col);
		flushSync();
		return true;
	}

	function closeEditor(seq: number, to: CloseTo): void {
		const e = editing;
		if (e === null || e.seq !== seq) return;
		inside = true;
		editing = null;
		const index = keyIndex.get(e.key);
		if (index === undefined) return;
		let line = index;
		let col = e.col;
		if (to === 'down') line = Math.min(lines.length - 1, index + 1);
		else if (to === 'next') col = Math.min(trackCol, col + 1);
		else if (to === 'back') col = Math.max(0, col - 1);
		const key = lines[line]?.key;
		void tick().then(() => {
			const now = document.activeElement;
			if (to === 'stay' && now !== null && now !== document.body) {
				inside = root?.contains(now) === true;
				return;
			}
			focusCell(key === undefined ? line : (keyIndex.get(key) ?? line), col);
		});
	}

	/** What stands in an open editor is written now; false: it is no value, and the editor stays open on it. */
	export function settle(): boolean {
		if (editing === null) return true;
		if (cellEditor?.settle() === false) return false;
		editing = null;
		flushSync();
		return true;
	}

	/** Whether an editor of a side cell is open: it may hold what was typed and not yet handed on. */
	export function isEditing(): boolean {
		return editing !== null;
	}

	// The edited row moved to another group: the editor follows it.
	$effect(() => {
		const e = editing;
		if (e === null || keyIndex.has(e.key)) return;
		const other = lines.find((line) => line.kind === 'row' && line.row.id === e.row);
		if (other !== undefined) untrack(() => (editing = { ...e, key: other.key }));
	});

	// The edited row gone, or its property, or its column: the editor has closed (what was typed went as it was typed).
	$effect(() => {
		if (editing !== null && (editRow === undefined || editField === undefined || editing.col >= trackCol)) untrack(() => (editing = null));
	});

	// The editor stands at its cell, wherever the cell is drawn now.
	$effect(() => {
		const e = editing;
		void items;
		if (e === null) return;
		const el = cellEl(e.key, e.col);
		if (el !== null && el !== untrack(() => editAnchor)) editAnchor = el;
	});

	// ---- The row held --------------------------------------------------------------------------------------------------

	const holdRow = $derived.by(() => {
		if (editing !== null) return editing.row;
		const line = inside ? lines[at] : undefined;
		return line?.kind === 'row' ? line.row.id : null;
	});
	let held: string | null = null;
	$effect(() => {
		const row = holdRow;
		if (row === held) return;
		held = row;
		untrack(() => onhold(row));
	});

	// ---- The place looked at -----------------------------------------------------------------------------------------

	/** The pixels of the tracks looked at: the scroller's width beside the table at the left. */
	function viewWidth(): number {
		return Math.max(60, (scroller?.clientWidth ?? 0) - sideW);
	}

	/** What of the tracks is looked at, in pixels from their start: what the labels and lines near it are drawn for. */
	let seen = $state({ left: 0, width: 0 });
	function measure(): void {
		const el = scroller;
		if (el === null) return;
		const next = { left: el.scrollLeft, width: viewWidth() };
		if (Math.abs(next.left - seen.left) > 0.5 || next.width !== seen.width) seen = next;
	}

	/** Keep `next` as the day at the left edge. */
	function keepLeft(next: number): void {
		left = next;
		place.left = next;
	}

	let lastPpd = 0;
	// The place looked at stays through a redraw, a peer's edit and a change of scale, whose middle stays; first drawn,
	// today is in the middle.
	$effect(() => {
		const el = scroller;
		const lo = drawn.lo;
		const p = ppd;
		void width;
		void sideW;
		if (el === null) return;
		untrack(() => {
			const w = viewWidth();
			if (left === undefined) keepLeft(centred(today, w, p));
			else if (lastPpd !== 0 && lastPpd !== p) keepLeft(rescaled(left, w, lastPpd, p));
			lastPpd = p;
			el.scrollLeft = Math.round(((left ?? lo) - lo) * p);
			measure();
		});
	});

	function onScroll(): void {
		const el = scroller;
		if (el === null) return;
		keepLeft(drawn.lo + el.scrollLeft / ppd);
		measure();
	}

	function toToday(): void {
		keepLeft(centred(today, viewWidth(), ppd));
		if (scroller !== null) scroller.scrollLeft = Math.round(((left ?? drawn.lo) - drawn.lo) * ppd);
		measure();
	}

	/** ‹ (`dir` -1) or ›. */
	function page(dir: -1 | 1): void {
		const next = paged(drawn, left ?? drawn.lo, viewWidth() / ppd, dir, scale);
		keepLeft(next.left ?? drawn.lo);
		if (next.from !== undefined || next.to !== undefined) {
			kept = { from: next.from ?? kept.from, to: next.to ?? kept.to };
			place.from = kept.from;
			place.to = kept.to;
			return;
		}
		if (scroller !== null) scroller.scrollLeft = Math.round(((left ?? drawn.lo) - drawn.lo) * ppd);
		measure();
	}

	/** Bring the bar of `span` into the tracks looked at, when it is not. */
	function revealBar(span: Span): void {
		const el = scroller;
		if (el === null) return;
		const box = barBox(span, drawn.lo, ppd);
		const w = viewWidth();
		if (box.left >= el.scrollLeft && box.left + Math.min(box.width, w) <= el.scrollLeft + w) return;
		el.scrollLeft = Math.max(0, box.left - 40);
	}

	/** Bring line element `el` into the window up and down, never sideways. */
	function revealLine(el: HTMLElement): void {
		const s = win.scroller;
		if (s === null) return;
		const box = el.getBoundingClientRect();
		const w = windowOf(s);
		const by = box.top < w.top ? box.top - w.top : box.bottom > w.bottom ? box.bottom - w.bottom : 0;
		if (by === 0) return;
		if (s === document.scrollingElement || s === document.documentElement) window.scrollBy(0, by);
		else s.scrollTop += by;
	}

	// ---- The labels ----------------------------------------------------------------------------------------------------

	let printing = $state(false);
	const ticks = $derived(scaleTicks(drawn, scale, first, words.locale, today));
	/** Whether the unit from day `day` to `next` stands near what is looked at: drawn; on paper all are. */
	const near = (day: string, next: string): boolean => {
		if (printing) return true;
		const x0 = xOf(dayNumber(day));
		const x1 = xOf(dayNumber(next));
		return x1 >= seen.left - seen.width && x0 <= seen.left + 2 * seen.width;
	};
	const upper = $derived(ticks.upper.filter((t) => near(t.day, t.next)));
	const lower = $derived(ticks.lower.filter((t) => near(t.day, t.next)));
	/** Whether `day` is a Saturday or a Sunday. */
	const weekend = (day: string): boolean => {
		const d = utcOf(day).getUTCDay();
		return d === 0 || d === 6;
	};
	const scaleWords: Readonly<Record<Scale, () => string>> = {
		day: m.db_tl_scale_day,
		week: m.db_tl_scale_week,
		month: m.db_tl_scale_month,
		quarter: m.db_tl_scale_quarter,
		year: m.db_tl_scale_year
	};

	// ---- Words ---------------------------------------------------------------------------------------------------------

	const dayWords = $derived(new Intl.DateTimeFormat(words.locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }));
	/** The days from `start` to `end` in words. */
	function daysWords(start: string, end: string): string {
		const a = dayWords.format(utcOf(start));
		return start === end ? a : `${a} → ${dayWords.format(utcOf(end))}`;
	}
	const nameOf = (row: Row): string => (row.title === '' ? words.untitled : row.title);
	/** What a row's track says to a screen reader: the title and the days, or that it has none. */
	function trackLabel(row: Row): string {
		const span = spans.get(row.id);
		return span === undefined ? m.db_tl_undated_row({ name: nameOf(row) }) : `${nameOf(row)}, ${daysWords(span.start, span.end)}`;
	}

	let said = $state('');
	function say(text: string): void {
		said = '';
		void tick().then(() => (said = text));
	}

	// ---- Bars moved ------------------------------------------------------------------------------------------------------

	/** The bar being dragged, as it would land. */
	let preview = $state<{ row: string; start: string; end: string } | null>(null);
	let endDrag: (() => void) | null = null;
	onDestroy(() => endDrag?.());

	/** The property keeping `span`'s bar still, if any. */
	const fixedOf = (span: Span): Field | undefined => (field === undefined ? undefined : fixedBy(field, endField, span));

	/** Hand the owner what the bar of `row` at `start`..`end` writes, one step. */
	function writeSpan(row: Row, start: string, end: string): boolean {
		const f = field;
		if (f === undefined || readonly) return false;
		const cells = spanWrites(f, endField, row, start, end);
		if (cells.length === 0) return false;
		onset(cells.map((one) => ({ row: row.id, field: one.field, value: one.value })));
		return true;
	}

	function barDown(event: PointerEvent, span: Span): void {
		const el = scroller;
		if (readonly || el === null || fixedOf(span) !== undefined || dimmed.has(span.row.id)) return;
		const track = event.currentTarget instanceof HTMLElement ? event.currentTarget.closest<HTMLElement>('[data-track]') : null;
		endDrag?.();
		const grip = ((event.target instanceof HTMLElement ? event.target.dataset.grip : undefined) ?? 'move') as Grip;
		const x0 = event.clientX;
		const from = el.scrollLeft;
		const row = span.row;
		endDrag = dragItem<{ start: string; end: string }>(event, {
			ghost: nameOf(row),
			across: el,
			locate: (x) => {
				const next = moveSpan(span, grip, Math.round((x - x0 + el.scrollLeft - from) / ppd));
				preview = { row: row.id, ...next };
				return { target: next };
			},
			drop: (to) => {
				writeSpan(row, to.start, to.end);
			},
			click: () => {
				if (grip === 'move') onopen(row.id);
			}
		});
		onDragEnd(() => {
			preview = null;
			endDrag = null;
		});
		const index = keyIndex.get(lineKeyOf(row.id) ?? '');
		if (index !== undefined) active = { key: lines[index].key, index, col: trackCol };
		track?.focus({ preventScroll: true });
	}

	/** A click on a bar that nothing drags: in the trash, a bar standing still, or a screen reader's own click. */
	function barClick(event: MouseEvent, span: Span): void {
		const drags = !readonly && fixedOf(span) === undefined && !dimmed.has(span.row.id);
		if ((drags && event.detail !== 0) || (event.target instanceof Element && event.target.closest('a, button') !== null)) return;
		onopen(span.row.id);
	}

	/** The key of the first line of row `id`. */
	function lineKeyOf(id: string): string | undefined {
		return lines.find((line) => line.kind === 'row' && line.row.id === id)?.key;
	}

	/** The day under the point `x` on `track`. */
	function dayAt(track: HTMLElement, x: number): string {
		return dayOfNumber(drawn.lo + Math.floor((x - track.getBoundingClientRect().left) / ppd));
	}

	/** A press in the empty track of `row`: that day becomes its date. */
	function emptyPress(event: MouseEvent, row: Row): void {
		const f = field;
		if (readonly || f === undefined || isComputed(f) || !(event.currentTarget instanceof HTMLElement) || dimmed.has(row.id)) return;
		onset([{ row: row.id, field: f, value: { date: dayAt(event.currentTarget, event.clientX) } }]);
	}

	/** The day *+ New* in a track would make a row on, and where. */
	let ghost = $state<{ key: string; day: string } | null>(null);

	// ---- Dependencies (D-065) ------------------------------------------------------------------------------------------

	/** The middle of a bar in its line, from the line's top: under its border, the bar 4 down and 24 high. */
	const BAR_MID = 17;

	/** The first line of each row, by row: what an arrow is drawn to. A row folded away, filtered out or in a folded
	 * group has none, and no arrow. */
	const rowLines = $derived.by(() => {
		const out = new Map<string, number>();
		lines.forEach((line, i) => {
			if (line.kind === 'row' && !out.has(line.row.id)) out.set(line.row.id, i);
		});
		return out;
	});

	/** A row's days as drawn: as it would land while it is dragged, its followers staying until it is let go. */
	const daysShown = (row: string): { start: string; end: string } | undefined => (preview !== null && preview.row === row ? preview : spans.get(row));

	/** An arrow from the end of `from`'s bar to the start of `to`'s, which waits for it: red (`late`) when `to` starts
	 * before `from` ends. */
	interface Arrow {
		key: string;
		from: string;
		to: string;
		d: string;
		head: string;
		late: boolean;
		title: string;
	}

	/** The arrows touching a line drawn; one whose other end stands outside the window runs to where that line is. Each
	 * end kept within the track. */
	const arrows = $derived.by((): Arrow[] => {
		const link = deps;
		if (link === null || field === undefined) return [];
		const near = new Set<number>();
		for (const item of items) if (item.kind === 'line') near.add(item.index);
		const clamp = (x: number): number => Math.min(width, Math.max(0, x));
		const out: Arrow[] = [];
		for (const [to, at] of rowLines) {
			const row = byId.get(to);
			if (row === undefined) continue;
			for (const from of rowsOf(row.values.get(link.field.id))) {
				const was = rowLines.get(from);
				if (from === to || was === undefined || (!near.has(at) && !near.has(was))) continue;
				const a = daysShown(from);
				const b = daysShown(to);
				const pred = byId.get(from);
				if (a === undefined || b === undefined || pred === undefined) continue;
				const boxA = barBox(a, drawn.lo, ppd);
				const x1 = clamp(boxA.left + boxA.width);
				const x2 = clamp(barBox(b, drawn.lo, ppd).left);
				const y1 = was * LINE + BAR_MID;
				const y2 = at * LINE + BAR_MID;
				const late = dayNumber(b.start) <= dayNumber(a.end);
				const words = [m.db_dep_arrow({ from: nameOf(pred), to: nameOf(row) }), ...(late ? [m.db_dep_late()] : []), ...(readonly ? [] : [m.db_dep_press()])];
				out.push({ key: `${from}>${to}`, from, to, d: arrowPath(x1, y1, x2, y2, LINE), head: `M${Math.round(x2 * 10) / 10},${y2}l-6,-4v8z`, late, title: words.join('\n') });
			}
		}
		return out;
	});

	/** A link being drawn from a bar's dot: where it starts and the pointer is, over the tracks, and the row under it. */
	let linking = $state<{ from: string; x1: number; y1: number; x2: number; y2: number; to: string | null } | null>(null);
	let endLink: (() => void) | null = null;
	onDestroy(() => endLink?.());

	/** The dot at the end of `row`'s bar pressed: dragged onto another row's line, that row waits for this one once let
	 * go; Escape, or letting go elsewhere, links nothing. */
	function dotDown(event: PointerEvent, row: string, line: number, x: number): void {
		const link = deps;
		if (event.button !== 0 || link === null || readonly || body === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		endLink?.();
		const y = line * LINE + BAR_MID;
		linking = { from: row, x1: x, y1: y, x2: x, y2: y, to: null };
		const move = (ev: PointerEvent): void => {
			const box = body?.getBoundingClientRect();
			const under = document.elementFromPoint(ev.clientX, ev.clientY);
			const over = under instanceof Element ? under.closest<HTMLElement>('[data-timeline-row]') : null;
			const to = over !== null && body?.contains(over) === true && over.dataset.row !== row ? (over.dataset.row ?? null) : null;
			if (linking !== null && box !== undefined) linking = { ...linking, x2: ev.clientX - box.left - sideW, y2: ev.clientY - box.top, to };
		};
		const finish = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('keydown', key, true);
			endLink = null;
			linking = null;
		};
		const up = (): void => {
			const to = linking?.to ?? null;
			finish();
			if (to !== null) link.link(row, to);
		};
		const key = (ev: KeyboardEvent): void => {
			if (ev.key !== 'Escape') return;
			ev.preventDefault();
			ev.stopPropagation();
			finish();
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('keydown', key, true);
		endLink = finish;
	}

	// ---- The keyboard ------------------------------------------------------------------------------------------------

	function cellEl(key: string, col: number): HTMLElement | null {
		return body?.querySelector<HTMLElement>(`[data-line="${CSS.escape(key)}"][data-col="${col}"]`) ?? null;
	}

	/** Make cell `col` of line `index` the Tab stop, draw it, focus it; a line of one cell takes its one. */
	function focusCell(index: number, col: number): void {
		const line = lines[index];
		if (line === undefined) return;
		active = { key: line.key, index, col };
		flushSync();
		const el = cellEl(line.key, line.kind === 'row' ? activeCol : 0);
		el?.focus({ preventScroll: true });
		if (el !== null) revealLine(el);
		const span = line.kind === 'row' ? spans.get(line.row.id) : undefined;
		if (span !== undefined && activeCol === trackCol) revealBar(span);
	}

	/** Focus the track of `row`, drawing it and bringing its bar into sight; false when it is not in this view. */
	export function focusRow(row: string): boolean {
		const index = lines.findIndex((l) => l.kind === 'row' && l.row.id === row);
		if (index < 0) return false;
		focusCell(index, trackCol);
		return true;
	}

	/** Focus the first line; false when none is drawn, or there is no date property. */
	export function focusFirst(): boolean {
		if (field === undefined || lines.length === 0) return false;
		focusCell(0, trackCol);
		return true;
	}

	function openRowMenu(row: string, anchor: HTMLElement | { x: number; y: number }): void {
		if (readonly) return;
		const entries = rowEntries(row);
		if (entries.length > 0) openMenu(anchor, entries);
	}

	function onKeydown(event: KeyboardEvent): void {
		const el = event.target;
		if (!(el instanceof HTMLElement) || !el.hasAttribute('data-line') || body?.contains(el) !== true) return;
		if (event.isComposing || event.keyCode === 229 || event.metaKey) return;
		const index = keyIndex.get(el.dataset.line ?? '');
		const line = index === undefined ? undefined : lines[index];
		if (index === undefined || line === undefined) return;
		const col = line.kind === 'row' ? Number(el.dataset.col ?? trackCol) : activeCol;
		if (line.kind === 'row' && !event.altKey && !event.ctrlKey && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
			event.preventDefault();
			openRowMenu(line.row.id, el);
			return;
		}
		if (line.kind !== 'row' && !event.altKey && !event.ctrlKey && !event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
			if (line.kind === 'head') onfold(line.group.key, !line.folded);
			else if (line.kind === 'add') addAt(line, today);
			else return;
			event.preventDefault();
			return;
		}
		// nested, Alt+→ and Alt+← on a title open and fold its row; with Shift they move it under the row above and out
		const sideways = event.altKey && !event.ctrlKey && !event.getModifierState('AltGraph') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
		const nested = sideways && line.kind === 'row' && col === 0 && col !== trackCol ? subKey(line, index, event.key === 'ArrowRight', event.shiftKey) : false;
		if (nested) {
			event.preventDefault();
			return;
		}
		const act = timelineKey({ lines: lines.length, rowLine: (i) => lines[i]?.kind === 'row', cols, page: win.pageLines }, index, col, {
			key: event.key,
			alt: event.altKey && !event.getModifierState('AltGraph'),
			shift: event.shiftKey,
			ctrl: event.ctrlKey
		});
		if (act === null) return;
		event.preventDefault();
		if (act.kind === 'go') {
			focusCell(act.line, act.col);
			return;
		}
		if (line.kind !== 'row') return;
		if (act.kind === 'open') onopen(line.row.id);
		else if (act.kind === 'edit') startEdit(line, col);
		else shiftBar(line.row, act.grip, act.days);
	}

	/** Alt+→ or Alt+← (`right`) on the title of nested row line `line` at `index`: opens or folds it; with `shift`, moves it
	 * under the row above at its level or out to its parent's level, the focus with it. False when it is not nested. */
	function subKey(line: Line & { kind: 'row' }, index: number, right: boolean, shift: boolean): boolean {
		const place = line.sub;
		if (sub === null || place === undefined) return false;
		if (!shift) {
			if (place.children > 0 && place.open !== right && !place.dimmed) sub.toggle(line.row.id, right);
			return true;
		}
		if (readonly || place.dimmed) return true;
		const to = keyParent(sub.tree, line.row.id, right ? 'in' : 'out', lines, index);
		if (to === null) return true;
		onset([{ row: line.row.id, field: sub.field, value: parentValue(to.parent) }]);
		if (to.parent !== null) sub.toggle(to.parent, true);
		if (to.after !== undefined && !sorted) onplace?.(line.row.id, to.after);
		const parent = to.parent;
		if (parent === null) say(m.db_sub_moved_top());
		else {
			const above = lines.find((one): one is Line & { kind: 'row' } => one.kind === 'row' && one.row.id === parent);
			say(m.db_sub_moved_in({ name: above === undefined ? words.untitled : nameOf(above.row) }));
		}
		const row = line.row.id;
		void tick().then(() => {
			const at = lines.findIndex((one) => one.kind === 'row' && one.row.id === row && one.sub?.dimmed !== true);
			if (at >= 0) focusCell(at, 0);
		});
		return true;
	}

	/** *+ New* or *+ New sub-item* of add line `line`, on `day`. */
	function addAt(line: Line & { kind: 'add' }, day: string): void {
		if (line.parent !== undefined) onaddsub?.(line.parent, line.group, day);
		else onadd(line.group, day);
	}

	/** Alt+← → on a track: the bar a day on, or its end; said, or why it stands still. */
	function shiftBar(row: Row, grip: Grip, days: number): void {
		const span = spans.get(row.id);
		if (readonly || span === undefined || dimmed.has(row.id)) return;
		const fixed = fixedOf(span);
		if (fixed !== undefined) {
			say(m.db_tl_fixed({ name: fieldName(fixed) }));
			return;
		}
		const next = moveSpan(span, grip, days);
		if (!writeSpan(row, next.start, next.end)) return;
		say(m.db_tl_now({ days: daysWords(next.start, next.end) }));
		void tick().then(() => {
			const now = spans.get(row.id);
			if (now !== undefined) revealBar(now);
		});
	}

	function onFocusin(event: FocusEvent): void {
		inside = true;
		const cell = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-line]') : null;
		const key = cell?.dataset.line;
		const index = key === undefined ? undefined : keyIndex.get(key);
		if (key === undefined || index === undefined) return;
		const col = lines[index]?.kind === 'row' ? Number(cell?.dataset.col ?? trackCol) : active.col;
		if (key !== activeKey || col !== activeCol) active = { key, index, col };
	}

	function onFocusout(event: FocusEvent): void {
		const to = event.relatedTarget;
		if (!(to instanceof Node) || root?.contains(to) !== true) inside = false;
	}

	function onContextmenu(event: MouseEvent): void {
		const line = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-timeline-row]') : null;
		if (line === null || body?.contains(line) !== true) return;
		event.preventDefault();
		openRowMenu(line.dataset.row ?? '', { x: event.clientX, y: event.clientY });
	}

	/** A press on side cell `col` of row line `line`: it is edited, unless the press was on its own link or button. */
	function sideClick(event: MouseEvent, line: Line & { kind: 'row' }, col: number): void {
		if (event.target instanceof Element && event.target.closest('a, button') !== null) return;
		startEdit(line, col);
	}

	async function addDateProperty(): Promise<void> {
		if (edit === null) return;
		const made = edit.addProperty({ type: 'date', name: typeLabel('date') });
		if (made === null) return;
		await tick();
		focusFirst();
	}

	/** A bar's label written right of it when it does not fit in it. */
	function fit(node: HTMLElement, barWidth: number): { update(next: number): void } {
		const check = (w: number): void => {
			const text = node.querySelector<HTMLElement>('[data-bar-title]');
			node.classList.toggle('out', text !== null && text.offsetWidth + 16 > w);
		};
		check(barWidth);
		return { update: check };
	}

	onMount(() => {
		const stop = win.attach();
		const sizes = new ResizeObserver(() => {
			narrow = (root?.clientWidth ?? 1000) < 560;
			measure();
		});
		if (root !== undefined) sizes.observe(root);
		const before = (): void => {
			printing = true;
			flushSync();
		};
		const after = (): void => {
			printing = false;
		};
		window.addEventListener('beforeprint', before);
		window.addEventListener('afterprint', after);
		return () => {
			stop();
			sizes.disconnect();
			window.removeEventListener('beforeprint', before);
			window.removeEventListener('afterprint', after);
		};
	});

	const label = $derived(view.name === '' ? kindLabel(view.kind) : view.name);
	const canMove = $derived(!readonly && field !== undefined && !isComputed(field));
</script>

<!-- A nested row's toggle (D-064): opens and folds its sub-items; a dimmed parent, or a row with none, keeps its room. -->
{#snippet toggle(row: string, place: SubPlace)}
	{#if place.children > 0 && !place.dimmed}
		<button
			type="button"
			class="stg"
			class:open={place.open}
			tabindex="-1"
			aria-hidden="true"
			title={place.open ? m.db_sub_collapse() : m.db_sub_expand({ n: place.children })}
			onclick={(event) => {
				event.stopPropagation();
				sub?.toggle(row, !place.open);
			}}
			data-sub-toggle><ChevronRight size={14} aria-hidden="true" /></button
		>
	{:else}
		<span class="stg none" aria-hidden="true"></span>
	{/if}
{/snippet}

<div class="tl" bind:this={root} data-database-timeline style:--tl-side={`${sideW}px`}>
	<div class="bar-top">
		<div class="seg" role="group" aria-label={m.db_tl_scale()}>
			{#each SCALES as one (one)}
				<button type="button" class="unit" class:on={one === scale} aria-pressed={one === scale} data-scale={one} onclick={() => onscale(one)}>{scaleWords[one]()}</button>
			{/each}
		</div>
		<span class="sp"></span>
		<button type="button" class="nav" aria-label={m.db_tl_earlier()} title={m.db_tl_earlier()} onclick={() => page(-1)} data-earlier><ChevronLeft size={16} aria-hidden="true" /></button>
		<button type="button" class="nav" onclick={toToday} data-today>{m.db_cal_today()}</button>
		<button type="button" class="nav" aria-label={m.db_tl_later()} title={m.db_tl_later()} onclick={() => page(1)} data-later><ChevronRight size={16} aria-hidden="true" /></button>
	</div>
	{#if field === undefined}
		<div class="no-date" data-timeline-no-date>
			<p>{m.db_tl_no_date()}</p>
			{#if edit !== null && !readonly}
				<button type="button" class="choose" onclick={() => void addDateProperty()}>{m.db_cal_add_date()}</button>
			{/if}
		</div>
	{:else}
		<div class="scroll" bind:this={scroller} onscroll={onScroll} data-timeline-scroll>
			<div class="inner" style:width={`${sideW + width}px`}>
				<div class="hrow" aria-hidden="true">
					{#if sideOn}
						<div class="side sh">
							<div class="c" style:width={`${titleW}px`}>{fieldName(titleField)}</div>
							{#each sideFields as f (f.id)}
								{@const Icon = typeIcon(madeAs(f))}
								<div class="c" style:width={`${COL_W}px`} title={fieldName(f)}><Icon size={12} aria-hidden="true" /> {fieldName(f)}</div>
							{/each}
						</div>
					{/if}
					<div class="scale" style:width={`${width}px`}>
						{#each upper as t (t.day)}
							{@const x = Math.max(0, xOf(dayNumber(t.day)))}
							<div class="top" style:left={`${x}px`} style:width={`${xOf(Math.min(drawn.hi + 1, dayNumber(t.next))) - x}px`}><span>{t.label}</span></div>
						{/each}
						{#each lower as t (t.day)}
							<div class="low" class:cur={t.today} style:left={`${xOf(dayNumber(t.day))}px`} style:width={`${xOf(dayNumber(t.next)) - xOf(dayNumber(t.day))}px`}>{t.label}</div>
						{/each}
					</div>
				</div>
				<div class="grid" aria-hidden="true" style:left={`${sideW}px`} style:width={`${width}px`} style:top={`${HEAD}px`}>
					{#each upper as t (t.day)}
						{#if dayNumber(t.day) > drawn.lo}<i class="major" style:left={`${xOf(dayNumber(t.day))}px`}></i>{/if}
					{/each}
					{#each lower as t (t.day)}
						{#if dayNumber(t.day) > drawn.lo}<i style:left={`${xOf(dayNumber(t.day))}px`}></i>{/if}
						{#if scale === 'day' && weekend(t.day)}<i class="wk" style:left={`${xOf(dayNumber(t.day))}px`} style:width={`${ppd}px`}></i>{/if}
					{/each}
					<i class="now" title={m.db_cal_today()} style:left={`${xOf(dayNumber(today) + 0.5)}px`} data-today-line></i>
				</div>
				<div
					bind:this={body}
					class="body"
					role={sub === null ? 'grid' : 'treegrid'}
					aria-label={label}
					aria-rowcount={lines.length}
					aria-colcount={cols}
					tabindex="-1"
					data-timeline-body
					onkeydown={onKeydown}
					onfocusin={onFocusin}
					onfocusout={onFocusout}
					oncontextmenu={onContextmenu}
				>
					{#each items as item (item.key)}
						{#if item.kind === 'gap'}
							<div class="gap" style:height={`${item.height}px`} aria-hidden="true"></div>
						{:else}
							{@const line = item.line}
							{@const mine = item.key === activeKey}
							<div class="ln" class:head={line.kind === 'head'} role="none" data-chunk={item.chunk} data-key={item.key}>
								{#if line.kind === 'row'}
									{@const row = line.row}
									{@const span = spans.get(row.id)}
									{@const faults = faultsOf(unstored, database, row.id)}
									{@const place = line.sub}
									<div
										class="tr"
										class:dep-on={linking?.to === row.id}
										class:dim={place?.dimmed === true}
										role="row"
										aria-rowindex={item.index + 1}
										aria-level={place === undefined ? undefined : place.depth + 1}
										aria-expanded={place === undefined || place.children === 0 || place.dimmed ? undefined : place.open}
										title={place?.dimmed === true ? m.db_sub_dimmed() : undefined}
										data-timeline-row
										data-row={row.id}
										data-dimmed={place?.dimmed === true ? '' : undefined}
									>
										{#if sideOn}
											<div class="side" role="none">
												<!-- svelte-ignore a11y_click_events_have_key_events: the grid hears the keys of every cell, Enter editing it -->
												<div
													class="c title"
													role="gridcell"
													style:width={`${titleW}px`}
													tabindex={mine && activeCol === 0 ? 0 : -1}
													data-line={line.key}
													data-col={0}
													data-prop={TITLE}
													onclick={(event) => sideClick(event, line, 0)}
												>
													{#if place !== undefined}
														<span class="ind" style:width={`${place.depth * 18}px`} aria-hidden="true"></span>
														{@render toggle(row.id, place)}
													{/if}
													<span class="tv"><CellValue field={titleField} {row} {words} /></span>
													{#if !readonly && faults.length > 0}
														<RowFault {faults} tabbable={mine} onretry={(prop) => onretry(row.id, prop)} ongiveup={(prop) => ongiveup(row.id, prop)} />
													{/if}
													<button type="button" class="opens" tabindex="-1" aria-label={m.db_open_row({ name: nameOf(row) })} onclick={() => onopen(row.id)}>{m.db_open()}</button>
												</div>
												{#each sideFields as f, i (f.id)}
													<!-- svelte-ignore a11y_click_events_have_key_events: the grid hears the keys of every cell, Enter editing it -->
													<div
														class="c"
														class:worked={isComputed(f)}
														role="gridcell"
														style:width={`${COL_W}px`}
														tabindex={mine && activeCol === i + 1 ? 0 : -1}
														aria-label={`${fieldName(f)}`}
														data-line={line.key}
														data-col={i + 1}
														data-prop={f.id}
														onclick={(event) => sideClick(event, line, i + 1)}
													>
														<CellValue field={f} {row} {words} />
													</div>
												{/each}
											</div>
										{/if}
										<!-- svelte-ignore a11y_click_events_have_key_events: Enter on the track opens its row; a press in an empty one sets a day -->
										<div
											class="track"
											class:empty={span === undefined && canMove}
											role="gridcell"
											style:width={`${width}px`}
											tabindex={mine && activeCol === trackCol ? 0 : -1}
											aria-label={trackLabel(row)}
											title={span === undefined && canMove ? m.db_tl_set_day() : undefined}
											data-line={line.key}
											data-col={trackCol}
											data-track
											onclick={(event) => {
												if (span === undefined) emptyPress(event, row);
											}}
										>
											{#if !sideOn && place !== undefined}
												<span class="corner" style:padding-left={`${place.depth * 18}px`}>{@render toggle(row.id, place)}</span>
											{/if}
											{#if span !== undefined}
												{@const shown = preview !== null && preview.row === row.id ? preview : span}
												{@const box = barBox(shown, drawn.lo, ppd)}
												{@const fixed = fixedOf(span)}
												{@const colour = line.group === null ? undefined : colours.get(line.group)}
												{@const moves = !readonly && fixed === undefined && place?.dimmed !== true}
												<div
													class="bar"
													class:moves
													class:drag={preview !== null && preview.row === row.id}
													role="none"
													title={`${nameOf(row)}\n${daysWords(span.start, span.end)}${fixed === undefined ? '' : `\n${m.db_tl_fixed({ name: fieldName(fixed) })}`}`}
													style:left={`${box.left}px`}
													style:width={`${box.width}px`}
													style:--pc={colour === undefined ? undefined : `var(--t-${colour})`}
													data-timeline-bar
													data-row={row.id}
													data-fixed={fixed === undefined ? undefined : ''}
													use:fit={box.width}
													onpointerdown={(event) => barDown(event, span)}
													onclick={(event) => barClick(event, span)}
												>
													{#if moves}<i class="rz l" data-grip="start"></i>{/if}
													<span class="bt" data-bar-title><CellValue field={titleField} {row} {words} /></span>
													{#if !sideOn && !readonly && faults.length > 0}
														<span class="mark"><RowFault {faults} tabbable={false} onretry={(prop) => onretry(row.id, prop)} ongiveup={(prop) => ongiveup(row.id, prop)} /></span>
													{/if}
													{#if moves}<i class="rz r" data-grip="end"></i>{/if}
													{#if preview !== null && preview.row === row.id}
														<span class="tip" data-drag-days>{daysWords(preview.start, preview.end)}</span>
													{/if}
												</div>
												{#if deps !== null && !readonly && place?.dimmed !== true}
													<!-- svelte-ignore a11y_no_static_element_interactions: a pointer's way to link; *Blocked by…* in the row's menu is the keyboard's -->
													<i
														class="dot"
														aria-hidden="true"
														style:left={`${box.left + box.width + 3}px`}
														title={m.db_dep_dot()}
														data-dep-dot={row.id}
														onpointerdown={(event) => dotDown(event, row.id, item.index, box.left + box.width)}
													></i>
												{/if}
											{/if}
										</div>
									</div>
								{:else if line.kind === 'head'}
									<GroupHead {line} field={groupField} {words} index={item.index + 1} span={cols} active={mine} {onfold} gutter={false} />
								{:else if line.kind === 'add'}
									{@const group = line.group}
									{@const under = line.parent}
									<div class="tr add" role="row" aria-rowindex={item.index + 1}>
										<div class="side newc" class:bare={!sideOn} role="none" style:width={sideOn ? `${sideW + 1}px` : undefined}>
											{#if under === undefined}
											<button
												type="button"
												class="new"
												tabindex={mine ? 0 : -1}
												aria-label={group === null ? m.db_new() : m.db_new_in({ name: groupLabel(group, groupField, words) })}
												data-line={line.key}
												data-col={0}
												onclick={() => addAt(line, today)}>+ {m.db_new()}</button
											>
											{:else}
												<!-- offidia's `.db-sub-add`: under the children it adds to, at their depth -->
												<button
													type="button"
													class="new"
													style:margin-left={`${(line.depth ?? 1) * 18 + 20}px`}
													tabindex={mine ? 0 : -1}
													data-line={line.key}
													data-col={0}
													data-sub-add={under}
													onclick={() => addAt(line, today)}>+ {m.db_sub_new()}</button
												>
											{/if}
										</div>
										<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions: *+ New* beside it is the keyboard's way -->
										<div
											class="track addt"
											style:width={`${width}px`}
											title={ghost?.key === line.key ? m.db_cal_new_on({ day: dayWords.format(utcOf(ghost.day)) }) : undefined}
											data-add-track
											onpointermove={(event) => (ghost = { key: line.key, day: dayAt(event.currentTarget, event.clientX) })}
											onpointerleave={() => (ghost = null)}
											onclick={(event) => addAt(line, dayAt(event.currentTarget, event.clientX))}
										>
											{#if ghost?.key === line.key}
												<span class="ghost" style:left={`${xOf(dayNumber(ghost.day))}px`} style:width={`${Math.max(18, ppd)}px`} data-ghost={ghost.day}
													><Plus size={13} aria-hidden="true" /></span
												>
											{/if}
										</div>
									</div>
								{:else if line.kind === 'empty'}
									<div class="tr" role="row" aria-rowindex={item.index + 1}>
										<div class="side emptyc" role="gridcell" tabindex={mine ? 0 : -1} data-line={line.key} data-col={0}>
											{total > 0 ? m.db_rows_no_match() : m.db_rows_none()}
										</div>
									</div>
								{/if}
							</div>
						{/if}
					{/each}
					{#if deps !== null && (arrows.length > 0 || linking !== null)}
						<!-- the arrows of dependencies over the tracks: a press on one takes it apart; the row's menu picks them from the keyboard -->
						<svg class="deps" aria-hidden="true" style:left={`${sideW}px`} style:width={`${width}px`} style:height={`${lines.length * LINE}px`} data-dep-arrows>
							{#each arrows as a (a.key)}
								<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions: *Blocked by…* in the row's menu is the keyboard's way -->
								<g class="dep" class:late={a.late} class:cut={!readonly} data-dep-from={a.from} data-dep-to={a.to} data-late={a.late ? '' : undefined} onclick={() => {
									if (!readonly) deps?.unlink(a.from, a.to);
								}}>
									<title>{a.title}</title>
									<path class="dep-hit" d={a.d} />
									<path class="dep-ln" d={a.d} />
									<path class="dep-hd" d={a.head} />
								</g>
							{/each}
							{#if linking !== null}
								<path class="dep-new" d={`M${linking.x1},${linking.y1}L${linking.x2},${linking.y2}`} data-dep-new />
							{/if}
						</svg>
					{/if}
				</div>
			</div>
		</div>
		{#if undated > 0}
			<p class="count" data-undated>{m.db_cal_undated({ n: undated })}</p>
		{/if}
	{/if}
	<div class="sr" aria-live="polite" data-timeline-said>{said}</div>
	{#if editing !== null && ask !== null && editAnchor !== null && editRow !== undefined && editField !== undefined}
		{#key editing.seq}
			<CellEditor bind:this={cellEditor} {ask} anchor={editAnchor} {ondeleted} />
		{/key}
	{/if}
</div>

<style>
	/* offidia's timeline (db-view-timeline.css). */
	.tl {
		font-size: 14px;
		min-width: 0;
		--pc: var(--accent);
	}

	.bar-top {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px;
		padding: 4px 0 8px;
	}

	.seg {
		display: inline-flex;
		border: 1px solid var(--line);
		border-radius: 6px;
		overflow: hidden;
	}

	.unit {
		border: 0;
		background: none;
		padding: 2px 8px;
		font: inherit;
		font-size: 13px;
		color: var(--muted);
		cursor: pointer;
	}

	.unit + .unit {
		border-left: 1px solid var(--line);
	}

	.unit:hover {
		background: var(--hover);
	}

	.unit.on {
		background: var(--sel);
		color: var(--fg);
		font-weight: 500;
	}

	.sp {
		flex: 1;
	}

	.nav {
		display: grid;
		place-items: center;
		min-width: 28px;
		height: 28px;
		padding: 0 8px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		cursor: pointer;
	}

	.nav:hover {
		background: var(--hover);
	}

	.unit:focus-visible,
	.nav:focus-visible,
	.choose:focus-visible,
	.new:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.scroll {
		overflow-x: auto;
		border: 1px solid var(--line);
		border-radius: 6px;
		position: relative;
	}

	.inner {
		position: relative;
		min-width: 100%;
	}

	.hrow,
	.tr {
		display: flex;
		position: relative;
	}

	.ln {
		height: 34px;
		box-sizing: border-box;
		border-top: 1px solid var(--line);
	}

	.gap {
		width: 1px;
	}

	.body {
		position: relative;
		outline: none;
		overflow-anchor: none;
	}

	.tr {
		height: 100%;
	}

	.side {
		flex: none;
		display: flex;
		position: sticky;
		left: 0;
		z-index: 3;
		background: var(--bg);
		border-right: 1px solid var(--line);
		/* over the line above it too, where an arrow would show through */
		margin-top: -1px;
		border-top: 1px solid var(--line);
		height: calc(100% + 1px);
	}

	.c {
		flex: none;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 8px;
		line-height: 22px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		border-right: 1px solid var(--line);
		min-width: 0;
		outline: none;
		cursor: pointer;
	}

	.c:last-child {
		border-right: 0;
	}

	.c.worked {
		cursor: default;
	}

	.c:hover {
		background: var(--hover);
	}

	.c:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.c.title {
		font-weight: 500;
	}

	.tv {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.opens {
		flex: none;
		margin-left: auto;
		display: none;
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		font: inherit;
		font-size: 12px;
		font-weight: 400;
		line-height: 20px;
		padding: 0 6px;
		color: var(--muted);
		cursor: pointer;
	}

	.tr:hover .opens,
	.c.title:focus .opens {
		display: block;
	}

	.sh .c {
		color: var(--muted);
		font-size: 13px;
		height: 44px;
		padding-top: 19px;
		cursor: default;
	}

	.sh .c:hover {
		background: none;
	}

	.scale {
		position: relative;
		height: 44px;
		flex: none;
	}

	.top {
		position: absolute;
		top: 0;
		height: 22px;
		font-size: 12px;
		line-height: 22px;
		color: var(--muted);
		white-space: nowrap;
	}

	.top span {
		position: sticky;
		left: calc(var(--tl-side) + 8px);
		display: inline-block;
		padding: 0 8px;
	}

	.low {
		position: absolute;
		top: 22px;
		height: 22px;
		font-size: 11px;
		color: var(--faint);
		text-align: center;
		line-height: 22px;
		overflow: hidden;
		white-space: nowrap;
	}

	/* Today's unit: bold and red, and the line through the tracks; named by the line's title, not by colour alone. */
	.low.cur {
		color: var(--danger);
		font-weight: 700;
	}

	.grid {
		position: absolute;
		bottom: 0;
		pointer-events: none;
		z-index: 0;
	}

	.grid i {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 0;
		border-left: 1px solid var(--line);
		opacity: 0.55;
	}

	.grid i.major {
		opacity: 1;
		top: -44px;
	}

	.grid i.wk {
		border: 0;
		background: var(--side);
		opacity: 0.8;
	}

	.grid i.now {
		border-left: 2px solid var(--danger);
		opacity: 0.85;
		z-index: 1;
	}

	.track {
		flex: none;
		position: relative;
		height: 100%;
		outline: none;
	}

	/* offidia's `.db-sub-ind`, `.db-sub-tg`, `.sub-ghost`: a nested title at its depth after its toggle; without the table at
	   the left the toggle stands in the track's corner; a parent drawn only for its sub-item dimmed. */
	.ind {
		flex: none;
		height: 1px;
		margin-right: -4px;
	}

	.stg {
		flex: none;
		display: inline-grid;
		place-items: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}

	.stg :global(svg) {
		transition: transform 0.12s;
	}

	.stg.open :global(svg) {
		transform: rotate(90deg);
	}

	.stg:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.stg.none {
		cursor: default;
	}

	.corner {
		position: sticky;
		left: 0;
		z-index: 2;
		display: inline-flex;
		align-items: center;
		height: 100%;
		padding-right: 2px;
	}

	.tr.dim .c,
	.tr.dim .bar {
		opacity: 0.5;
	}

	.track:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.track.empty,
	.addt {
		cursor: pointer;
	}

	.track.empty:hover {
		background: var(--hover);
	}

	.bar {
		position: absolute;
		top: 4px;
		height: 24px;
		box-sizing: border-box;
		border-radius: 5px;
		background: color-mix(in srgb, var(--pc) 26%, var(--bg));
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--pc) 60%, var(--bg));
		font-size: 13px;
		line-height: 24px;
		white-space: nowrap;
		cursor: pointer;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
		z-index: 1;
		touch-action: none;
	}

	.bar.moves {
		cursor: grab;
	}

	.bar:hover {
		background: color-mix(in srgb, var(--pc) 36%, var(--bg));
	}

	/* A bar that does not move: dashed, so it is not told by its cursor alone. */
	.bar[data-fixed] {
		box-shadow: none;
		outline: 1px dashed color-mix(in srgb, var(--pc) 60%, var(--bg));
		outline-offset: -1px;
	}

	.bt {
		position: absolute;
		left: 8px;
		top: 0;
		pointer-events: none;
		color: var(--fg);
	}

	.bar:global(.out) .bt {
		left: 100%;
		margin-left: 6px;
		color: var(--muted);
	}

	.mark {
		position: absolute;
		right: 2px;
		top: 3px;
	}

	.rz {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 7px;
		cursor: ew-resize;
		border-radius: 5px;
	}

	.rz.l {
		left: 0;
	}

	.rz.r {
		right: 0;
	}

	.rz:hover {
		background: var(--pc);
		opacity: 0.6;
	}

	.bar.drag {
		z-index: 2;
		box-shadow:
			inset 0 0 0 2px var(--pc),
			0 2px 6px rgba(15, 15, 15, 0.2);
	}

	.tip {
		position: absolute;
		bottom: 100%;
		left: 0;
		margin-bottom: 3px;
		background: var(--fg);
		color: var(--bg);
		border-radius: 4px;
		padding: 0 6px;
		font-size: 11px;
		line-height: 18px;
		pointer-events: none;
	}

	.ghost {
		position: absolute;
		top: 4px;
		height: 24px;
		box-sizing: border-box;
		border-radius: 5px;
		border: 1px dashed var(--faint);
		color: var(--faint);
		display: grid;
		place-items: center;
		pointer-events: none;
	}

	/* Without the table at the left the button floats over the track. */
	.newc.bare {
		border-right: 0;
		background: none;
	}

	.new {
		border: 0;
		background: none;
		color: var(--faint);
		padding: 0 8px;
		font: inherit;
		cursor: pointer;
		white-space: nowrap;
		border-radius: 4px;
		width: 100%;
		text-align: left;
	}

	.new:hover {
		background: var(--hover);
	}

	.new:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.add .addt {
		position: absolute;
		left: var(--tl-side);
		top: 0;
	}

	.add .newc {
		z-index: 4;
	}

	.emptyc {
		align-items: center;
		padding: 0 8px;
		color: var(--faint);
		border-right: 0;
		outline: none;
	}

	.emptyc:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.ln.head {
		background: var(--side);
	}

	.ln.head :global(.ghc) {
		position: sticky;
		left: 0;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		height: 100%;
		padding: 0 8px;
		font-weight: 500;
		outline: none;
		z-index: 3;
	}

	.ln.head :global(.ghc:focus) {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.ln.head :global(.ghc .tg) {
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

	.ln.head :global(.ghc .cnt) {
		color: var(--faint);
		font-size: 13px;
		font-weight: 400;
	}

	.count,
	.no-date {
		margin: 0;
		padding: 10px 2px;
		color: var(--faint);
		font-size: 13px;
	}

	.no-date p {
		margin: 0 0 8px;
	}

	.choose {
		border: 1px solid var(--line);
		border-radius: 5px;
		background: none;
		color: var(--fg);
		padding: 4px 10px;
		font: inherit;
		cursor: pointer;
	}

	/* The arrows of dependencies (offidia's .tl-dep): over the tracks, under the table at the left; a late one is red and
	   dashed, so it is not told by its colour alone. */
	.deps {
		position: absolute;
		top: 0;
		pointer-events: none;
		z-index: 2;
		overflow: visible;
	}

	.dep path {
		fill: none;
		stroke: var(--muted);
		stroke-width: 1.5;
	}

	.dep .dep-hd {
		fill: var(--muted);
		stroke: none;
	}

	.dep .dep-hit {
		stroke: transparent;
		stroke-width: 11;
	}

	.dep.cut .dep-hit {
		pointer-events: stroke;
		cursor: pointer;
	}

	.dep:hover .dep-ln {
		stroke-width: 2.5;
	}

	.dep.late .dep-ln {
		stroke: var(--danger);
		stroke-dasharray: 5 3;
	}

	.dep.late .dep-hd {
		fill: var(--danger);
	}

	.deps .dep-new {
		fill: none;
		stroke: var(--accent);
		stroke-width: 2;
		stroke-dasharray: 4 3;
	}

	/* The dot at a bar's end that draws a link, shown on hover and on the track's focus. */
	.dot {
		position: absolute;
		top: 12px;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--bg);
		box-shadow: inset 0 0 0 2px var(--muted);
		cursor: crosshair;
		opacity: 0;
		z-index: 2;
		touch-action: none;
	}

	.tr:hover .dot,
	.track:focus .dot,
	.dot:hover {
		opacity: 1;
	}

	.dot:hover {
		box-shadow: inset 0 0 0 3px var(--accent);
	}

	.tr.dep-on .track {
		background: color-mix(in srgb, var(--accent) 10%, transparent);
	}

	.tr.dep-on .bar {
		box-shadow: 0 0 0 2px var(--accent);
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	@media print {
		.bar-top,
		.opens,
		.new,
		.rz,
		.dot,
		.ln.head :global(.ghc .tg) {
			display: none !important;
		}
	}
</style>
