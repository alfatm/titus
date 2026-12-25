<script lang="ts">
	// *Export…* (D-037): a page, with its sub-pages and files if asked, as it stands at the press, written as Markdown
	// or HTML, one file or one archive; or, with its sub-pages if asked, handed to the browser's print dialog as one
	// document for *Save as PDF*. The run is `runExport`'s; the dialog shows how far it is and what it ended in.
	// The run is aborted when the dialog closes, and the dialog closes when the page leaves the tree, as the row menu
	// does. Every end of a run, a throw included, leaves the dialog no longer running.
	import { createQuery } from '@tanstack/svelte-query';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { onDestroy, untrack } from 'svelte';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { subtreeIds } from '#lib/shell/page-tree';
	import { toast } from '#lib/ui/toast.svelte';
	import type { ExportOutcome, ExportStep } from './archive.svelte';
	import { runExport } from './archive.svelte';
	import type { ExportFormat } from './export-dialog.svelte';
	import { closeExport, exportDialog, loadChoices, saveChoices } from './export-dialog.svelte';

	/** What the last run ended in, when it did not download: an outcome, or `error` for a throw. */
	type Ended = Exclude<ExportOutcome, { kind: 'done' } | { kind: 'printed' }> | { kind: 'error' };

	const tree = createQuery(() => ({ ...api.pagesservice.tree.queryOptions(), enabled: exportDialog.open }));

	let format = $state<ExportFormat>('md');
	let subpages = $state(false);
	let files = $state(true);
	/** The run under way; null while none is. */
	let running = $state<AbortController | null>(null);
	/** How far the run under way is; null before it has counted what it reads. */
	let progress = $state<{ done: number; total: number; step: ExportStep } | null>(null);
	/** What the last run ended in; null while none ended short of a download. */
	let ended = $state<Ended | null>(null);

	/** The pages under this one in the tree as it stands. */
	const below = $derived.by(() => {
		const id = exportDialog.pageId;
		const pages = tree.data;
		if (id === null || pages === undefined) return 0;
		const shaped = pages.map((one) => ({ id: one.id, parentId: one.parent_id ?? null, title: one.title }));
		return subtreeIds(shaped, id).size - 1;
	});

	/** The page's title as the tree holds it now, the placeholder when blank or unknown. */
	const title = $derived.by(() => {
		const id = exportDialog.pageId;
		const here = (tree.data ?? []).find((one) => one.id === id);
		return here === undefined || here.title === '' ? m.editor_ph_title() : here.title;
	});

	// Each opening starts afresh with the remembered format; each closing aborts the run under way.
	$effect(() => {
		const open = exportDialog.open;
		untrack(() => {
			running?.abort();
			running = null;
			progress = null;
			ended = null;
			if (!open) return;
			const choices = loadChoices();
			format = choices.format;
			subpages = choices.subpages;
			files = choices.files;
		});
	});

	// The session may end under the dialog: the run goes with it, and the next one does not find the dialog open.
	onDestroy(() => {
		running?.abort();
		closeExport();
	});

	// The dialog must not outlive its page: when the page leaves the tree, the export goes with it.
	$effect(() => {
		const id = exportDialog.pageId;
		const pages = tree.data;
		if (!exportDialog.open || id === null || pages === undefined) return;
		if (!pages.some((one) => one.id === id)) untrack(closeExport);
	});

	/** *Export* (or *Try again*): the whole run, from the tree read afresh; done, the dialog closes with a toast, and
	 * printed, without one (the print dialog was the answer); else it stays and says why. */
	async function run(): Promise<void> {
		const id = exportDialog.pageId;
		if (id === null || running !== null) return;
		const choices = { format, subpages, files };
		saveChoices(choices);
		const controller = new AbortController();
		running = controller;
		progress = null;
		ended = null;
		const report = (done: number, total: number, step: ExportStep): void => {
			if (running === controller) progress = { done, total, step };
		};
		try {
			// The box is not shown for a page with none under it: a remembered choice must not bring any unsaid.
			const asked = { ...choices, subpages: subpages && below > 0 };
			const outcome = await runExport({ pageId: id, ...asked, signal: controller.signal, progress: report });
			if (running !== controller) return;
			running = null;
			progress = null;
			if (outcome.kind === 'printed') {
				closeExport();
				return;
			}
			if (outcome.kind !== 'done') {
				if (outcome.kind === 'failed') console.warn('could not export', outcome);
				ended = outcome;
				return;
			}
			closeExport();
			toast(m.toast_exported({ name: outcome.name }));
		} catch (error) {
			if (running !== controller) return;
			console.warn('could not export', error);
			running = null;
			progress = null;
			ended = { kind: 'error' };
		}
	}

	/** The run button's words: how far a run is, *Try again* after one ended short, else *Export*. */
	const runLabel = $derived.by(() => {
		if (running !== null) {
			if (progress === null) return m.export_running();
			const counted = { done: progress.done, total: progress.total };
			return progress.step === 'draw' ? m.export_drawing(counted) : m.export_progress(counted);
		}
		return ended === null ? m.export_run() : m.export_retry();
	});

	/** *Cancel*: the run under way, if any, aborted with the closing. */
	function cancel(): void {
		closeExport();
	}
