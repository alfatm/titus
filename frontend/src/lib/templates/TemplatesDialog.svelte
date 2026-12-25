<!--
	@component
	Page templates, offidia's `openTemplates` (page-templates.js:281-330): *My templates* — the workspace's own, each a page
	outside the tree (D-050) — and *Built-in templates*, one field searching both. A row's first button uses the template:
	`new` makes a page from it, at the top level or, with the tick on, under the page the tick names, and opens it;
	`apply` writes it into the blank page the dialog was opened for. One of ours also offers *Edit*, which opens the
	template's page, and *Delete*, which sends it to the trash with the toast and *Undo* trashing a page has; a built-in
	offers *Copy and edit*, which makes it one of ours and opens it. *New template* makes an empty template and opens it
	with its title selected.

	While the templates are on their way their part shows nothing; a failed read says so. The built-ins never wait.

	A modal from `@ui-sdk/svelte/dialog`, the Library's shape: the backdrop and the content portal outside this
	component, so the rules below are `:global`, keyed by the classes the parts carry as their own.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { FileText, LayoutTemplate, Plus } from '@lucide/svelte';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import type { Page } from '#lib/api/generated';
	import { openTitle } from '#lib/collab/open-title.svelte';
	import { versionStamp } from '#lib/history/history';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { subtreeIds } from '#lib/shell/page-tree';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import {
		copyBuiltin,
		fillWithBuiltin,
		fillWithTemplate,
		newTemplate,
		pageFromBuiltin,
		pageFromTemplate,
		templatesOptions,
		trashTemplate
	} from './actions';
	import { BUILTIN_TEMPLATES } from './builtin';
	import type { BuiltinTemplate } from './builtin';
	import { closeTemplates, templatesDialog } from './templates-dialog.svelte';
	import { pageCount, templateRoots, templateRows, treePagesOf } from './templates';

	const client = useQueryClient();
	const templates = createQuery(() => templatesOptions());

	let input: HTMLInputElement | undefined = $state();
	let query = $state('');
	/** The tick *Create under "<page>"*: on when the opener named the page, off for the page merely open. */
	let under = $state(false);
	/** A call under way: every button waits for it. */
	let busy = $state(false);

	/** The page the tick names: the opener's, else the page open now; none in `apply`, or with no page open. */
	const underPage = $derived.by((): { id: string; title: string } | null => {
		const mode = templatesDialog.mode;
		if (mode.kind !== 'new') return null;
		if (mode.under !== undefined) return mode.under;
		const id = page.params.id ?? null;
		if (id === null) return null;
		return { id, title: openTitle.id === id ? openTitle.title : '' };
	});

	// Every open starts clean: a blank field, the tick on only when the opener named the page.
	$effect(() => {
		if (templatesDialog.open) {
			query = '';
			const mode = templatesDialog.mode;
			under = mode.kind === 'new' && mode.under !== undefined;
		}
	});

	const ours = $derived(templateRoots(templates.data ?? []));
	const rows = $derived(templateRows(ours, BUILTIN_TEMPLATES, query, m.tpl_untitled()));
	const searching = $derived(query.trim() !== '');
	const useLabel = $derived(templatesDialog.mode.kind === 'apply' ? m.tpl_apply() : m.tpl_create_page());

	/** A template's title, the placeholder while untitled. */
	function titleOf(one: Page): string {
		return one.title === '' ? m.tpl_untitled() : one.title;
	}

	/** The line under one of ours: how many pages it holds and when it was made. */
	function metaOf(one: Page): string {
		const n = pageCount(templates.data ?? [], one.id);
		return m.tpl_meta({ count: n, n: String(n), when: versionStamp(one.created_at, new Date(), getLocale()) });
	}

	/** Run `work` with the dialog closed and the buttons waiting until it ends. */
	async function run(work: () => Promise<unknown>): Promise<void> {
		if (busy) return;
		busy = true;
		closeTemplates();
		try {
			await work();
		} finally {
			busy = false;
		}
	}

	/** The row's first button: a page from the template, or the template into the blank page. */
	function useOurs(one: Page): void {
		const mode = templatesDialog.mode;
		if (mode.kind === 'apply') void run(() => fillWithTemplate(client, mode.pageId, one.id));
		else void run(() => pageFromTemplate(client, one.id, under && underPage !== null ? underPage.id : null));
	}

	function useBuiltin(builtin: BuiltinTemplate): void {
		const mode = templatesDialog.mode;
		if (mode.kind === 'apply') void run(() => fillWithBuiltin(client, mode.pageId, builtin, mode.hasIcon()));
		else void run(() => pageFromBuiltin(client, builtin, under && underPage !== null ? underPage.id : null));
	}

	function edit(one: Page): void {
		closeTemplates();
		void goto(`/p/${one.id}`);
	}

	function remove(one: Page): void {
		const held = subtreeIds(treePagesOf(templates.data ?? []), one.id);
		void run(() => trashTemplate(client, one, held));
	}
