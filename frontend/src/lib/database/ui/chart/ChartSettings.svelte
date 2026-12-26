<!--
	A chart's settings in its view's menu (D-066, offidia's `chartSettings`): its kind; what it counts by (a date by its
	unit, a status by its group), what it works out and how, what splits it, the order and whether rows without a value
	count; then its colours, height, legend, values and grid. Each change is one write of one key (`setChart`), so two
	members changing two settings keep both; a default deletes its key. Shown only where the view can be changed.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import { AUTO_PALETTE, CHART_AGGS, CHART_HEIGHTS, CHART_KINDS, CHART_PALETTE, CHART_SORTS, CHART_UNITS, aggLabel, chartOf, yFits } from '../../chart';
	import type { ChartKey, ChartStored } from '../../chart';
	import type { DatabaseEdit } from '../../edit';
	import { opKind } from '../../filter';
	import type { Database, View } from '../../types';
	import { fieldName } from '../labels';
	import { chartKindIcon, chartKindLabel, chartSortLabel, heightLabel, unitLabel } from './words';

	let { database, view, edit }: { database: Database; view: View; edit: DatabaseEdit } = $props();

	const id = $props.id();
	const chart = $derived(chartOf(view.chart, database));
	const numbers = $derived(database.properties.filter(yFits));
	const statusIn = $derived(chart.x?.type === 'status' || chart.series?.type === 'status');

	const COLOR_WORDS: Readonly<Record<string, () => string>> = {
		gray: m.db_color_gray,
		brown: m.db_color_brown,
		orange: m.db_color_orange,
		yellow: m.db_color_yellow,
		green: m.db_color_green,
		blue: m.db_color_blue,
		purple: m.db_color_purple,
		pink: m.db_color_pink,
		red: m.db_color_red
	};

	/** Write `key`: `value`, or delete it for its default (`fallback`) or an empty choice. */
	function set<K extends ChartKey>(key: K, value: string | boolean, fallback?: string): void {
		const stored = value === '' || value === false || value === fallback ? null : value;
		edit.setChart(view.id, key, stored as NonNullable<ChartStored[K]> | null);
	}
</script>

