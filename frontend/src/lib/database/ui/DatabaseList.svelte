<!--
	@component
	A database's list (D-053, offidia's `listView`, db-view-list-gallery.js): a line a row (`ListLine`), its icon, its
	title and the values it holds at the right; when grouped, each group's heading that folds, its rows and its *New*;
	*New* at the end otherwise; the empty view's words as the table's. It shows what it is given and calls back: the owner
	searches, filters, sorts, groups and stores. Long lists draw only the lines near the window (`LinesWindow`).

	A press on a line opens its row; a drag moves it (`dragItem`): behind the row it lands after where no sort stands,
	into another group by `movedCells` (in two levels each level whose group changes, as one step), onto a folded
	heading into that group alone; a group that takes no row says why
	in its heading's title. The keyboard: one Tab stop, ↑ ↓ Home End PageUp PageDown over the lines, Enter opens a row,
	folds a heading, makes a row on *New*; the menu key or Shift+F10 opens the row's menu; Alt+↑ ↓ moves the row, said
	in a live region. A value's links are Tab stops on the focused line alone. Where rows are ticked, a line's checkbox
	ticks its row (with Shift, the rows between) and so does Shift+Space; the owner keeps the ticks.

	Nested (`sub`, D-064), each row stands under its parent, indented after a toggle (Alt+→ opens, Alt+← folds); a parent
	the filter hides is drawn dimmed, opened but neither ticked, held nor dragged; *+ New sub-item* stands under an open
	parent's children. A line dragged onto another's middle goes under it, near its edges beside it; Alt+Shift+→ moves a
	row under the row above, Alt+Shift+← out to its parent's level.
