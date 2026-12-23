<!--
	offidia's table (`block-table.js:384-391`, `block-table.css:2-20`): the grid of a `table` block in row and column
	order, header cells as `<th>`, each cell painted with the colour it shows and its column's width. Each cell's
	editable is the snippet `Block.svelte` hands in, so a cell's text wears the block text's styles. The `+` bars
	right, below and in the corner add a column, a row, or both. The row and column handles beside the hovered or
	focused cell open their menus, a right-click a cell's (`table-menu.ts`); a change from elsewhere keeps the caret in
	its cell (`table-focus.ts`). Read-only: no bars, no handles, no menus.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { onDestroy, tick } from 'svelte';

	import { GripHorizontal, GripVertical, Plus } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { blockColor } from './color';
	import type { PageModel } from './model/page';
	import type { TableView } from './model/schema';
	import { cellColor } from './model/table';
	import type { PageUndo } from './model/undo';
	import { getEditorNav } from './nav';
	import { addFromBar, cellCaret, syncCells } from './table-cell';
	import type { CellHost } from './table-cell';
	import { holdCaret, restoreCaret } from './table-focus';
	import { cellMenu, colMenu, rowMenu } from './table-menu';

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
		if (!changed.has(id)) return;
		// held before the view re-renders: a re-created or moved cell drops the focus with its old element
		const held = holdCaret(id);
		syncCells(host);
		if (held !== null) void tick().then(() => restoreCaret(nav, model, id, held));
	});
	onDestroy(stopObserve);

	/** The press on a bar never moves the caret out of its cell: the step's anchor is read from it. */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	let wrap: HTMLDivElement | undefined = $state();
	let grid: HTMLTableElement | undefined = $state();
	/** The cell the handles stand by — its row and column ids — and where they stand in the wrap, px. */
	let hover = $state<{ row: string; col: string; rowTop: number; colLeft: number; top: number } | null>(null);

	/** offidia's `place` (block-table.js:72-78): the row handle at the left of the cell's row, centred on it, the
	 * column handle above the table, centred on the cell's column and kept inside the wrap. */
	function place(td: HTMLTableCellElement): void {
		const row = td.parentElement?.dataset.row;
		const col = td.dataset.col;
		if (wrap === undefined || grid === undefined || row === undefined || col === undefined) return;
		const w = wrap.getBoundingClientRect();
		const q = td.getBoundingClientRect();
		const t = grid.getBoundingClientRect();
		hover = {
			row,
			col,
			rowTop: q.top - w.top + q.height / 2 - 11,
			colLeft: Math.max(0, Math.min(q.left - w.left + q.width / 2 - 14, w.width - 28)),
			top: t.top - w.top - 7
		};
	}

	/** The cell of this table `target` sits in, or null. */
	function cellAt(target: EventTarget | null): HTMLTableCellElement | null {
		if (!(target instanceof Element) || grid === undefined) return null;
		const td = target.closest<HTMLTableCellElement>('th,td');
		return td !== null && grid.contains(td) ? td : null;
	}

	function onMouseMove(event: MouseEvent): void {
		const td = cellAt(event.target);
		if (td !== null) place(td);
	}

	function onMouseLeave(): void {
		if (wrap?.contains(document.activeElement) !== true) hover = null;
	}

	function onFocusIn(event: FocusEvent): void {
		const td = cellAt(event.target);
		if (td !== null) place(td);
	}

	function onContextMenu(event: MouseEvent): void {
		const td = cellAt(event.target);
		const row = td?.parentElement?.dataset.row;
		const col = td?.dataset.col;
		if (row === undefined || col === undefined) return;
		event.preventDefault();
		openMenu({ x: event.clientX, y: event.clientY }, cellMenu({ host, before: cellCaret(id) }, row, col));
	}

	function openRowMenu(event: MouseEvent & { currentTarget: HTMLButtonElement }): void {
		const at = hover;
		if (at === null) return;
		openMenu(event.currentTarget, rowMenu({ host, before: cellCaret(id) }, at.row, at.col));
	}

	function openColMenu(event: MouseEvent & { currentTarget: HTMLButtonElement }): void {
		const at = hover;
		if (at === null) return;
		openMenu(event.currentTarget, colMenu({ host, before: cellCaret(id) }, at.row, at.col));
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="tbl-wrap"
	class:editing={!readonly}
	bind:this={wrap}
	onmousemove={readonly ? undefined : onMouseMove}
	onmouseleave={readonly ? undefined : onMouseLeave}
>
	<div class="tbl-scroll">
		<table
			class="tbl"
			bind:this={grid}
			onfocusin={readonly ? undefined : onFocusIn}
			oncontextmenu={readonly ? undefined : onContextMenu}
		>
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
	{#if hover !== null && !readonly}
		<button
			type="button"
			tabindex="-1"
			class="tbl-h tbl-rh"
			style:top="{hover.rowTop}px"
			aria-label={m.table_row_menu()}
			title={m.table_row_menu()}
			onmousedown={keepCaret}
			onclick={openRowMenu}
		><GripVertical size={12} /></button>
		<button
			type="button"
			tabindex="-1"
			class="tbl-h tbl-ch"
			style:left="{hover.colLeft}px"
			style:top="{hover.top}px"
			aria-label={m.table_col_menu()}
			title={m.table_col_menu()}
			onmousedown={keepCaret}
			onclick={openColMenu}
		><GripHorizontal size={12} /></button>
	{/if}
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

	/* offidia's block-table.css `.tbl-h`: the row and column handles */
	.tbl-h {
		position: absolute;
		z-index: 3;
		display: grid;
		place-items: center;
		padding: 0;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 4px;
		color: var(--faint);
		line-height: 1;
		cursor: pointer;
		user-select: none;
		touch-action: none;
	}

	.tbl-h:hover {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}

	.tbl-rh {
		left: -7px;
		width: 14px;
		height: 22px;
	}

	.tbl-ch {
		width: 28px;
		height: 14px;
	}

	@media print {
		.tbl-add,
		.tbl-h {
			display: none;
		}
	}
</style>
