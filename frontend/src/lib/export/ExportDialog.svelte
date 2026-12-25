<script lang="ts">
	// *Export…* (D-037): one page, as it stands at the press, written as Markdown or HTML whose pages, pictures and
	// files lead to this workspace. A read that fails downloads nothing and names the page; the run is aborted when
	// the dialog closes, and closes with it when the page leaves the tree, as the row menu does.
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { untrack } from 'svelte';
	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import { workspaceLinks } from '#lib/editor/model/export-links';
	import { pageToHtml } from '#lib/editor/model/html';
	import { exportName, pageToMarkdown } from '#lib/editor/model/markdown';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { toast } from '#lib/ui/toast.svelte';
	import { download } from './download';
	import type { ExportFormat } from './export-dialog.svelte';
	import { closeExport, exportDialog, loadChoices, saveChoices } from './export-dialog.svelte';
	import { readPage } from './read-page.svelte';

	const queryClient = useQueryClient();
	const tree = createQuery(() => ({ ...api.pagesservice.tree.queryOptions(), enabled: exportDialog.open }));

	let format = $state<ExportFormat>('md');
	/** The run under way; null while none is. */
	let running = $state<AbortController | null>(null);
	/** The title the last failed run could not read; null when none failed. */
	let failed = $state<string | null>(null);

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
			failed = null;
			if (open) format = loadChoices().format;
		});
	});

	// The dialog must not outlive its page: when the page leaves the tree, the export goes with it.
	$effect(() => {
		const id = exportDialog.pageId;
		const pages = tree.data;
		if (!exportDialog.open || id === null || pages === undefined) return;
		if (!pages.some((one) => one.id === id)) untrack(closeExport);
	});

	/** A sub-page's title as the cached tree holds it now, null for a page it does not hold. */
	function titleOf(pageId: string): string | null {
		const pages = queryClient.getQueryData<Page[]>(api.pagesservice.tree.queryKey());
		const here = pages?.find((one) => one.id === pageId);
		return here === undefined ? null : here.title;
	}

	/** *Export*: the page read now, written, downloaded; the dialog closes. A failure downloads nothing and stays. */
	async function run(): Promise<void> {
		const id = exportDialog.pageId;
		if (id === null || running !== null) return;
		const chosen = format;
		saveChoices({ format: chosen });
		const controller = new AbortController();
		running = controller;
		failed = null;
		const named = title;
		try {
			const page = await readPage(id, controller.signal);
			if (running !== controller) return;
			const untitled = m.editor_ph_title();
			const links = workspaceLinks(location.origin, m.export_picture());
			const text =
				chosen === 'md'
					? pageToMarkdown(page.title, page.blocks, untitled, titleOf, links)
					: pageToHtml(page.title, page.blocks, untitled, titleOf, getLocale(), links);
			const type = chosen === 'md' ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8';
			const name = exportName(page.title, untitled) + '.' + chosen;
			download(new Blob([text], { type }), name);
			running = null;
			closeExport();
			toast(m.toast_exported({ name }));
		} catch (error) {
			if (running !== controller) return;
			console.warn('could not export a page', error);
			running = null;
			failed = named;
		}
	}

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
		</fieldset>
		<p class="note">{m.export_note_one()}</p>
		<p class="note">{m.export_note_now()}</p>
		{#if failed !== null}
			<p class="failed" role="alert">{m.export_failed_pages({ names: failed })}</p>
		{/if}
		<div class="buttons">
			<button type="button" onclick={cancel}>{m.export_cancel()}</button>
			<button type="button" class="run" disabled={running !== null} onclick={() => void run()}>
				{running !== null ? m.export_running() : failed !== null ? m.export_retry() : m.export_run()}
			</button>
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
	:global(.export-dialog .failed) { margin: 10px 0 0; color: var(--danger, #d44c47); }
	:global(.export-dialog .buttons) { display: flex; justify-content: flex-end; gap: 8px; }
	:global(.export-dialog button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
	:global(.export-dialog button:disabled) { cursor: default; opacity: 0.6; }
</style>