-->
<script lang="ts">
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { SUB_MARK, leavesOf, levelsOf } from '../group';
	import type { Group } from '../group';
	import { TITLE, fieldOf } from '../types';
	import type { Database, Field, ReadWords, Row, Value, View } from '../types';
	import { dragItem, onDragEnd } from './drag-items';
	import { leafLabel } from './group-label';
	import GroupHead from './GroupHead.svelte';
	import { kindLabel } from './labels';
	import { LINE_HEIGHT, viewLines } from './lines';
	import type { Line, LineCache } from './lines';
	import { LinesWindow } from './lines-window.svelte';
	import ListLine from './list/ListLine.svelte';
	import { locateRow } from './row-drop';
	import type { RowTarget } from './row-drop';
	import { faultsOf, refusalOf, rowFields, rowMove, rowStep } from './view-rows';
	import { mayParent } from '../sub-items';
	import { keyParent, parentValue } from './sub-rows';
	import type { SubView } from './sub-rows';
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
		/** In the trash: nothing changes, rows open. */
		readonly?: boolean;
		/** By row, then property: the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		/** Group keys. */
		folded: ReadonlySet<string>;
		onfold(key: string, folded: boolean): void;
		/** A row dragged or moved by the keys into another group: the value of the property grouped by. */
		onset(cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>): void;
		/** A row dragged or moved by the keys: its place among the rows, after `after` (null: first). */
		onplace(row: string, after: string | null): void;
		/** A sort stands (the member's own included): a row keeps its place, a grouped row still changes its group. */
		sorted: boolean;
		/** *New*: the owner makes the row and answers its id; the list focuses its line once it shows. */
		onadd(group: Group | null): string | null;
		/** A press on a line, Enter. */
		onopen(row: string): void;
		/** The row's menu: its ⋯, a right click, the menu key. */
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
		/** The row the focus is in: the owner keeps it shown though a filter or a sort would move it. */
		onhold(row: string | null): void;
		/** The rows ticked, by id; with `ontick`, each line has its checkbox. */
		ticked?: ReadonlySet<string>;
		/** A line's tick pressed or Shift+Space; `run`: with Shift, the rows between. */
		ontick?(row: string, run: boolean): void;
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
		readonly = false,
		unstored,
		folded,
		onfold,
		onset,
		onplace,
		sorted,
		onadd,
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		onhold,
		ticked = new Set<string>(),
		ontick,
		sub = null
	}: Props = $props();

	let root = $state<HTMLElement | undefined>(undefined);
	let body = $state<HTMLElement | undefined>(undefined);

	// ---- What is drawn ---------------------------------------------------------------------------------------------

	const fields = $derived(rowFields(database, view));
	const titleField = $derived(fieldOf(database, TITLE) as Field);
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
	const lines = $derived(viewLines(rows, groups, folded, { add: !readonly, groupFoot: false, foot: false }, cache, sub?.lines));
	const byId = $derived(new Map(rows.map((row) => [row.id, row])));
	const keyIndex = $derived(new Map(lines.map((line, i) => [line.key, i])));

	// ---- The one Tab stop ------------------------------------------------------------------------------------------

	/** The line that takes Tab, by its key, and its place, kept for when its line is gone. */
	let active = $state<{ key: string; index: number }>({ key: '', index: 0 });
	const at = $derived.by(() => {
		if (lines.length === 0) return -1;
		return keyIndex.get(active.key) ?? Math.min(Math.max(active.index, 0), lines.length - 1);
	});
	const activeKey = $derived(lines[at]?.key ?? '');
	/** Whether the focus is in the list. */
	let inside = $state(false);

	const win = new LinesWindow<Line>({
		lines: () => lines,
		estimate: (line) => LINE_HEIGHT[line.kind],
		pinned: () => (at >= 0 ? [at] : []),
		layout: () => fields.map((f) => f.id).join(','),
		host: () => root,
		body: () => body,
		lineHeight: LINE_HEIGHT.row
	});
	const items = $derived(win.items);

	onMount(() => win.attach());

	/** The element of line `key` that takes the focus. */
	function lineEl(key: string): HTMLElement | null {
		return body?.querySelector<HTMLElement>(`[data-line="${CSS.escape(key)}"]`) ?? null;
	}

	/** Make line `index` the Tab stop, draw it, focus it. */
	function focusLine(index: number): void {
		const line = lines[index];
		if (line === undefined) return;
		active = { key: line.key, index };
		flushSync();
		lineEl(line.key)?.focus();
	}

	/** Focus the line of `row`, drawing it and scrolling to it; false when it is not in this list. */
	export function focusRow(row: string): boolean {
		const index = lines.findIndex((l) => l.kind === 'row' && l.row.id === row && l.sub?.dimmed !== true);
		if (index < 0) return false;
		focusLine(index);
		lineEl(lines[index].key)?.scrollIntoView({ block: 'nearest' });
		return true;
	}

	// ---- The row held ----------------------------------------------------------------------------------------------

	const holdRow = $derived.by(() => {
		const line = inside ? lines[at] : undefined;
		// a parent drawn dimmed for its sub-item is not held: the filter would keep it shown
		return line?.kind === 'row' && line.sub?.dimmed !== true ? line.row.id : null;
	});
	let held: string | null = null;
	$effect(() => {
		const row = holdRow;
		if (row === held) return;
		held = row;
		untrack(() => onhold(row));
	});

	// A value's links are Tab stops on the line that is the list's stop alone.
	$effect(() => {
		void items;
		const stop = activeKey;
		for (const a of body?.querySelectorAll<HTMLElement>('[data-list-row] a[href]') ?? []) {
			a.tabIndex = a.closest<HTMLElement>('[data-line]')?.dataset.line === stop ? 0 : -1;
		}
	});

	// ---- Rows made, moved and focused once drawn -------------------------------------------------------------------

	/** A row to focus once its line is drawn: in `group` when given, or on that group's heading when folded. */
	let pending = $state<{ row: string; group?: string | null } | null>(null);
	$effect(() => {
		const p = pending;
		if (p === null) return;
		let found: number | undefined;
		if (p.group === undefined) {
			const i = lines.findIndex((l) => l.kind === 'row' && l.row.id === p.row && l.sub?.dimmed !== true);
			found = i < 0 ? undefined : i;
		} else {
			const key = p.group === null ? `r:${p.row}` : `g:${p.group}:r:${p.row}`;
			found = keyIndex.get(key) ?? headOf(p.group);
		}
		if (found === undefined) return;
		const index = found;
		untrack(() => (pending = null));
		void tick().then(() => focusLine(index));
	});

	function add(group: Group | null, parent?: string): void {
		if (readonly) return;
		const id = parent !== undefined && sub !== null ? sub.add(parent, group) : onadd(group);
		if (id !== null) pending = { row: id };
	}

	/** What the live region says. */
	let said = $state('');
	function say(text: string): void {
		// The same words twice are said twice: the region is emptied first.
		said = '';
		void tick().then(() => (said = text));
	}

	const moveScope = $derived<MoveScope>({ rows, groups: leaves, levels: groupLevels, sorted });
	/** Lines are dragged: not in the trash, nor where a sort stands and nothing is grouped. */
	const movable = $derived(!readonly && (groups.length > 0 || !sorted || sub !== null));
	/** The row being dragged and its group, once the drag has begun. */
	let dragging = $state<{ row: Row; from: string | null } | null>(null);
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

	/** A press on row line `line`: a drag past 5 px moves it, else it opens. */
	function lineDown(event: PointerEvent, line: Line & { kind: 'row' }): void {
		const el = root;
		const b = body;
		if (event.target instanceof Element && event.target.closest('input') !== null) return;
		if (!movable || line.sub?.dimmed === true || el === undefined || b === undefined) return;
		endDrag?.();
		const item = event.currentTarget as HTMLElement;
		const { row, group: from } = line;
		endDrag = dragItem<RowTarget | null>(event, {
			ghost: row.title === '' ? words.untitled : row.title,
			scroller: win.scroller,
			locate: (_x, y) => {
				if (dragging === null) dragging = { row, from };
				return locateRow({ body: b, clip: el, inset: 0, lines, keyIndex, rows, groups: leaves, sorted, takes: (to) => takes(row, from, to), tree: sub?.tree }, row, y);
			},
			drop: (target) => {
				if (target !== null) moveRow(row, from, target.group, target.index, target.parent);
			},
			click: () => onopen(row.id)
		});
		onDragEnd(() => {
			dragging = null;
			endDrag = null;
		});
		const index = keyIndex.get(line.key);
		if (index !== undefined) active = { key: line.key, index };
		const own = event.target instanceof Element ? event.target.closest('a, button') : null;
		if (own === null) item.focus({ preventScroll: true });
	}

	/** A click on row line `line`: it opens where nothing drags it (a drag's own press opens it otherwise), and by a
	 * screen reader's own click, which no pointer made (`detail` 0); a value's link and a button answer their own. */
	function lineClick(event: MouseEvent, line: Line & { kind: 'row' }): void {
		const drags = movable && line.sub?.dimmed !== true;
		if ((drags && event.detail !== 0) || (event.target instanceof Element && event.target.closest('a, button, input') !== null)) return;
		onopen(line.row.id);
	}

	/** Alt+↑ or ↓ on row line `line`: the row one place up or down, or into the next group. */
	function keyMove(line: Line & { kind: 'row' }, dir: -1 | 1): void {
		const step = rowStep(moveScope, line.row, line.group, dir);
		if (step === null) return;
		const done = moveRow(line.row, line.group, step.to, step.index);
		if (done === 'refused') say(refusalOf(moveScope, line.row, line.group, step.to ?? '', 'row') ?? m.db_row_drop_none());
		if (done !== 'moved') return;
		pending = { row: line.row.id, group: step.to };
		const group = step.to === null ? undefined : leaves.find((g) => g.key === step.to);
		if (group === undefined) say(m.db_row_moved_place({ n: (step.index ?? 0) + 1, count: rows.length }));
		else if (step.to !== line.group) say(m.db_board_moved({ group: leafLabel(group, groupFields) }));
		else say(m.db_board_moved_place({ n: (step.index ?? 0) + 1, count: group.rows.length, group: leafLabel(group, groupFields) }));
	}

	/** Alt+→ or Alt+← (`right`) on a nested row's line: opens or folds it; with `shift`, moves it under the row above at its
	 * level or out to its parent's level, the focus with it. */
	function subKey(line: Line & { kind: 'row' }, index: number, right: boolean, shift: boolean): void {
		const place = line.sub;
		if (sub === null || place === undefined || place.dimmed) return;
		if (!shift) {
			if (place.children > 0 && place.open !== right) sub.toggle(line.row.id, right);
			return;
		}
		if (readonly) return;
		const to = keyParent(sub.tree, line.row.id, right ? 'in' : 'out', lines, index);
		if (to === null) return;
		onset([{ row: line.row.id, field: sub.field, value: parentValue(to.parent) }]);
		if (to.parent !== null) sub.toggle(to.parent, true);
		if (to.after !== undefined && !sorted) onplace(line.row.id, to.after);
		const parent = to.parent;
		if (parent === null) say(m.db_sub_moved_top());
		else {
			const drawn = lines.find((one): one is Line & { kind: 'row' } => one.kind === 'row' && one.row.id === parent);
			const name = (byId.get(parent) ?? drawn?.row)?.title ?? '';
			say(m.db_sub_moved_in({ name: name === '' ? words.untitled : name }));
		}
		pending = { row: line.row.id, group: line.group };
	}

	function openRowMenu(row: string, anchor: HTMLElement | { x: number; y: number }): void {
		const entries = rowEntries(row);
		if (entries.length > 0) openMenu(anchor, entries);
	}

	// ---- Events of the list ----------------------------------------------------------------------------------------

	function onKeydown(event: KeyboardEvent): void {
		const el = event.target;
		if (!(el instanceof HTMLElement) || !el.hasAttribute('data-line') || body?.contains(el) !== true) return;
		if (event.isComposing || event.keyCode === 229) return;
		const index = keyIndex.get(el.dataset.line ?? '');
		const line = index === undefined ? undefined : lines[index];
		if (index === undefined || line === undefined) return;
		const altGraph = event.getModifierState('AltGraph');
		if (event.altKey && !altGraph && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
			event.preventDefault();
			if (line.kind === 'row' && movable && line.sub?.dimmed !== true) keyMove(line, event.key === 'ArrowUp' ? -1 : 1);
			return;
		}
		if (event.altKey && !altGraph && !event.ctrlKey && !event.metaKey && sub !== null && line.kind === 'row' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
			event.preventDefault();
			subKey(line, index, event.key === 'ArrowRight', event.shiftKey);
			return;
		}
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (line.kind === 'row' && line.sub?.dimmed !== true && ontick !== undefined && event.shiftKey && event.key === ' ') {
			event.preventDefault();
			ontick(line.row.id, false);
			return;
		}
		if (line.kind === 'row' && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
			event.preventDefault();
			openRowMenu(line.row.id, el);
			return;
		}
		if (event.shiftKey) return;
		const last = lines.length - 1;
		let to: number | undefined;
		switch (event.key) {
			case 'ArrowUp':
				to = Math.max(0, index - 1);
				break;
			case 'ArrowDown':
				to = Math.min(last, index + 1);
				break;
			case 'Home':
				to = 0;
				break;
			case 'End':
				to = last;
				break;
			case 'PageUp':
				to = Math.max(0, index - win.pageLines);
				break;
			case 'PageDown':
				to = Math.min(last, index + win.pageLines);
				break;
			case 'Enter':
			case ' ':
				if (line.kind === 'row' && event.key === 'Enter') onopen(line.row.id);
				else if (line.kind === 'head') onfold(line.group.key, !line.folded);
				else if (line.kind === 'add') add(line.group, line.parent);
				else return;
				event.preventDefault();
				return;
			default:
				return;
		}
		event.preventDefault();
		focusLine(to);
	}

	function onFocusin(event: FocusEvent): void {
		inside = true;
		const key = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-line]')?.dataset.line : undefined;
		const index = key === undefined ? undefined : keyIndex.get(key);
		if (key !== undefined && index !== undefined && key !== activeKey) active = { key, index };
	}

	function onFocusout(event: FocusEvent): void {
		const to = event.relatedTarget;
		if (!(to instanceof Node) || root?.contains(to) !== true) inside = false;
	}

	function onContextmenu(event: MouseEvent): void {
		const line = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-list-row]') : null;
		if (line === null || body?.contains(line) !== true) return;
		event.preventDefault();
		openRowMenu(line.dataset.row ?? '', { x: event.clientX, y: event.clientY });
	}

	const label = $derived(view.name === '' ? kindLabel(view.kind) : view.name);
