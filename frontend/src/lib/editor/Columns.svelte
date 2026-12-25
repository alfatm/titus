<!--
	A row of columns as the page draws it (D-049, offidia's `.cols`, block-columns.css): the columns side by side, each
	growing by its share, a 46px gap between two; on a narrow window one under another, the gaps gone; side by side
	on paper. The rows inside each column are drawn by the page (`draw`), so a block looks and answers there as at
	full width.

	A gap is a control (offidia's `.col-rz`): dragged, or focused and moved with ← →, the two columns beside it share
	their width anew, neither under 60px; a double click makes every column of the row equal. Each is one undo step,
	written when the drag is let go, so another member sees it then, and computed against the row as it stands at
	that moment: a row or a column gone meanwhile takes no write. Where the page cannot change (`still`) the gap is
	only a gap.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { placesOf, SHARE_MAX, SHARE_MIN } from './model/columns';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';
	import type { DrawnCols, DrawnRow } from './rows';

	let {
		model,
		undo,
		part,
		still,
		draw
	}: {
		model: PageModel;
		undo: PageUndo;
		/** The row and its columns, as drawn. */
		part: DrawnCols;
		/** The page cannot change here: the gaps do nothing. */
		still: boolean;
		/** Draws one row, as the page draws it at full width. */
		draw: Snippet<[DrawnRow]>;
	} = $props();

	/** The narrowest a column is made by its gap, in pixels (offidia's 60). */
	const MIN_PX = 60;

	/** The shares a drag in flight shows before it is let go, by column key. */
	let shown = $state<Record<string, number> | null>(null);

	function shareOf(key: string, share: number): number {
		return shown?.[key] ?? share;
	}

	/** The share of the width the column left of gap `i` takes of the two beside it, in percent. */
	function split(i: number): number {
		const a = part.cols[i - 1]?.share ?? 1;
		const b = part.cols[i]?.share ?? 1;
		return Math.round((100 * a) / (a + b));
	}

	/** The shares of row `name` as the page holds them now, by column key; empty once the row is gone. */
	function sharesNow(name: string): Map<string, number> {
		const out = new Map<string, number>();
		for (const place of placesOf(model.blocks()).values()) {
			if (place !== null && place.row === name) out.set(place.key, place.share);
		}
		return out;
	}

	/** A share within the stored bounds, to a thousandth. */
	function bounded(share: number): number {
		return Math.round(Math.max(SHARE_MIN, Math.min(SHARE_MAX, share)) * 1000) / 1000;
	}

	/** Give columns `left` and `right` of the row the share `ratio` and `1 - ratio` of what the two hold together now,
	 * one undo step; nothing when either is gone or nothing changes. */
	function commit(left: string, right: string, ratio: number): void {
		const name = part.name;
		const now = sharesNow(name);
		const a = now.get(left);
		const b = now.get(right);
		if (a === undefined || b === undefined) return;
		const na = bounded((a + b) * ratio);
		const nb = bounded((a + b) * (1 - ratio));
		if (na === a && nb === b) return;
		undo.structural(null, () => model.setShares(name, { [left]: na, [right]: nb }));
	}

	/** The pixels the gap between `a` and `b` may move by `dx`, neither column under `MIN_PX` (offidia's clamp). */
	function clamp(wa: number, wb: number, dx: number): number {
		return Math.max(Math.min(0, MIN_PX - wa), Math.min(Math.max(0, wb - MIN_PX), dx));
	}

	/** The two columns beside a gap, as drawn. */
	function sides(gap: HTMLElement): [HTMLElement, HTMLElement] | null {
		const a = gap.previousElementSibling;
		const b = gap.nextElementSibling;
		return a instanceof HTMLElement && b instanceof HTMLElement ? [a, b] : null;
	}

	/** Ends a drag in flight without writing, or null while none is. */
	let endDrag: (() => void) | null = null;
	onDestroy(() => endDrag?.());

	/** A press on gap `i` (offidia's `onColResize`): the two columns follow the pointer until it is let go. */
	function onDown(event: PointerEvent, i: number): void {
		const gap = event.currentTarget;
		if (still || event.button !== 0 || !(gap instanceof HTMLElement)) return;
		const pair = sides(gap);
		const left = part.cols[i - 1];
		const right = part.cols[i];
		if (pair === null || left === undefined || right === undefined) return;
		event.preventDefault();
		const wa = pair[0].getBoundingClientRect().width;
		const wb = pair[1].getBoundingClientRect().width;
		const total = left.share + right.share;
		const x0 = event.clientX;
		let ratio = wa / (wa + wb);
		document.body.classList.add('col-resizing');
		const move = (ev: PointerEvent): void => {
			ratio = (wa + clamp(wa, wb, ev.clientX - x0)) / (wa + wb);
			shown = { [left.key]: total * ratio, [right.key]: total * (1 - ratio) };
		};
		const done = (): void => {
			endDrag = null;
			shown = null;
			document.body.classList.remove('col-resizing');
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', done);
		};
		const up = (): void => {
			const moved = Math.abs(ratio - wa / (wa + wb)) > 0.001;
			done();
			if (moved) commit(left.key, right.key, ratio);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', done);
		endDrag = done;
	}

	/** ← → on a focused gap: it moves a twentieth of the two columns' width (at least 10px), one step each. */
	function onKey(event: KeyboardEvent, i: number): void {
		if (still || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const gap = event.currentTarget;
		const left = part.cols[i - 1];
		const right = part.cols[i];
		const pair = gap instanceof HTMLElement ? sides(gap) : null;
		if (pair === null || left === undefined || right === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		const wa = pair[0].getBoundingClientRect().width;
		const wb = pair[1].getBoundingClientRect().width;
		const step = Math.max(10, (wa + wb) / 20);
		const d = clamp(wa, wb, event.key === 'ArrowLeft' ? -step : step);
		if (d !== 0) commit(left.key, right.key, (wa + d) / (wa + wb));
	}

	/** A double click on a gap: every column of the row takes an equal share, one step. */
	function onEqual(): void {
		if (still) return;
		const name = part.name;
		const now = sharesNow(name);
		if ([...now.values()].every((share) => share === 1)) return;
		const shares: Record<string, number> = {};
		for (const key of now.keys()) shares[key] = 1;
		undo.structural(null, () => model.setShares(name, shares));
	}
</script>

<div class="cols" data-row={part.name}>
	{#each part.cols as col, i (col.key)}
		{#if i > 0}
			{#if still}
				<div class="col-gap" aria-hidden="true"></div>
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex (a focusable
				     separator is a control (WAI-ARIA's window splitter): its value moves with ← → and the pointer). -->
				<div
					class="col-gap live"
					role="separator"
					aria-orientation="vertical"
					aria-label={m.columns_gap()}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={split(i)}
					title={m.columns_gap_hint()}
					tabindex="0"
					onpointerdown={(event) => onDown(event, i)}
					onkeydown={(event) => onKey(event, i)}
					ondblclick={onEqual}
				></div>
			{/if}
		{/if}
		<div class="col" data-col="{part.name}/{col.key}" style:flex="{shareOf(col.key, col.share)} 1 0">
			{#each col.rows as row (row.view.id)}
				{@render draw(row)}
			{/each}
		</div>
	{/each}
</div>

<style>
	/* offidia's block-columns.css: the columns side by side, a 46px gap between, its line drawn 4px in. */
	.cols {
		display: flex;
		align-items: stretch;
	}

	.col {
		min-width: 0;
		flex: 1 1 0;
	}

	.col-gap {
		flex: none;
		width: 46px;
		position: relative;
	}

	.col-gap.live {
		cursor: col-resize;
	}

	.col-gap.live::after {
		content: '';
		position: absolute;
		top: 4px;
		bottom: 4px;
		left: 4px;
		width: 2px;
		border-radius: 1px;
		transition: background 0.12s;
	}

	.col-gap.live:hover::after,
	.col-gap.live:focus-visible::after,
	:global(body.col-resizing) .col-gap.live::after {
		background: var(--line);
	}

	.col-gap.live:focus-visible {
		outline: none;
	}

	.col-gap.live:focus-visible::after {
		background: var(--accent);
	}

	:global(body.col-resizing),
	:global(body.col-resizing *) {
		cursor: col-resize !important;
		user-select: none !important;
	}

	:global(body.col-resizing .gutter) {
		display: none;
	}

	@media (prefers-reduced-motion: reduce) {
		.col-gap.live::after {
			transition: none;
		}
	}

	/* offidia's block-equation.css:17: a narrow window stacks the columns, and their gaps go. */
	@media (max-width: 760px) {
		.cols {
			flex-direction: column;
		}

		.col-gap {
			display: none;
		}
	}

	/* On paper the columns stand side by side, the gap without its line. */
	@media print {
		.cols {
			flex-direction: row;
		}

		.col-gap {
			display: block;
		}

		.col-gap.live::after {
			display: none;
		}
	}
</style>
