<!--
	The bar over a view while rows are ticked (offidia's `.db-selbar`): how many are ticked and how many of them the
	filter hides, *Select all shown*, then what is done to the ticked rows shown, each act saying how many it touches:
	*Set a property* (a menu of the properties that can be written, a checkbox's two values in its own), *Duplicate*,
	*Copy links*, *Move to trash*, and ✕ that clears the ticks. In the trash only *Copy links* stands. A toolbar: one Tab
	stop, ← → Home End between its buttons, Escape clears. It shows and asks: the owner does each act.
-->
<script lang="ts">
	import { CheckCheck, Copy, Link, PenLine, Trash2, X } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import type { Field } from '../types';
	import { fieldName, typeIcon } from './labels';

	let {
		count,
		hidden,
		allShown,
		readonly,
		fields,
		onall,
		onfield,
		oncheck,
		onduplicate,
		onlinks,
		ontrash,
		onclear
	}: {
		/** The ticked rows shown: what every act touches. */
		count: number;
		/** The ticked rows the filter or the search hides. */
		hidden: number;
		/** Every row shown is ticked: *Select all shown* stands down. */
		allShown: boolean;
		/** In the trash: links are copied, nothing else is done. */
		readonly: boolean;
		/** The properties that can be written, a checkbox among them. */
		fields: readonly Field[];
		onall: () => void;
		/** A property picked, its editor to open at `anchor`. */
		onfield: (field: Field, anchor: HTMLElement) => void;
		/** A checkbox picked and its value: ticked or not. */
		oncheck: (field: Field, on: boolean) => void;
		onduplicate: () => void;
		onlinks: () => void;
		ontrash: () => void;
		onclear: () => void;
	} = $props();

	let bar = $state<HTMLElement | undefined>(undefined);
	/** The button that takes Tab, by its place among those enabled. */
	let stop = $state(0);

	const fmt = $derived(new Intl.NumberFormat());

	function buttons(): HTMLButtonElement[] {
		return [...(bar?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.isComposing) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			onclear();
			return;
		}
		const all = buttons();
		const at = all.indexOf(document.activeElement as HTMLButtonElement);
		if (at < 0) return;
		let to: number;
		if (event.key === 'ArrowRight') to = (at + 1) % all.length;
		else if (event.key === 'ArrowLeft') to = (at - 1 + all.length) % all.length;
		else if (event.key === 'Home') to = 0;
		else if (event.key === 'End') to = all.length - 1;
		else return;
		event.preventDefault();
		stop = to;
		all[to]?.focus();
	}

	function onFocusin(event: FocusEvent): void {
		const at = buttons().indexOf(event.target as HTMLButtonElement);
		if (at >= 0) stop = at;
	}

	// The Tab stop stays on a button that stands: the first when its own went.
	$effect(() => {
		void count;
		void allShown;
		const all = buttons();
		for (const [i, b] of all.entries()) b.tabIndex = i === Math.min(stop, all.length - 1) ? 0 : -1;
	});

	function openFields(anchor: HTMLElement): void {
		const entries: MenuEntry[] = fields.map((field) =>
			field.type === 'checkbox'
				? {
						label: fieldName(field),
						icon: typeIcon(field.type),
						submenu: [
							{ label: m.db_ticks_on(), action: () => oncheck(field, true) },
							{ label: m.db_ticks_off(), action: () => oncheck(field, false) }
						]
					}
				: { label: fieldName(field), icon: typeIcon(field.type), action: () => onfield(field, anchor) }
		);
		openMenu(anchor, [{ section: m.db_ticks_set_of({ n: fmt.format(count) }) }, ...entries]);
	}
</script>

<div bind:this={bar} class="rb" role="toolbar" aria-label={m.db_ticks_label()} tabindex="-1" data-rows-bar onkeydown={onKeydown} onfocusin={onFocusin}>
	<span class="n" aria-live="polite" data-rows-count
		>{m.db_ticks_count({ n: fmt.format(count + hidden) })}{#if hidden > 0}, {m.db_ticks_hidden({ n: fmt.format(hidden) })}{/if}</span
	>
	{#if !allShown}
		<button type="button" onclick={onall} data-rows-all><CheckCheck size={15} aria-hidden="true" />{m.db_ticks_all()}</button>
	{/if}
	{#if !readonly && fields.length > 0}
		<button
			type="button"
			disabled={count === 0}
			aria-haspopup="menu"
			aria-label={m.db_ticks_set_of({ n: fmt.format(count) })}
			onclick={(event) => openFields(event.currentTarget)}
			data-rows-set><PenLine size={15} aria-hidden="true" />{m.db_ticks_set()}<b>{fmt.format(count)}</b></button
		>
	{/if}
	{#if !readonly}
		<button type="button" disabled={count === 0} aria-label={m.db_ticks_duplicate_of({ n: fmt.format(count) })} onclick={onduplicate} data-rows-duplicate
			><Copy size={15} aria-hidden="true" />{m.tree_duplicate()}<b>{fmt.format(count)}</b></button
		>
	{/if}
	<button type="button" disabled={count === 0} aria-label={m.db_ticks_links_of({ n: fmt.format(count) })} onclick={onlinks} data-rows-links
		><Link size={15} aria-hidden="true" />{m.db_ticks_links()}<b>{fmt.format(count)}</b></button
	>
	{#if !readonly}
		<button type="button" class="danger" disabled={count === 0} aria-label={m.db_ticks_trash_of({ n: fmt.format(count) })} onclick={ontrash} data-rows-trash
			><Trash2 size={15} aria-hidden="true" />{m.tree_move_to_trash()}<b>{fmt.format(count)}</b></button
		>
	{/if}
	<button type="button" class="x" aria-label={m.db_ticks_clear()} title={m.db_ticks_clear()} onclick={onclear} data-rows-clear><X size={15} aria-hidden="true" /></button>
</div>

<style>
	/* offidia's `.db-selbar` (db-colorder-multiselect.css). */
	.rb {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 2px;
		width: fit-content;
		max-width: 100%;
		margin: 6px 0 4px;
		padding: 4px 6px;
		border-radius: 10px;
		background: var(--glass);
		-webkit-backdrop-filter: var(--glass-fx);
		backdrop-filter: var(--glass-fx);
		box-shadow: var(--glass-shadow);
		font-size: 14px;
		white-space: nowrap;
		outline: none;
	}

	.n {
		padding: 0 10px 0 8px;
		color: var(--accent);
		font-weight: 500;
	}

	button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 5px 10px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--fg);
		font: inherit;
		cursor: pointer;
	}

	button:hover:not(:disabled) {
		background: var(--hover);
	}

	button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	button:disabled {
		color: var(--faint);
		cursor: default;
	}

	button b {
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		color: var(--muted);
	}

	button.danger:not(:disabled) {
		color: var(--danger);
	}

	button.x {
		color: var(--faint);
	}

	@media print {
		.rb {
			display: none;
		}
	}
</style>