</script>

<Dialog bind:open={templatesDialog.open} modal>
	<DialogBackdrop class="tpl-back" />
	<DialogContent class="templates-dialog" aria-label={m.tpl_title()} initialFocus={() => input}>
		<h2 class="tpl-title">
			<LayoutTemplate size={16} />
			{templatesDialog.mode.kind === 'apply' ? m.tpl_title_apply() : m.tpl_title()}
		</h2>
		<div class="tpl-bar">
			<input
				bind:this={input}
				bind:value={query}
				class="tpl-input"
				type="search"
				spellcheck="false"
				placeholder={m.tpl_search()}
				aria-label={m.tpl_search()}
			/>
			<button class="tpl-new" type="button" disabled={busy} onclick={() => void run(() => newTemplate(client))}>
				<Plus size={14} />{m.tpl_new()}
			</button>
		</div>
		{#if underPage !== null}
			<label class="tpl-under" title={m.tpl_under_hint()}>
				<input type="checkbox" bind:checked={under} />
				{m.tpl_under({ title: underPage.title === '' ? m.editor_ph_title() : underPage.title })}
			</label>
		{/if}
		<div class="tpl-list">
			<div class="tpl-sec">{m.tpl_ours()}</div>
			{#if templates.isPending}
				<!-- The answer is still on its way: this part promises nothing yet. -->
			{:else if templates.isError}
				<div class="tpl-empty">{m.tpl_load_failed()}</div>
			{:else if rows.ours.length === 0}
				<div class="tpl-empty">{searching ? m.tpl_no_match() : m.tpl_ours_empty()}</div>
			{:else}
				{#each rows.ours as one (one.id)}
					<div class="tpl-row" data-template={one.id}>
						<span class="ti">
							{#if drawableIcon(one.icon) !== null}<IconMark value={one.icon} />{:else}<FileText size={16} />{/if}
						</span>
						<div class="tb">
							<b>{titleOf(one)}</b>
							<small>{metaOf(one)}</small>
						</div>
						<button class="xb primary" type="button" disabled={busy} onclick={() => useOurs(one)}>{useLabel}</button>
						<button class="xb" type="button" disabled={busy} title={m.tpl_edit_hint()} onclick={() => edit(one)}>{m.tpl_edit()}</button>
						<button class="xb danger" type="button" disabled={busy} onclick={() => remove(one)}>{m.tpl_delete()}</button>
					</div>
				{/each}
			{/if}
			<div class="tpl-sec">{m.tpl_builtin()}</div>
			{#if rows.builtins.length === 0}
				<div class="tpl-empty">{m.tpl_no_match()}</div>
			{:else}
				{#each rows.builtins as builtin (builtin.key)}
					<div class="tpl-row" data-builtin={builtin.key}>
						<span class="ti">{builtin.icon}</span>
						<div class="tb">
							<b>{builtin.name()}</b>
							<small>{builtin.desc()}</small>
						</div>
						<button class="xb primary" type="button" disabled={busy} onclick={() => useBuiltin(builtin)}>{useLabel}</button>
						<button
							class="xb"
							type="button"
							disabled={busy}
							title={m.tpl_copy_hint()}
							onclick={() => void run(() => copyBuiltin(client, builtin))}
						>
							{m.tpl_copy()}
						</button>
					</div>
				{/each}
			{/if}
		</div>
	</DialogContent>
</Dialog>

<style>
	/* The Library's look (`LibraryDialog.svelte`), with offidia's `xp-row` buttons. The SDK portals the backdrop and
	   the content outside this component, so they are `:global`, keyed by the classes carried beside the parts'
	   `data-slot`. */
	:global(.tpl-back[data-slot='dialog-backdrop']) {
		position: fixed;
		inset: 0;
		z-index: 80;
		background: rgba(15, 15, 15, 0.45);
	}

	:global(.templates-dialog[data-slot='dialog-content']) {
		position: fixed;
		top: 10vh;
		left: 50%;
		transform: translateX(-50%);
		z-index: 81;
		width: min(680px, calc(100% - 32px));
		background: var(--bg);
		border-radius: 12px;
		box-shadow: var(--shadow);
		padding: 18px 24px 14px;
		font-size: 14px;
		color: var(--fg);
	}

	:global(.templates-dialog .tpl-title) {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 10px;
		font-size: 15px;
		font-weight: 600;
		color: var(--faint);
	}

	:global(.templates-dialog .tpl-bar) {
		display: flex;
		gap: 8px;
	}

	:global(.templates-dialog .tpl-input) {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 15px;
		padding: 8px 12px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	:global(.templates-dialog .tpl-new),
	:global(.templates-dialog .xb) {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font: inherit;
		font-size: 13px;
		padding: 6px 10px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		cursor: pointer;
		white-space: nowrap;
	}

	:global(.templates-dialog .tpl-new:hover),
	:global(.templates-dialog .xb:hover) {
		background: var(--hover);
	}

	:global(.templates-dialog .xb.primary) {
		border-color: var(--accent);
		background: var(--accent);
		color: #fff;
	}

	:global(.templates-dialog .xb.danger) {
		color: var(--danger, #e03e3e);
	}

	:global(.templates-dialog button:disabled) {
		opacity: 0.5;
		cursor: default;
	}

	:global(.templates-dialog .tpl-under) {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 8px;
		font-size: 13px;
		color: var(--muted);
		cursor: pointer;
	}

	:global(.templates-dialog .tpl-list) {
		margin-top: 8px;
		max-height: 56vh;
		overflow: auto;
	}

	:global(.templates-dialog .tpl-sec) {
		padding: 10px 10px 4px;
		font-size: 12px;
		font-weight: 600;
		color: var(--faint);
	}

	:global(.templates-dialog .tpl-empty) {
		padding: 4px 10px 6px;
		font-size: 13px;
		color: var(--faint);
	}

	:global(.templates-dialog .tpl-row) {
		display: flex;
		gap: 8px;
		align-items: center;
		padding: 8px 10px;
		border-radius: 6px;
	}

	:global(.templates-dialog .tpl-row:hover) {
		background: var(--hover);
	}

	:global(.templates-dialog .tpl-row .ti) {
		flex: none;
		width: 20px;
		text-align: center;
		color: var(--muted);
	}

	:global(.templates-dialog .tpl-row .tb) {
		flex: 1;
		min-width: 0;
		overflow: hidden;
	}

	:global(.templates-dialog .tpl-row .tb b),
	:global(.templates-dialog .tpl-row .tb small) {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.templates-dialog .tpl-row .tb b) {
		font-weight: 600;
	}

	:global(.templates-dialog .tpl-row .tb small) {
		color: var(--faint);
		font-size: 12px;
	}

	/* On a phone the buttons go under the name, so the name keeps its room. */
	@media (max-width: 560px) {
		:global(.templates-dialog .tpl-row) {
			flex-wrap: wrap;
		}

		:global(.templates-dialog .tpl-row .tb) {
			flex-basis: calc(100% - 28px);
		}
	}
</style>
