<script lang="ts">
	// *Import…* (D-051), offidia's `openImportDialog` and `importProgress`: what can be read, where it goes, *Choose
	// files*, *Choose a folder* or a drop on the dialog; then the run, which folds into a bar in a corner while the member
	// works on; then the outcome: how many pages, everything not imported and why, *Open*, and after a cancel or a stop
	// *Move to trash* for what was made. The run is `startImport`'s; closing the dialog while it runs folds it.
	import { goto } from '$app/navigation';
	import { createQuery } from '@tanstack/svelte-query';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { droppedFiles } from './collect';
	import type { Handed } from './import-dialog.svelte';
	import {
		cancelImport,
		dismissImport,
		importRunning,
		importState,
		startImport,
		trashImport,
		unfoldImport
	} from './import-dialog.svelte';
	import type { ImportProblem } from './run';

	/** What the picker offers: the files pages are read from, and zips. */
	const ACCEPT = '.md,.markdown,.txt,.html,.htm,.csv,.tsv,.zip';

	const tree = createQuery(() => ({ ...api.pagesservice.tree.queryOptions(), enabled: importState.open }));

	let under = $state(false);
	let filesInput: HTMLInputElement | undefined = $state();
	let folderInput: HTMLInputElement | undefined = $state();
	let dragging = $state(false);

	/** The open page's title as the tree holds it, the placeholder when blank; null when no page is open or the tree
	 * does not hold it. */
	const hereTitle = $derived.by(() => {
		const id = importState.hereId;
		const here = (tree.data ?? []).find((one) => one.id === id);
		if (id === null || here === undefined) return null;
		return here.title === '' ? m.editor_ph_title() : here.title;
	});

	const shown = $derived(importState.open && !importState.folded);
	const running = $derived(importState.phase === 'read' || importState.phase === 'run');

	/** How far the run is, 0 to 100. */
	const percent = $derived.by(() => {
		const p = importState.progress;
		return p === null || p.total === 0 ? 0 : Math.round((p.done / p.total) * 100);
	});

	const progressWords = $derived.by(() => {
		if (importState.cancelling) return m.import_stopping();
		const p = importState.progress;
		if (p === null) return m.import_preparing();
		const counted = { done: p.done, total: p.total };
		if (p.step === 'read') return m.import_reading(counted);
		if (p.step === 'upload') return m.import_uploading(counted);
		return m.import_making(counted);
	});

	function begin(handed: Handed[]): void {
		const parentId = under && hereTitle !== null ? importState.hereId : null;
		void startImport(handed, parentId);
	}

	function picked(input: HTMLInputElement | undefined): void {
		if (input === undefined) return;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (files.length > 0) begin(files.map((file) => ({ file })));
	}

	/** A drop on the dialog: files and folders, the folders walked; files dropped on the page keep doing what they do. */
	async function dropped(event: DragEvent): Promise<void> {
		event.preventDefault();
		dragging = false;
		if (running) return;
		const items = Array.from(event.dataTransfer?.items ?? []).filter((one) => one.kind === 'file');
		// the entries are taken while the drop is handled: the list empties once it returns
		const entries = items.map((one) => one.webkitGetAsEntry()).filter((one): one is FileSystemEntry => one !== null);
		if (entries.length === 0) {
			const files = Array.from(event.dataTransfer?.files ?? []);
			if (files.length > 0) begin(files.map((file) => ({ file })));
			return;
		}
		let handed: Handed[];
		try {
			handed = await droppedFiles(entries);
		} catch (error) {
			console.warn('could not read the dropped folder', error);
			importState.refused = m.import_drop_unreadable();
			return;
		}
		if (handed.length > 0) begin(handed);
	}

	function whyWords(problem: ImportProblem): string {
		switch (problem.why) {
			case 'type':
				return m.import_why_type();
			case 'unreadable':
				return m.import_why_unreadable();
			case 'missing':
				return m.import_why_missing();
			case 'too_large':
				return m.import_why_too_large();
			case 'duplicate':
				return m.import_why_duplicate();
			case 'upload_too_large':
				return m.import_why_upload_too_large();
			case 'upload_failed':
				return m.import_why_upload_failed();
			case 'refused':
				return m.import_why_refused({ code: problem.code ?? '' });
			case 'no_parent':
				return m.import_why_no_parent();
			case 'gone':
				return m.import_why_gone();
			case 'cut_short':
				return m.import_why_cut_short();
			case 'maybe_cut_short':
				return m.import_why_maybe_cut_short();
			case 'not_made':
				return m.import_why_not_made();
			case 'rows_over':
				return m.import_why_rows_over({ n: problem.count ?? 0 });
			case 'column_over':
				return m.import_why_column_over({ column: problem.column ?? '', n: problem.count ?? 0 });
			case 'cells_unreadable':
				return m.import_why_cells_unreadable({ column: problem.column ?? '', n: problem.count ?? 0 });
			case 'cells_options':
				return m.import_why_cells_options({ column: problem.column ?? '', n: problem.count ?? 0 });
			case 'column_name_cut':
				return m.import_why_column_name_cut({ column: problem.column ?? '' });
			case 'cells_cut':
				return m.import_why_cells_cut({ column: problem.column ?? '', n: problem.count ?? 0 });
			case 'rows_refused':
				return m.import_why_rows_refused({ code: problem.code ?? '', n: problem.count ?? 0 });
			case 'rows_no_parent':
				return m.import_why_rows_no_parent({ n: problem.count ?? 0 });
			case 'rows_not_made':
				return m.import_why_rows_not_made({ n: problem.count ?? 0 });
			case 'values_refused':
				return m.import_why_values_refused({ code: problem.code ?? '' });
		}
	}

	const outcome = $derived(importState.outcome);

	const endTitle = $derived.by(() => {
		if (outcome === null) return '';
		if (outcome.end === 'done') return m.import_done_title({ name: importState.name });
		if (outcome.end === 'cancelled') return m.import_cancelled_title();
		return m.import_stopped_title();
	});

	const stopWords = $derived.by(() => {
		switch (outcome?.stop) {
			case 'offline':
				return m.import_stop_offline();
			case 'gone':
				return m.import_stop_gone();
			case 'signed_out':
				return m.import_stop_signed_out();
			case 'unsure':
				return m.import_stop_unsure();
			case 'refused':
				return m.import_stop_refused();
			default:
				return outcome?.end === 'stopped' ? m.import_stop_failed() : null;
		}
	});

	function open(): void {
		const id = outcome?.top ?? null;
		dismissImport();
		if (id !== null) void goto(`/p/${id}`);
	}
