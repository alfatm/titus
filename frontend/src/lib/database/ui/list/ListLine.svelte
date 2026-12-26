<!--
	A row of a database's list (offidia's `listView` line, db-view-list.css): its icon and title, the untitled word faint,
	then at the right each property `fields` names that holds something, in the view's order, cut rather than wrapped,
	each named to a screen reader and in a title. A value's link opens on its own press. The ⋯, shown on hover, opens the
	row's menu; a row with a cell not stored wears `RowFault`'s mark. Where rows are ticked, a checkbox stands before the
	title, shown on hover, on the focused line and while any row is ticked, no cell of the grid: the row itself is said
	selected. What a press, a key or a drag does is the list's: the line only hands them on. Nested (D-064), the title
	stands at its depth after a toggle that opens and folds the row's sub-items, the row said at its level and open or
	not; a parent drawn only for its sub-item is dimmed and says why.
-->
<script lang="ts">
	import { ChevronRight, Ellipsis } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { Field, Row, Words } from '../../types';
	import CellValue from '../CellValue.svelte';
	import { fieldName } from '../labels';
	import type { Line } from '../lines';
	import RowFault from '../RowFault.svelte';
	import { holds } from '../view-rows';
	import type { RowFault as Fault } from '../view-rows';

	let {
		line,
		index,
		fields,
		titleField,
		words,
		faults,
		active,
		onpointerdown,
		onclick,
		onmenu,
		onretry,
		ongiveup,
		ticked = null,
		ontick,
		ontoggle
	}: {
		line: Line & { kind: 'row' };
		/** The line's place in the grid, for a screen reader (`aria-rowindex`). */
		index: number;
		fields: readonly Field[];
		titleField: Field;
		words: Words;
		faults: readonly Fault[];
		/** The list's one Tab stop. */
		active: boolean;
		onpointerdown: (event: PointerEvent) => void;
		onclick: (event: MouseEvent) => void;
		onmenu: (anchor: HTMLElement) => void;
		onretry: (prop: string) => void;
		ongiveup: (prop: string) => void;
		/** Whether the row is ticked; null: rows are not ticked here. */
		ticked?: boolean | null;
		/** Its checkbox pressed; `run`: with Shift. */
		ontick?: (run: boolean) => void;
		/** Its sub-items opened or folded, nested. */
		ontoggle?: (open: boolean) => void;
	} = $props();

	const row = $derived(line.row);
	const sub = $derived(line.sub);
	const shown = $derived(fields.filter((f) => holds(f, row)));
</script>

<div
	role="row"
	class="lr"
	class:ticked={ticked === true}
	class:ghost={sub?.dimmed === true}
	aria-rowindex={index}
	aria-selected={ticked === null ? undefined : ticked ? 'true' : 'false'}
	aria-level={sub === undefined ? undefined : sub.depth + 1}
	aria-expanded={sub === undefined || sub.children === 0 ? undefined : sub.open}
	title={sub?.dimmed === true ? m.db_sub_dimmed() : undefined}
	data-dimmed={sub?.dimmed === true ? '' : undefined}
>
	<!-- svelte-ignore a11y_click_events_have_key_events: the list hears the keys of every line, Enter opening it -->
	<div
		role="gridcell"
		class="li"
		tabindex={active ? 0 : -1}
		data-line={line.key}
		data-row={row.id}
		data-list-row
		{onpointerdown}
		{onclick}
	>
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
		{#if sub !== undefined}
			<span class="ind" style:width={`${sub.depth * 18}px`} aria-hidden="true"></span>
			{#if sub.children > 0 && !sub.dimmed}
				<button
					type="button"
					class="stg"
					class:open={sub.open}
					tabindex="-1"
					aria-hidden="true"
					title={sub.open ? m.db_sub_collapse() : m.db_sub_expand({ n: sub.children })}
					onpointerdown={(event) => event.stopPropagation()}
					onclick={() => ontoggle?.(!sub.open)}
					data-sub-toggle><ChevronRight size={14} aria-hidden="true" /></button
				>
			{:else}
				<span class="stg none" aria-hidden="true"></span>
			{/if}
		{/if}
		<span class="lt"><CellValue field={titleField} {row} {words} /></span>
		{#if shown.length > 0}
			<span class="lp">
				{#each shown as field (field.id)}
					{@const name = fieldName(field)}
					<span class="cp" title={name} data-list-prop={field.id}><span class="sr-only">{`${name}: `}</span><CellValue {field} {row} {words} /></span>
				{/each}
			</span>
		{/if}
		<span class="tools">
			{#if faults.length > 0}
				<RowFault {faults} tabbable={active} {onretry} {ongiveup} />
			{/if}
			<button type="button" class="more" tabindex="-1" aria-label={m.db_row_menu()} title={m.db_row_menu()} onclick={(event) => onmenu(event.currentTarget)}>
				<Ellipsis size={15} aria-hidden="true" />
			</button>
		</span>
	</div>
</div>

<style>
	/* offidia's `.db-sub-ind`, `.db-sub-tg`, `.sub-ghost`. */
	.ind {
		flex: none;
		height: 1px;
		margin-right: -8px;
	}

	.stg {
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

	.ghost .li {
		opacity: 0.5;
	}

	/* offidia's `.db-li` (db-view-list.css). */
	.li {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 34px;
		padding: 6px;
		border-radius: 4px;
		cursor: pointer;
		outline: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}

	.li:hover {
		background: var(--hover);
	}

	.li:focus-visible,
	.li:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	/* A row's tick: on hover, on the focused line, while any row is ticked, and checked. */
	.ck {
		flex: none;
		width: 14px;
		height: 14px;
		margin: 0 0 0 2px;
		accent-color: var(--accent);
		cursor: pointer;
		opacity: 0;
	}

	.li:hover .ck,
	.li:focus .ck,
	.ck:checked,
	:global([data-ticking]) .ck {
		opacity: 1;
	}

	.lr.ticked .li {
		background: var(--sel);
	}

	.lt {
		flex: 1;
		min-width: 0;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* The values stand at the right on one line, each cut rather than wrapped. */
	.lp {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
		min-width: 0;
		max-width: 60%;
		overflow: hidden;
		color: var(--muted);
		font-size: 13px;
	}

	.cp {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tools {
		flex: none;
		display: flex;
		gap: 2px;
	}

	.more {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		cursor: pointer;
		opacity: 0;
	}

	.more:hover {
		background: var(--hover);
		color: var(--fg);
	}

	/* The ⋯ shows on hover and while the line holds the focus; on a touch screen always. */
	.li:hover .more,
	.li:focus-within .more {
		opacity: 1;
	}

	@media (hover: none) {
		.more {
			opacity: 1;
		}
	}

	@media print {
		.tools {
			display: none;
		}
	}
</style>
