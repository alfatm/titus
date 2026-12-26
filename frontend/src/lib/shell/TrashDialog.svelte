<!--
	@component
	The trash, offidia's *Trash* dialog (trash.js): every page the trash holds, newest trashing
	first, each row its page's icon and title over a line naming where it stood, who trashed it and
	when. One field filters the rows by title — the trash answers no text, so that is all it can
	filter — and each row offers *Restore*: the page goes back to the place it left, or to the top
	level when that place is itself in the trash (D-012), and a toast names it. A template says so beside its title, and
	comes back a template, outside the tree (D-050). Nothing here deletes a page for good.

	While the list is on its way the dialog shows nothing; a failed load says so, an empty trash
	says so, and words that leave no row say *No pages match*. Every open asks the server again —
	a page trashed since the last open should stand in this one.

	A modal from `@ui-sdk/svelte/dialog`, the search dialog's shape: the backdrop and the content
	portal outside this component, so the rules below are `:global`, keyed by the classes the parts
	carry as their own few rules of `popups.css`' search dialog are.
-->
<script lang="ts">
	import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { FileText } from '@lucide/svelte';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { api } from '#lib/api';
	import type { Page, TrashedPage } from '#lib/api/generated';
	import { operationKeys } from '#lib/api/generated';
	import { versionStamp } from '#lib/history/history';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { toast } from '#lib/ui/toast.svelte';
	import { refreshFavorites } from './favorites.svelte';
	import { restoredToast } from './restored-toast';
	import { trashDialog } from './trash-dialog.svelte';
	import { withPlaces } from './places.svelte';
	import { trashFrom, trashRows } from './trash';
	import { templatesOptions } from '#lib/templates/actions';

	let input: HTMLInputElement | undefined = $state();
	let query = $state('');
	/** The row whose *Restore* is in flight; its button waits, the others answer. */
	let restoringId = $state<string | null>(null);

	const queryClient = useQueryClient();

	// Both lists are the dialog's own business only while it stands: asked on the first open,
	// stale the moment the dialog closes. The tree is read for `trashFrom`, not drawn.
	const trash = createQuery(() => ({
		...api.pagesservice.trash.queryOptions(),
		enabled: trashDialog.open,
		staleTime: 0
	}));
	const tree = createQuery(() => ({
		...api.pagesservice.tree.queryOptions(),
		enabled: trashDialog.open
	}));
	// The templates, read from the cache the shell keeps and never asked from here: a page of theirs is no row to
	// ask `places` about.
	const templates = createQuery(() => ({ ...templatesOptions(), enabled: false }));
	const restorePage = createMutation(() => api.pagesservice.restore.mutationOptions());

	/** The pages a row's parent is named from: the tree's, and each parent the tree leaves out — a row of a database
	 * (D-052) — where `places` says it stands. A parent in the trash is the trash's to name, and asks nothing. */
	const parents = $derived.by(() => {
		const items = trash.data ?? [];
		const trashed = new Set(items.map((one) => one.page.id));
		const ids: string[] = [];
		for (const one of items) {
			const parentId = one.page.parent_id;
			if (typeof parentId === 'string' && !trashed.has(parentId)) ids.push(parentId);
		}
		return withPlaces(tree.data, templates.data, ids);
	});

	// Every open starts clean and asks again: a blank field, and the trash refetched — offidia's
	// trash.js rebuilds its list on each open for the same reason.
	$effect(() => {
		if (trashDialog.open) {
			query = '';
			void queryClient.invalidateQueries({ queryKey: api.pagesservice.trash.queryKey() });
		}
	});

	const rows = $derived(trashRows(trash.data ?? [], query, m.editor_ph_title()));

	/** A row's title: the page's own, the placeholder while nothing names it. */
	function rowTitle(item: TrashedPage): string {
		return item.page.title === '' ? m.editor_ph_title() : item.page.title;
	}

	/** Where the row's page stood, in the words the dialog owns. */
	function rowFrom(item: TrashedPage): string {
		return trashFrom(item, parents, trash.data ?? [], {
			untitled: m.editor_ph_title(),
			inTrash: (title) => m.trash_from_in_trash({ title }),
			topLevel: m.trash_from_top()
		});
	}

	/**
	 * `restore` through TanStack: on success both lists refresh — the page leaves the trash and
	 * stands in the tree again — and the toast is the one restore toast (the trashed-page banner
	 * toasts the same). A failure changes nothing on screen: `console.warn` for whoever looks, a
	 * toast for the member, and the row stays to be tried again.
	 */
	async function restore(item: TrashedPage): Promise<void> {
		restoringId = item.page.id;
		let restored: Page;
		try {
			restored = await restorePage.mutateAsync({ id: item.page.id });
		} catch (error) {
			console.warn('could not restore a page from the trash', error);
			restoringId = null;
			toast(m.toast_restore_failed());
			return;
		}
		restoringId = null;
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.trash.queryKey() });
		// A template comes back among the templates, which the tree does not hold; a row template among its database's.
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.templates.queryKey() });
		void queryClient.invalidateQueries({ queryKey: operationKeys.databasesservice.rowTemplates });
		// The page returns to its seats in the member's Favorites and Recent, which left it out while trashed.
		refreshFavorites();
		void queryClient.invalidateQueries({ queryKey: ['recentservice', 'list'] });
		restoredToast(item.page, restored);
	}