</script>

<div class="dbl" bind:this={root}>
	<div
		bind:this={body}
		class="body"
		role={sub === null ? 'grid' : 'treegrid'}
		aria-label={label}
		aria-rowcount={lines.length}
		aria-colcount={1}
		aria-readonly="true"
		aria-multiselectable={ontick === undefined ? undefined : 'true'}
		tabindex="-1"
		data-database-list
		data-ticking={ticked.size > 0 ? '' : undefined}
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
				{@const refuses = dragging !== null && line.kind === 'head' && groupLevels.length > 0 && !takes(dragging.row, dragging.from, line.group.key)}
				{@const subRefuses = dragging !== null && sub !== null && line.kind === 'row' && !mayParent(sub.tree, dragging.row.id, line.row.id)}
				<div
					class="ln"
					role="none"
					data-chunk={item.chunk}
					data-key={item.key}
					data-refuses={refuses || subRefuses ? '' : undefined}
					title={refuses && dragging !== null ? refusalOf(moveScope, dragging.row, dragging.from, line.group.key, 'row') : subRefuses ? m.db_sub_refused() : undefined}
				>
					{#if line.kind === 'row'}
						<ListLine
							{line}
							index={item.index + 1}
							{fields}
							{titleField}
							{words}
							faults={faultsOf(unstored, database, line.row.id)}
							active={mine}
							onpointerdown={(event) => lineDown(event, line)}
							onclick={(event) => lineClick(event, line)}
							onmenu={(anchor) => openRowMenu(line.row.id, anchor)}
							onretry={(prop) => onretry(line.row.id, prop)}
							ongiveup={(prop) => ongiveup(line.row.id, prop)}
							ticked={ontick === undefined || line.sub?.dimmed === true ? null : ticked.has(line.row.id)}
							ontick={(run) => ontick?.(line.row.id, run)}
							ontoggle={sub === null ? undefined : (open) => sub?.toggle(line.row.id, open)}
						/>
					{:else if line.kind === 'head'}
						<GroupHead {line} field={groupFields[line.depth ?? 0]} {words} index={item.index + 1} span={1} active={mine} {onfold} gutter={false} />
					{:else if line.kind === 'add' || line.kind === 'empty'}
						<div role="row" class="tr" aria-rowindex={item.index + 1}>
							<div role="gridcell" class="nc" class:empty={line.kind === 'empty'} tabindex={mine ? 0 : -1} data-line={line.key}>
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
	<div class="sr-only" aria-live="polite" data-list-said>{said}</div>
</div>

<style>
	/* offidia's list (db-view-list.css, db-base.css). */
	.dbl {
		font-size: 14px;
		min-width: 0;
	}

	.body {
		position: relative;
		overflow-anchor: none;
		padding: 4px 0;
		outline: none;
	}

	.gap {
		width: 1px;
	}

	/* A row dragged over a group's heading: the group it lands in; one that takes no row is crossed by a dashed edge, not
	 * by a colour alone, and its title says why. */
	.ln:global([data-drop-on]) :global(.ghc) {
		background: var(--hover);
	}

	.ln[data-refuses]:global([data-drop-on]) :global(.ghc) {
		background: none;
		outline: 2px dashed var(--line);
		outline-offset: -2px;
		cursor: not-allowed;
	}

	.body :global(.ghc) {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 12px 0 4px;
		font-weight: 500;
		outline: none;
		border-radius: 4px;
	}

	.body :global(.ghc:focus) {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.body :global(.ghc .tg) {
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

	.body :global(.ghc .tg:hover) {
		background: var(--hover);
		color: var(--fg);
	}

	.body :global(.ghc .gl.faint),
	.body :global(.ghc .cnt) {
		color: var(--faint);
	}

	.body :global(.ghc .cnt) {
		font-size: 13px;
		font-weight: 400;
	}

	.nc {
		outline: none;
		border-radius: 4px;
	}

	.nc:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.nc.empty {
		padding: 14px 6px;
		color: var(--faint);
	}

	.add {
		border: 0;
		background: none;
		color: var(--faint);
		padding: 6px;
		cursor: pointer;
		border-radius: 4px;
		user-select: none;
		font: inherit;
		width: 100%;
		text-align: left;
	}

	.add:hover {
		background: var(--hover);
		color: var(--muted);
	}

	/* offidia's `.db-sub-add`: under the children it adds to, at their depth. */
	.add.sub-add {
		padding-left: calc(6px + var(--sd, 1) * 18px + 22px);
		font-size: 13px;
	}

	/* A line dragged onto another's middle goes under it: that line is marked; one it may not go under, dashed. */
	.ln:global([data-drop-on]) :global(.li) {
		background: color-mix(in srgb, var(--accent) 16%, var(--bg));
	}

	.ln[data-refuses]:global([data-drop-on]) :global(.li) {
		background: none;
		outline: 2px dashed var(--line);
		outline-offset: -2px;
		cursor: not-allowed;
	}

	@media print {
		.body :global(.ghc .tg),
		.add {
			display: none !important;
		}
	}
</style>
