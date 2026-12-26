<!--
	A button property's cell (D-071, offidia's `.db-btn`): a button with its label (the property's name when it has none)
	and its colour, its steps in words as its tooltip. A press, Enter or Space presses it through the owner (`rowButtons`)
	and never opens the row: the views pass a press on a button by. Turned off, with why as its tooltip and its name for a
	screen reader, while a press runs, where the row cannot be written, or where no owner gave presses.
-->
<script lang="ts">
	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import * as m from '#lib/paraglide/messages.js';
	import type { Field, Row } from '../types';
	import { rowButtons } from './button-context';
	import { fieldName } from './labels';

	let { field, row }: { field: Field; row: Row } = $props();

	const owner = rowButtons();
	const label = $derived(field.button?.label === undefined || field.button.label === '' ? fieldName(field) : field.button.label);
	const color = $derived(field.button?.color !== undefined && COLOR_NAMES.includes(field.button.color) ? field.button.color : undefined);
	const off = $derived(owner === undefined ? m.db_btn_off_here() : owner.off(row.id, field.id));
	const hint = $derived(owner?.hint(field.id) ?? '');

	function onclick(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		if (off === undefined) owner?.press(row.id, field.id);
	}
</script>

<button
	type="button"
	class="db-btn"
	data-c={color}
	data-db-button={field.id}
	aria-disabled={off !== undefined}
	title={off ?? hint}
	{onclick}>{label}</button
>

<style>
	/* offidia's `.db-btn` (db-prop-types.css), its ground the colour mixed into the page's as an option's pill. */
	.db-btn {
		--pc: var(--line);
		max-width: 100%;
		overflow: hidden;
		padding: 0 9px;
		border: 1px solid color-mix(in srgb, var(--pc) 60%, var(--line));
		border-radius: 5px;
		background: color-mix(in srgb, var(--pc) 18%, var(--bg));
		color: var(--fg);
		font: inherit;
		font-size: 13px;
		line-height: 20px;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: middle;
		cursor: pointer;
	}

	.db-btn:hover {
		background: color-mix(in srgb, var(--pc) 30%, var(--bg));
	}

	.db-btn:active {
		background: var(--press);
	}

	.db-btn[aria-disabled='true'] {
		opacity: 0.55;
		cursor: default;
	}

	.db-btn:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.db-btn[data-c='gray'] {
		--pc: var(--t-gray);
	}
	.db-btn[data-c='brown'] {
		--pc: var(--t-brown);
	}
	.db-btn[data-c='orange'] {
		--pc: var(--t-orange);
	}
	.db-btn[data-c='yellow'] {
		--pc: var(--t-yellow);
	}
	.db-btn[data-c='green'] {
		--pc: var(--t-green);
	}
	.db-btn[data-c='blue'] {
		--pc: var(--t-blue);
	}
	.db-btn[data-c='purple'] {
		--pc: var(--t-purple);
	}
	.db-btn[data-c='pink'] {
		--pc: var(--t-pink);
	}
	.db-btn[data-c='red'] {
		--pc: var(--t-red);
	}
</style>