</script>

<Dialog bind:open={trashDialog.open} modal>
	<DialogBackdrop class="trash-back" />
	<DialogContent class="trash-dialog" aria-label={m.trash_label()} initialFocus={() => input}>
		<input
			bind:this={input}
			bind:value={query}
			class="trash-input"
			type="text"
			spellcheck="false"
			maxlength="200"
			placeholder={m.trash_filter_placeholder()}
		/>
		<div class="results">
			{#if trash.isPending}
				<!-- The answer is still on its way: the dialog promises nothing yet. -->
			{:else if trash.isError}
				<div class="msg">{m.trash_load_failed()}</div>
			{:else if (trash.data ?? []).length === 0}
				<div class="msg">{m.trash_empty()}</div>
			{:else if rows.length === 0}
				<div class="msg">{m.trash_no_match()}</div>
			{:else}
				{#each rows as item (item.page.id)}
					<div class="res">
						<span class="ri">
							{#if drawableIcon(item.page.icon) !== null}<IconMark value={item.page.icon} />{:else}<FileText size={16} />{/if}
						</span>
						<div class="rb">
							{rowTitle(item)}
							{#if item.page.template}<span class="tpl-mark" data-template-mark>{m.tpl_mark()}</span>{/if}
							<small>
								{m.trash_row_meta({
									from: rowFrom(item),
									who: item.trashed_by.name,
									when: versionStamp(item.trashed_at, new Date(), getLocale())
								})}
							</small>
						</div>
						<button
							class="restore"
							type="button"
							disabled={restoringId === item.page.id}
							onclick={() => void restore(item)}
						>
							{m.trash_restore()}
						</button>
					</div>
				{/each}
			{/if}
		</div>
	</DialogContent>
</Dialog>

<style>
	/* The search dialog's look (`popups.css`), the few rules this dialog needs. The SDK portals
	   the backdrop and the content outside this component, so they are `:global`, keyed by the
	   classes carried beside the parts' `data-slot`. */
	:global(.trash-back[data-slot='dialog-backdrop']) {
		position: fixed;
		inset: 0;
		z-index: 80;
		background: rgba(15, 15, 15, 0.45);
	}

	:global(.trash-dialog[data-slot='dialog-content']) {
		position: fixed;
		top: 12vh;
		left: 50%;
		transform: translateX(-50%);
		z-index: 81;
		width: min(680px, calc(100% - 48px));
		background: var(--bg);
		border-radius: 12px;
		box-shadow: var(--shadow);
		padding: 22px 24px 18px;
		font-size: 14px;
		color: var(--fg);
	}

	:global(.trash-dialog .trash-input) {
		width: 100%;
		font: inherit;
		font-size: 16px;
		padding: 10px 12px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	:global(.trash-dialog .results) {
		margin-top: 8px;
		max-height: 50vh;
		overflow: auto;
	}

	:global(.trash-dialog .res) {
		padding: 8px 10px;
		border-radius: 6px;
		display: flex;
		gap: 8px;
		align-items: center;
	}

	:global(.trash-dialog .res:hover) {
		background: var(--hover);
	}

	:global(.trash-dialog .res .rb) {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.trash-dialog .res small) {
		display: block;
		color: var(--faint);
		font-size: 12px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.trash-dialog .msg) {
		padding: 8px 10px 2px;
		font-size: 12px;
		font-weight: 600;
		color: var(--faint);
	}

	:global(.trash-dialog .ri) {
		flex: none;
		width: 20px;
		text-align: center;
		color: var(--muted);
	}

	/* A template's mark beside its title (D-050): a quiet pill. */
	:global(.trash-dialog .tpl-mark) {
		margin-inline-start: 6px;
		padding: 0 6px;
		border: 1px solid var(--line);
		border-radius: 4px;
		font-size: 11px;
		color: var(--muted);
	}

	/* The row's one action: offidia's small plain button, the dialog's own text and hover tones. */
	:global(.trash-dialog .restore) {
		flex: none;
		font: inherit;
		font-size: 13px;
		color: var(--fg);
		background: var(--hover);
		border: 0;
		border-radius: 6px;
		padding: 3px 10px;
		cursor: pointer;
	}

	:global(.trash-dialog .restore:hover) {
		background: var(--press);
	}

	:global(.trash-dialog .restore:disabled) {
		color: var(--faint);
		cursor: default;
	}
</style>
