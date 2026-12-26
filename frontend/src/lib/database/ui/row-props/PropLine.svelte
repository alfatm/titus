<!--
	One property of a row on its page (offidia's `rowPropLine`): its mark and name at the left, a button opening its menu
	when the database may be changed, then its value at the right as `CellValue` reads it, wrapped, *Empty* faint where it
	holds nothing (a checkbox shows its box). A change of it not stored is marked beside it, as a view's card marks one,
	its fault in words with *Try again* and *Give up*. The value is a Tab stop; one that is edited says so to a screen reader (a
	button, a checkbox ticked or not), one that is not (computed, or nothing written here) is a field read only. Presses and keys
	are the owner's: it listens on the list, so a line holds no handler of its own but its name's.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { momentOf, rowValue } from '../../values';
	import type { Field, Row, Words } from '../../types';
	import CellValue from '../CellValue.svelte';
	import RowFault from '../RowFault.svelte';
	import MarkedValue from './MarkedValue.svelte';
	import type { ValueChange } from '#lib/history/row-compare';
	import { fieldName, madeAs, typeIcon } from '../labels';

	let {
		field,
		row,
		words,
		menu,
		edited,
		editing,
		idBase,
		fault = null,
		onname,
		onretry,
		ongiveup,
		mark
	}: {
		field: Field;
		row: Row;
		words: Words;
		/** The name opens the property's menu. */
		menu: boolean;
		/** The value may be edited here. */
		edited: boolean;
		/** Its editor stands. */
		editing: boolean;
		/** A prefix for the id that ties the value to its name. */
		idBase: string;
		/** A change of the value not stored, in words; null when there is none or it is on its way. */
		fault?: string | null;
		onname: (field: Field, anchor: HTMLElement) => void;
		onretry?: (prop: string) => void;
		ongiveup?: (prop: string) => void;
		/** What a version of the row changed in the value (D-073), drawn read only; absent: the value alone. */
		mark?: ValueChange;
	} = $props();

	const Icon = $derived(typeIcon(madeAs(field)));
	const name = $derived(fieldName(field));
	// a column that cannot be worked out shows its fault's mark, not *Empty*; a button holds no value and is never empty
	const empty = $derived(
		field.type !== 'checkbox' &&
			field.type !== 'button' &&
			words.fault?.(field) === undefined &&
			rowValue(field, row) === undefined &&
			momentOf(field, row) === undefined
	);
	const checked = $derived(field.type === 'checkbox' && rowValue(field, row) !== undefined);
	const nameId = $derived(`${idBase}-${field.id}`);
	const faultId = $derived(fault === null ? undefined : `${nameId}-f`);
</script>

<div class="line" data-prop={field.id} data-diff={mark?.mark}>
	<dt class="k">
		{#if menu}
			<button type="button" class="kb" id={nameId} aria-haspopup="dialog" data-name={field.id} onclick={(event) => onname(field, event.currentTarget)}>
				<Icon size={15} aria-hidden="true" /><span class="pn">{name}</span>
			</button>
		{:else}
			<span class="kb" id={nameId}><Icon size={15} aria-hidden="true" /><span class="pn">{name}</span></span>
		{/if}
	</dt>
	<dd class="vd">
		{#if edited && field.type === 'checkbox'}
			<div class="v ed" role="checkbox" tabindex="0" aria-checked={checked} aria-labelledby={nameId} aria-describedby={faultId} data-value={field.id}>
				<CellValue {field} {row} {words} wrap />
			</div>
		{:else if edited}
			<div
				class="v ed"
				class:editing
				role="button"
				tabindex="0"
				id={`${nameId}-v`}
				aria-labelledby={`${nameId} ${nameId}-v`}
				aria-describedby={faultId}
				data-value={field.id}
			>
				<CellValue {field} {row} {words} wrap />
				{#if empty}<span class="faint">{m.db_value_empty()}</span>{/if}
			</div>
		{:else if mark !== undefined}
			<div class="v" role="textbox" tabindex="0" aria-readonly="true" aria-labelledby={nameId} data-value={field.id}>
				<MarkedValue {field} {row} {words} {mark} />
			</div>
		{:else}
			<div class="v" role="textbox" tabindex="0" aria-readonly="true" aria-labelledby={nameId} aria-describedby={faultId} data-value={field.id}>
				<CellValue {field} {row} {words} wrap />
				{#if empty}<span class="faint">{m.db_value_empty()}</span>{/if}
			</div>
		{/if}
		{#if fault !== null}
			<span class="vf">
				<RowFault faults={[{ prop: field.id, name, fault }]} tabbable onretry={(prop) => onretry?.(prop)} ongiveup={(prop) => ongiveup?.(prop)} />
			</span>
			<span class="sr-only" id={faultId}>{m.db_cell_unstored({ fault })}</span>
		{/if}
	</dd>
</div>

<style>
	/* offidia's `.db-prop` (db-row-props.css): the name a fixed width at the left, the value taking the rest. */
	.line {
		display: flex;
		align-items: flex-start;
		gap: 4px;
		min-height: 34px;
	}

	/* offidia's `.db-row-props .db-file img`: a row's pictures larger on its page. */
	.v :global(a.file.pic img) {
		height: 44px;
		max-width: 120px;
	}

	.k {
		flex: none;
		width: 160px;
		min-width: 0;
		margin: 0;
	}

	.kb {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-width: 0;
		min-height: 34px;
		padding: 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		text-align: left;
		user-select: none;
	}

	.kb :global(svg) {
		flex: none;
	}

	button.kb {
		cursor: pointer;
	}

	button.kb:hover {
		background: var(--hover);
	}

	.pn {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.vd {
		display: flex;
		align-items: flex-start;
		flex: 1;
		min-width: 0;
		margin: 0;
	}

	.vd > .v {
		flex: 1;
		min-width: 0;
	}

	.vf {
		flex: none;
		padding: 5px 0 0 4px;
	}

	.v {
		min-height: 34px;
		padding: 6px;
		border-radius: 4px;
		line-height: 22px;
		overflow-wrap: anywhere;
	}

	.v.ed {
		cursor: pointer;
	}

	.v.ed:hover,
	.v.editing {
		background: var(--hover);
	}

	.v :global(a) {
		text-decoration-color: var(--faint);
	}

	.faint {
		color: var(--faint);
	}

	.kb:focus-visible,
	.v:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	/* A narrow screen: the name over its value; the row panel at its first width keeps them side by side. */
	@container row-props (max-width: 400px) {
		.line {
			flex-direction: column;
			gap: 0;
		}

		.k {
			width: 100%;
		}

		.kb {
			min-height: 0;
			padding: 4px 6px 0;
			font-size: 13px;
		}

		.vd {
			width: 100%;
		}
	}
</style>
