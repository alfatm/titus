<!--
	A row of the table (offidia's `tableView` row): the handle in a gutter that stays put when the table scrolls sideways
	(dragged, it moves the row; pressed, it opens the row's menu), then a cell a column, the value as `CellValue` reads
	it, *Open* over the title, a number to the right. A cell whose edit was not stored wears a mark, its words tied to the
	cell for a screen reader. The cells of a range of cells are marked, its edge drawn round it, and said selected. Where
	rows are ticked, a checkbox stands before the handle, no cell of the grid: the row itself is said selected. Nested
	(D-064), the title stands at its depth after a toggle that opens and folds the row's sub-items, the row said at its
	level and open or not; a parent drawn only for its sub-item is dimmed and says why.
	Presses and keys are the table's: it listens on the grid, so a row holds no handler of its
	own but those of its buttons.
-->
<script lang="ts">
	import { ChevronRight, TriangleAlert } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { isComputed } from '../../types';
	import type { Words } from '../../types';
	import CellValue from '../CellValue.svelte';
	import type { Line } from '../lines';
	import type { TableColumn } from './columns';

	let {
		line,
		columns,
		words,
		index,
		active,
		sel = null,
		editing,
		faults,
		readonly,
		idBase,
		movable,
		onrowmenu,
		onhandle,
		onopen,
		onfault,
		ticked = null,
		ontick,
		ontoggle
	}: {
		line: Line & { kind: 'row' };
		columns: readonly TableColumn[];
		words: Words;
		/** The row's place in the grid, for a screen reader (`aria-rowindex`). */
		index: number;
		/** The column of the grid's one Tab stop when it is in this row; -1 otherwise. */
		active: number;
		/** The range of cells over this row: its first and last columns, whether this is its first or last row. */
		sel?: { from: number; to: number; top: boolean; bottom: boolean } | null;
		/** The column being edited in this row; -1 for none. */
		editing: number;
		/** This row's cells not stored, by property: the fault in words, null while on its way. */
		faults: ReadonlyMap<string, { fault: string | null }> | undefined;
		readonly: boolean;
		/** A prefix for the ids that tie a fault's words to its cell. */
		idBase: string;
		/** The handle drags the row; a press on it without a drag still opens the row's menu (the table's). */
		movable: boolean;
		onrowmenu: (row: string, anchor: HTMLElement) => void;
		onhandle: (event: PointerEvent) => void;
		onopen: (row: string) => void;
		onfault: (row: string, prop: string, anchor: HTMLElement) => void;
		/** Whether the row is ticked; null: rows are not ticked here. */
		ticked?: boolean | null;
		/** Its checkbox pressed; `run`: with Shift. */
		ontick?: (run: boolean) => void;
		/** Its sub-items opened or folded, nested. */
		ontoggle?: (open: boolean) => void;
	} = $props();

	const row = $derived(line.row);
	const sub = $derived(line.sub);
</script>

<div
	role="row"
	class="tr row"
	class:ticked={ticked === true}
	class:ghost={sub?.dimmed === true}
	aria-rowindex={index}
	aria-selected={ticked === null ? undefined : ticked ? 'true' : 'false'}
	aria-level={sub === undefined ? undefined : sub.depth + 1}
	aria-expanded={sub === undefined || sub.children === 0 ? undefined : sub.open}
	title={sub?.dimmed === true ? m.db_sub_dimmed() : undefined}
	data-row={row.id}
	data-dimmed={sub?.dimmed === true ? '' : undefined}
>
	<div class="gut" role="none">
		{#if ticked !== null}
			<input
				type="checkbox"
				class="ck"
				tabindex="-1"
				aria-hidden="true"
				title={m.db_ticks_row()}
				checked={ticked}
				data-tick
				onmousedown={(event) => event.preventDefault()}
				onclick={(event) => ontick?.(event.shiftKey)}
			/>
		{/if}
		<button
			type="button"
			class="rh"
			tabindex="-1"
			aria-hidden="true"
			title={movable ? m.db_row_handle() : m.db_row_menu()}
			onpointerdown={movable ? onhandle : undefined}
			onclick={movable ? undefined : (event) => onrowmenu(row.id, event.currentTarget)}>⋮⋮</button
		>
	</div>
	{#each columns as c, i (c.field.id)}
		{@const fault = faults?.get(c.field.id)?.fault ?? null}
		{@const faultId = `${idBase}-${line.key}-${i}`}
		{@const inRange = sel !== null && i >= sel.from && i <= sel.to}
		<div
			role="gridcell"
			class="td t-{c.field.type}"
			class:title={c.field.type === 'title'}
			class:wrapped={c.wrap}
			class:editing={editing === i}
			class:unstored={fault !== null}
			class:sel={inRange}
			class:st={inRange && sel?.top === true}
			class:sb={inRange && sel?.bottom === true}
			class:sl={inRange && sel?.from === i}
			class:sr={inRange && sel?.to === i}
			tabindex={active === i ? 0 : -1}
			aria-selected={inRange ? 'true' : 'false'}
			aria-colindex={i + 1}
			aria-readonly={readonly || isComputed(c.field) ? 'true' : undefined}
			aria-describedby={fault === null ? undefined : faultId}
			data-cell
			data-line={line.key}
			data-col={i}
			data-prop={c.field.id}
			style:width={`var(--cw${i})`}
		>
			{#if sub !== undefined && c.field.type === 'title'}
				<span class="ind" style:width={`${sub.depth * 18}px`} aria-hidden="true"></span>
				{#if sub.children > 0 && !sub.dimmed}
					<button
						type="button"
						class="tg"
						class:open={sub.open}
						tabindex="-1"
						aria-hidden="true"
						title={sub.open ? m.db_sub_collapse() : m.db_sub_expand({ n: sub.children })}
						onclick={() => ontoggle?.(!sub.open)}
						data-sub-toggle><ChevronRight size={14} aria-hidden="true" /></button
					>
				{:else}
					<span class="tg none" aria-hidden="true"></span>
				{/if}
			{/if}
			<CellValue field={c.field} {row} {words} wrap={c.wrap} />
			{#if c.field.type === 'title'}
				<button
					type="button"
					class="open"
					tabindex="-1"
					title={m.db_open_row({ name: row.title === '' ? words.untitled : row.title })}
					onclick={() => onopen(row.id)}>{m.db_open()}</button
				>
			{/if}
			{#if fault !== null}
				<button
					type="button"
					class="fault"
					tabindex="-1"
					aria-label={m.db_cell_unstored({ fault })}
					title={m.db_cell_unstored({ fault })}
					data-fault
					onclick={(event) => onfault(row.id, c.field.id, event.currentTarget)}
					><TriangleAlert size={14} strokeWidth={2.25} aria-hidden="true" /></button
				>
				<span class="sr-only" id={faultId}>{m.db_cell_unstored({ fault })}</span>
			{/if}
		</div>
	{/each}
</div>

<style>
	/* offidia's `.db-sub-ind`, `.db-sub-tg`, `.sub-ghost`. */
	.ind {
		flex: none;
		height: 1px;
		margin-right: -6px;
	}

	.tg {
		flex: none;
		display: inline-grid;
		place-items: center;
		width: 20px;
		height: 20px;
		padding: 0;
		margin-right: -4px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}

	.tg :global(svg) {
		transition: transform 0.12s;
	}

	.tg.open :global(svg) {
		transform: rotate(90deg);
	}

	.tg:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.tg.none {
		cursor: default;
	}

	.ghost > :global(.td) {
		opacity: 0.5;
	}

	@media print {
		.tg.none {
			display: none;
		}
	}
</style>
