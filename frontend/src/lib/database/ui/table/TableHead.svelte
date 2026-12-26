<!--
	The table's header (offidia's `.db-thead`): each column's mark and name, the sort a screen reader is told, an edge
	dragged to resize or double-clicked to fit, `+` after the last column where a property may be added; where rows are
	ticked, the gutter's checkbox ticks all shown, or none when all are, no cell of the grid. A press on a
	header is the table's (a drag moves its column, a press opens the property's menu); the edges are this row's. A
	column worked out that cannot be (a formula's fault) wears a quiet mark, its sentence as its title and its name.
-->
<script lang="ts">
	import { Plus, TriangleAlert } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { Field, Sort } from '../../types';
	import { fieldName, madeAs, typeIcon } from '../labels';
	import type { TableColumn } from './columns';

	let {
		columns,
		sorts,
		active,
		plus,
		resizable,
		onresize,
		onfit,
		movable,
		ondrag,
		tick = null,
		ontickall,
		fault
	}: {
		columns: readonly TableColumn[];
		sorts: readonly Sort[];
		/** The column of the grid's one Tab stop when it is in the header; -1 otherwise. */
		active: number;
		/** Whether `+` stands after the last column. */
		plus: boolean;
		resizable: boolean;
		onresize: (col: number, event: PointerEvent, header: HTMLElement) => void;
		onfit: (col: number, header: HTMLElement) => void;
		/** A header dragged moves its column; a press without a drag still opens the property's menu (the table's). */
		movable: boolean;
		ondrag: (col: number, event: PointerEvent, header: HTMLElement) => void;
		/** The rows shown all ticked, or some; null: rows are not ticked here. */
		tick?: { all: boolean; some: boolean } | null;
		ontickall?: () => void;
		/** Why a worked-out column shows nothing, in words (`Words.fault`). */
		fault?: (field: Field) => string | undefined;
	} = $props();

	let all = $state<HTMLInputElement | undefined>(undefined);
	$effect(() => {
		if (all !== undefined) all.indeterminate = tick !== null && tick.some && !tick.all;
	});

	/** How a screen reader is told column `prop` is sorted: the first sort ascending or descending, a later one `other`. */
	function sortOf(prop: string): 'ascending' | 'descending' | 'other' | 'none' {
		const at = sorts.findIndex((s) => s.prop === prop);
		if (at < 0) return 'none';
		if (at > 0) return 'other';
		return sorts[at].desc === true ? 'descending' : 'ascending';
	}
</script>

<div role="row" class="tr head" aria-rowindex={1}>
	<div class="gut" role="none">
		{#if tick !== null}
			<input
				bind:this={all}
				type="checkbox"
				class="ck"
				tabindex="-1"
				aria-hidden="true"
				title={m.db_ticks_all()}
				checked={tick.all}
				data-tick-all
				onmousedown={(event) => event.preventDefault()}
				onclick={() => ontickall?.()}
			/>
		{/if}
	</div>
	{#each columns as c, i (c.field.id)}
		{@const Icon = typeIcon(madeAs(c.field))}
		{@const faulty = fault?.(c.field)}
		<div
			role="columnheader"
			class="th"
			tabindex={active === i ? 0 : -1}
			aria-colindex={i + 1}
			aria-sort={sortOf(c.field.id)}
			data-cell
			data-line="header"
			data-col={i}
			data-prop={c.field.id}
			style:width={`var(--cw${i})`}
			onpointerdown={movable ? (event) => ondrag(i, event, event.currentTarget) : undefined}
		>
			<span class="pi"><Icon size={14} aria-hidden="true" /></span>
			<span class="pn">{fieldName(c.field)}</span>
			{#if faulty !== undefined}
				<span
					class="fx-fault"
					role="img"
					aria-label={madeAs(c.field) === 'rollup' ? m.db_rollup_fault_mark({ fault: faulty }) : m.db_fx_fault_mark({ fault: faulty })}
					title={faulty}
					data-formula-fault
					><TriangleAlert size={13} aria-hidden="true" /></span
				>
			{/if}
			{#if resizable}
				<div
					class="rz"
					aria-hidden="true"
					title={m.db_col_resize()}
					data-rz
					onpointerdown={(event) => onresize(i, event, event.currentTarget.parentElement as HTMLElement)}
					ondblclick={(event) => {
						event.preventDefault();
						event.stopPropagation();
						onfit(i, event.currentTarget.parentElement as HTMLElement);
					}}
				></div>
			{/if}
		</div>
	{/each}
	{#if plus}
		<div
			role="columnheader"
			class="th add"
			tabindex={active === columns.length ? 0 : -1}
			aria-colindex={columns.length + 1}
			aria-label={m.db_prop_add()}
			title={m.db_prop_add()}
			data-cell
			data-line="header"
			data-col={columns.length}
		>
			<Plus size={16} aria-hidden="true" />
		</div>
	{/if}
</div>
