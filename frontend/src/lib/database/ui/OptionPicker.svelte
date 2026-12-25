<!--
	The editor of a select, a multi-select or a status (offidia's `openOptionPop` over `openPickPop`):
	the chosen options with `×`, a field that finds, and the options, a status's under their groups; *Create "name"* when
	no option bears the typed name, in the colour offidia gives the next one. A select or a status takes one option and
	closes on it, picking the chosen one again clears it; a multi-select stays open for more. An option's ⋯ (or → from
	the field) opens its editor in the list's place. Creating an option and choosing it are two edits of two documents:
	the option first, into the database's, then the row's value. With no `edit` (a locked database) options are only
	chosen: nothing is made or changed here.
-->
<script lang="ts">
	import { Check, Ellipsis, X } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { Option, Value } from '../types';
	import { chosenOptions, nextOptionColor, optionPicked, optionRows } from './cell-ask';
	import type { CellAsk } from './cell-ask';
	import { fieldName, statusGroupLabel } from './labels';
	import OptionEdit from './OptionEdit.svelte';
	import OptionPill from './OptionPill.svelte';
	import Picker from './Picker.svelte';

	let {
		ask,
		anchor,
		ondeleted
	}: {
		ask: CellAsk;
		anchor: HTMLElement;
		/** An option was deleted here, under this name: the owner may offer its undo. */
		ondeleted?: (name: string) => void;
	} = $props();

	/** A row: an option, or the name typed to create one. */
	type Item = { option: Option } | { create: string };

	let query = $state('');
	/** The option whose editor stands in the list's place; null: the list. */
	let editing = $state<string | null>(null);

	const multi = $derived(ask.field.type === 'multi_select');
	const status = $derived(ask.field.type === 'status');
	const chosen = $derived(chosenOptions(ask.value));
	const chosenOnes = $derived(
		chosen.flatMap((id) => {
			const o = ask.field.options.find((one) => one.id === id);
			return o === undefined ? [] : [o];
		})
	);
	const items: Item[] = $derived.by(() => {
		const { options, create } = optionRows(ask.field, query);
		const out: Item[] = options.map((option) => ({ option }));
		if (create !== null && ask.edit !== null) out.push({ create });
		return out;
	});

	const groupOf = (o: Option) => (status ? (o.group ?? 'todo') : undefined);

	/** Write `next` when it is a change. */
	function put(next: Value | null | undefined): void {
		if (next !== undefined) ask.set(next);
	}

	function pick(item: Item): void {
		let id: string;
		if ('create' in item) {
			const made = ask.edit?.addOption(ask.field.id, item.create, nextOptionColor(ask.field)) ?? null;
			if (made === null) return;
			id = made;
		} else id = item.option.id;
		put(optionPicked(ask.field, ask.value, id));
		if (!multi) ask.close('stay');
	}

	function removeLast(): void {
		const last = chosen[chosen.length - 1];
		if (last !== undefined) put(optionPicked(ask.field, ask.value, last));
	}

	function drill(item: Item): void {
		if (ask.edit !== null && 'option' in item) editing = item.option.id;
	}
</script>

<Picker
	{anchor}
	label={fieldName(ask.field)}
	placeholder={ask.edit === null ? m.db_option_find_locked() : m.db_option_find()}
	hint={multi ? m.db_option_hint_multi() : m.db_option_hint()}
	{items}
	key={(item) => ('create' in item ? '\u0000create' : item.option.id)}
	selected={(item) => 'option' in item && chosen.includes(item.option.id)}
	section={status ? (item) => ('option' in item ? statusGroupLabel(item.option.group ?? 'todo') : m.db_option_create()) : undefined}
	{multi}
	empty={ask.edit === null ? m.db_option_none_locked() : m.db_option_none()}
	bind:query
	{pick}
	{removeLast}
	drill={ask.edit === null ? undefined : drill}
	close={ask.close}
	back={() => (editing = null)}
	panel={editing === null || ask.edit === null ? undefined : editPanel}
>
	{#snippet head()}
		{#each chosenOnes as o (o.id)}
			<OptionPill name={o.name} color={o.color} group={groupOf(o)}>
				<button
					type="button"
					class="x"
					tabindex="-1"
					title={m.db_remove_named({ name: o.name })}
					aria-label={m.db_remove_named({ name: o.name })}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => put(optionPicked(ask.field, ask.value, o.id))}><X size={13} aria-hidden="true" /></button
				>
			</OptionPill>
		{/each}
	{/snippet}
	{#snippet row(item: Item)}
		{#if 'create' in item}
			<span class="faint">{m.db_option_create()}</span>
			<OptionPill name={item.create} color={nextOptionColor(ask.field)} group={status ? 'todo' : undefined} />
		{:else}
			<OptionPill name={item.option.name} color={item.option.color} group={groupOf(item.option)} />
			<span class="end">
				{#if chosen.includes(item.option.id)}<Check size={14} aria-hidden="true" />{/if}
				{#if ask.edit !== null}
					<button
						type="button"
						class="oe"
						tabindex="-1"
						aria-keyshortcuts="ArrowRight"
						title={m.db_option_edit()}
						aria-label={m.db_option_edit_named({ name: item.option.name })}
						onmousedown={(event) => event.preventDefault()}
						onclick={(event) => {
							event.stopPropagation();
							editing = item.option.id;
						}}><Ellipsis size={15} aria-hidden="true" /></button
					>
				{/if}
			</span>
		{/if}
	{/snippet}
</Picker>

{#snippet editPanel()}
	{#if editing !== null && ask.edit !== null}
		<OptionEdit field={ask.field} optionId={editing} edit={ask.edit} ondone={() => (editing = null)} {ondeleted} />
	{/if}
{/snippet}

<style>
	.faint {
		color: var(--faint);
	}

	.end {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
		color: var(--muted);
	}

	.x {
		display: inline-flex;
		margin-left: 4px;
		border: 0;
		background: none;
		padding: 0;
		color: var(--muted);
		border-radius: 3px;
		cursor: pointer;
	}

	.x:hover {
		color: var(--fg);
		background: color-mix(in srgb, var(--fg) 12%, transparent);
	}

	.oe {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
		opacity: 0;
	}

	:global(.oi.active) .oe,
	.oe:hover {
		opacity: 1;
	}

	.oe:hover {
		background: color-mix(in srgb, var(--fg) 10%, transparent);
	}

	@media (hover: none) {
		.oe {
			opacity: 1;
		}
	}
</style>
