<!--
	The sorts of a view as a member edits them (offidia's `openSortPop`): a row a sort, its property and its direction,
	ordered by dragging its grip or by ↑/↓ on it, × to delete; *Add sort* on the first property no sort is on yet, at most
	ten; *Delete all*. Every change calls `onchange` with all the sorts: the owner keeps them as the member's own (D-054).
	The body alone: the owner places it in its popover.
-->
<script lang="ts">
	import { GripVertical, Plus, Trash2, X } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { SORTS_MAX, fieldMap } from '../types';
	import type { Database, Sort } from '../types';
	import { dragRow } from './drag-order';
	import { addSort, moveSort } from './filter-edit';
	import { fieldName } from './labels';

	let {
		sorts,
		database,
		onchange
	}: {
		sorts: readonly Sort[];
		database: Database;
		onchange: (sorts: Sort[]) => void;
	} = $props();

	const fields = $derived(fieldMap(database));
	// a button holds nothing to compare (D-071)
	const fieldList = $derived([...fields.values()].filter((f) => f.type !== 'button'));
	const canAdd = $derived(sorts.length < SORTS_MAX && fieldList.some((f) => !sorts.some((s) => s.prop === f.id)));
	let box = $state<HTMLDivElement | undefined>(undefined);

	const rows = (): HTMLElement[] => [...(box?.querySelectorAll<HTMLElement>('[data-sort-row]') ?? [])];

	function set(i: number, next: Sort): void {
		onchange(sorts.map((s, at) => (at === i ? next : s)));
	}

	async function moveBy(i: number, by: number): Promise<void> {
		const to = i + by;
		if (to < 0 || to >= sorts.length) return;
		onchange(moveSort(sorts, i, to));
		await tick();
		rows()[to]?.querySelector<HTMLElement>('.grip')?.focus();
	}

	function onGripKeydown(event: KeyboardEvent, i: number): void {
		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault();
			void moveBy(i, event.key === 'ArrowUp' ? -1 : 1);
		}
	}
</script>

<div class="spop" data-sort-popover bind:this={box}>
	{#if sorts.length === 0}
		<div class="pad faint">{m.db_sort_none()}</div>
	{/if}
	{#each sorts as sort, i}
		{@const field = fields.get(sort.prop)}
		{@const name = field === undefined ? m.db_filter_gone() : fieldName(field)}
		<div class="row" data-sort-row>
			<button
				type="button"
				class="ib grip"
				title={m.db_order_drag()}
				aria-label={m.db_sort_move({ name })}
				aria-keyshortcuts="ArrowUp ArrowDown"
				onpointerdown={(event) => dragRow(event, i, rows, (from, to) => onchange(moveSort(sorts, from, to)))}
				onkeydown={(event) => onGripKeydown(event, i)}><GripVertical size={14} aria-hidden="true" /></button
			>
			<select class="sel" aria-label={m.db_filter_property()} value={sort.prop} onchange={(event) => set(i, sort.desc ? { prop: event.currentTarget.value, desc: true } : { prop: event.currentTarget.value })}>
				{#if field === undefined}<option value={sort.prop}>{name}</option>{/if}
				{#each fieldList.filter((f) => f.id === sort.prop || !sorts.some((s) => s.prop === f.id)) as f (f.id)}
					<option value={f.id}>{fieldName(f)}</option>
				{/each}
			</select>
			<select
				class="sel"
				aria-label={m.db_sort_direction()}
				value={sort.desc ? 'desc' : 'asc'}
				onchange={(event) => set(i, event.currentTarget.value === 'desc' ? { prop: sort.prop, desc: true } : { prop: sort.prop })}
			>
				<option value="asc">{m.db_sort_asc()}</option>
				<option value="desc">{m.db_sort_desc()}</option>
			</select>
			<button
				type="button"
				class="ib"
				title={m.db_filter_delete()}
				aria-label={m.db_sort_delete({ name })}
				onclick={() => onchange(sorts.filter((_, at) => at !== i))}><X size={14} aria-hidden="true" /></button
			>
		</div>
	{/each}
	<div class="acts">
		<button type="button" class="pb" disabled={!canAdd} onclick={() => onchange(addSort(sorts, fieldList))}>
			<Plus size={14} aria-hidden="true" /><span>{m.db_sort_add()}</span>
		</button>
		{#if sorts.length > 0}
			<button type="button" class="pb danger" onclick={() => onchange([])}>
				<Trash2 size={14} aria-hidden="true" /><span>{m.db_sort_delete_all()}</span>
			</button>
		{/if}
	</div>
</div>

<style>
	/* offidia's sort popover (db-popovers.css `.spop`). */
	.spop {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: min(360px, calc(100vw - 16px));
		font-size: 14px;
		color: var(--fg);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 4px;
		border-radius: 5px;
	}

	.row:global(.dragging) {
		opacity: 0.5;
	}

	.row:global(.drop-before) {
		box-shadow: 0 -2px 0 var(--accent);
	}

	.row:global(.drop-after) {
		box-shadow: 0 2px 0 var(--accent);
	}

	.sel {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 13px;
		min-height: 28px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.ib {
		display: grid;
		place-items: center;
		flex: none;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.grip {
		cursor: grab;
		touch-action: none;
	}

	.ib:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		border-top: 1px solid var(--line);
		margin-top: 2px;
		padding-top: 4px;
	}

	.pb {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 28px;
		border: 0;
		background: none;
		padding: 4px 6px;
		border-radius: 5px;
		cursor: pointer;
		font: inherit;
		font-size: 14px;
		color: var(--fg);
	}

	.pb:hover:not(:disabled) {
		background: var(--hover);
	}

	.pb:disabled {
		color: var(--faint);
		cursor: default;
	}

	.pb.danger {
		color: var(--danger);
	}

	.pb:focus-visible,
	.ib:focus-visible,
	.sel:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.pad {
		padding: 4px 6px;
	}

	.faint {
		color: var(--faint);
	}
</style>
