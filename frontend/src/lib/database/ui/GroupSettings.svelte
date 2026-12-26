<!--
	How one level of a view's groups is made (D-072), offidia's `openGroupPop` beside the property grouped by: a date by
	its unit or how far from today, a number by value or by a range, a text by value or by its first letter, a status by
	option or by its group; the groups' order; and the groups themselves, the first 60 with their counts, each shown or
	hidden by a tick, how many are hidden said. Each change is one edit of the database (`DatabaseEdit`); only shows and
	asks.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { DatabaseEdit } from '../edit';
	import { DATE_BYS, GROUP_SORTS, GROUP_STEPS, familyOf, levelFor } from '../group';
	import type { Group, GroupBy, GroupSettings, GroupSort, GroupStep, LevelKey } from '../group';
	import type { Field } from '../types';
	import { groupLabel } from './group-label';
	import OptionPill from './OptionPill.svelte';

	let {
		viewId,
		field,
		settings,
		edit,
		groups,
		level = 'group'
	}: {
		viewId: string;
		/** The property grouped by at this level, as its readers see it. */
		field: Field;
		settings: GroupSettings | undefined;
		edit: DatabaseEdit;
		/** Every group of the rows the member sees, hidden and empty ones too, in their order. */
		groups: readonly Group[];
		level?: LevelKey;
	} = $props();

	/** The most groups listed with a tick. */
	const LISTED = 60;
	const DATE_WORDS: Readonly<Record<string, () => string>> = {
		relative: m.db_group_relative,
		day: m.db_chart_unit_day,
		week: m.db_chart_unit_week,
		month: m.db_chart_unit_month,
		year: m.db_chart_unit_year
	};
	const SORT_WORDS: Readonly<Record<GroupSort, () => string>> = { asc: m.db_group_sort_asc, desc: m.db_group_sort_desc };

	const family = $derived(familyOf(field));
	const read = $derived(levelFor(field, settings, { now: new Date(), locale: getLocale() }));
	const listed = $derived(groups.slice(0, LISTED));
	const hiddenCount = $derived(groups.filter((g) => read.hidden.has(g.key)).length);

	const byOf = (value: string): GroupBy | null => (value === '' || value === 'month' ? null : (value as GroupBy));
	const stepOf = (value: string): GroupStep | null => GROUP_STEPS.find((one) => String(one) === value) ?? null;
	const sortOf = (value: string): GroupSort | null => GROUP_SORTS.find((one) => one === value) ?? null;
</script>

<div class="gs" data-group-settings={level}>
	{#if family === 'date'}
		<label class="row">
			<span class="lb">{m.db_chart_unit()}</span>
			<select class="sel" value={read.by ?? 'month'} onchange={(event) => edit.setGroupBy(viewId, byOf(event.currentTarget.value), level)} data-group-unit>
				{#each DATE_BYS as by (by)}
					<option value={by}>{DATE_WORDS[by]()}</option>
				{/each}
			</select>
		</label>
	{:else if family === 'number'}
		<label class="row">
			<span class="lb">{m.db_group_step()}</span>
			<select class="sel" value={String(read.step ?? '')} onchange={(event) => edit.setGroupStep(viewId, stepOf(event.currentTarget.value), level)} data-group-step>
				<option value="">{m.db_group_step_none()}</option>
				{#each GROUP_STEPS as step (step)}
					<option value={String(step)}>{step.toLocaleString(getLocale())}</option>
				{/each}
			</select>
		</label>
	{:else if family === 'text'}
		<label class="row">
			<span class="lb">{m.db_group_text()}</span>
			<select class="sel" value={read.by ?? ''} onchange={(event) => edit.setGroupBy(viewId, byOf(event.currentTarget.value), level)} data-group-text>
				<option value="">{m.db_group_exact()}</option>
				<option value="alpha">{m.db_group_alpha()}</option>
			</select>
		</label>
	{:else if family === 'status'}
		<label class="row">
			<span class="lb">{m.db_group_status()}</span>
			<select class="sel" value={read.by ?? ''} onchange={(event) => edit.setGroupBy(viewId, byOf(event.currentTarget.value), level)} data-group-status>
				<option value="">{m.db_group_status_options()}</option>
				<option value="group">{m.db_group_status_groups()}</option>
			</select>
		</label>
	{/if}
	<label class="row">
		<span class="lb">{m.db_group_sort()}</span>
		<select class="sel" value={read.sort ?? ''} onchange={(event) => edit.setGroupSort(viewId, sortOf(event.currentTarget.value), level)} data-group-sort>
			<option value="">{m.db_group_sort_default()}</option>
			{#each GROUP_SORTS as sort (sort)}
				<option value={sort}>{SORT_WORDS[sort]()}</option>
			{/each}
		</select>
	</label>
	{#if groups.length > 0}
		<div class="sec">{m.db_group_shown()}</div>
		<div class="list" role="group" aria-label={m.db_group_shown()} data-group-list>
			{#each listed as group (group.key)}
				{@const name = groupLabel(group, field)}
				<label class="ptog" data-group-item={group.key}>
					<input
						type="checkbox"
						checked={!read.hidden.has(group.key)}
						aria-label={m.db_group_show({ name })}
						onchange={(event) => edit.setGroupHidden(viewId, group.key, !event.currentTarget.checked, level)}
					/>
					{#if group.of.kind === 'option'}
						<span class="lb"><OptionPill name={group.of.option.name} color={group.of.option.color} group={field.type === 'status' ? (group.of.option.group ?? 'todo') : undefined} /></span>
					{:else}
						<span class="lb" class:faint={group.of.kind === 'none'}>{name}</span>
					{/if}
					<span class="cnt">{group.rows.length.toLocaleString(getLocale())}</span>
				</label>
			{/each}
		</div>
		{#if groups.length > LISTED}
			<p class="note">{m.db_group_list_more({ n: groups.length - LISTED })}</p>
		{/if}
		{#if hiddenCount > 0}
			<p class="note" data-group-hidden>{m.db_group_hidden({ n: hiddenCount })}</p>
		{/if}
	{/if}
</div>

<style>
	.gs {
		display: flex;
		flex-direction: column;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.sel {
		font: inherit;
		font-size: 13px;
		min-height: 26px;
		max-width: 160px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.sel:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.sec {
		padding: 10px 6px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.list {
		display: flex;
		flex-direction: column;
		gap: 1px;
		max-height: 240px;
		overflow: auto;
	}

	.ptog {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		padding: 2px 6px;
		cursor: pointer;
		color: var(--fg);
	}

	.lb {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.faint {
		color: var(--faint);
	}

	.cnt {
		flex: none;
		color: var(--muted);
		font-size: 12px;
	}

	.note {
		margin: 2px 8px 6px;
		color: var(--muted);
		font-size: 13px;
		line-height: 1.4;
	}
</style>
