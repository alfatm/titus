<!--
	The editor of a relation (offidia's relation picker, made as `PersonPicker` is): the rows chosen with `×`, in order; a
	field that finds the related database's rows by title, an untitled one by the untitled word; the first 100 found, with
	how many more; and *Create "title"*, a row made in the related database and chosen at once (D-055). Each press starts
	from the value as it stands then, so what another member added or took off meanwhile stays.

	While the related rows are not read it says so, and nothing can be taken off: a row it cannot see yet might be one
	kept. A related row in the trash is not shown and not lost (the owner keeps it, `toStore`), and it counts: the list
	stops at 500 less those kept unseen, said, and a row past that is refused, said. An other side holds nothing of its
	own and has no limit of its own; a holder that is full is the owner's to say.
-->
<script lang="ts">
	import { Check, Plus, X } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import { ROWS_MAX } from '../types';
	import type { Row, Value } from '../types';
	import { chosenRows, relatedFound, rowPicked, rowsRoom } from './cell-ask';
	import type { CellAsk } from './cell-ask';
	import { fieldName } from './labels';
	import Picker from './Picker.svelte';

	let { ask, anchor }: { ask: CellAsk; anchor: HTMLElement } = $props();

	/** A line of the list: a related row, or *Create* with the title typed. */
	type Item = { kind: 'row'; row: Row } | { kind: 'create'; title: string };

	let query = $state('');

	const target = $derived(ask.field.target ?? '');
	const pick = $derived(ask.related ?? null);
	const rows = $derived(pick?.rows(target));
	const standing = $derived(pick?.state(target) ?? 'reading');
	const read = $derived(rows !== undefined);
	const unseen = $derived(ask.unseen ?? 0);
	const chosen = $derived(chosenRows(ask.value));
	const room = $derived(rowsRoom(ask.field, unseen));
	// a row is never offered as its own parent, nor what stands under it (D-064)
	const offered = $derived(rows === undefined || ask.rule === undefined ? rows : rows.filter((row) => !(ask.rule?.never.has(row.id) ?? false)));
	const found = $derived(offered === undefined ? { rows: [], more: 0, create: null } : relatedFound(offered, query, ask.words));
	const items: Item[] = $derived([
		...found.rows.map((row): Item => ({ kind: 'row', row })),
		...(found.create === null || pick === null ? [] : [{ kind: 'create', title: found.create } as Item])
	]);

	/** What the limit says: how many rows at most, and how many of them are kept in the trash. */
	const fullText = $derived(unseen > 0 ? m.db_relation_full({ max: ROWS_MAX, n: unseen }) : m.db_relation_full_plain({ max: ROWS_MAX }));

	const hint = $derived.by(() => {
		if (!read) {
			if (standing === 'trashed') return m.db_related_trashed();
			if (standing === 'refused') return m.db_related_refused();
			if (standing === 'gone') return m.db_related_gone();
			return m.db_relation_reading();
		}
		if (chosen.length >= room) return fullText;
		return found.more > 0 ? m.db_relation_hint_more({ n: found.more }) : m.db_relation_hint();
	});

	/** The value now, from which every press starts. */
	function put(next: Value | null | 'full'): void {
		if (next === 'full') {
			toast(fullText);
			return;
		}
		ask.set(next);
	}

	function choose(item: Item): void {
		if (item.kind === 'row') {
			// a parent is one row: another picked takes its place
			const one = ask.rule?.one === true && !chosen.includes(item.row.id);
			put(one ? { rows: [item.row.id] } : rowPicked(ask.field, ask.value, item.row.id, unseen));
			return;
		}
		if (chosenRows(ask.value).length >= room) {
			toast(fullText);
			return;
		}
		const made = pick?.create(target, item.title) ?? null;
		if (made !== null) put(ask.rule?.one === true ? { rows: [made] } : rowPicked(ask.field, ask.value, made, unseen));
	}

	/** Take `id` off: only once the related rows are read, so none kept unseen is taken for one not there. */
	function takeOff(id: string): void {
		if (read) put(rowPicked(ask.field, ask.value, id, unseen));
	}

	function titleOf(id: string): { title: string; icon: string | null } | null {
		const one = ask.words.row(target, id);
		return one === undefined || one === null ? null : one;
	}
</script>

<Picker
	{anchor}
	label={fieldName(ask.field)}
	placeholder={m.db_relation_find()}
	{hint}
	{items}
	key={(item) => (item.kind === 'row' ? item.row.id : `+${item.title}`)}
	selected={(item) => item.kind === 'row' && chosen.includes(item.row.id)}
	multi
	empty={read ? m.db_relation_none() : m.db_relation_reading()}
	bind:query
	pick={choose}
	removeLast={() => {
		const last = chosen[chosen.length - 1];
		if (last !== undefined) takeOff(last);
	}}
	close={ask.close}
>
	{#snippet head()}
		{#each chosen as id (id)}
			{@const one = titleOf(id)}
			{@const name = one === null ? '…' : one.title === '' ? ask.words.untitled : one.title}
			<span class="chip" data-related-chosen={id}>
				{#if one?.icon != null}<span class="ic"><IconMark value={one.icon} /></span>{/if}
				<span class="rt" class:faint={one === null || one.title === ''}>{name}</span>
				<button
					type="button"
					class="x"
					tabindex="-1"
					disabled={!read}
					title={m.db_remove_named({ name })}
					aria-label={m.db_remove_named({ name })}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => takeOff(id)}><X size={13} aria-hidden="true" /></button
				>
			</span>
		{/each}
	{/snippet}
	{#snippet row(item: Item)}
		{#if item.kind === 'row'}
			{#if item.row.icon !== null}<span class="ic"><IconMark value={item.row.icon} /></span>{/if}
			<span class="rt" class:faint={item.row.title === ''}>{item.row.title === '' ? ask.words.untitled : item.row.title}</span>
			{#if chosen.includes(item.row.id)}<span class="end"><Check size={14} aria-hidden="true" /></span>{/if}
		{:else}
			<Plus size={14} aria-hidden="true" /><span class="rt">{m.db_relation_create({ title: item.title })}</span>
		{/if}
	{/snippet}
</Picker>

<style>
	/* offidia's `.db-rel` in the picker's `.cur` and its `.olist.rel` rows (db-prop-types.css). */
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		border-radius: 3px;
		padding: 0 4px 0 5px;
		line-height: 20px;
		font-size: 13px;
		background: var(--hover);
	}

	.ic {
		display: inline-flex;
		flex: none;
	}

	.rt {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.faint {
		color: var(--faint);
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

	.x:disabled {
		cursor: default;
		opacity: 0.4;
	}

	.x:hover:not(:disabled) {
		color: var(--fg);
		background: color-mix(in srgb, var(--fg) 12%, transparent);
	}
</style>
