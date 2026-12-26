<!--
	A board's card (offidia's `card`, db-view-board.js): the title with its icon, the untitled word faint when it has none,
	then each property `fields` names that holds something, one line each, named to a screen reader and in a title.
	A value's link opens on its own press. The ⋯ at its top right, shown on hover, opens the row's menu. A card with a cell
	that was not stored wears `RowFault`'s mark, whose popover says each fault in words with *Try
	again* and *Give up*. What a press, a key or a drag does is the board's: the card only hands them on.
-->
<script lang="ts">
	import { Ellipsis } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import CellValue from '../CellValue.svelte';
	import { fieldName } from '../labels';
	import type { Field, Row, Words } from '../../types';
	import RowFault from '../RowFault.svelte';
	import SubBadge from '../SubBadge.svelte';
	import { holds } from '../view-rows';
	import type { RowFault as Fault } from '../view-rows';

	let {
		row,
		item,
		fields,
		titleField,
		words,
		faults,
		tabbable,
		readonly,
		onpointerdown,
		onclick,
		onkeydown,
		oncontextmenu,
		onmenu,
		onretry,
		ongiveup,
		sub = null
	}: {
		row: Row;
		/** The card's key among the board's stops. */
		item: string;
		fields: readonly Field[];
		titleField: Field;
		words: Words;
		/** The cells not stored, each with its property's name and its fault in words. */
		faults: readonly Fault[];
		/** The board's one Tab stop. */
		tabbable: boolean;
		readonly: boolean;
		onpointerdown: (event: PointerEvent) => void;
		onclick: (event: MouseEvent) => void;
		onkeydown: (event: KeyboardEvent) => void;
		oncontextmenu: (event: MouseEvent) => void;
		onmenu: (anchor: HTMLElement) => void;
		onretry: (prop: string) => void;
		ongiveup: (prop: string) => void;
		/** Its sub-items and how many are done (D-064); null: none. */
		sub?: { done: number | null; total: number } | null;
	} = $props();

	const shown = $derived(fields.filter((f) => holds(f, row)));
</script>

<div
	class="card"
	role="button"
	tabindex={tabbable ? 0 : -1}
	aria-roledescription={m.db_board_card()}
	data-board-card
	data-row={row.id}
	data-item={item}
	{onpointerdown}
	{onclick}
	{onkeydown}
	{oncontextmenu}
>
	<div class="ct"><CellValue field={titleField} {row} {words} wrap /></div>
	{#each shown as field (field.id)}
		{@const name = fieldName(field)}
		<div class="cp" title={name} data-card-prop={field.id}>
			<span class="sr">{`${name}: `}</span><CellValue {field} {row} {words} wrap />
		</div>
	{/each}
	{#if sub !== null}
		<SubBadge done={sub.done} total={sub.total} />
	{/if}
	{#if !readonly}
		<div class="tools">
			{#if faults.length > 0}
				<RowFault {faults} {tabbable} {onretry} {ongiveup} />
			{/if}
			<button
				type="button"
				class="tb menu"
				tabindex="-1"
				aria-label={m.db_board_card_menu()}
				title={m.db_board_card_menu()}
				onclick={(event) => onmenu(event.currentTarget)}
			>
				<Ellipsis size={15} aria-hidden="true" />
			</button>
		</div>
	{/if}
</div>

<style>
	/* offidia's `.db-card` (db-view-board.css). */
	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px 10px;
		margin-bottom: 8px;
		border-radius: 6px;
		background: var(--bg);
		box-shadow:
			0 0 0 1px var(--line),
			0 2px 4px rgba(15, 15, 15, 0.06);
		cursor: pointer;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}

	.card:hover {
		background: var(--side);
	}

	.card:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.ct {
		font-weight: 500;
		overflow-wrap: anywhere;
		padding-right: 22px;
	}

	.cp {
		font-size: 13px;
		color: var(--muted);
		overflow-wrap: anywhere;
		min-width: 0;
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.tools {
		position: absolute;
		top: 4px;
		right: 4px;
		display: flex;
		gap: 2px;
	}

	.tb {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: var(--bg);
		color: var(--muted);
		cursor: pointer;
	}

	.tb:hover {
		background: var(--hover);
		color: var(--fg);
	}

	/* The ⋯ shows on hover and while the card holds the focus; on a touch screen always. */
	.menu {
		opacity: 0;
	}

	.card:hover .menu,
	.card:focus-within .menu {
		opacity: 1;
	}

	@media (hover: none) {
		.menu {
			opacity: 1;
		}
	}
</style>
