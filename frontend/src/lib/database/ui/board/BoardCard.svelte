<!--
	A board's card (offidia's `card`, db-view-board.js): the title with its icon, the untitled word faint when it has none,
	then each property `fields` names that holds something, one line each, named to a screen reader and in a title.
	A value's link opens on its own press. The ⋯ at its top right, shown on hover, opens the row's menu. A card with a cell
	that was not stored wears a mark (an icon, not a colour alone) whose popover says each fault in words with *Try
	again* and *Give up*. What a press, a key or a drag does is the board's: the card only hands them on.
-->
<script lang="ts">
	import { CloudAlert, Ellipsis } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import CellValue from '../CellValue.svelte';
	import { fieldName } from '../labels';
	import type { Field, Row, Words } from '../../types';
	import { holds } from './board';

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
		ongiveup
	}: {
		row: Row;
		/** The card's key among the board's stops. */
		item: string;
		fields: readonly Field[];
		titleField: Field;
		words: Words;
		/** The cells not stored, each with its property's name and its fault in words. */
		faults: ReadonlyArray<{ prop: string; name: string; fault: string }>;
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
	} = $props();

	let faultOpen = $state(false);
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
	{#if !readonly}
		<div class="tools">
			{#if faults.length > 0}
				<Popover bind:open={faultOpen}>
					<PopoverTrigger>
						{#snippet render({ props })}
							<button
								{...props}
								type="button"
								class="tb fault"
								tabindex={tabbable ? 0 : -1}
								aria-label={m.db_board_unsaved()}
								title={m.db_board_unsaved()}
								data-card-fault
							>
								<CloudAlert size={15} aria-hidden="true" />
							</button>
						{/snippet}
					</PopoverTrigger>
					<PopoverContent class="board-fault-pop" side="bottom" align="end" sideOffset={4} aria-label={m.db_board_unsaved()}>
						<p class="fh">{m.db_board_unsaved()}</p>
						<ul class="fl">
							{#each faults as f (f.prop)}
								<li data-fault-prop={f.prop}>
									<span class="fn">{f.name}</span>
									<span class="fw">{f.fault}</span>
									<span class="fa">
										<button type="button" aria-label={m.db_board_retry_named({ name: f.name })} onclick={() => onretry(f.prop)}
											>{m.db_board_retry()}</button
										>
										<button
											type="button"
											aria-label={m.db_board_give_up_named({ name: f.name })}
											onclick={() => {
												faultOpen = false;
												ongiveup(f.prop);
											}}>{m.db_board_give_up()}</button
										>
									</span>
								</li>
							{/each}
						</ul>
					</PopoverContent>
				</Popover>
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

	.fault {
		color: var(--t-red);
	}

	:global(.board-fault-pop[data-slot='popover-content']) {
		z-index: 55;
		min-width: 240px;
		max-width: 340px;
		background: var(--bg);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 8px 10px;
		font-size: 14px;
	}

	.fh {
		margin: 0 0 6px;
		font-weight: 600;
	}

	.fl {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.fl li {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.fn {
		font-weight: 500;
	}

	.fw {
		color: var(--muted);
		font-size: 13px;
	}

	.fa {
		display: flex;
		gap: 6px;
		margin-top: 2px;
	}

	.fa button {
		border: 1px solid var(--line);
		border-radius: 5px;
		background: none;
		color: var(--fg);
		padding: 2px 8px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.fa button:hover {
		background: var(--hover);
	}
</style>
