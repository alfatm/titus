<!--
	offidia's table (`block-table.js:384-391`, `block-table.css:2-20`): the grid of a `table` block in row and column
	order, header cells as `<th>`, each cell painted with the colour it shows and its column's width. Each cell's
	editable is the snippet `Block.svelte` hands in, so a cell's text wears the block text's styles. The `+` bars
	right, below and in the corner add a column, a row, or both. Read-only: no bars.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { onDestroy } from 'svelte';

	import { Plus } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { blockColor } from './color';
	import type { PageModel } from './model/page';
	import type { TableView } from './model/schema';
	import { cellColor } from './model/table';
	import type { PageUndo } from './model/undo';
	import { getEditorNav } from './nav';
	import { addFromBar, syncCells } from './table-cell';
	import type { CellHost } from './table-cell';

	let {
		model,
		undo,
		id,
		table,
		readonly,
		cell
	}: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		table: TableView;
		readonly: boolean;
		cell: Snippet<[CellHost, string, string]>;
	} = $props();

	const nav = getEditorNav();
	// One component per table block: these props do not change while it is mounted.
	// svelte-ignore state_referenced_locally
	const host: CellHost = { model, undo, nav, id, readonly, cells: new Map() };

	// Any change to this table re-reads the cells it touched, from the moment this component comes into being
	// (as `Block.svelte`'s observer: an `$effect` would register too late to catch a change landing before the
	// first tick).
	// svelte-ignore state_referenced_locally
	const stopObserve = model.observe((changed) => {
		if (changed.has(id)) syncCells(host);
	});
	onDestroy(stopObserve);

	/** The press on a bar never moves the caret out of its cell: the step's anchor is read from it. */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}
</script>

<div class="tbl-wrap" class:editing={!readonly}>
	<div class="tbl-scroll">
		<table class="tbl">
			<tbody>
				{#each table.rows as row, r (row.id)}
					<tr data-row={row.id}>
						{#each row.cells as c, x (c.col)}
							{@const color = cellColor(table, r, x)}
							{@const paint = blockColor(color)}
							{@const width = table.cols[x]?.width}
							<svelte:element
								this={(table.hrow === true && r === 0) || (table.hcol === true && x === 0) ? 'th' : 'td'}
								data-col={c.col}
								data-color={color}
								style:color={paint.fg === undefined ? undefined : `var(--t-${paint.fg})`}
								style:background={paint.bg === undefined ? undefined : `var(--b-${paint.bg})`}
								style:width={width === undefined ? undefined : `${width}px`}
								style:min-width={width === undefined ? undefined : `${width}px`}
								style:max-width={width === undefined ? undefined : `${width}px`}
							>{@render cell(host, row.id, c.col)}</svelte:element>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	{#if !readonly}
		<button
			type="button"
			tabindex="-1"
			class="tbl-add tbl-add-col"
			aria-label={m.table_add_col()}
			title={m.table_add_col()}
			onmousedown={keepCaret}
			onclick={() => addFromBar(host, 'col')}
		><Plus size={14} /></button>
		<button
			type="button"
			tabindex="-1"
			class="tbl-add tbl-add-row"
			aria-label={m.table_add_row()}
			title={m.table_add_row()}
			onmousedown={keepCaret}
			onclick={() => addFromBar(host, 'row')}
		><Plus size={14} /></button>
		<button
			type="button"
			tabindex="-1"
			class="tbl-add tbl-add-both"
			aria-label={m.table_add_both()}
			title={m.table_add_both()}
			onmousedown={keepCaret}
			onclick={() => addFromBar(host, 'both')}
		><Plus size={14} /></button>
	{/if}
</div>

<style>
	/* offidia's block-table.css:2-9 */
	.tbl-wrap {
		position: relative;
		margin: 4px 0;
		width: fit-content;
		max-width: 100%;
	}

	/* Titus only: an empty grid (no live row or column) keeps room for one cell, so its bars, the way back, stand
	   wide enough to be clicked; a grid with a cell is larger anyway. */
	.tbl-wrap.editing {
		padding: 0 26px 26px 0;
		min-width: 146px;
		min-height: 66px;
	}

	.tbl-scroll {
		overflow-x: auto;
	}

	.tbl {
		border-collapse: collapse;
		font-size: 15px;
	}

	.tbl th,
	.tbl td {
		border: 1px solid var(--line);
		padding: 0;
		min-width: 120px;
		max-width: 420px;
		vertical-align: top;
		text-align: left;
		font-weight: 400;
	}

	.tbl th {
		background: var(--side);
		font-weight: 600;
	}

	/* above the block's own `.txt` rule, which carries the same weight */
	.tbl th :global(.txt),
	.tbl td :global(.txt) {
		padding: 7px 9px;
		min-height: calc(1.6em + 14px);
	}

	.tbl-wrap.editing th:focus-within,
	.tbl-wrap.editing td:focus-within {
		box-shadow: inset 0 0 0 1.5px var(--accent);
	}

	/* offidia's block-table.css:15-20, the bars: a click only (drag is later), so a plain pointer, not the
	   resize cursors */
	.tbl-add {
		position: absolute;
		display: grid;
		place-items: center;
		border: 0;
		padding: 0;
		background: var(--hover);
		color: var(--faint);
		border-radius: 4px;
		opacity: 0;
		transition:
			opacity 0.15s,
			background-color 0.12s,
			color 0.12s;
		font-size: 13px;
		line-height: 1;
		user-select: none;
		touch-action: none;
		cursor: pointer;
	}

	.tbl-wrap:hover .tbl-add {
		opacity: 1;
	}

	.tbl-add:hover {
		background: var(--press);
		color: var(--muted);
	}

	.tbl-add-col {
		top: 0;
		bottom: 26px;
		right: 2px;
		width: 16px;
	}

	.tbl-add-row {
		left: 0;
		right: 26px;
		bottom: 2px;
		height: 16px;
	}

	.tbl-add-both {
		right: 2px;
		bottom: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		font-size: 11px;
	}

	@media print {
		.tbl-add {
			display: none;
		}
	}
</style>
