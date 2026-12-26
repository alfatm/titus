<!--
	A database as a chart (D-066, offidia's `chartView`): the rows the view passes, counted or worked out by one property, as
	vertical or horizontal bars, a line or a donut, drawn in SVG of our own from the figures `chart.ts` works out. Its head
	says what is counted by what; under the plot, the legend and how many rows and categories.

	Every mark is one stop of the keyboard's walk through the plot (one Tab stop, ← → ↑ ↓, Home and End), named for a
	screen reader as its tooltip says it: the category, the series, the figure, the total of a stack. Hover or focus shows
	that tooltip; a press, Enter or Space opens the list of the mark's rows, where a row opens as rows open everywhere (with
	Ctrl or a middle press in a new tab) and the panel's previous and next walk that list. `table` shows the figures as a
	table in place of the plot, the member's own choice. Nothing to draw is said in words with what to set; a related
	database still being read is waited for, as a rollup waits. Only shows and asks: no network, no store.
-->
<script lang="ts">
	import { Settings2 } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { chartFigures, chartOf, chartWaits, figureLabel } from '../../chart';
	import type { Database, Row, View, Words } from '../../types';
	import { fieldName } from '../labels';
	import { PLOT_HEIGHTS, layCartesian, layDonut, layHBars } from './geometry';
	import type { Laid, Mark } from './geometry';
	import { chartKindLabel } from './words';

	let {
		database,
		view,
		rows,
		total,
		words,
		table = false,
		onopen,
		onsettings
	}: {
		database: Database;
		view: View;
		/** The rows the view passes: its filter's and the search's. */
		rows: readonly Row[];
		/** How many rows the database holds. */
		total: number;
		words: Words;
		/** The figures as a table in place of the plot. */
		table?: boolean;
		/** Open `row`, one of the rows `order` lists, in a new tab with `newTab`. */
		onopen: (row: string, order: string[], newTab: boolean) => void;
		/** The view's settings, where the chart's are; absent where nothing can be set (locked, in the trash). */
		onsettings?: (anchor: HTMLElement) => void;
	} = $props();

	/** The most rows a mark's list shows; the rest are counted. */
	const LIST_MAX = 200;

	const chart = $derived(chartOf(view.chart, database));
	const figures = $derived(chartFigures(rows, chart, words, fieldName));
	const waits = $derived(chartWaits(chart, database, words));
	const say = $derived((v: number | null) => figureLabel(v, chart, words.locale));
	const counted = (n: number): string => n.toLocaleString(words.locale);

	let measured = $state(0);
	const width = $derived(measured > 0 ? measured : 600);
	const height = $derived(PLOT_HEIGHTS[chart.height]);
	const centerWord = $derived(figures.count ? m.db_chart_total() : figures.measure);
	const laid: Laid | null = $derived.by(() => {
		if (figures.categories.length === 0) return null;
		if (chart.kind === 'hbar') return layHBars(figures, chart, width, say, words.locale);
		if (chart.kind === 'donut') return layDonut(figures, chart, width, height, say, words.locale, centerWord);
		return layCartesian(figures, chart, width, height, say, words.locale);
	});
	const marks = $derived(laid?.marks ?? []);
	const xName = $derived(chart.x === undefined ? '' : fieldName(chart.x));
	const name = $derived(m.db_chart_label({ kind: chartKindLabel(chart.kind), y: figures.measure, x: xName }));
	// a donut's slices with their figures; a split chart's series, whose figures stand in the bars
	const legend: ReadonlyArray<{ key: string; label: string; fill: string; total: number | null }> = $derived(
		chart.kind === 'donut' ? figures.categories : figures.multi ? figures.series.map((s) => ({ ...s, total: null })) : []
	);
	const legendTotal = $derived(figures.categories.reduce((a, c) => a + (c.total ?? 0), 0));

	// ---- The keyboard's walk ---------------------------------------------------------------------------------------

	/** The mark that holds the plot's one Tab stop. */
	let stop = $state(0);
	const at = $derived(Math.min(stop, Math.max(0, marks.length - 1)));
	let plot = $state<SVGSVGElement | undefined>(undefined);

	function markEl(i: number): SVGGElement | null {
		return plot?.querySelector<SVGGElement>(`[data-mark-at="${i}"]`) ?? null;
	}

	function onMarkKey(event: KeyboardEvent, i: number): void {
		if (event.isComposing) return;
		let to = i;
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') to = Math.min(marks.length - 1, i + 1);
		else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') to = Math.max(0, i - 1);
		else if (event.key === 'Home') to = 0;
		else if (event.key === 'End') to = marks.length - 1;
		else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			openList(i);
			return;
		} else return;
		event.preventDefault();
		stop = to;
		markEl(to)?.focus();
	}

	// ---- The tooltip -----------------------------------------------------------------------------------------------

	let root = $state<HTMLDivElement | undefined>(undefined);
	let tip = $state<{ mark: Mark; x: number; y: number } | null>(null);

	/** Show `mark`'s tooltip by the point (`x`, `y`) of the window, kept inside the chart. */
	function showTip(mark: Mark, x: number, y: number): void {
		const box = root?.getBoundingClientRect();
		if (box === undefined) return;
		tip = { mark, x: Math.max(4, Math.min(x - box.left + 14, box.width - 220)), y: y - box.top + 14 };
	}

	function onMarkFocus(i: number): void {
		stop = i;
		const el = markEl(i);
		const mark = marks[i];
		if (el === null || mark === undefined) return;
		const r = el.getBoundingClientRect();
		showTip(mark, r.left + r.width / 2, r.top);
	}

	// ---- A mark's rows ---------------------------------------------------------------------------------------------

	let list = $state<{ mark: Mark; at: number } | null>(null);

	function openList(i: number): void {
		const mark = marks[i];
		if (mark === undefined) return;
		tip = null;
		stop = i;
		list = { mark, at: i };
	}

	async function closeList(): Promise<void> {
		const was = list;
		list = null;
		if (was === null) return;
		await tick();
		markEl(was.at)?.focus({ preventScroll: true });
	}

	function pick(row: string, newTab: boolean): void {
		const order = list?.mark.info.rows.map((r) => r.id) ?? [];
		list = null;
		onopen(row, order, newTab);
	}

	const anchorOf = (i: number) => ({ getBoundingClientRect: () => markEl(i)?.getBoundingClientRect() ?? new DOMRect() });
