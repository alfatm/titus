<!--
	*Import CSV…* asks before anything is made (D-053): the file's name; a line a column, its name, its first filled cell
	and where it goes (the title, a property, a new property of the type guessed, or left out), two columns on one
	property refused at both; the way, every line added or the rows bearing a key updated and the rest added; how many
	rows are added and updated, how many lines change nothing, which properties are made and of what type, how many
	options; what does not fit, a line a reason and column (D-051), and the lines left out whole; what one Ctrl+Z takes
	back. While the database's rows are still read it waits, saying so. It only shows and asks: the owner works the plan
	out from the choices handed back, and makes what it is told.
-->
<script lang="ts">
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';

	import * as m from '#lib/paraglide/messages.js';
	import { LEAVE_OUT, NEW_PROPERTY, newOptions } from '../csv-merge';
	import type { CsvChoices, CsvPlan, CsvWay, IntoLine, LineWhy } from '../csv-merge';
	import { COMPUTED_TYPES, TITLE, fieldOf } from '../types';
	import type { Database, Property } from '../types';
	import { fieldName, typeLabel } from './labels';

	let {
		file,
		plan,
		choices,
		database,
		onchoose,
		onimport,
		oncancel
	}: {
		file: string;
		/** What the file comes to as chosen; null while the database's rows are still read. */
		plan: CsvPlan | null;
		choices: CsvChoices;
		database: Database;
		onchoose: (choices: CsvChoices) => void;
		onimport: (plan: CsvPlan) => void;
		oncancel: () => void;
	} = $props();

	const id = $props.id();
	let open = $state(true);
	let answered = false;

	const titleName = $derived(fieldName({ id: TITLE, name: database.titleName, type: 'title', options: [] }));
	/** Written by members, then those no member writes (a row's number may still be a key), each column's choice among them. */
	const writable = $derived(database.properties.filter((p) => !COMPUTED_TYPES.has(p.type) && p.mirror === undefined));
	const unwritten = $derived(database.properties.filter((p) => COMPUTED_TYPES.has(p.type) || p.mirror !== undefined));
	const options = $derived(plan === null ? 0 : newOptions(plan));
	const empty = $derived(plan !== null && plan.rows.length === 0 && plan.updates.length === 0);
	const blocked = $derived(plan === null || plan.clash || empty);
	const why = $derived(plan === null ? m.db_csv_reading() : plan.clash ? m.db_csv_clash_why() : empty ? m.db_csv_no_rows() : null);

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

	function pick(column: number, to: string): void {
		const picked = new Map(choices.picked);
		picked.set(column, to);
		onchoose({ ...choices, picked });
	}

	function way(next: CsvWay): void {
		onchoose({ ...choices, way: next });
	}

	function nameOf(to: string): string {
		const field = fieldOf(database, to);
		return field === undefined ? to : fieldName(field);
	}

	function unwrittenWords(property: Property): string {
		return property.type === 'row_number' ? m.db_csv_to_key_only({ name: fieldName(property) }) : m.db_csv_to_unwritten({ name: fieldName(property) });
	}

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

	function wholeWords(why: LineWhy, n: number): string {
		switch (why) {
			case 'key_unreadable':
				return m.db_csv_why_key_unreadable({ n });
			case 'key_none':
				return m.db_csv_why_key_none({ n });
			case 'key_shared':
				return m.db_csv_why_key_shared({ n });
		}
	}
</script>

