<!--
	offidia's table (`block-table.js:384-391`, `block-table.css:2-20`): the grid of a `table` block in row and column
	order, header cells as `<th>`, each cell painted with the colour it shows and its column's width. Each cell's
	editable is the snippet `Block.svelte` hands in, so a cell's text wears the block text's styles. The `+` bars
	right, below and in the corner add a column, a row, or both on a click, and add or remove several on a drag. The
	row and column handles beside the hovered or focused cell open their menus on a click and move their row or column
	on a drag, a right-click opens a cell's menu (`table-menu.ts`), and so do the ContextMenu key and Shift+F10 in a
	cell, as a keyboard menu; the line on a column's right border resizes it on a drag and fits it to its content on a
	double-click (the drags: `table-drag.ts`). The handles and the line follow their cell when the table scrolls
	sideways, grows or changes, and stand only over the table's visible part. A change from elsewhere keeps the caret in
	its cell (`table-focus.ts`); one that puts a range down leaves the caret in the range's focus cell, or its
	neighbour. A range of cells (`table-range.svelte.ts`) is painted here and its keys taken by the table's sink, with
	its copy, cut and paste (`table-clip.ts`); a right-click inside a range of two cells or more opens the range's
	menu. Read-only: no bars, no handles, no border line, no menus, no range; with `diff` (the history's
	preview) the rows and columns a version added (`r-add`, `c-add`) or removed (`r-del`, `c-del`) and the cells it changed
	(`c-chg`) are marked.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { onDestroy, tick } from 'svelte';

	import { GripHorizontal, GripVertical, Plus } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import { blockColor } from './color';
	import type { TableDiff } from './model/diff';
	import type { PageModel } from './model/page';
	import type { TableView } from './model/schema';
	import { cellColor } from './model/table';
	import type { PageUndo } from './model/undo';
	import { getEditorNav } from './nav';
	import { clipTooLarge } from './paste-blocks';
	import { cellCaret, syncCells } from './table-cell';
	import type { CellHost } from './table-cell';
	import { clipGrid, putGrid, writeRange } from './table-clip';
	import { barDown, drag, fitCol, handleDown, resizeDown } from './table-drag';
	import { holdCaret, restoreCaret } from './table-focus';
	import type { HeldCaret } from './table-focus';
	import { cellMenu, colMenu, rowMenu } from './table-menu';
	import {
		clearBox,
		clearRange,
		isMenuKey,
		keyboardEntries,
		menuKeyOpened,
		range as cellRange,
		rangeBox,
		rangeKeydown,
		rangeMenu,
		rangePointer,
		takeMenuKeyEcho
	} from './table-range.svelte';
	import type { RangeBox } from './table-range.svelte';

	let {
		model,
		undo,
		id,
		table,
		readonly,
		diff,
		cell
	}: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		table: TableView;
		readonly: boolean;
		/** What a version changed in this table (the history's read-only preview); absent, nothing marked. */
		diff?: TableDiff;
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
		// a range whose anchor's or focus's row or column is gone goes with it; when it held the focus, the caret
		// goes to its focus cell, or the neighbour standing in its place, so the next key acts in a cell. A read-only
		// copy of the table (the history's preview of this page) leaves the live range alone.
		const fresh = model.block(id)?.table;
		if (!readonly && cellRange.id === id && (fresh === undefined || rangeBox(id, fresh) === null)) {
			const back = document.activeElement === sinkEl ? heldFocus() : null;
			clearRange();
			if (back !== null) {
				sinkEl?.blur();
				void tick().then(() => restoreCaret(nav, model, id, back));
			}
		}
		void tick().then(follow);
	});
	onDestroy(() => {
		stopObserve();
		if (!readonly && cellRange.id === id) clearRange();
	});

	/** The range standing on this table, over the grid drawn; none on a read-only copy, whose block id is the live
	 * table's when it previews the same page. */
	const box = $derived(readonly ? null : rangeBox(id, table));
	let sinkEl: HTMLTextAreaElement | undefined = $state();

	/** The range's focus cell as the DOM still draws it (read before the view re-renders), as `holdCaret` holds a
	 * caret: its ids, its row and column index, and the end of its text. Null when it is not drawn. */
	function heldFocus(): HeldCaret | null {
		const focus = cellRange.focus;
		const td = focus === null ? null : cellOf(focus[0], focus[1]);
		const tr = td?.parentElement;
		const body = tr?.parentElement;
		if (focus === null || td == null || tr == null || body == null) return null;
		return {
			row: focus[0],
			col: focus[1],
			r: Array.prototype.indexOf.call(body.children, tr),
			c: Array.prototype.indexOf.call(tr.children, td),
			offset: (td.querySelector('[data-edit]')?.textContent ?? '').length
		};
	}

	/** The sink takes no input of its own: every `beforeinput` but a composition's is prevented (as `PageEditor`'s). */
	function onSinkBeforeInput(event: Event): void {
		const inputType = (event as InputEvent).inputType ?? '';
		if (!/Composition/.test(inputType)) event.preventDefault();
	}

	/** The sink losing the focus: once it settled elsewhere, the range goes; nothing when it came back. */
	function onSinkBlur(): void {
		queueMicrotask(() => {
			if (document.activeElement === sinkEl) return;
			if (cellRange.id === id) clearRange();
		});
	}

	function onSinkKeydown(event: KeyboardEvent): void {
		if (sinkEl !== undefined) rangeKeydown(host, sinkEl, event);
	}

	/** The off-screen sink is never under the pointer: a menu asked of it comes from the keyboard, whose keydown
	 * (`rangeKeydown`) opened the range's menu already; the browser's own menu stays shut. */
	function onSinkContextMenu(event: MouseEvent): void {
		event.preventDefault();
	}

	/** The live grid and the range standing on it, or null when none stands on this table. */
	function liveBox(): { grid: TableView; b: RangeBox } | null {
		const grid = model.block(id)?.table;
		const b = grid === undefined ? null : rangeBox(id, grid);
		return grid === undefined || b === null ? null : { grid, b };
	}

	/** The sink's copy while a range stands on this table: the range's box to the clipboard (`writeRange`). */
	function onSinkCopy(event: ClipboardEvent): void {
		const live = liveBox();
		const dt = event.clipboardData;
		if (live === null || dt === null) return;
		event.preventDefault();
		writeRange(dt, live.grid, live.b);
	}

	/** The sink's cut: the copy, then the range's clear (Delete's step). */
	function onSinkCut(event: ClipboardEvent): void {
		const live = liveBox();
		const dt = event.clipboardData;
		if (live === null || dt === null) return;
		event.preventDefault();
		writeRange(dt, live.grid, live.b);
		clearBox(host, live.grid, live.b);
	}

	/** The sink's paste onto the range (offidia's `tselPasteEvent`): the clipboard read loosely as a grid and written
	 * from the range's top-left cell, one value filling the whole range; past one edit's bytes, refused with a toast. */
	function onSinkPaste(event: ClipboardEvent): void {
		const live = liveBox();
		const dt = event.clipboardData;
		const anchor = cellRange.anchor;
		if (live === null || dt === null || anchor === null) return;
		event.preventDefault();
		if (clipTooLarge(dt)) {
			toast(m.toast_paste_too_large());
			return;
		}
		const grid = clipGrid(dt, true, nav.comments?.pasteMarks());
		if (grid === null) return;
		const put = putGrid(host, sinkEl ?? null, [live.b.r0, live.b.c0], grid, live.b, {
			caret: { id, offset: 0, cell: [anchor[0], anchor[1]] }
		});
		if (!put) toast(m.toast_paste_too_large());
	}

	/** `rangePointer` on the `<table>` while editing; nothing read-only. */
	function rangeWhileEditing(node: HTMLTableElement, h: CellHost): { destroy(): void } {
		return h.readonly ? { destroy: () => {} } : rangePointer(node, h);
	}

	/** The press on a bar never moves the caret out of its cell: the step's anchor is read from it. */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	let wrap: HTMLDivElement | undefined = $state();
	let scrollEl: HTMLDivElement | undefined = $state();
	let tableEl: HTMLTableElement | undefined = $state();
	/** The cell the handles stand by — its row and column ids —, where they stand in the wrap, px, and whether each
	 * stands over the table's visible part. */
	let hover = $state<{
		row: string;
		col: string;
		rowTop: number;
		colLeft: number;
		top: number;
		rowShown: boolean;
		colShown: boolean;
	} | null>(null);

	/** Whether `x`, `y` (viewport px) lie in the table's visible part: inside `.tbl-scroll`'s box, a pixel of slack. */
	function inView(x: number | null, y: number | null): boolean {
		if (scrollEl === undefined) return false;
		const s = scrollEl.getBoundingClientRect();
		return (x === null || (x >= s.left - 1 && x <= s.right + 1)) && (y === null || (y >= s.top - 1 && y <= s.bottom + 1));
	}

	/** offidia's `place` (block-table.js:72-78): the row handle at the left of the cell's row, centred on it, the
	 * column handle above the table, centred on the cell's column and kept inside the wrap; a handle whose centre the
	 * table's scroll hides is not drawn. */
	function place(td: HTMLTableCellElement): void {
		const row = td.parentElement?.dataset.row;
		const col = td.dataset.col;
		if (wrap === undefined || tableEl === undefined || row === undefined || col === undefined) return;
		const w = wrap.getBoundingClientRect();
		const q = td.getBoundingClientRect();
		const t = tableEl.getBoundingClientRect();
		hover = {
			row,
			col,
			rowTop: q.top - w.top + q.height / 2 - 11,
			colLeft: Math.max(0, Math.min(q.left - w.left + q.width / 2 - 14, w.width - 28)),
			top: t.top - w.top - 7,
			rowShown: inView(null, q.top + q.height / 2),
			colShown: inView(q.left + q.width / 2, null)
		};
	}

	/** The drawn cell of row `row` and column `col`, or null. */
	function cellOf(row: string, col: string): HTMLTableCellElement | null {
		return (
			tableEl?.querySelector<HTMLTableCellElement>(
				`:scope > tbody > tr[data-row="${CSS.escape(row)}"] > [data-col="${CSS.escape(col)}"]`
			) ?? null
		);
	}

	/** The handles and the border line back beside their cell and column once the cells moved under them (a sideways
	 * scroll, a row grown by typing, a change from elsewhere); gone with their row or column. Nothing during a drag,
	 * which places them itself. */
	function follow(): void {
		if (drag.active || tableEl === undefined) return;
		const at = hover;
		if (at !== null) {
			const td = cellOf(at.row, at.col);
			if (td === null) hover = null;
			else place(td);
		}
		const line = border;
		if (line !== null) {
			const q = firstCells().find((cell) => cell.dataset.col === line.col);
			if (q === undefined) border = null;
			else borderAt(line.col, q);
		}
	}

	// A row growing as one types, or the table changing width, moves the cells without a pointer move.
	$effect(() => {
		const el = tableEl;
		if (readonly || el === undefined) return;
		const watch = new ResizeObserver(() => follow());
		watch.observe(el);
		return () => watch.disconnect();
	});

	/** The cell of this table `target` sits in, or null. */
	function cellAt(target: EventTarget | null): HTMLTableCellElement | null {
		if (!(target instanceof Element) || tableEl === undefined) return null;
		const td = target.closest<HTMLTableCellElement>('th,td');
		return td !== null && tableEl.contains(td) ? td : null;
	}

	function onMouseMove(event: MouseEvent): void {
		if (drag.active) return;
		const td = cellAt(event.target);
		if (td !== null) place(td);
	}

	function onMouseLeave(): void {
		if (drag.active) return;
		border = null;
		if (wrap?.contains(document.activeElement) !== true) hover = null;
	}

	/** The line on a column's right border, where it stands in the wrap, px: shown while the pointer is within 4 px of
	 * that border in the first row, or on the line itself. */
	let border = $state<{ col: string; left: number; top: number; height: number } | null>(null);
	let borderEl: HTMLDivElement | undefined = $state();
	/** The width the border drag previews on column `col`, drawn in place of the stored one. */
	let resizing = $state<{ col: string; width: number } | null>(null);
	/** The counts a bar drag previews: rows from index `rows` and cells from index `cols` hidden, ghost cells and rows
	 * filling out to them. */
	let grow = $state<{ rows: number; cols: number } | null>(null);
	/** The bar being dragged. */
	let growing = $state<'row' | 'col' | 'both' | null>(null);

	/** The border line on the right border of first-row cell `q`; none while the table's scroll hides that border. */
	function borderAt(col: string, q: HTMLElement): void {
		if (wrap === undefined || tableEl === undefined) return;
		const w = wrap.getBoundingClientRect();
		const r = q.getBoundingClientRect();
		const t = tableEl.getBoundingClientRect();
		border = inView(r.right, null) ? { col, left: r.right - w.left - 4, top: t.top - w.top, height: t.height } : null;
	}

	/** The first row's drawn cells. */
	function firstCells(): HTMLElement[] {
		const first = tableEl?.querySelector(':scope > tbody > tr[data-row]');
		return first == null ? [] : [...first.querySelectorAll<HTMLElement>(':scope > [data-col]')];
	}

	function onTableMove(event: MouseEvent): void {
		if (drag.active) return;
		const q = firstCells().find((cell) => Math.abs(event.clientX - cell.getBoundingClientRect().right) <= 4);
		const col = q?.dataset.col;
		if (q !== undefined && col !== undefined) borderAt(col, q);
		else if (borderEl?.matches(':hover') !== true) border = null;
	}

	/** After the view drew a previewed width, the border line back on that column's border. */
	function followBorder(col: string): void {
		void tick().then(() => {
			const q = firstCells().find((cell) => cell.dataset.col === col);
			if (q !== undefined) borderAt(col, q);
		});
	}

	function onBorderDown(event: PointerEvent): void {
		const at = border;
		if (at === null || tableEl === undefined) return;
		const { col } = at;
		resizeDown(host, col, tableEl, event, (width) => {
			resizing = width === null ? null : { col, width };
			followBorder(col);
		});
	}

	function onBorderDblClick(event: MouseEvent): void {
		const at = border;
		if (at === null || tableEl === undefined) return;
		event.preventDefault();
		fitCol(host, at.col, tableEl);
		followBorder(at.col);
	}

	function onBarDown(event: PointerEvent, kind: 'row' | 'col' | 'both'): void {
		if (tableEl === undefined) return;
		barDown(host, kind, tableEl, event, (g) => {
			grow = g;
			growing = g === null ? null : kind;
		});
	}

	/** The indexes `from` up to `to`, `to` left out. */
	function range(from: number, to: number): number[] {
		return Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
	}

	function onFocusIn(event: FocusEvent): void {
		const td = cellAt(event.target);
		if (td !== null) place(td);
	}

	function onContextMenu(event: MouseEvent): void {
		const echo = takeMenuKeyEcho(); // the menu key's own `contextmenu`: its menu stands already
		if (echo) {
			event.preventDefault();
			return;
		}
		const td = cellAt(event.target);
		const row = td?.parentElement?.dataset.row;
		const col = td?.dataset.col;
		if (row === undefined || col === undefined) return;
		event.preventDefault();
		const at = { x: event.clientX, y: event.clientY };
		const b = box;
		const r = table.rows.findIndex((one) => one.id === row);
		const x = table.cols.findIndex((one) => one.id === col);
		const many = b !== null && (b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1) >= 2;
		if (b !== null && many && r >= b.r0 && r <= b.r1 && x >= b.c0 && x <= b.c1) {
			openMenu(at, rangeMenu(host, table, b), { keyboard: true });
			return;
		}
		openMenu(at, cellMenu({ host, before: cellCaret(id) }, row, col));
	}

	/** The ContextMenu key or Shift+F10 in a cell: the cell's menu — its colour, then its row's and its column's
	 * entries under their headings, as the handles' menus build them — as a keyboard menu under the cell. The caret
	 * stays in the cell, so Escape gives it back. A range's sink takes the same keys itself (`rangeKeydown`). */
	function onTableKeydown(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || !isMenuKey(event)) return;
		const td = cellAt(event.target);
		const row = td?.parentElement?.dataset.row;
		const col = td?.dataset.col;
		if (td === null || row === undefined || col === undefined) return;
		event.preventDefault();
		openMenu(td, keyboardEntries(cellMenu({ host, before: cellCaret(id) }, row, col)), { keyboard: true });
		menuKeyOpened();
	}

	/** A press on a handle: a click opens its menu, a drag moves its row or column (`handleDown`). */
	function onHandleDown(event: PointerEvent & { currentTarget: HTMLButtonElement }, kind: 'row' | 'col'): void {
		const at = hover;
		const anchor = event.currentTarget;
		if (at === null || tableEl === undefined) return;
		const menu = kind === 'row' ? rowMenu : colMenu;
		handleDown(host, kind, kind === 'row' ? at.row : at.col, tableEl, event, () =>
			openMenu(anchor, menu({ host, before: cellCaret(id) }, at.row, at.col))
		);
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
	<div class="tbl-scroll" bind:this={scrollEl} onscroll={readonly ? undefined : follow}>
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the keys come from the cells' editables inside
		     it, which bubble here; the table itself takes no focus. -->
		<table
			class="tbl"
			class:has-tsel={box !== null}
			bind:this={tableEl}
			use:rangeWhileEditing={host}
			onfocusin={readonly ? undefined : onFocusIn}
			onkeydown={readonly ? undefined : onTableKeydown}
			oncontextmenu={readonly ? undefined : onContextMenu}
			onmousemove={readonly ? undefined : onTableMove}
		>
			<tbody>
				{#each table.rows as row, r (row.id)}
					<tr
						data-row={row.id}
						hidden={grow !== null && r >= grow.rows}
						class:r-add={diff?.rows.get(row.id) === 'add'}
						class:r-del={diff?.rows.get(row.id) === 'del'}
					>
						{#each row.cells as c, x (c.col)}
							{@const color = cellColor(table, r, x)}
							{@const paint = blockColor(color)}
							{@const width = resizing?.col === c.col ? resizing.width : table.cols[x]?.width}
							{@const picked = box !== null && r >= box.r0 && r <= box.r1 && x >= box.c0 && x <= box.c1}
							<svelte:element
								this={(table.hrow === true && r === 0) || (table.hcol === true && x === 0) ? 'th' : 'td'}
								class:tsel={picked}
								class:c-add={diff?.cols.get(c.col) === 'add'}
								class:c-del={diff?.cols.get(c.col) === 'del'}
								class:c-chg={diff?.cells.has(`${row.id}:${c.col}`) === true}
								class:ct={picked && r === box?.r0}
								class:cb={picked && r === box?.r1}
								class:cl={picked && x === box?.c0}
								class:cr={picked && x === box?.c1}
								data-col={c.col}
								data-color={color}
								hidden={grow !== null && x >= grow.cols}
								style:color={paint.fg === undefined ? undefined : `var(--t-${paint.fg})`}
								style:background={paint.bg === undefined ? undefined : `var(--b-${paint.bg})`}
								style:width={width === undefined ? undefined : `${width}px`}
								style:min-width={width === undefined ? undefined : `${width}px`}
								style:max-width={width === undefined ? undefined : `${width}px`}
							>{@render cell(host, row.id, c.col)}</svelte:element>
						{/each}
						{#if grow !== null}
							{#each range(row.cells.length, grow.cols) as x (x)}
								<svelte:element
									this={(table.hrow === true && r === 0) || (table.hcol === true && x === 0) ? 'th' : 'td'}
									class="tbl-new"
								><div class="txt"></div></svelte:element>
							{/each}
						{/if}
					</tr>
				{/each}
				{#if grow !== null}
					{#each range(table.rows.length, grow.rows) as r (r)}
						<tr class="tbl-new">
							{#each range(0, grow.cols) as x (x)}
								<svelte:element
									this={(table.hrow === true && r === 0) || (table.hcol === true && x === 0) ? 'th' : 'td'}
									class="tbl-new"
								><div class="txt"></div></svelte:element>
							{/each}
						</tr>
					{/each}
				{/if}
			</tbody>
		</table>
	</div>
	{#if !readonly}
		<!-- svelte-ignore a11y_label_has_associated_control: the sink is the range's focus holder, hidden from
		     assistive tech on purpose, as the page's own sink. -->
		<textarea
			class="sel-sink tbl-sink"
			aria-hidden="true"
			tabindex="-1"
			spellcheck="false"
			bind:this={sinkEl}
			onbeforeinput={onSinkBeforeInput}
			onkeydown={onSinkKeydown}
			oncontextmenu={onSinkContextMenu}
			oncopy={onSinkCopy}
			oncut={onSinkCut}
			onpaste={onSinkPaste}
			onblur={onSinkBlur}
		></textarea>
	{/if}
	{#if hover !== null && hover.rowShown && !readonly}
		<button
			type="button"
			tabindex="-1"
			class="tbl-h tbl-rh"
			style:top="{hover.rowTop}px"
			aria-label={m.table_row_menu()}
			title={m.table_row_handle()}
			onmousedown={keepCaret}
			onpointerdown={(e) => onHandleDown(e, 'row')}
		><GripVertical size={12} /></button>
	{/if}
	{#if hover !== null && hover.colShown && !readonly}
		<button
			type="button"
			tabindex="-1"
			class="tbl-h tbl-ch"
			style:left="{hover.colLeft}px"
			style:top="{hover.top}px"
			aria-label={m.table_col_menu()}
			title={m.table_col_handle()}
			onmousedown={keepCaret}
			onpointerdown={(e) => onHandleDown(e, 'col')}
		><GripHorizontal size={12} /></button>
	{/if}
	{#if border !== null && !readonly}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			class="tbl-rz"
			role="separator"
			aria-orientation="vertical"
			title={m.table_resize()}
			bind:this={borderEl}
			style:left="{border.left}px"
			style:top="{border.top}px"
			style:height="{border.height}px"
			onmousedown={keepCaret}
			onpointerdown={onBorderDown}
			ondblclick={onBorderDblClick}
		></div>
	{/if}
	{#if !readonly}
		<button
			type="button"
			tabindex="-1"
			class="tbl-add tbl-add-col"
			class:drag={growing === 'col'}
			aria-label={m.table_add_col()}
			title={m.table_add_col_tip()}
			onmousedown={keepCaret}
			onpointerdown={(e) => onBarDown(e, 'col')}
		><Plus size={14} /></button>
		<button
			type="button"
			tabindex="-1"
			class="tbl-add tbl-add-row"
			class:drag={growing === 'row'}
			aria-label={m.table_add_row()}
			title={m.table_add_row_tip()}
			onmousedown={keepCaret}
			onpointerdown={(e) => onBarDown(e, 'row')}
		><Plus size={14} /></button>
		<button
			type="button"
			tabindex="-1"
			class="tbl-add tbl-add-both"
			class:drag={growing === 'both'}
			aria-label={m.table_add_both()}
			title={m.table_add_both_tip()}
			onmousedown={keepCaret}
			onpointerdown={(e) => onBarDown(e, 'both')}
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
	   wide enough to be clicked; a grid with a cell is larger anyway. Never wider than a narrow column it stands in. */
	.tbl-wrap.editing {
		padding: 0 26px 26px 0;
		min-width: min(146px, 100%);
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

	/* offidia's block-table.css, the chosen cells: a range's cells wear the selection's tint and its box an accent
	   border along its outer edges; while one stands, no cell shows the focus ring */
	.tbl-wrap.editing .tbl.has-tsel th:focus-within:not(.tsel),
	.tbl-wrap.editing .tbl.has-tsel td:focus-within:not(.tsel) {
		box-shadow: none;
	}

	.tbl-wrap.editing td.tsel,
	.tbl-wrap.editing th.tsel {
		position: relative;
		box-shadow: inset 0 0 0 100vmax var(--sel);
	}

	.tbl .tsel::after {
		content: '';
		position: absolute;
		inset: -1px;
		border: 0 solid var(--accent);
		pointer-events: none;
		z-index: 1;
	}

	.tbl .tsel.ct::after {
		border-top-width: 2px;
	}

	.tbl .tsel.cb::after {
		border-bottom-width: 2px;
	}

	.tbl .tsel.cl::after {
		border-left-width: 2px;
	}

	.tbl .tsel.cr::after {
		border-right-width: 2px;
	}

	/* while a drag stands a range: no text selected in the table, the cell cursor */
	:global(body.tbl-cell-dragging) .tbl,
	:global(body.tbl-cell-dragging) .tbl :global(*) {
		user-select: none;
		cursor: cell;
	}

	/* as `PageEditor`'s `.sel-sink`: the range's focus holder, off-screen */
	.tbl-sink {
		position: fixed;
		left: -9999px;
		top: 0;
		width: 1px;
		height: 1px;
		opacity: 0;
	}

	/* offidia's block-table.css:15-20, the bars: a click adds one, a drag adds or removes several, hence the resize
	   cursors */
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
	}

	.tbl-wrap:hover .tbl-add,
	.tbl-add.drag {
		opacity: 1;
	}

	.tbl-add:hover,
	.tbl-add.drag {
		background: var(--press);
		color: var(--muted);
	}

	.tbl-add-col {
		top: 0;
		bottom: 26px;
		right: 2px;
		width: 16px;
		cursor: col-resize;
	}

	.tbl-add-row {
		left: 0;
		right: 26px;
		bottom: 2px;
		height: 16px;
		cursor: row-resize;
	}

	.tbl-add-both {
		right: 2px;
		bottom: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		font-size: 11px;
		cursor: nwse-resize;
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
		cursor: grab;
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

	/* offidia's block-table.css `.tbl-rz`: the line on a column's right border */
	.tbl-rz {
		position: absolute;
		z-index: 4;
		width: 8px;
		cursor: col-resize;
		touch-action: none;
	}

	.tbl-rz::after {
		content: '';
		position: absolute;
		left: 3px;
		top: 0;
		bottom: 0;
		width: 2px;
		border-radius: 1px;
		background: var(--accent);
		opacity: 0.8;
	}

	/* while a drag runs (`table-drag.ts`): its cursor everywhere, and no text selected in the page */
	:global(body.tbl-resizing-col),
	:global(body.tbl-resizing-col *) {
		cursor: col-resize !important;
	}

	:global(body.tbl-resizing-row),
	:global(body.tbl-resizing-row *) {
		cursor: row-resize !important;
	}

	:global(body.tbl-resizing-both),
	:global(body.tbl-resizing-both *) {
		cursor: nwse-resize !important;
	}

	:global(body.tbl-resizing .page),
	:global(body.tbl-resizing .page *) {
		user-select: none;
	}

	@media print {
		.tbl-add,
		.tbl-h,
		.tbl-rz {
			display: none;
		}
	}
</style>