</script>

<div class="db-chart" bind:this={root} data-chart>
	<div class="ch-head">
		<span class="ch-title">
			{#if chart.x !== undefined}
				{m.db_chart_title({ y: figures.measure, x: xName })}{#if chart.series !== undefined}<span class="faint">{' · '}{m.db_chart_grouped({ group: fieldName(chart.series) })}</span>{/if}
			{/if}
		</span>
		{#if onsettings !== undefined}
			<button type="button" class="ch-set" onclick={(event) => onsettings?.(event.currentTarget)} data-chart-settings>
				<Settings2 size={14} aria-hidden="true" /><span>{m.db_chart_settings()}</span>
			</button>
		{/if}
	</div>

	{#if waits}
		<div class="db-quiet" aria-busy="true" data-chart-reading>
			<span class="sr">{m.db_related_reading()}</span>
			<i></i><i></i><i></i>
		</div>
	{:else if rows.length === 0}
		<p class="db-empty" data-chart-empty>{total === 0 ? m.db_rows_none() : m.db_rows_no_match()}</p>
	{:else if chart.x === undefined}
		<p class="db-empty" data-chart-empty>{m.db_chart_no_axis()}</p>
	{:else if laid === null}
		<p class="db-empty" data-chart-empty>{m.db_chart_nothing()}</p>
	{:else if table}
		<div class="ch-table">
			<table data-chart-table>
				<caption>{m.db_chart_table()}</caption>
				<thead>
					<tr>
						<th scope="col">{xName}</th>
						{#if figures.multi}
							{#each figures.series as s (s.key)}
								<th scope="col">{s.label}</th>
							{/each}
							{#if figures.additive}<th scope="col">{m.db_chart_total()}</th>{/if}
						{:else}
							<th scope="col">{figures.measure}</th>
						{/if}
					</tr>
				</thead>
				<tbody>
					{#each figures.categories as cat (cat.key)}
						<tr>
							<th scope="row">{cat.label}</th>
							{#if figures.multi}
								{#each figures.series as s (s.key)}
									<td>{say(cat.cells.get(s.key)?.value ?? null)}</td>
								{/each}
								{#if figures.additive}<td>{say(cat.total)}</td>{/if}
							{:else}
								<td>{say(cat.total)}</td>
							{/if}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else}
		<div class="ch-plot" class:hbar={chart.kind === 'hbar'} style:min-height={chart.kind === 'hbar' ? undefined : `${height}px`} bind:clientWidth={measured}>
			<svg bind:this={plot} class="ch-svg" width={laid.width} height={laid.height} viewBox={`0 0 ${laid.width} ${laid.height}`} role="group" aria-label={name} data-chart-kind={chart.kind}>
				<g class="ch-axis" aria-hidden="true">
					{#each laid.grid as l, i (i)}
						<line class="ch-grid" x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
					{/each}
					{#each laid.ticks as t, i (i)}
						<text class="ch-tick" x={t.x} y={t.y} text-anchor={t.anchor}>{t.text}</text>
					{/each}
					{#if laid.base !== undefined}
						<line class="ch-base" x1={laid.base.x1} y1={laid.base.y1} x2={laid.base.x2} y2={laid.base.y2} />
					{/if}
					{#each laid.labels as t, i (i)}
						<text class={chart.kind === 'hbar' ? 'ch-cat' : 'ch-tick'} x={t.x} y={t.y} text-anchor={t.anchor} transform={t.rotate === undefined ? undefined : `rotate(${t.rotate} ${t.x} ${t.y})`}
							>{t.text}{#if t.full !== undefined}<title>{t.full}</title>{/if}</text
						>
					{/each}
				</g>
				{#each laid.lines as l, i (i)}
					<path class="ch-line" d={l.d} style:stroke={l.stroke} aria-hidden="true" />
				{/each}
				{#each marks as mark, i (mark.key)}
					<g
						class="ch-mark"
						role="button"
						tabindex={i === at ? 0 : -1}
						aria-label={mark.info.name}
						aria-haspopup="dialog"
						data-mark-at={i}
						onpointermove={(event) => showTip(mark, event.clientX, event.clientY)}
						onpointerleave={() => (tip = null)}
						onfocus={() => onMarkFocus(i)}
						onblur={() => (tip = null)}
						onclick={() => openList(i)}
						onkeydown={(event) => onMarkKey(event, i)}
					>
						{#if mark.hit !== undefined}
							{#if 'r' in mark.hit}
								<circle class="ch-hit" cx={mark.hit.cx} cy={mark.hit.cy} r={mark.hit.r} />
							{:else}
								<rect class="ch-hit" x={mark.hit.x} y={mark.hit.y} width={mark.hit.width} height={mark.hit.height} />
							{/if}
						{/if}
						{#if mark.d !== undefined}
							<path class={chart.kind === 'donut' ? 'ch-slice' : 'ch-bar'} d={mark.d} fill-rule="evenodd" style:fill={mark.fill} />
						{/if}
						{#if mark.dot !== undefined}
							<circle class="ch-dot" cx={mark.dot.cx} cy={mark.dot.cy} r={mark.dot.r} style:fill={mark.fill} />
						{/if}
					</g>
				{/each}
				<g aria-hidden="true">
					{#each laid.values as t, i (i)}
						<text class="ch-val" x={t.x} y={t.y} text-anchor={t.anchor}>{t.text}</text>
					{/each}
					{#if laid.center !== undefined}
						{#if laid.center.value !== undefined}
							<text class="ch-center" x={laid.center.value.x} y={laid.center.value.y} text-anchor="middle">{laid.center.value.text}</text>
						{/if}
						<text class="ch-tick" x={laid.center.word.x} y={laid.center.word.y} text-anchor="middle">{laid.center.word.text}</text>
					{/if}
				</g>
			</svg>
		</div>
		{#if chart.legend && legend.length > 0}
			<ul class="ch-legend" aria-label={m.db_chart_legend()} data-chart-legend>
				{#each legend as item (item.key)}
					<li class="lg">
						<i style:background={item.fill}></i><span class="ln">{item.label}</span>
						{#if chart.kind === 'donut'}
							<span class="faint">{say(item.total)}{#if legendTotal !== 0}{' · '}{(Math.round(((item.total ?? 0) / legendTotal) * 1000) / 10).toLocaleString(words.locale)}%{/if}</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
	{#if !waits && rows.length > 0 && chart.x !== undefined}
		<p class="ch-count" data-chart-count>
			{m.db_chart_rows({ count: rows.length, n: counted(rows.length) })} · {m.db_chart_categories({ count: figures.categories.length, n: counted(figures.categories.length) })}
		</p>
	{/if}

	{#if tip !== null && list === null}
		<div class="ch-tip" role="tooltip" style:left={`${tip.x}px`} style:top={`${tip.y}px`} data-chart-tip>
			<div class="tt">{tip.mark.info.title}</div>
			{#each tip.mark.info.lines as l, i (i)}
				<div class="tl" class:on={l.on}><i style:background={l.fill}></i><span class="tn">{l.label}</span><b>{l.value}</b></div>
			{/each}
			{#if tip.mark.info.rows.length > 0}<div class="th">{m.db_chart_press()}</div>{/if}
		</div>
	{/if}
</div>

{#if list !== null}
	{@const shown = list.mark.info.rows}
	<Popover
		bind:open={() => true, () => {}}
		onOpenChange={(next) => {
			if (!next) void closeList();
		}}
	>
		<PopoverContent class="db-pop" anchor={anchorOf(list.at)} side="bottom" align="start" sideOffset={4} aria-label={list.mark.info.listTitle}>
			<div class="rpop" data-chart-rows>
				<div class="sec">{m.db_chart_list_title({ count: shown.length, title: list.mark.info.listTitle, n: counted(shown.length) })}</div>
				{#each shown.slice(0, LIST_MAX) as row (row.id)}
					<button
						type="button"
						class="rowlink"
						data-row={row.id}
						onclick={(event) => pick(row.id, event.ctrlKey || event.metaKey)}
						onauxclick={(event) => {
							if (event.button !== 1) return;
							event.preventDefault();
							pick(row.id, true);
						}}
					>
						{#if row.icon !== null}<span class="ic"><IconMark value={row.icon} /></span>{/if}{#if row.title === ''}<span class="faint">{words.untitled}</span>{:else}{row.title}{/if}
					</button>
				{/each}
				{#if shown.length > LIST_MAX}
					<div class="faint pad">{m.db_chart_list_more({ n: counted(shown.length - LIST_MAX) })}</div>
				{:else if shown.length === 0}
					<div class="faint pad">{m.db_chart_list_none()}</div>
				{/if}
			</div>
		</PopoverContent>
	</Popover>
{/if}

<style>
	/* offidia's chart (db-view-chart.css). */
	.db-chart {
		position: relative;
		padding: 8px 0;
	}

	.ch-head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 2px 0 8px;
	}

	.ch-title {
		flex: 1;
		min-width: 0;
		font-weight: 600;
		font-size: 14px;
	}

	.ch-title .faint {
		font-weight: 400;
	}

	.faint {
		color: var(--faint);
	}

	.ch-set {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		border: 0;
		background: none;
		color: var(--muted);
		border-radius: 4px;
		padding: 2px 8px;
		cursor: pointer;
		font-size: 13px;
		white-space: nowrap;
	}

	.ch-set:hover {
		background: var(--hover);
	}

	.ch-plot {
		overflow-x: auto;
		overflow-y: hidden;
	}

	.ch-svg {
		display: block;
		max-width: none;
		font-family: var(--font);
	}

	.ch-tick {
		font-size: 11px;
		fill: var(--muted);
		font-variant-numeric: tabular-nums;
	}

	.ch-cat {
		font-size: 12px;
		fill: var(--fg);
	}

	.ch-val {
		font-size: 11px;
		fill: var(--fg);
		font-variant-numeric: tabular-nums;
	}

	.ch-center {
		font-size: 26px;
		font-weight: 600;
		fill: var(--fg);
	}

	.ch-grid {
		stroke: var(--line);
		stroke-width: 1;
		shape-rendering: crispEdges;
	}

	.ch-base {
		stroke: var(--faint);
		stroke-width: 1;
		shape-rendering: crispEdges;
	}

	.ch-line {
		fill: none;
		stroke-width: 2;
		stroke-linejoin: round;
		stroke-linecap: round;
	}

	.ch-dot {
		stroke: var(--bg);
		stroke-width: 2;
	}

	.ch-hit {
		fill: transparent;
	}

	.ch-slice {
		stroke: var(--bg);
		stroke-width: 2;
		stroke-linejoin: round;
	}

	.ch-mark {
		cursor: pointer;
		outline: none;
	}

	.ch-mark:hover .ch-hit {
		fill: var(--hover);
	}

	.ch-mark:hover .ch-bar,
	.ch-mark:hover .ch-slice,
	.ch-mark:hover .ch-dot {
		opacity: 0.8;
	}

	.ch-mark:focus-visible .ch-bar,
	.ch-mark:focus-visible .ch-slice,
	.ch-mark:focus-visible .ch-dot {
		stroke: var(--accent);
		stroke-width: 2;
	}

	.ch-mark:focus-visible .ch-hit {
		fill: var(--hover);
	}

	.ch-legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 16px;
		margin: 0;
		padding: 8px 0 2px;
		list-style: none;
		font-size: 13px;
	}

	.lg {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.ch-legend i,
	.ch-tip i {
		flex: none;
		display: inline-block;
		width: 10px;
		height: 10px;
		border-radius: 3px;
	}

	.ln {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 220px;
	}

	.ch-count {
		margin: 6px 0 0;
		font-size: 12px;
		color: var(--faint);
	}

	.ch-tip {
		position: absolute;
		z-index: 5;
		pointer-events: none;
		background: var(--bg);
		color: var(--fg);
		box-shadow: var(--shadow);
		border-radius: 6px;
		padding: 6px 10px;
		font-size: 13px;
		max-width: 300px;
	}

	.tt {
		font-weight: 600;
		margin-bottom: 2px;
	}

	.tl {
		display: flex;
		gap: 6px;
		align-items: center;
		color: var(--muted);
	}

	.tl.on {
		color: var(--fg);
	}

	.tl b {
		margin-left: auto;
		padding-left: 14px;
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}

	.th {
		font-size: 11px;
		color: var(--faint);
		margin-top: 3px;
	}

	.ch-table {
		overflow-x: auto;
	}

	.ch-table table {
		border-collapse: collapse;
		font-size: 13px;
		font-variant-numeric: tabular-nums;
	}

	.ch-table caption {
		text-align: start;
		color: var(--muted);
		padding-bottom: 4px;
	}

	.ch-table th,
	.ch-table td {
		border-bottom: 1px solid var(--line);
		padding: 4px 12px 4px 0;
		text-align: start;
		white-space: nowrap;
	}

	.ch-table td {
		text-align: end;
	}

	.ch-table thead th {
		color: var(--muted);
		font-weight: 500;
	}

	.db-empty {
		margin: 0;
		padding: 24px 0;
		color: var(--faint);
		font-size: 14px;
	}

	.db-quiet {
		display: flex;
		gap: 6px;
		padding: 24px 0;
	}

	.db-quiet i {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--faint);
		animation: ch-pulse 1s infinite ease-in-out;
	}

	.db-quiet i:nth-of-type(2) {
		animation-delay: 0.15s;
	}

	.db-quiet i:nth-of-type(3) {
		animation-delay: 0.3s;
	}

	@keyframes ch-pulse {
		50% {
			opacity: 0.3;
		}
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* A mark's rows (offidia's `.rpop`). */
	.rpop {
		display: flex;
		flex-direction: column;
		width: min(300px, calc(100vw - 16px));
		max-height: min(60vh, 420px);
		overflow: auto;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 6px;
		font-size: 14px;
		color: var(--fg);
	}

	.sec {
		padding: 4px 6px 6px;
		font-size: 12px;
		color: var(--muted);
	}

	.rowlink {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		border: 0;
		background: none;
		border-radius: 4px;
		padding: 4px 6px;
		text-align: start;
		color: var(--fg);
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font: inherit;
	}

	.rowlink:hover,
	.rowlink:focus-visible {
		background: var(--hover);
		outline: none;
	}

	.ic {
		flex: none;
		display: inline-flex;
	}

	.pad {
		padding: 4px 6px;
	}

	@media print {
		.ch-set {
			display: none;
		}
	}
</style>