<Dialog bind:open modal>
	<DialogBackdrop class="csv-into-back" />
	<DialogContent class="csv-into" aria-label={m.db_csv_title({ name: file })} data-csv-into>
		<h2>{m.db_csv_title({ name: file })}</h2>
		<p class="note">{m.db_csv_head()}</p>
		{#if plan === null}
			<p data-csv-reading>{m.db_csv_reading()}</p>
		{:else}
			<h3>{m.db_csv_columns()}</h3>
			<ul class="map" data-csv-columns>
				{#each plan.columns as column, i (i)}
					<li class:clash={column.clash} data-csv-column={i}>
						<label class="col" for="{id}-col-{i}">
							<b>{column.name === '' ? m.db_csv_column_n({ n: i + 1 }) : column.name}</b>
							{#if column.sample !== ''}<small>{column.sample}</small>{/if}
						</label>
						<select
							id="{id}-col-{i}"
							value={column.to}
							aria-invalid={column.clash}
							aria-describedby={column.clash ? `${id}-clash-${i}` : undefined}
							onchange={(event) => pick(i, event.currentTarget.value)}
						>
							<option value={TITLE}>{titleName}</option>
							{#each writable as property (property.id)}
								<option value={property.id}>{fieldName(property)}</option>
							{/each}
							{#each unwritten as property (property.id)}
								<option value={property.id}>{unwrittenWords(property)}</option>
							{/each}
							<option value={NEW_PROPERTY}>{m.db_csv_to_new()}</option>
							<option value={LEAVE_OUT}>{m.db_csv_to_skip()}</option>
						</select>
						{#if column.clash}
							<p class="failed" id="{id}-clash-{i}">{m.db_csv_clash({ property: nameOf(column.to) })}</p>
						{/if}
					</li>
				{/each}
			</ul>

			<h3>{m.db_csv_way()}</h3>
			<div class="way" role="radiogroup" aria-label={m.db_csv_way()}>
				<label><input type="radio" name="{id}-way" checked={plan.way === 'add'} onchange={() => way('add')} data-csv-way="add" />{m.db_csv_way_add()}</label>
				<label><input type="radio" name="{id}-way" checked={plan.way === 'merge'} onchange={() => way('merge')} data-csv-way="merge" />{m.db_csv_way_merge()}</label>
				{#if plan.way === 'merge'}
					{#if plan.key === null}
						<p class="note" data-csv-no-key>{m.db_csv_no_key()}</p>
					{:else}
						<label class="key">
							{m.db_csv_key()}
							<select value={plan.key} onchange={(event) => onchoose({ ...choices, key: event.currentTarget.value })} data-csv-key>
								{#each plan.keys as key (key)}
									<option value={key}>{nameOf(key)}</option>
								{/each}
							</select>
						</label>
						<p class="note">{m.db_csv_empty_keeps()}</p>
					{/if}
				{/if}
			</div>

			<div class="sum">
				<p data-csv-rows>{m.db_csv_rows({ n: plan.rows.length })}</p>
				{#if plan.way === 'merge'}
					<p data-csv-updated>{m.db_csv_updated({ n: plan.updates.length })}</p>
					<p data-csv-unchanged>{m.db_csv_unchanged({ n: plan.unchanged })}</p>
					{#if plan.hidden > 0}
						<p data-csv-hidden>{m.db_csv_hidden({ n: plan.hidden })}</p>
					{/if}
				{/if}
			</div>

			{#if plan.properties.length > 0}
				<h3>{m.db_csv_new_properties()}</h3>
				<ul data-csv-new>
					{#each plan.properties as property (property.id)}
						<li>{m.db_csv_new_property({ name: fieldName(property), type: typeLabel(property.type) })}</li>
					{/each}
				</ul>
			{/if}
			{#if options > 0}
				<p data-csv-options>{m.db_csv_new_options({ n: options })}</p>
			{/if}

			{#if plan.over > 0 || plan.left.length > 0 || plan.lines.length > 0}
				<h3>{m.db_csv_left()}</h3>
				<ul class="left" data-csv-left>
					{#if plan.over > 0}
						<li>{m.db_csv_rows_over({ n: plan.over })}</li>
					{/if}
					{#each plan.lines as line (line.why)}
						<li>{wholeWords(line.why, line.count)}</li>
					{/each}
					{#each plan.left as line (`${line.why}\u0000${line.column}`)}
						<li>{lineWords(line)}</li>
					{/each}
				</ul>
			{/if}
		{/if}

		{#if why !== null && plan !== null}
			<p class="failed" role="alert" id="{id}-why">{why}</p>
		{/if}
		<p class="note">{m.db_csv_no_undo()}</p>
		<div class="buttons">
			<button type="button" onclick={() => answer(oncancel)}>{m.db_csv_cancel()}</button>
			<button
				type="button"
				class="run"
				disabled={blocked}
				aria-describedby={why !== null && plan !== null ? `${id}-why` : undefined}
				title={why ?? undefined}
				onclick={() => {
					const shown = plan;
					if (shown !== null) answer(() => onimport(shown));
				}}>{m.db_csv_import()}</button
			>
		</div>
	</DialogContent>
</Dialog>

<style>
	/* The look of the app's other dialogs (`ExportDialog.svelte`); the columns as offidia's `.csvm`. */
	:global(.csv-into-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.csv-into[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(560px, calc(100% - 48px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px;
	}
	:global(.csv-into h2) { font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
	:global(.csv-into h3) { margin: 14px 0 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
	:global(.csv-into p) { margin: 8px 0 0; }
	:global(.csv-into ul) { margin: 0; padding-left: 20px; overflow-wrap: anywhere; }
	:global(.csv-into ul.map) { padding: 0; list-style: none; }
	:global(.csv-into .map li) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 3px 0; }
	:global(.csv-into .map .col) { flex: 1; min-width: 0; display: flex; flex-direction: column; }
	:global(.csv-into .map .col b) { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	:global(.csv-into .map .col small) { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	:global(.csv-into .map .failed) { flex-basis: 100%; margin: 0; font-size: 13px; }
	:global(.csv-into select) {
		font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--border, rgba(55, 53, 47, 0.16));
		border-radius: 5px; padding: 4px 8px; max-width: 210px;
	}
	:global(.csv-into .map select) { width: 210px; flex: none; }
	:global(.csv-into .map li.clash select) { border-color: var(--danger, #d44c47); }
	:global(.csv-into .way label) { display: flex; align-items: center; gap: 6px; padding: 3px 0; flex-wrap: wrap; }
	:global(.csv-into .sum) { margin-top: 12px; padding: 4px 12px 8px; background: var(--hover); border-radius: 6px; font-weight: 500; }
	:global(.csv-into .note) { color: var(--muted); }
	:global(.csv-into .failed) { color: var(--danger, #d44c47); }
	:global(.csv-into .buttons) { display: flex; justify-content: flex-end; gap: 8px; }
	:global(.csv-into button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
	:global(.csv-into button:disabled) { cursor: default; opacity: 0.6; }
</style>
