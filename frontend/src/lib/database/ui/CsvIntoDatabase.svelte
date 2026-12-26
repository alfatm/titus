<!--
	*Import CSV…* asks before anything is made (D-053): the file's name and how many rows will be added; which columns
	fill which properties, the title's among them; which properties will be made and of what type; how many options;
	what does not fit, a line a reason and column with how many, in the import's own words (D-051); that the first row
	gives the names, and that the rows cannot be taken back in one step. Nothing is chosen here: *Import* or *Cancel*.
	With no row to add, *Import* stands disabled and says why. It only shows and asks: the owner makes what it is told.
-->
<script lang="ts">
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';

	import * as m from '#lib/paraglide/messages.js';
	import { newOptions } from '../csv-into';
	import type { CsvInto, IntoLine } from '../csv-into';
	import { TITLE, fieldOf } from '../types';
	import type { Database } from '../types';
	import { fieldName, typeLabel } from './labels';

	let {
		into,
		database,
		onimport,
		oncancel
	}: {
		into: CsvInto;
		database: Database;
		onimport: () => void;
		oncancel: () => void;
	} = $props();

	const id = $props.id();
	let open = $state(true);
	let answered = false;

	const titleField = $derived(fieldOf(database, TITLE));
	const options = $derived(newOptions(into));
	const empty = $derived(into.rows.length === 0);

	function answer(run: () => void): void {
		if (answered) return;
		answered = true;
		open = false;
		run();
	}

	// Escape and a press beside the dialog close it: a *Cancel*.
	$effect(() => {
		if (!open) answer(oncancel);
	});

	function lineWords(line: IntoLine): string {
		const said = { column: line.column, n: line.count };
		switch (line.why) {
			case 'unreadable':
				return m.import_why_cells_unreadable(said);
			case 'computed':
				return m.db_csv_why_computed(said);
			case 'too_many_properties':
				return m.import_why_column_over(said);
			case 'too_many_options':
				return m.import_why_cells_options(said);
			case 'name_cut':
				return m.import_why_column_name_cut(said);
			case 'cut':
				return m.import_why_cells_cut(said);
			case 'locked':
				return m.db_csv_why_locked(said);
		}
	}
</script>

<Dialog bind:open modal>
	<DialogBackdrop class="csv-into-back" />
	<DialogContent class="csv-into" aria-label={m.db_csv_title({ name: into.file })} data-csv-into>
		<h2>{m.db_csv_title({ name: into.file })}</h2>
		<p data-csv-rows>{m.db_csv_rows({ n: into.rows.length })}</p>
		<p class="note">{m.db_csv_head()}</p>

		<h3>{m.db_csv_columns()}</h3>
		<ul data-csv-columns>
			{#if titleField !== undefined}
				<li>{m.db_csv_column({ column: into.titleColumn, property: fieldName(titleField) })}</li>
			{/if}
			{#each into.matched as one (one.property.id)}
				<li>{m.db_csv_column({ column: one.column, property: fieldName(one.property) })}</li>
			{/each}
		</ul>

		{#if into.properties.length > 0}
			<h3>{m.db_csv_new_properties()}</h3>
			<ul data-csv-new>
				{#each into.properties as property (property.id)}
					<li>{m.db_csv_new_property({ name: fieldName(property), type: typeLabel(property.type) })}</li>
				{/each}
			</ul>
		{/if}
		{#if options > 0}
			<p data-csv-options>{m.db_csv_new_options({ n: options })}</p>
		{/if}

		{#if into.over > 0 || into.left.length > 0}
			<h3>{m.db_csv_left()}</h3>
			<ul class="left" data-csv-left>
				{#if into.over > 0}
					<li>{m.db_csv_rows_over({ n: into.over })}</li>
				{/if}
				{#each into.left as line (`${line.why}\u0000${line.column}`)}
					<li>{lineWords(line)}</li>
				{/each}
			</ul>
		{/if}

		{#if empty}
			<p class="failed" role="alert" id="{id}-why">{m.db_csv_no_rows()}</p>
		{/if}
		<p class="note">{m.db_csv_no_undo()}</p>
		<div class="buttons">
			<button type="button" onclick={() => answer(oncancel)}>{m.db_csv_cancel()}</button>
			<button
				type="button"
				class="run"
				disabled={empty}
				aria-describedby={empty ? `${id}-why` : undefined}
				title={empty ? m.db_csv_no_rows() : undefined}
				onclick={() => answer(onimport)}>{m.db_csv_import()}</button
			>
		</div>
	</DialogContent>
</Dialog>

<style>
	/* The look of the app's other dialogs (`ExportDialog.svelte`). */
	:global(.csv-into-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.csv-into[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(520px, calc(100% - 48px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px;
	}
	:global(.csv-into h2) { font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
	:global(.csv-into h3) { margin: 14px 0 4px; font-size: 14px; font-weight: 600; }
	:global(.csv-into p) { margin: 8px 0 0; }
	:global(.csv-into ul) { margin: 0; padding-left: 20px; overflow-wrap: anywhere; }
	:global(.csv-into .note) { color: var(--muted); }
	:global(.csv-into .failed) { color: var(--danger, #d44c47); }
	:global(.csv-into .buttons) { display: flex; justify-content: flex-end; gap: 8px; }
	:global(.csv-into button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
	:global(.csv-into button:disabled) { cursor: default; opacity: 0.6; }
</style>
