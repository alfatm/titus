<!--
	A value of a version of a row as the history marks it (D-073): set, the value as `CellValue` reads it; cleared, the old
	value struck; replaced, the new value with the old one struck beside it; a list, what stayed, what came marked as
	added and what went struck. Each mark is said in words to a screen reader too.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { ValueChange } from '#lib/history/row-compare';
	import type { Field, Row, Value, Words } from '../../types';
	import CellValue from '../CellValue.svelte';

	let { field, row, words, mark }: { field: Field; row: Row; words: Words; mark: ValueChange } = $props();

	/** `row` holding `value` alone under the field. */
	function holding(value: Value): Row {
		return { ...row, values: new Map([[field.id, value]]) };
	}
</script>

{#if 'kept' in mark}
	{#if mark.kept !== null}<CellValue {field} row={holding(mark.kept)} {words} wrap />{/if}
	{#if mark.came !== null}<ins class="d-came" data-diff-came><span class="sr-only">{m.history_prop_came()}</span><CellValue {field} row={holding(mark.came)} {words} wrap /></ins>{/if}
	{#if mark.went !== null}<del class="d-went" data-diff-went><span class="sr-only">{m.history_prop_went()}</span><CellValue {field} row={holding(mark.went)} {words} wrap /></del>{/if}
{:else}
	{#if mark.mark !== 'del'}<CellValue {field} {row} {words} wrap />{/if}
	{#if mark.mark !== 'add'}<del class="d-went" data-diff-was><span class="sr-only">{m.history_prop_was()}</span><CellValue {field} row={holding(mark.was)} {words} wrap /></del>{/if}
{/if}

<style>
	/* the history's own marks (`--diff-*`, set by the version's box): see-through grounds, a line through what went */
	ins,
	del {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		margin-left: 4px;
		padding: 0 4px;
		border-radius: 4px;
		color: inherit;
		text-decoration: none;
	}

	ins {
		background: var(--diff-add-bg);
		box-shadow: inset 0 -2px 0 var(--diff-add);
	}

	del {
		background: var(--diff-del-bg);
		text-decoration: line-through;
		text-decoration-color: var(--diff-del);
		text-decoration-thickness: 2px;
	}

	del :global(*) {
		text-decoration: inherit;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
