<!--
	The filter and sorts a view shows to this member, as chips under its bar (offidia's `renderDbChips`): a chip a sort, a
	chip a condition, a filter of groups or joined by `or` as one chip; each opens its popover, where a change is kept as
	the member's own (D-054). While the member's own stand, the row says *Only you see this*, beside *Save for everyone*
	(not on a locked database, `edit: null`) and *Reset*. The owner may open a popover itself (`opened`), from its bar's
	button (`anchor`) or a property's menu. Nothing here is stored but through `own` and `edit`.
-->
<script lang="ts">
	import { ArrowDown, ArrowUp, ChevronDown, ListFilter, Plus } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { SdkAnchor } from '#lib/ui/menu';
	import type { DatabaseEdit } from '../edit';
	import type { OwnView } from '../own-view.svelte';
	import { fieldMap, isFilter } from '../types';
	import type { Database, Filter, ReadWords, Sort, View } from '../types';
	import type { RelatedPick } from './cell-ask';
	import { conditionText, countConditions, filterIsAdvanced } from './filter-edit';
	import FilterPopover from './FilterPopover.svelte';
	import { fieldName } from './labels';
	import SortPopover from './SortPopover.svelte';

	let {
		view,
		own,
		database,
		words,
		members,
		related = null,
		edit,
		opened = $bindable(null),
		anchor
	}: {
		view: View;
		own: OwnView;
		database: Database;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		/** A relation's rows to pick from in a filter, read by the owner; absent: none. */
		related?: RelatedPick | null;
		/** Null: a locked database, whose filters are still one's own but cannot be saved for everyone. */
		edit: DatabaseEdit | null;
		/** The popover standing open; the owner may set it. */
		opened?: 'filter' | 'sort' | null;
		/** Where a popover the owner opened stands; absent: at the chips. */
		anchor?: HTMLElement;
	} = $props();

	const shown = $derived(own.effective(view, database));
	const differs = $derived(own.differs(view));
	const fields = $derived(fieldMap(database));
	const filter = $derived(shown.filter);
	const advanced = $derived(filter !== null && filterIsAdvanced(filter));
	const conditions = $derived(filter === null || advanced ? [] : filter.items.filter((n) => !isFilter(n)));

	let root = $state<HTMLDivElement | undefined>(undefined);
	/** Where the open popover stands: the rectangle of what opened it, taken at the press, so a chip redrawn by the change
	 * it brings does not move it. */
	let at = $state.raw<SdkAnchor | null>(null);

	const rectOf = (el: Element): SdkAnchor => {
		const rect = el.getBoundingClientRect();
		return { getBoundingClientRect: () => rect };
	};

	function open(kind: 'filter' | 'sort', event: MouseEvent): void {
		at = rectOf(event.currentTarget as Element);
		opened = kind;
	}

	const placed = $derived<SdkAnchor | null>(opened === null ? null : (at ?? anchor ?? root ?? null));

	function setFilter(next: Filter | null): void {
		own.set(view, next, shown.sorts);
	}

	function setSorts(next: Sort[]): void {
		own.set(view, shown.filter, next);
	}

	function save(): void {
		if (edit === null) return;
		edit.saveFilters(view.id, shown.filter, shown.sorts);
		own.reset(view);
	}
</script>

<div class="db-chips" data-view-chips bind:this={root} role="toolbar" aria-label={m.db_chips_label()}>
	<!-- a chart has no use for sorts (D-066): what is set stays for the other kinds, unshown -->
	{#each view.kind === 'chart' ? [] : shown.sorts as sort (sort.prop)}
		{@const field = fields.get(sort.prop)}
		{#if field !== undefined}
			<button
				type="button"
				class="db-chip"
				aria-haspopup="dialog"
				aria-expanded={opened === 'sort'}
				aria-label={sort.desc ? m.db_chip_sort_desc({ name: fieldName(field) }) : m.db_chip_sort_asc({ name: fieldName(field) })}
				onclick={(event) => open('sort', event)}
			>
				{#if sort.desc}<ArrowDown size={13} aria-hidden="true" />{:else}<ArrowUp size={13} aria-hidden="true" />{/if}
				<span>{fieldName(field)}</span>
			</button>
		{/if}
	{/each}
	{#if filter !== null && advanced}
		<button
			type="button"
			class="db-chip grp"
			aria-haspopup="dialog"
			aria-expanded={opened === 'filter'}
			onclick={(event) => open('filter', event)}
		>
			<ListFilter size={13} aria-hidden="true" /><span>{m.db_chip_rules({ n: countConditions(filter) })}</span><ChevronDown size={13} aria-hidden="true" />
		</button>
	{/if}
	{#each conditions as c, i (i)}
		{#if !isFilter(c)}
			{@const field = fields.get(c.prop)}
			{#if field !== undefined}
				<button type="button" class="db-chip" aria-haspopup="dialog" aria-expanded={opened === 'filter'} onclick={(event) => open('filter', event)}>
					{conditionText(c, field, words)}
				</button>
			{/if}
		{/if}
	{/each}
	{#if filter !== null}
		<button type="button" class="db-chip add" aria-haspopup="dialog" onclick={(event) => open('filter', event)}>
			<Plus size={13} aria-hidden="true" /><span>{m.db_filter_add()}</span>
		</button>
	{/if}
	{#if differs}
		<span class="own" data-own>{m.db_chips_own()}</span>
		{#if edit !== null}
			<button type="button" class="db-chip act" onclick={save}>{m.db_chips_save()}</button>
		{/if}
		<button type="button" class="db-chip act" onclick={() => own.reset(view)}>{m.db_chips_reset()}</button>
	{/if}
</div>

<Popover
	bind:open={() => opened !== null, () => {}}
	onOpenChange={(next) => {
		if (next) return;
		opened = null;
		at = null;
	}}
>
	{#if placed !== null}
		<PopoverContent class="db-pop" anchor={placed} side="bottom" align="start" sideOffset={4} aria-label={opened === 'sort' ? m.db_sort_label() : m.db_filter_label()}>
			<div class="box" data-chips-popover>
				{#if opened === 'sort'}
					<SortPopover sorts={shown.sorts} {database} onchange={setSorts} />
				{:else}
					<FilterPopover {filter} {database} {words} {members} {related} onchange={setFilter} />
				{/if}
			</div>
		</PopoverContent>
	{/if}
</Popover>

<style>
	/* offidia's chips under a database's bar (db-base.css `.db-chips`, `.db-chip`). */
	.db-chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		min-height: 0;
	}

	.db-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 320px;
		min-height: 26px;
		padding: 2px 10px;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: color-mix(in srgb, var(--accent) 8%, var(--bg));
		color: var(--fg);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.db-chip:hover {
		background: var(--hover);
	}

	.db-chip.add,
	.db-chip.act {
		background: none;
		color: var(--muted);
	}

	.db-chip:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.own {
		font-size: 13px;
		color: var(--muted);
	}

	:global(.db-pop[data-slot='popover-content']) {
		z-index: 55;
	}

	.box {
		max-height: min(70vh, 520px);
		overflow: auto;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 8px;
	}
</style>