</script>

<Dialog bind:open={exportDialog.open} modal>
	<DialogBackdrop class="export-back" />
	<DialogContent class="export-dialog" aria-label={m.export_title({ title })}>
		<h2>{m.export_title({ title })}</h2>
		<fieldset>
			<legend>{m.export_format()}</legend>
			<label><input type="radio" name="export-format" value="md" bind:group={format} disabled={running !== null} />
				{m.export_markdown()}</label>
			<label><input type="radio" name="export-format" value="html" bind:group={format} disabled={running !== null} />
				{m.export_html()}</label>
			<label><input type="radio" name="export-format" value="pdf" bind:group={format} disabled={running !== null} />
				{m.export_pdf()}</label>
		</fieldset>
		<div class="boxes">
			{#if below > 0}
				<label><input type="checkbox" name="export-subpages" bind:checked={subpages} disabled={running !== null} />
					{m.export_subpages({ n: below })}</label>
			{/if}
			<!-- A print loads its pictures in place: there is no file to include. -->
			{#if format !== 'pdf'}
				<label><input type="checkbox" name="export-files" bind:checked={files} disabled={running !== null} />
					{m.export_files()}</label>
			{/if}
		</div>
		<p class="note">
			{format === 'md' ? m.export_note_md() : format === 'html' ? m.export_note_html() : m.export_note_pdf()}
		</p>
		<p class="note">{m.export_note_now()}</p>
		{#if ended !== null}
			<div class="failed" role="alert">
				{#if ended.kind === 'failed'}
					{#if ended.pages.length > 0}
						<p>{m.export_failed_pages({ names: ended.pages.join(', ') })}</p>
					{/if}
					{#if ended.files.length > 0}
						<p>{m.export_failed_files({ names: ended.files.map((one) => `${one.name} (${one.page})`).join(', ') })}</p>
					{/if}
					{#if ended.uploading.length > 0}
						<p>{m.export_uploading({ names: ended.uploading.map((one) => `${one.name} (${one.page})`).join(', ') })}</p>
					{/if}
				{:else if ended.kind === 'too-many'}
					<p>{m.export_too_many()}</p>
				{:else if ended.kind === 'too-large'}
					<p>{m.export_too_large()}</p>
				{:else if ended.kind === 'gone'}
					<p>{m.export_gone({ title })}</p>
				{:else}
					<p>{m.export_failed()}</p>
				{/if}
			</div>
		{/if}
		<div class="buttons">
			<button type="button" onclick={cancel}>{m.export_cancel()}</button>
			<button type="button" class="run" disabled={running !== null} onclick={() => void run()}>{runLabel}</button>
		</div>
	</DialogContent>
</Dialog>

<style>
	:global(.export-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.export-dialog[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(520px, calc(100% - 48px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px;
	}
	:global(.export-dialog h2) { font-size: 18px; font-weight: 600; }
	:global(.export-dialog fieldset) { border: 0; margin: 12px 0 0; padding: 0; display: flex; gap: 16px; align-items: center; }
	:global(.export-dialog legend) { float: left; margin-right: 4px; color: var(--muted); }
	:global(.export-dialog label) { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
	:global(.export-dialog .note) { margin: 10px 0 0; color: var(--muted); }
	:global(.export-dialog .boxes) { margin: 10px 0 0; display: flex; flex-direction: column; gap: 6px; }
	:global(.export-dialog .failed) { margin: 10px 0 0; color: var(--danger, #d44c47); }
	:global(.export-dialog .failed p) { margin: 0; }
	:global(.export-dialog .failed p + p) { margin-top: 6px; }
	:global(.export-dialog .buttons) { display: flex; justify-content: flex-end; gap: 8px; }
	:global(.export-dialog button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
	:global(.export-dialog button:disabled) { cursor: default; opacity: 0.6; }
</style>
