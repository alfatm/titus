<!--
	The editor of a person (offidia's `openPersonPop`): the people chosen with `×`, a field that finds members by typing
	as `@` finds them (`peopleFor`), and the members, several picked one after the other; the picker stays open. One
	chosen who is no longer a member shows, said so, and can be taken off like any other. Unlike offidia, a name typed
	makes nobody: a member is someone of the workspace.
-->
<script lang="ts">
	import { Check, X } from '@lucide/svelte';

	import { peopleFor } from '#lib/editor/comment-mentions';
	import * as m from '#lib/paraglide/messages.js';
	import type { Value } from '../types';
	import { chosenPeople, personPicked } from './cell-ask';
	import type { CellAsk } from './cell-ask';
	import { fieldName } from './labels';
	import Picker from './Picker.svelte';

	let { ask, anchor }: { ask: CellAsk; anchor: HTMLElement } = $props();

	/** A row: a member, by id and name. */
	type Item = { id: string; name: string };

	let query = $state('');

	const chosen = $derived(chosenPeople(ask.value));
	const members = $derived(new Map(ask.members.map((one) => [one.id, one.name])));
	const items: Item[] = $derived(
		peopleFor(
			query,
			ask.members.map((one) => ({ id: one.id, name: one.name, email: null })),
			ask.members.length
		).map((one) => ({ id: one.id, name: ask.words.member(one.id) }))
	);

	function put(next: Value | null | undefined): void {
		if (next !== undefined) ask.set(next);
	}

	/** The first letter of a name, for the face beside it. */
	function initial(name: string): string {
		return (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase(ask.words.locale);
	}
</script>

<Picker
	{anchor}
	label={fieldName(ask.field)}
	placeholder={m.db_person_find()}
	hint={m.db_person_hint()}
	{items}
	key={(item) => item.id}
	selected={(item) => chosen.includes(item.id)}
	multi
	empty={m.db_person_none()}
	bind:query
	pick={(item) => put(personPicked(ask.value, item.id))}
	removeLast={() => {
		const last = chosen[chosen.length - 1];
		if (last !== undefined) put(personPicked(ask.value, last));
	}}
	close={ask.close}
>
	{#snippet head()}
		{#each chosen as id (id)}
			{@const name = ask.words.member(id)}
			{@const gone = !members.has(id)}
			<span class="chip" class:gone data-person={id}>
				<span class="pf" aria-hidden="true">{initial(name)}</span>
				<span class="pn">{name}</span>
				{#if gone}<span class="note">({m.db_person_gone()})</span>{/if}
				<button
					type="button"
					class="x"
					tabindex="-1"
					title={m.db_remove_named({ name })}
					aria-label={m.db_remove_named({ name })}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => put(personPicked(ask.value, id))}><X size={13} aria-hidden="true" /></button
				>
			</span>
		{/each}
	{/snippet}
	{#snippet row(item: Item)}
		<span class="pf" aria-hidden="true">{initial(item.name)}</span>
		<span class="pn">{item.name}</span>
		{#if chosen.includes(item.id)}<span class="end"><Check size={14} aria-hidden="true" /></span>{/if}
	{/snippet}
</Picker>

<style>
	/* offidia's `.person-pill` and `.person` (people.css). */
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		border-radius: 3px;
		padding: 0 4px 0 2px;
		line-height: 22px;
		background: color-mix(in srgb, var(--faint) 18%, var(--bg));
	}

	.chip.gone .pn,
	.note {
		color: var(--faint);
	}

	.note {
		font-size: 12px;
	}

	.pf {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
		color: #fff;
		background: var(--t-gray);
		user-select: none;
	}

	.pn {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.end {
		display: inline-flex;
		margin-left: auto;
		color: var(--muted);
	}

	.x {
		display: inline-flex;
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
</style>
