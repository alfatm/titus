<!--
	@component
	A database's board (D-053, offidia's `boardView`, db-view-board.js): a column a group, the one of no value first, its
	pill or name and its count at the head, *New* at its foot; a card a row (`BoardCard`). A column draws its first 100
	cards, *Show more* the next 100. The board scrolls sideways inside itself. Grouped in two levels (D-072), the groups
	within lie as lanes across the columns: the columns' heads once at the top, kept in sight as the board scrolls in
	itself, each lane under a head of its own that folds it.

	Cards are dragged (`dragItem`) between columns and lanes and within one: a drop writes each grouped property whose
	group changes by `movedCells`, in one step, and, where no sort stands, places the row behind the card it lands after. A column whose value cannot be said takes
	no drop and says why in its title. From the keyboard the board is one Tab stop: arrows, Home and End move among the
	cards, *Show more* and *New*; Enter opens; Alt+arrows move the card, said in a live region; the menu key or
	Shift+F10 opens its menu. Nothing is stored here: the owner is handed what to write.
-->
<script module lang="ts">
	/** Focus the card of `row` on the board shown (the first, when the row stands in two columns). */
	export function focusCard(row: string): boolean {
		const card = document.querySelector<HTMLElement>(`[data-board-card][data-row="${CSS.escape(row)}"]`);
		if (card === null) return false;
		card.focus();
		return true;
	}
</script>

