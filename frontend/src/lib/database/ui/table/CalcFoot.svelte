<!--
	The calculations under a group or under the whole table (offidia's `calcRow`): under each column its calculation's
	short name and answer over `rows`, a dash for none; where one may be picked, a faint *Calculate* that shows on hover.
	A press on a cell is the table's: it opens the column's menu of calculations.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { calculate } from '../../calc';
	import type { Database, Row, Words } from '../../types';
	import { calcLabel, fieldName } from '../labels';
	import type { Line } from '../lines';
	import type { TableColumn } from './columns';

	let {
		line,
		columns,
		database,
		words,
		index,
		active,
		pickable
	}: {
		line: Line & { kind: 'foot' };
		columns: readonly TableColumn[];
		database: Database;
		words: Words;
		index: number;
		/** The column of the grid's one Tab stop when it is in this line; -1 otherwise. */
		active: number;
		/** Whether a calculation may be picked here. */
		pickable: boolean;
	} = $props();

	const rows: readonly Row[] = $derived(line.rows);
</script>

<div role="row" class="tr calc" class:grp={line.group !== null} aria-rowindex={index}>
	<div class="gut" role="none"></div>
	{#each columns as c, i (c.field.id)}
		{@const label = c.calc === undefined ? undefined : calcLabel(c.calc)}
		<div
			role="gridcell"
			class="tf"
			class:pick={pickable}
			tabindex={active === i ? 0 : -1}
			aria-colindex={i + 1}
			aria-label={label === undefined ? m.db_calc_of({ name: fieldName(c.field) }) : undefined}
			title={label === undefined ? undefined : `${fieldName(c.field)}: ${label.full}`}
			data-cell
			data-line={line.key}
			data-col={i}
			data-prop={c.field.id}
			style:width={`var(--cw${i})`}
		>
			{#if c.calc !== undefined && label !== undefined}
				<span class="cl">{label.short}</span><b>{calculate(c.calc, c.field.id, rows, database, words) || '–'}</b>
			{:else if pickable}
				<span class="ch">{m.db_calc_pick()}</span>
			{/if}
		</div>
	{/each}
</div>