<div class="cs" data-chart-settings-menu>
	<div class="sec" id={`${id}-kind`}>{m.db_chart_type()}</div>
	<div class="kinds" role="radiogroup" aria-labelledby={`${id}-kind`}>
		{#each CHART_KINDS as kind (kind)}
			{@const Icon = chartKindIcon(kind)}
			<button type="button" class="kind" role="radio" aria-checked={chart.kind === kind} onclick={() => set('kind', kind, 'bar')} data-chart-kind-pick={kind}>
				<Icon size={16} aria-hidden="true" /><span>{chartKindLabel(kind)}</span>
			</button>
		{/each}
	</div>

	<div class="sec">{m.db_chart_data()}</div>
	<label class="row">
		<span class="lb">{chart.kind === 'donut' ? m.db_chart_slice_by() : m.db_chart_x()}</span>
		<select class="sel" value={chart.x?.id ?? ''} onchange={(event) => set('x', event.currentTarget.value)} data-chart-x>
			{#each database.properties.filter((p) => p.type !== 'button') as p (p.id)}
				<option value={p.id}>{fieldName(p)}</option>
			{/each}
		</select>
	</label>
	{#if chart.x !== undefined && opKind(chart.x.type) === 'date'}
		<label class="row">
			<span class="lb">{m.db_chart_unit()}</span>
			<select class="sel" value={chart.unit} onchange={(event) => set('unit', event.currentTarget.value, 'month')} data-chart-unit>
				{#each CHART_UNITS as unit (unit)}
					<option value={unit}>{unitLabel(unit)}</option>
				{/each}
			</select>
		</label>
	{/if}
	{#if statusIn}
		<label class="row">
			<input type="checkbox" checked={chart.byGroup} onchange={(event) => set('byGroup', event.currentTarget.checked)} data-chart-by-group />
			<span class="lb">{m.db_chart_by_group()}</span>
		</label>
	{/if}
	<label class="row">
		<span class="lb">{chart.kind === 'donut' ? m.db_chart_value() : m.db_chart_y()}</span>
		<select class="sel" value={chart.y?.id ?? ''} onchange={(event) => set('y', event.currentTarget.value)} data-chart-y>
			<option value="">{m.db_chart_count()}</option>
			{#each numbers as p (p.id)}
				<option value={p.id}>{fieldName(p)}</option>
			{/each}
		</select>
	</label>
	{#if chart.y !== undefined}
		<label class="row">
			<span class="lb">{m.db_chart_calc()}</span>
			<select class="sel" value={chart.agg} onchange={(event) => set('agg', event.currentTarget.value, 'sum')} data-chart-agg>
				{#each CHART_AGGS as agg (agg)}
					<option value={agg}>{aggLabel(agg)}</option>
				{/each}
			</select>
		</label>
	{/if}
	{#if chart.kind !== 'donut'}
		<label class="row">
			<span class="lb">{m.db_chart_series()}</span>
			<select class="sel" value={chart.series?.id ?? ''} onchange={(event) => set('series', event.currentTarget.value)} data-chart-series>
				<option value="">{m.db_chart_series_none()}</option>
				{#each database.properties.filter((p) => p.id !== chart.x?.id && p.type !== 'button') as p (p.id)}
					<option value={p.id}>{fieldName(p)}</option>
				{/each}
			</select>
		</label>
	{/if}
	<label class="row">
		<span class="lb">{m.db_chart_sort()}</span>
		<select class="sel" value={chart.sort} onchange={(event) => set('sort', event.currentTarget.value, 'natural')} data-chart-sort>
			{#each CHART_SORTS as sort (sort)}
				<option value={sort}>{chartSortLabel(sort)}</option>
			{/each}
		</select>
	</label>
	<label class="row">
		<input type="checkbox" checked={chart.omitEmpty} onchange={(event) => set('omitEmpty', event.currentTarget.checked)} data-chart-omit-empty />
		<span class="lb">{m.db_chart_omit_empty()}</span>
	</label>

	<div class="sec">{m.db_chart_style()}</div>
	<label class="row">
		<span class="lb">{m.db_chart_color()}</span>
		<select class="sel" value={chart.palette} onchange={(event) => set('palette', event.currentTarget.value, AUTO_PALETTE)} data-chart-palette>
			<option value={AUTO_PALETTE}>{m.db_chart_palette_auto()}</option>
			<option value={CHART_PALETTE}>{m.db_chart_palette_chart()}</option>
			{#each COLOR_NAMES as color (color)}
				<option value={color}>{m.db_chart_palette_mono({ color: COLOR_WORDS[color]?.() ?? color })}</option>
			{/each}
		</select>
	</label>
	{#if chart.kind !== 'hbar'}
		<label class="row">
			<span class="lb">{m.db_chart_height()}</span>
			<select class="sel" value={chart.height} onchange={(event) => set('height', event.currentTarget.value, 'medium')} data-chart-height>
				{#each CHART_HEIGHTS as height (height)}
					<option value={height}>{heightLabel(height)}</option>
				{/each}
			</select>
		</label>
	{/if}
	<label class="row">
		<input type="checkbox" checked={chart.legend} onchange={(event) => set('noLegend', !event.currentTarget.checked)} data-chart-legend-toggle />
		<span class="lb">{m.db_chart_show_legend()}</span>
	</label>
	<label class="row">
		<input type="checkbox" checked={chart.values} onchange={(event) => set('noValues', !event.currentTarget.checked)} data-chart-values-toggle />
		<span class="lb">{m.db_chart_show_values()}</span>
	</label>
	{#if chart.kind !== 'donut'}
		<label class="row">
			<input type="checkbox" checked={chart.grid} onchange={(event) => set('noGrid', !event.currentTarget.checked)} data-chart-grid-toggle />
			<span class="lb">{m.db_chart_grid()}</span>
		</label>
	{/if}
</div>

<style>
	/* As the view menu's own rows (ViewMenu.svelte, offidia's `.vpop`). */
	.cs {
		display: flex;
		flex-direction: column;
	}

	.sec {
		padding: 10px 6px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.kinds {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 4px;
	}

	.kind {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 6px 4px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: none;
		color: var(--fg);
		font: inherit;
		font-size: 12px;
		text-align: center;
		cursor: pointer;
	}

	.kind:hover {
		background: var(--hover);
	}

	.kind[aria-checked='true'] {
		border-color: var(--accent);
		color: var(--accent);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.lb {
		flex: 1;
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
</style>
