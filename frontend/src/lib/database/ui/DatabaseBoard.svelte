<!--
	@component
	A database's board (D-053, offidia's `boardView`, db-view-board.js): a column a group, the one of no value first, its
	pill or name and its count at the head, *New* at its foot; a card a row (`BoardCard`). A column draws its first 100
	cards, *Show more* the next 100. The board scrolls sideways inside itself.

	Cards are dragged (`dragItem`) between columns and within one: a drop writes the grouped property by `movedValue`
	and, where no sort stands, places the row behind the card it lands after. A column whose value cannot be said takes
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
	import { Plus } from '@lucide/svelte';
	import { onDestroy, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import type { DatabaseEdit } from '../edit';
	import { movedValue } from '../group';
	import type { Group } from '../group';
	import { TITLE, fieldOf } from '../types';
	import type { Database, Field, Row, Value, View, Words } from '../types';
	import BoardCard from './board/BoardCard.svelte';
	import { PAGE, cardFields, groupName, placeAfter, refusal } from './board/board';
	import { dragItem } from './drag-items';
	import { fieldName, kindLabel } from './labels';
	import OptionPill from './OptionPill.svelte';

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
		ongroup
	}: Props = $props();

	const field = $derived(view.group === undefined ? undefined : fieldOf(database, view.group));
	const titleField = $derived(fieldOf(database, TITLE) as Field);
	const fields = $derived(cardFields(database, view));

	/** How many cards each column draws, by its key; absent: `PAGE`. */
	const limits = new SvelteMap<string, number>();
	/** Rows moved here: drawn wherever they land, even past a column's limit. */
	const pinned = new SvelteSet<string>();

	const cardKey = (group: string, row: string): string => `c:${group}:${row}`;
	const moreKey = (group: string): string => `m:${group}`;
	const newKey = (group: string): string => `n:${group}`;

	interface Column {
		group: Group;
		name: string;
		cards: Row[];
		left: number;
		/** The column's stops, in order: its cards, *Show more*, *New*. */
		items: string[];
	}

	const columns: Column[] = $derived.by(() => {
		const f = field;
		if (f === undefined) return [];
		return groups.map((group) => {
			const limit = limits.get(group.key) ?? PAGE;
			const cards = group.rows.filter((r, i) => i < limit || pinned.has(r.id));
			const left = group.rows.length - cards.length;
			const items = cards.map((r) => cardKey(group.key, r.id));
			if (left > 0) items.push(moreKey(group.key));
			if (!readonly) items.push(newKey(group.key));
			return { group, name: groupName(f, group, words), cards, left, items };
		});
	});

	const empty = $derived(groups.every((g) => g.rows.length === 0));

	/** The stop last focused or moved to; the board's Tab stop when it still stands, else the first. */
	let active = $state<string | null>(null);
	const stop = $derived.by(() => {
		const all = columns.flatMap((c) => c.items);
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
		void columns;
		if (key === null) return;
		const el = elementOf(key);
		if (el === null) return;
		pending = null;
		active = key;
		el.focus();
	});

	/** Whether a card of column `from` can be dropped into column `to`. */
	function takes(row: Row, from: string, to: string): boolean {
		return field !== undefined && (from === to || movedValue(field, row, from, to) !== undefined);
	}

	function say(text: string): void {
		// The same words twice are said twice: the region is emptied first.
		said = '';
		void tick().then(() => (said = text));
	}

	/**
	 * Move the card of `row` from column `from` to slot `index` of column `to` (among its cards, itself left out): the
	 * value by `movedValue` when the column changes, the place behind the card it lands after where no sort stands.
	 * Answers whether anything was handed to the owner.
	 */
	function moveCard(row: Row, from: string, to: string, index: number): boolean {
		const f = field;
		const column = columns.find((c) => c.group.key === to);
		if (f === undefined || column === undefined) return false;
		const others = column.cards.filter((r) => r.id !== row.id);
		if (from === to) {
			if (sorted || column.cards.findIndex((r) => r.id === row.id) === index) return false;
			const after = placeAfter(groups, row.id, others, index);
			if (after === undefined) return false;
			onplace(row.id, after);
			return true;
		}
		const value = movedValue(f, row, from, to);
		if (value === undefined) return false;
		pinned.add(row.id);
		onset([{ row: row.id, field: f, value }]);
		if (!sorted) {
			const after = placeAfter(groups, row.id, others, Math.min(index, others.length));
			if (after !== undefined) onplace(row.id, after);
		}
		return true;
	}

	/** The nearest element that scrolls up and down around the board. */
	function scrollerOf(el: HTMLElement): HTMLElement | null {
		for (let at = el.parentElement; at !== null; at = at.parentElement) {
			const overflow = getComputedStyle(at).overflowY;
			if ((overflow === 'auto' || overflow === 'scroll') && at.scrollHeight > at.clientHeight) return at;
		}
		return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
	}

	/** Forget the drag at its end, however it ends: let go, cancelled, Escape. */
	function untilEnd(): void {
		const done = (event: Event): void => {
			if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
			dragging = null;
			endDrag = null;
			for (const type of ['pointerup', 'pointercancel', 'keydown']) window.removeEventListener(type, done, true);
		};
		for (const type of ['pointerup', 'pointercancel', 'keydown']) window.addEventListener(type, done, true);
	}

	function cardDown(event: PointerEvent, row: Row, from: string): void {
		const el = board;
		if (readonly || el === undefined || field === undefined) return;
		endDrag?.();
		const card = event.currentTarget as HTMLElement;
		endDrag = dragItem<{ group: string; index: number } | null>(event, {
			ghost: row.title === '' ? words.untitled : row.title,
			scroller: scrollerOf(el),
			across: el,
			locate: (x, y) => {
				if (dragging === null) dragging = { row, from };
				const col = Array.from(el.querySelectorAll<HTMLElement>('[data-col]')).find((c) => {
					const box = c.getBoundingClientRect();
					return x >= box.left && x <= box.right;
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
		untilEnd();
		active = cardKey(from, row.id);
		pending = null;
		const own = event.target instanceof Element ? event.target.closest('a, button') : null;
		if (own === null) card.focus({ preventScroll: true });
	}

	function cardClick(event: MouseEvent, row: Row, from: string): void {
		// Without a drag (in the trash) a press opens the card; a value's link answers its own.
		if (!readonly || (event.target instanceof Element && event.target.closest('a, button') !== null)) return;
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

	/** Alt+arrow on a card: up and down within its column where no sort stands, left and right to the next one. */
	function keyMove(row: Row, ci: number, key: string): void {
		const column = columns[ci];
		if (column === undefined || field === undefined) return;
		const from = column.group.key;
		const at = column.cards.findIndex((r) => r.id === row.id);
		if (key === 'ArrowUp' || key === 'ArrowDown') {
			const to = key === 'ArrowUp' ? at - 1 : at + 1;
			if (sorted || to < 0 || to >= column.cards.length) return;
			if (!moveCard(row, from, from, to)) return;
			pending = cardKey(from, row.id);
			say(m.db_board_moved_place({ n: to + 1, count: column.cards.length, group: column.name }));
			return;
		}
		const next = columns[key === 'ArrowLeft' ? ci - 1 : ci + 1];
		if (next === undefined) return;
		if (!takes(row, from, next.group.key)) {
			say(refusal(field));
			return;
		}
		if (!moveCard(row, from, next.group.key, Math.max(0, at))) return;
		pending = cardKey(next.group.key, row.id);
		say(m.db_board_moved({ group: next.name }));
	}

	/** The keys of a stop: arrows, Home, End; on a card Enter, Alt+arrows and its menu. */
	function itemKey(event: KeyboardEvent, ci: number, ii: number, row: Row | null): void {
		if (event.isComposing || event.keyCode === 229 || event.target !== event.currentTarget) return;
		pending = null;
		const column = columns[ci];
		if (column === undefined) return;
		const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight';
		if (row !== null && event.altKey && arrow) {
			event.preventDefault();
			if (!readonly) keyMove(row, ci, event.key);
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
				to = column.items[ii - 1];
				break;
			case 'ArrowDown':
				to = column.items[ii + 1];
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

	/** The cells of `row` not stored, with their property's name and fault in words. */
	function faultsOf(row: string): Array<{ prop: string; name: string; fault: string }> {
		const cells = unstored?.get(row);
		if (cells === undefined) return [];
		const out: Array<{ prop: string; name: string; fault: string }> = [];
		for (const [prop, cell] of cells) {
			if (cell.fault === null) continue;
			const f = fieldOf(database, prop);
			out.push({ prop, name: f === undefined ? prop : fieldName(f), fault: cell.fault });
		}
		return out;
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
		<p class="empty" data-board-empty>{total === 0 ? m.db_board_rows_none() : m.db_board_rows_unmatched()}</p>
	{/if}
	<div
		class="board"
		bind:this={board}
		role="group"
		aria-label={view.name === '' ? kindLabel(view.kind) : view.name}
		data-database-board
		onfocusin={(event) => {
			const key = event.target instanceof Element ? event.target.closest('[data-item]')?.getAttribute('data-item') : null;
			if (key !== null && key !== undefined) active = key;
		}}
	>
		{#each columns as column, ci (column.group.key)}
			{@const key = column.group.key}
			{@const refuses = dragging !== null && !takes(dragging.row, dragging.from, key)}
			<section
				class="col"
				data-col={key}
				data-refuses={refuses ? '' : undefined}
				title={refuses ? refusal(field) : undefined}
				aria-label={m.db_board_column({ name: column.name, n: column.group.rows.length })}
			>
				<div class="ch">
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
				</div>
				{#each column.cards as row, ri (row.id)}
					{@const item = cardKey(key, row.id)}
					<BoardCard
						{row}
						{item}
						{fields}
						{titleField}
						{words}
						faults={faultsOf(row.id)}
						tabbable={stop === item}
						{readonly}
						onpointerdown={(event) => cardDown(event, row, key)}
						onclick={(event) => cardClick(event, row, key)}
						onkeydown={(event) => itemKey(event, ci, ri, row)}
						oncontextmenu={(event) => cardMenu(event, row)}
						onmenu={(anchor) => openRowMenu(row, anchor)}
						onretry={(prop) => onretry(row.id, prop)}
						ongiveup={(prop) => ongiveup(row.id, prop)}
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
						onkeydown={(event) => itemKey(event, ci, column.items.indexOf(item), null)}>{m.db_board_more({ n: column.left })}</button
					>
				{/if}
				{#if !readonly}
					{@const item = newKey(key)}
					<button
						type="button"
						class="add"
						tabindex={stop === item ? 0 : -1}
						data-item={item}
						aria-label={m.db_board_new_in({ name: column.name })}
						onclick={() => {
							active = item;
							onadd(column.group);
						}}
						onkeydown={(event) => itemKey(event, ci, column.items.indexOf(item), null)}><Plus size={14} aria-hidden="true" />{m.db_board_new()}</button
					>
				{/if}
			</section>
		{/each}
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
