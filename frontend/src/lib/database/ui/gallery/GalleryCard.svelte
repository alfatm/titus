<!--
	A gallery's card (D-062, offidia's `.db-gcard`, db-view-list-gallery.js): its preview on top (a picture, a preset
	cover's colour, a few lines of the page, or an empty box; nothing where the view previews nothing), then the title with
	its icon and each property `fields` names that holds something, as a board's card, each named to a screen reader and
	in a title. A picture that does not load gives way to the text, or to the box: never a broken picture. A value's link
	opens on its own press. The ⋯, shown on hover, opens the row's menu; a card with a cell not stored wears `RowFault`'s
	mark. Where rows are ticked, a checkbox stands at its top left, shown on hover, on the focused card and while any row
	is ticked. What a press, a key or a drag does is the gallery's: the card only hands them on.
-->
<script lang="ts">
	import { Ellipsis } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { CardPreview } from '../../gallery';
	import type { Field, Row, Words } from '../../types';
	import CellValue from '../CellValue.svelte';
	import { fieldName } from '../labels';
	import RowFault from '../RowFault.svelte';
	import SubBadge from '../SubBadge.svelte';
	import { holds } from '../view-rows';
	import type { RowFault as Fault } from '../view-rows';

	let {
		row,
		item,
		index,
		fields,
		titleField,
		words,
		faults,
		preview,
		height,
		active,
		readonly,
		onpointerdown,
		onclick,
		onmenu,
		onretry,
		ongiveup,
		sub = null,
		ticked = null,
		ontick
	}: {
		row: Row;
		/** The card's key among the gallery's stops. */
		item: string;
		/** Its place in its line, for a screen reader (`aria-colindex`). */
		index: number;
		fields: readonly Field[];
		titleField: Field;
		words: Words;
		faults: readonly Fault[];
		preview: CardPreview;
		/** The preview's height, px. */
		height: number;
		/** The gallery's one Tab stop. */
		active: boolean;
		readonly: boolean;
		onpointerdown: (event: PointerEvent) => void;
		onclick: (event: MouseEvent) => void;
		onmenu: (anchor: HTMLElement) => void;
		onretry: (prop: string) => void;
		ongiveup: (prop: string) => void;
		/** Its sub-items and how many are done (D-064); null: none. */
		sub?: { done: number | null; total: number } | null;
		/** Whether the row is ticked; null: rows are not ticked here. */
		ticked?: boolean | null;
		/** Its checkbox pressed; `run`: with Shift. */
		ontick?: (run: boolean) => void;
	} = $props();

	const shown = $derived(fields.filter((f) => holds(f, row)));
	/** The picture that did not load: what stands in its place is its text or the box. */
	let broken = $state<string | null>(null);
	const failed = $derived(preview.kind === 'picture' && broken === preview.url);
</script>

<!-- svelte-ignore a11y_click_events_have_key_events: the gallery hears the keys of every card, Enter opening it -->
<div
	role="gridcell"
	class="card"
	class:ticked={ticked === true}
	tabindex={active ? 0 : -1}
	aria-colindex={index}
	aria-selected={ticked === null ? undefined : ticked ? 'true' : 'false'}
	aria-roledescription={m.db_board_card()}
	data-gallery-card
	data-row={row.id}
	data-item={item}
	{onpointerdown}
	{onclick}
>
	{#if preview.kind !== 'none'}
		<div class="prev" style:height={`${height}px`} style:background={preview.kind === 'fill' ? preview.background : undefined} data-preview={failed ? 'broken' : preview.kind} aria-hidden="true">
			{#if preview.kind === 'picture' && !failed}
				<img
					src={preview.url}
					alt=""
					loading="lazy"
					referrerpolicy="no-referrer"
					draggable="false"
					style:object-position={`center ${preview.pos}%`}
					onerror={() => (broken = preview.url)}
				/>
			{:else if preview.kind === 'text' || (preview.kind === 'picture' && preview.text !== '')}
				<div class="ptxt">{preview.text}</div>
			{/if}
		</div>
	{/if}
	{#if ticked !== null}
		<input
			type="checkbox"
			class="ck"
			tabindex="-1"
			aria-hidden="true"
			title={m.db_ticks_row()}
			checked={ticked}
			data-tick
			onmousedown={(event) => event.preventDefault()}
			onclick={(event) => ontick?.(event.shiftKey)}
		/>
	{/if}
	<div class="ct"><CellValue field={titleField} {row} {words} wrap /></div>
	{#each shown as field (field.id)}
		{@const name = fieldName(field)}
		<div class="cp" title={name} data-card-prop={field.id}>
			<span class="sr-only">{`${name}: `}</span><CellValue {field} {row} {words} wrap />
		</div>
	{/each}
	{#if sub !== null}
		<div class="cp"><SubBadge done={sub.done} total={sub.total} /></div>
	{/if}
	{#if !readonly}
		<div class="tools">
			{#if faults.length > 0}
				<RowFault {faults} tabbable={active} {onretry} {ongiveup} />
			{/if}
			<button type="button" class="tb menu" tabindex="-1" aria-label={m.db_row_menu()} title={m.db_row_menu()} onclick={(event) => onmenu(event.currentTarget)}>
				<Ellipsis size={15} aria-hidden="true" />
			</button>
		</div>
	{/if}
</div>

<style>
	/* offidia's `.db-gcard` (db-view-gallery.css), its frame a board's card's. */
	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
		padding-bottom: 8px;
		overflow: hidden;
		border-radius: 6px;
		background: var(--bg);
		box-shadow:
			0 0 0 1px var(--line),
			0 2px 4px rgba(15, 15, 15, 0.06);
		cursor: pointer;
		outline: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}

	.card:hover {
		background: var(--side);
	}

	.card:focus-visible,
	.card:focus {
		box-shadow: 0 0 0 2px var(--accent);
	}

	.card.ticked {
		background: var(--sel);
	}

	.prev {
		flex: none;
		margin-bottom: 6px;
		overflow: hidden;
		background: var(--side);
		border-bottom: 1px solid var(--line);
	}

	.prev img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.ptxt {
		padding: 10px 12px;
		font-size: 11px;
		line-height: 1.5;
		color: var(--muted);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.ct {
		padding: 0 12px 2px;
		font-weight: 500;
		overflow-wrap: anywhere;
	}

	.card:not(:has(.prev)) .ct {
		padding-top: 8px;
		padding-right: 34px;
	}

	.cp {
		padding: 1px 12px;
		font-size: 13px;
		color: var(--muted);
		overflow-wrap: anywhere;
		min-width: 0;
	}

	/* A row's tick: on hover, on the focused card, while any row is ticked, and checked. */
	.ck {
		position: absolute;
		top: 6px;
		left: 6px;
		width: 16px;
		height: 16px;
		margin: 0;
		accent-color: var(--accent);
		cursor: pointer;
		opacity: 0;
	}

	.card:hover .ck,
	.card:focus .ck,
	.ck:checked,
	:global([data-ticking]) .ck {
		opacity: 1;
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