</script>

<Dialog bind:open={() => shown, (next) => { if (!next) dismissImport(); }} modal>
	<DialogBackdrop class="import-back" />
	<DialogContent class="import-dialog" aria-label={running ? m.import_running_title({ name: importState.name }) : m.import_title()}>
		{#if importState.phase === 'choose'}
			<h2>{m.import_title()}</h2>
			<ul class="sources">
				<li>{m.import_source_md()}</li>
				<li>{m.import_source_html()}</li>
				<li>{m.import_source_notion()}</li>
				<li>{m.import_source_obsidian()}</li>
				<li>{m.import_source_csv()}</li>
			</ul>
			<fieldset>
				<legend>{m.import_where()}</legend>
				<label><input type="radio" name="import-where" value={false} bind:group={under} />{m.import_where_top()}</label>
				{#if hereTitle !== null}
					<label><input type="radio" name="import-where" value={true} bind:group={under} />
						{m.import_where_under({ title: hereTitle })}</label>
				{/if}
			</fieldset>
			<div
				class="drop"
				class:dragging
				role="region"
				aria-label={m.import_drop()}
				ondragover={(event) => {
					event.preventDefault();
					dragging = true;
				}}
				ondragleave={() => (dragging = false)}
				ondrop={(event) => void dropped(event)}
			>
				{m.import_drop()}
			</div>
			{#if importState.refused !== null}
				<p class="failed" role="alert">{importState.refused}</p>
			{/if}
			<input bind:this={filesInput} type="file" multiple accept={ACCEPT} hidden onchange={() => picked(filesInput)} />
			<input bind:this={folderInput} type="file" webkitdirectory hidden onchange={() => picked(folderInput)} />
			<div class="buttons">
				<button type="button" onclick={dismissImport}>{m.import_cancel()}</button>
				<button type="button" onclick={() => folderInput?.click()}>{m.import_choose_folder()}</button>
				<button type="button" class="run" onclick={() => filesInput?.click()}>{m.import_choose_files()}</button>
			</div>
		{:else if running}
			<h2>{m.import_running_title({ name: importState.name })}</h2>
			<p class="note" role="status">{progressWords}</p>
			<div class="bar"><i style:width="{percent}%"></i></div>
			<p class="note">{m.import_fold_note()}</p>
			<div class="buttons">
				<button type="button" onclick={dismissImport}>{m.import_fold()}</button>
				<button type="button" disabled={importState.cancelling} onclick={cancelImport}>{m.import_cancel()}</button>
			</div>
		{:else if outcome !== null}
			<h2>{endTitle}</h2>
			<p>{outcome.total === 0 ? m.import_nothing() : m.import_made({ made: outcome.made, total: outcome.total })}</p>
			{#if stopWords !== null}
				<p class="failed" role="alert">{stopWords}</p>
			{/if}
			{#if outcome.end !== 'done' && outcome.top !== null && !importState.trashed}
				<p class="note">{m.import_kept_note()}</p>
			{/if}
			{#if importState.trashed}
				<p class="note">{m.import_trashed_note()}</p>
			{/if}
			{#if outcome.problems.length > 0}
				<p class="list-head">{m.import_problems({ n: outcome.problems.length })}</p>
				<ul class="problems">
					{#each outcome.problems as problem, i (i)}
						<li><span class="path">{problem.path}</span> — {whyWords(problem)}</li>
					{/each}
				</ul>
			{/if}
			<div class="buttons">
				<button type="button" onclick={dismissImport}>{m.import_close()}</button>
				{#if outcome.end !== 'done' && outcome.top !== null && !importState.trashed}
					<button type="button" onclick={() => void trashImport()}>{m.import_trash()}</button>
				{/if}
				{#if outcome.top !== null && !importState.trashed}
					<button type="button" class="run" onclick={open}>{m.import_open()}</button>
				{/if}
			</div>
		{/if}
	</DialogContent>
</Dialog>

{#if importState.open && importState.folded}
	<div class="import-pill" class:done={!importRunning()} role="status">
		<button type="button" class="main" onclick={unfoldImport} title={m.import_unfold()}>
			{#if importRunning()}
				<span class="name">{importState.name}</span>
				<span class="n">{percent}%</span>
				<span class="track"><i style:width="{percent}%"></i></span>
			{:else}
				<span class="name">{endTitle}</span>
				<span class="n">{m.import_show_result()}</span>
			{/if}
		</button>
		{#if !importRunning()}
			<button type="button" class="x" aria-label={m.import_close()} onclick={dismissImport}>×</button>
		{/if}
	</div>
{/if}

<style>
	:global(.import-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.import-dialog[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(560px, calc(100% - 48px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px;
	}
	:global(.import-dialog h2) { font-size: 18px; font-weight: 600; }
	:global(.import-dialog .sources) { margin: 10px 0 0; padding-left: 20px; color: var(--muted); }
	:global(.import-dialog .sources li + li) { margin-top: 3px; }
	:global(.import-dialog fieldset) { border: 0; margin: 12px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; }
	:global(.import-dialog legend) { float: left; margin-right: 4px; color: var(--muted); }
	:global(.import-dialog label) { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
	:global(.import-dialog .drop) {
		margin: 12px 0 0; padding: 18px; border: 1px dashed var(--border, rgba(55, 53, 47, 0.25)); border-radius: 8px;
		text-align: center; color: var(--muted);
	}
	:global(.import-dialog .drop.dragging) { background: var(--hover); }
	:global(.import-dialog .note) { margin: 10px 0 0; color: var(--muted); }
	:global(.import-dialog .failed) { margin: 10px 0 0; color: var(--danger, #d44c47); }
	:global(.import-dialog .bar) { margin: 10px 0 0; height: 6px; border-radius: 3px; background: var(--hover); overflow: hidden; }
	:global(.import-dialog .bar i) { display: block; height: 100%; background: var(--accent, #2383e2); transition: width 0.2s; }
	:global(.import-dialog .list-head) { margin: 12px 0 0; font-weight: 600; }
	:global(.import-dialog .problems) { margin: 6px 0 0; padding-left: 20px; max-height: 240px; overflow: auto; }
	:global(.import-dialog .problems .path) { font-family: var(--mono, monospace); font-size: 12.5px; word-break: break-all; }
	:global(.import-dialog .buttons) { display: flex; justify-content: flex-end; gap: 8px; }
	:global(.import-dialog button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
	:global(.import-dialog button:disabled) { cursor: default; opacity: 0.6; }
	/* offidia's `.imp-pill`: the folded run, a bar in the corner over the page */
	.import-pill {
		position: fixed; right: 16px; bottom: 16px; z-index: 79; display: flex; align-items: center;
		background: var(--bg); color: var(--fg); border-radius: 8px; box-shadow: var(--shadow); font-size: 13px;
	}
	.import-pill button { border: 0; background: none; color: inherit; cursor: pointer; }
	.import-pill .main { display: grid; grid-template-columns: auto auto; gap: 4px 12px; padding: 8px 12px; text-align: left; max-width: 320px; }
	.import-pill .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.import-pill .n { color: var(--muted); }
	.import-pill .track { grid-column: 1 / -1; height: 4px; border-radius: 2px; background: var(--hover); overflow: hidden; }
	.import-pill .track i { display: block; height: 100%; background: var(--accent, #2383e2); }
	.import-pill .x { padding: 8px 10px; color: var(--muted); }
</style>