<script lang="ts">
	import { ChevronDown, ChevronRight, Plus } from '@lucide/svelte';
	import { onDestroy, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import type { DatabaseEdit } from '../edit';
	import { laneKey, leavesOf, levelsOf } from '../group';
	import type { Group } from '../group';
	import { TITLE, fieldOf } from '../types';
	import type { Database, Field, Row, Value, View, Words } from '../types';
	import BoardCard from './board/BoardCard.svelte';
	import { PAGE, cardFields } from './board/board';
	import { dragItem, onDragEnd } from './drag-items';
	import { groupLabel, leafLabel } from './group-label';
	import { kindLabel } from './labels';
	import OptionPill from './OptionPill.svelte';
	import { scrollerOf } from './scroller';
	import { faultsOf, groupCells, placeAfter, refusalOf } from './view-rows';

	interface Props {
		database: Database;
		view: View;
		/** `groupRows` of rows already searched, filtered, sorted. */
		groups: readonly Group[];
		/** Rows of the database: *No rows match* apart from *No rows yet*. */
		total: number;
		words: Words;
		/** null: locked; cards still move and are made (D-052). */
		edit: DatabaseEdit | null;
		/** In the trash: cards open, nothing else. */
		readonly?: boolean;
		/** By row, then property; the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		onset(cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>): void;
		/** Its place among the rows, only where no sort stands. */
		onplace(row: string, after: string | null): void;
		/** A sort stands (the member's own included): a drop changes the group alone, no line is drawn. */
		sorted: boolean;
		/** *New* in a column: the owner makes the row and opens it. */
		onadd(group: Group): void;
		/** A press on a card, Enter. */
		onopen(row: string): void;
		/** The card's ⋯, a right click, the menu key. */
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
		/** *Choose a property to group by*, when the view has none it can be grouped by. */
		ongroup(anchor: HTMLElement): void;
		/** A row's sub-items and how many are done (D-064); null: it has none, or sub-items are off. */
		subOf?(row: string): { done: number | null; total: number } | null;
		/** The lanes folded, by `laneKey`, kept by the owner as a table's folded groups. */
		folded?: ReadonlySet<string>;
		onfold?(key: string, folded: boolean): void;
	}

	let {
		database,
		view,
		groups,
		total,
		words,
		edit,
		readonly = false,
		unstored,
		onset,
		onplace,
		sorted,
		onadd,
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		ongroup,
		subOf = () => null,
		folded = new Set<string>(),
		onfold = () => {}
	}: Props = $props();

	const levels = $derived(levelsOf(view, database, words));
	const field = $derived(levels[0]?.field);
	/** The property the lanes are by; undefined: one level, no lanes. */
	const laneField = $derived(levels[1]?.field);
	/** The groups that hold cards: each column's own in two levels. */
	const leaves = $derived(leavesOf(groups));
	const scope = $derived({ groups: leaves, levels });
	const titleField = $derived(fieldOf(database, TITLE) as Field);
	const fields = $derived(cardFields(database, view));
	/** The rows the board shows: where a card lands is told among them. */
	const allRows = $derived(leaves.flatMap((g) => g.rows));

	/** How many cards each column draws, by its key; absent: `PAGE`. */
	const limits = new SvelteMap<string, number>();
	/** Rows moved here: drawn wherever they land, even past a column's limit. */
	const pinned = new SvelteSet<string>();

	const cardKey = (group: string, row: string): string => `c:${group}:${row}`;
	const moreKey = (group: string): string => `m:${group}`;
	const newKey = (group: string): string => `n:${group}`;

	/** A column, or in two levels a column's part in a lane: one group that holds cards. */
	interface Column {
		group: Group;
		/** Its name in words, both levels' in two (`leafLabel`). */
		name: string;
		cards: Row[];
		left: number;
		/** The column's stops, in order: its cards, *Show more*, *New*. */
		items: string[];
	}

	/** A row of columns: the board's one, or a lane of the second level. */
	interface Lane {
		/** `laneKey` of the lane's group; '' for the board's one row. */
		key: string;
		/** The lane's group in the first column: what the lane stands for. Null for the board's one row. */
		group: Group | null;
		name: string;
		/** The cards in it, each once. */
		count: number;
		folded: boolean;
		columns: Column[];
	}

	function columnOf(group: Group): Column {
		const limit = limits.get(group.key) ?? PAGE;
		const cards = group.rows.filter((r, i) => i < limit || pinned.has(r.id));
		const left = group.rows.length - cards.length;
		const items = cards.map((r) => cardKey(group.key, r.id));
		if (left > 0) items.push(moreKey(group.key));
		if (!readonly) items.push(newKey(group.key));
		return { group, name: leafLabel(group, [field, laneField]), cards, left, items };
	}

	const lanes: Lane[] = $derived.by(() => {
		if (field === undefined) return [];
		const first = groups[0]?.subgroups;
		if (laneField === undefined || first === undefined) {
			return [{ key: '', group: null, name: '', count: 0, folded: false, columns: groups.map(columnOf) }];
		}
		return first.map((sub, j) => {
			const parts = groups.flatMap((top) => top.subgroups?.[j] ?? []);
			const key = laneKey(sub.path[1] ?? '');
			const count = new Set(parts.flatMap((g) => g.rows.map((r) => r.id))).size;
			return { key, group: sub, name: groupLabel(sub, laneField), count, folded: folded.has(key), columns: parts.map(columnOf) };
		});
	});
	/** The lanes drawn open: where the keys and a drop go. */
	const open = $derived(lanes.filter((lane) => !lane.folded));

	const empty = $derived(groups.every((g) => g.rows.length === 0));

	/** The stop last focused or moved to; the board's Tab stop when it still stands, else the first. */
	let active = $state<string | null>(null);
	const stop = $derived.by(() => {
		const all = open.flatMap((lane) => lane.columns.flatMap((c) => c.items));
		return active !== null && all.includes(active) ? active : (all[0] ?? null);
	});

	/** A stop to focus once it is drawn: a card moved by the keyboard. */
	let pending = $state<string | null>(null);
	/** What the live region says. */
	let said = $state('');
	/** The card being dragged and its column, once the drag has begun. */
	let dragging = $state<{ row: Row; from: string } | null>(null);
	/** What ends the drag under way. */
	let endDrag: (() => void) | null = null;

	let board: HTMLElement | undefined = $state(undefined);

	onDestroy(() => endDrag?.());

	/** The element of stop `key` on this board. */
	function elementOf(key: string): HTMLElement | null {
		return board?.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"]`) ?? null;
	}

	function focusItem(key: string): void {
		active = key;
		elementOf(key)?.focus();
	}

	// A card moved by the keyboard keeps the focus once it is drawn in its new place.
	$effect(() => {
		const key = pending;
		void lanes;
		if (key === null) return;
		const el = elementOf(key);
		if (el === null) return;
		pending = null;
		active = key;
		el.focus();
	});

	// A value's link is reached by Tab from the card focused alone: the board is one Tab stop.
	$effect(() => {
		void lanes;
		const at = stop;
		for (const a of board?.querySelectorAll<HTMLElement>('[data-board-card] a[href]') ?? []) {
			a.tabIndex = a.closest<HTMLElement>('[data-item]')?.dataset.item === at ? 0 : -1;
		}
	});

	/** Whether a card of column `from` can be dropped into column `to`. */
	function takes(row: Row, from: string, to: string): boolean {
		return levels.length > 0 && refusalOf(scope, row, from, to, 'card') === undefined;
	}

	function say(text: string): void {
		// The same words twice are said twice: the region is emptied first.
		said = '';
		void tick().then(() => (said = text));
	}

	/**
	 * Move the card of `row` from column `from` to slot `index` of column `to` (among its cards, itself left out): the
	 * values by `groupCells` when the column or the lane changes, in one step, the place behind the card it lands after
	 * where no sort stands. Answers whether anything was handed to the owner.
	 */
	function moveCard(row: Row, from: string, to: string, index: number): boolean {
		const column = open.flatMap((lane) => lane.columns).find((c) => c.group.key === to);
		if (levels.length === 0 || column === undefined) return false;
		const others = column.cards.filter((r) => r.id !== row.id);
		if (from === to) {
			if (sorted || column.cards.findIndex((r) => r.id === row.id) === index) return false;
			const after = placeAfter(allRows, row.id, others, index);
			if (after === undefined) return false;
			onplace(row.id, after);
			return true;
		}
		const cells = groupCells(scope, row, from, to);
		if (!Array.isArray(cells) || cells.length === 0) return false;
		pinned.add(row.id);
		onset(cells.map((cell) => ({ row: row.id, ...cell })));
		if (!sorted) {
			const after = placeAfter(allRows, row.id, others, Math.min(index, others.length));
			if (after !== undefined) onplace(row.id, after);
		}
		return true;
	}

	function cardDown(event: PointerEvent, row: Row, from: string): void {
		const el = board;
		if (readonly || el === undefined || field === undefined) return;
		endDrag?.();
		const card = event.currentTarget as HTMLElement;
		// in lanes the board scrolls both ways in itself, its columns' heads kept at its top
		const laned = laneField !== undefined;
		endDrag = dragItem<{ group: string; index: number } | null>(event, {
			ghost: row.title === '' ? words.untitled : row.title,
			scroller: laned ? el : scrollerOf(el),
			across: el,
			locate: (x, y) => {
				if (dragging === null) dragging = { row, from };
				const col = Array.from(el.querySelectorAll<HTMLElement>('[data-col]')).find((c) => {
					const box = c.getBoundingClientRect();
					return x >= box.left && x <= box.right && (!laned || (y >= box.top && y <= box.bottom));
				});
				const key = col?.dataset.col;
				if (col === undefined || key === undefined) return null;
				if (!takes(row, from, key)) return { target: null, mark: col };
				const cards = Array.from(col.querySelectorAll<HTMLElement>('[data-board-card]')).filter((c) => c.dataset.row !== row.id);
				let index = cards.length;
				for (let i = 0; i < cards.length; i++) {
					const box = cards[i].getBoundingClientRect();
					if (y < box.top + box.height / 2) {
						index = i;
						break;
					}
				}
				const ref = cards[Math.min(index, cards.length - 1)];
				if (sorted || ref === undefined) return { target: { group: key, index }, mark: col };
				const box = ref.getBoundingClientRect();
				const at = index < cards.length ? box.top - 4 : box.bottom + 4;
				return { target: { group: key, index }, mark: col, line: new DOMRect(box.left, at - 1, box.width, 2) };
			},
			drop: (target) => {
				if (target !== null) moveCard(row, from, target.group, target.index);
			},
			click: () => {
				active = cardKey(from, row.id);
				onopen(row.id);
			}
		});
		onDragEnd(() => {
			dragging = null;
			endDrag = null;
		});
		active = cardKey(from, row.id);
		pending = null;
		const own = event.target instanceof Element ? event.target.closest('a, button') : null;
		if (own === null) card.focus({ preventScroll: true });
	}

	function cardClick(event: MouseEvent, row: Row, from: string): void {
		// Without a drag (in the trash), or by a screen reader's own click, which no pointer made (`detail` 0), it opens
		// the card; a value's link answers its own.
		if ((!readonly && event.detail !== 0) || (event.target instanceof Element && event.target.closest('a, button') !== null)) return;
		active = cardKey(from, row.id);
		onopen(row.id);
	}

	function openRowMenu(row: Row, anchor: HTMLElement | { x: number; y: number }): void {
		if (readonly) return;
		const entries = rowEntries(row.id);
		if (entries.length > 0) openMenu(anchor, entries);
	}

	function cardMenu(event: MouseEvent, row: Row): void {
		if (readonly) return;
		event.preventDefault();
		openRowMenu(row, { x: event.clientX, y: event.clientY });
	}

	/** The card of column `to` nearest the element of `from` up and down; with no card, its nearest stop. */
	function nearest(from: HTMLElement, to: Column): string | undefined {
		const box = from.getBoundingClientRect();
		const middle = box.top + box.height / 2;
		let best: string | undefined;
		let gap = Infinity;
		const cards = to.items.filter((key) => key.startsWith('c:'));
		for (const key of cards.length > 0 ? cards : to.items) {
			const el = elementOf(key);
			if (el === null) continue;
			const b = el.getBoundingClientRect();
			const d = Math.abs(b.top + b.height / 2 - middle);
			if (d < gap) {
				gap = d;
				best = key;
			}
		}
		return best;
	}

	/** Alt+arrow on a card: up and down within its column where no sort stands, past the column's edge into the next
	 * lane's part of it, left and right to the next column. */
	function keyMove(row: Row, li: number, ci: number, key: string): void {
		const column = open[li]?.columns[ci];
		if (column === undefined || levels.length === 0) return;
		const from = column.group.key;
		const at = column.cards.findIndex((r) => r.id === row.id);
		if (key === 'ArrowUp' || key === 'ArrowDown') {
			const up = key === 'ArrowUp';
			const to = up ? at - 1 : at + 1;
			if (to < 0 || to >= column.cards.length) {
				const beyond = open[up ? li - 1 : li + 1]?.columns[ci];
				if (beyond !== undefined) crossTo(row, from, beyond, up ? beyond.cards.length : 0);
				return;
			}
			if (sorted || !moveCard(row, from, from, to)) return;
			pending = cardKey(from, row.id);
			say(m.db_board_moved_place({ n: to + 1, count: column.cards.length, group: column.name }));
			return;
		}
		const next = open[li]?.columns[key === 'ArrowLeft' ? ci - 1 : ci + 1];
		if (next !== undefined) crossTo(row, from, next, Math.max(0, at));
	}

	/** The card of `row` moved from column `from` into column `next` at `index`, or why it is not, said. */
	function crossTo(row: Row, from: string, next: Column, index: number): void {
		const refused = refusalOf(scope, row, from, next.group.key, 'card');
		if (refused !== undefined) {
			say(refused);
			return;
		}
		if (!moveCard(row, from, next.group.key, index)) return;
		pending = cardKey(next.group.key, row.id);
		say(m.db_board_moved({ group: next.name }));
	}

	/** The keys of a stop: arrows, Home, End; on a card Enter, Alt+arrows and its menu. */
	function itemKey(event: KeyboardEvent, li: number, ci: number, ii: number, row: Row | null): void {
		if (event.isComposing || event.keyCode === 229 || event.target !== event.currentTarget) return;
		pending = null;
		const columns = open[li]?.columns ?? [];
		const column = columns[ci];
		if (column === undefined) return;
		const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight';
		if (row !== null && event.altKey && arrow) {
			event.preventDefault();
			if (!readonly) keyMove(row, li, ci, event.key);
			return;
		}
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (row !== null && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
			event.preventDefault();
			openRowMenu(row, event.currentTarget as HTMLElement);
			return;
		}
		if (event.shiftKey) return;
		let to: string | undefined;
		switch (event.key) {
			case 'ArrowUp':
				to = column.items[ii - 1] ?? open[li - 1]?.columns[ci]?.items.at(-1);
				break;
			case 'ArrowDown':
				to = column.items[ii + 1] ?? open[li + 1]?.columns[ci]?.items[0];
				break;
			case 'Home':
				to = column.items[0];
				break;
			case 'End':
				to = column.items[column.items.length - 1];
				break;
			case 'ArrowLeft':
			case 'ArrowRight': {
				const step = event.key === 'ArrowLeft' ? -1 : 1;
				for (let c = ci + step; c >= 0 && c < columns.length && to === undefined; c += step) {
					to = nearest(event.currentTarget as HTMLElement, columns[c]);
				}
				break;
			}
			case 'Enter':
				if (row === null) return;
				event.preventDefault();
				onopen(row.id);
				return;
			default:
				return;
		}
		event.preventDefault();
		if (to !== undefined) focusItem(to);
	}
</script>

{#if field === undefined}
	<div class="no-group">
		<p>{m.db_board_no_group()}</p>
		{#if edit !== null && !readonly}
			<button type="button" class="choose" onclick={(event) => ongroup(event.currentTarget)}>{m.db_board_choose_group()}</button>
		{/if}
	</div>
{:else}
	{#if empty}
		<p class="empty" data-board-empty>{total === 0 ? m.db_rows_none() : m.db_rows_no_match()}</p>
	{/if}
	<div
		class="board"
		class:laned={laneField !== undefined}
		style:--cols={groups.length}
		bind:this={board}
		role="group"
		aria-label={view.name === '' ? kindLabel(view.kind) : view.name}
		data-database-board
		onfocusin={(event) => {
			const key = event.target instanceof Element ? event.target.closest('[data-item]')?.getAttribute('data-item') : null;
			if (key !== null && key !== undefined) active = key;
		}}
	>
		{#snippet columnOf(column: Column, li: number, ci: number)}
			{@const key = column.group.key}
			{@const refuses = dragging !== null && !takes(dragging.row, dragging.from, key)}
			<section
				class="col"
				data-col={key}
				data-refuses={refuses ? '' : undefined}
				title={refuses && dragging !== null ? refusalOf(scope, dragging.row, dragging.from, key, 'card') : undefined}
				aria-label={m.db_board_column({ name: column.name, n: column.group.rows.length })}
			>
				{#if laneField === undefined}<div class="ch">
					{#if column.group.of.kind === 'option'}
						<OptionPill
							name={column.name}
							color={column.group.of.option.color}
							group={field.type === 'status' ? (column.group.of.option.group ?? 'todo') : undefined}
						/>
					{:else}
						<span class="gl" class:faint={column.group.of.kind === 'none'}>{column.name}</span>
					{/if}
					<span class="cnt" aria-hidden="true">{column.group.rows.length}</span>
				</div>{/if}
				{#each column.cards as row, ri (row.id)}
					{@const item = cardKey(key, row.id)}
					<BoardCard
						{row}
						{item}
						{fields}
						{titleField}
						{words}
						faults={faultsOf(unstored, database, row.id)}
						tabbable={stop === item}
						{readonly}
						onpointerdown={(event) => cardDown(event, row, key)}
						onclick={(event) => cardClick(event, row, key)}
						onkeydown={(event) => itemKey(event, li, ci, ri, row)}
						oncontextmenu={(event) => cardMenu(event, row)}
						onmenu={(anchor) => openRowMenu(row, anchor)}
						onretry={(prop) => onretry(row.id, prop)}
						ongiveup={(prop) => ongiveup(row.id, prop)}
						sub={subOf(row.id)}
					/>
				{/each}
				{#if column.left > 0}
					{@const item = moreKey(key)}
					<button
						type="button"
						class="more"
						tabindex={stop === item ? 0 : -1}
						data-item={item}
						onclick={() => {
							active = item;
							limits.set(key, (limits.get(key) ?? PAGE) + PAGE);
						}}
						onkeydown={(event) => itemKey(event, li, ci, column.items.indexOf(item), null)}>{m.db_board_more({ n: column.left })}</button
					>
				{/if}
				{#if !readonly}
					{@const item = newKey(key)}
					<button
						type="button"
						class="add"
						tabindex={stop === item ? 0 : -1}
						data-item={item}
						aria-label={m.db_new_in({ name: column.name })}
						onclick={() => {
							active = item;
							onadd(column.group);
						}}
						onkeydown={(event) => itemKey(event, li, ci, column.items.indexOf(item), null)}><Plus size={14} aria-hidden="true" />{m.db_new()}</button
					>
				{/if}
			</section>
		{/snippet}
		{#if laneField === undefined}
			{#each lanes[0]?.columns ?? [] as column, ci (column.group.key)}
				{@render columnOf(column, 0, ci)}
			{/each}
		{:else}
			<!-- the columns' heads once, kept at the top of the board as it scrolls in itself -->
			<div class="heads" data-board-heads>
				{#each groups as top (top.key)}
					{@const name = groupLabel(top, field)}
					<div class="ch head" data-col-head={top.key}>
						{#if top.of.kind === 'option'}
							<OptionPill name={name} color={top.of.option.color} group={field.type === 'status' ? (top.of.option.group ?? 'todo') : undefined} />
						{:else}
							<span class="gl" class:faint={top.of.kind === 'none'}>{name}</span>
						{/if}
						<span class="cnt" aria-hidden="true">{top.rows.length}</span>
					</div>
				{/each}
			</div>
			{#each lanes as lane (lane.key)}
				{@const li = open.indexOf(lane)}
				<div class="lane" role="group" aria-label={m.db_board_column({ name: lane.name, n: lane.count })} data-lane={lane.key}>
					<button
						type="button"
						class="lh"
						aria-expanded={!lane.folded}
						title={lane.folded ? m.db_group_lane_unfold() : m.db_group_lane_fold()}
						onclick={() => onfold(lane.key, !lane.folded)}
						data-lane-head
					>
						{#if lane.folded}<ChevronRight size={14} aria-hidden="true" />{:else}<ChevronDown size={14} aria-hidden="true" />{/if}
						{#if lane.group?.of.kind === 'option'}
							<OptionPill
								name={lane.name}
								color={lane.group.of.option.color}
								group={laneField.type === 'status' ? (lane.group.of.option.group ?? 'todo') : undefined}
							/>
						{:else}
							<span class="gl" class:faint={lane.group?.of.kind === 'none'}>{lane.name}</span>
						{/if}
						<span class="cnt" aria-hidden="true">{lane.count}</span>
					</button>
					{#if !lane.folded}
						<div class="cells">
							{#each lane.columns as column, ci (column.group.key)}
								{@render columnOf(column, li, ci)}
							{/each}
						</div>
					{/if}
				</div>
			{/each}
		{/if}
	</div>
{/if}
<div class="sr" aria-live="polite" data-board-said>{said}</div>

<style>
	/* offidia's board (db-view-board.css, db-base.css). */
	.board {
		display: flex;
		gap: 12px;
		overflow-x: auto;
		padding: 10px 0 8px;
		align-items: flex-start;
		font-size: 14px;
	}

	.col {
		flex: none;
		width: 260px;
		border-radius: 6px;
		padding: 4px;
		min-height: 60px;
		outline: 2px solid transparent;
		outline-offset: -2px;
	}

	/* In lanes (D-072) the board scrolls both ways in itself: its columns' heads stay at its top, a lane's head at its
	   left edge. */
	.board.laned {
		display: grid;
		grid-template-columns: repeat(var(--cols), 260px);
		gap: 0 12px;
		overflow: auto;
		max-height: calc(100vh - 160px);
		padding-top: 0;
	}

	.heads,
	.lane,
	.cells {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: subgrid;
	}

	.heads {
		position: sticky;
		top: 0;
		z-index: 1;
		background: var(--bg);
		padding-top: 10px;
	}

	.lane {
		border-top: 1px solid var(--line);
		padding: 4px 0 8px;
	}

	.lh {
		grid-column: 1 / -1;
		justify-self: start;
		position: sticky;
		left: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		border: 0;
		background: none;
		font: inherit;
		color: var(--fg);
		padding: 6px 4px;
		border-radius: 4px;
		cursor: pointer;
	}

	.lh:hover {
		background: var(--hover);
	}

	.lh:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.laned .col {
		width: auto;
	}

	.col:global([data-drop-on]) {
		background: var(--hover);
	}

	/* A column that takes no card: crossed by a dashed edge, not by a colour alone, and its title says why. */
	.col:global([data-drop-on])[data-refuses] {
		background: none;
		outline: 2px dashed var(--line);
		cursor: not-allowed;
	}

	.ch {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 4px 8px;
		min-width: 0;
	}

	.gl {
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.faint {
		color: var(--faint);
	}

	.cnt {
		color: var(--faint);
		font-size: 13px;
	}

	.more,
	.add {
		display: flex;
		align-items: center;
		gap: 4px;
		width: 100%;
		border: 0;
		background: none;
		font: inherit;
		text-align: left;
		color: var(--faint);
		padding: 6px 8px;
		border-radius: 4px;
		cursor: pointer;
		user-select: none;
	}

	.more {
		color: var(--muted);
	}

	.more:hover,
	.add:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.more:focus-visible,
	.add:focus-visible,
	.choose:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.empty,
	.no-group {
		padding: 14px 8px;
		color: var(--faint);
		margin: 0;
	}

	.no-group p {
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

	.choose:hover {
		background: var(--hover);
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
