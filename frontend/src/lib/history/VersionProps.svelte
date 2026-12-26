<!--
	A version of a row under its title (D-073): the properties it held then, read only, drawn by the parts that draw a
	row's page (`RowProperties`) with today's database's properties, names, options and layout; what the version changed
	marked when the owner hands `changes`. Worked-out values are not among them (`versionFields`). A value of a property
	deleted since is no value here: one line counts them. While the database is read a quiet line says so; when it
	cannot be, one line in the properties' place says so, with *Try again*. It shows what it is given.
-->
<script lang="ts">
	import type { Value, ReadWords, Row } from '#lib/database/types';
	import RowProperties from '#lib/database/ui/RowProperties.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { RowChanges } from './row-compare';
	import { valuesGone, versionFields } from './row-compare';
	import type { TodayDatabase } from './version-doc';

	let {
		id,
		title,
		icon,
		values,
		today,
		failed,
		changes,
		words,
		members,
		onretry
	}: {
		/** The row's page. */
		id: string;
		title: string;
		icon: string | null;
		/** The version's values. */
		values: ReadonlyMap<string, Value>;
		/** Today's database; null while it is read. */
		today: TodayDatabase | null;
		/** It could not be read. */
		failed: boolean;
		/** What the version changed; null: the values alone. */
		changes: RowChanges | null;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		onretry: () => void;
	} = $props();

	/** The sections folded here, for as long as the version is shown. */
	let folded = $state.raw<ReadonlySet<string>>(new Set());

	function fold(section: string): void {
		const next = new Set(folded);
		if (next.has(section)) next.delete(section);
		else next.add(section);
		folded = next;
	}

	const row = $derived<Row>({ id, title, icon, position: '', createdBy: '', createdAt: '', editedBy: '', editedAt: '', number: null, values });
	const gone = $derived(today === null ? 0 : valuesGone(today.database, values));
</script>

{#if failed}
	<p class="hist-props-line" role="status" data-hist-props-failed>
		<span>{m.history_props_failed()}</span>
		<button type="button" class="xb" onclick={onretry}>{m.history_retry()}</button>
	</p>
{:else if today === null}
	<p class="hist-props-line" role="status" data-hist-props-reading>{m.db_row_props_reading()}</p>
{:else}
	<RowProperties
		database={{ ...today.database, properties: versionFields(today.database) }}
		{row}
		{words}
		{members}
		edit={null}
		readonly
		onset={() => false}
		layout={today.layout}
		{folded}
		onfold={fold}
		marks={changes?.marks}
	/>
	{#if gone > 0}
		<p class="hist-props-line" data-hist-props-gone>{m.history_props_gone({ count: gone, n: gone })}</p>
	{/if}
{/if}

<style>
	.hist-props-line {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 4px 0 12px;
		color: var(--faint);
		font-size: 13.5px;
	}
</style>
