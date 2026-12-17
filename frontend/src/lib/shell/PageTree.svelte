<!--
	@component
	The page tree in the sidebar's middle: offidia's section head (*Pages* and its hover `+`) over one row per
	page, as `.tnode`s — the fold toggle, the icon, the title (the page's link, its `::after` stretched over
	the whole row), and the hover actions that add a page inside or send one to the trash. The order and
	nesting are the server's `tree` answer; a page whose parent is absent from it is not drawn. While that
	answer is on its way the head stands alone; one that failed names itself and offers *Try again*, and only
	an answered empty tree says *No pages yet*.

	Folds are this browser's (`titus:expanded`); every arrival at a page unfolds its ancestors, offidia's
	`expandAncestors`, so the open row stands visible again even after a fold by hand. The open page's row is
	`.on`, and once the editor's document has synced its title is the live one from there (`openTitle`) until
	the server's copy catches up.

	Every mutation goes through TanStack, so a failed one reaches the session gate's watcher and changes
	nothing on screen; on success the tree query is invalidated and refetched. Trashing needs no confirm: the
	trash keeps the whole subtree and restore brings it back (D-012).
-->
<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { untrack } from 'svelte';
	import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { ChevronRight, FileText, Plus, Trash2 } from '@lucide/svelte';
	import { api } from '#lib/api';
	import type { Page, PageCreateInput } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { openTitle } from '#lib/collab/open-title.svelte';
	import { folds } from './page-tree-folds.svelte';
	import { ancestorIds, lastChildId, subtreeIds, treeRows } from './page-tree';
	import type { TreePage, TreeRow } from './page-tree';

	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	const createPage = createMutation(() => api.pagesservice.create.mutationOptions());
	const trashPage = createMutation(() => api.pagesservice.delete.mutationOptions());
	const queryClient = useQueryClient();

	/** The tree's pages, in the server's order; no answer yet is no pages to draw. */
	const pages: TreePage[] = $derived(
		(tree.data ?? []).map((one: Page): TreePage => {
			return { id: one.id, parentId: one.parent_id ?? null, title: one.title, icon: one.icon ?? null };
		})
	);
	const expanded = $derived.by(() => {
		const ids = new Set<string>();
		for (const one of pages) if (folds.isOpen(one.id)) ids.add(one.id);
		return ids;
	});
	const rows = $derived(treeRows(pages, expanded));

	/** The page open in the editor, from the route; null on every route that shows no page. */
	const openId = $derived(page.params.id ?? null);

	// offidia's `expandAncestors`: every arrival at a page unfolds the rows above it — afresh on each
	// arrival, so the way Back to a page unfolds it again after a fold by hand. The unfold waits for the
	// tree to hold the page, and once it has run the page is left alone while you stay on it: folding an
	// ancestor by hand must not snap back open.
	let arrivedFor: string | null = null;
	let unfolded = false;
	$effect(() => {
		const id = openId;
		if (id !== arrivedFor) {
			arrivedFor = id;
			unfolded = false;
		}
		if (unfolded || id === null) return;
		const held = pages.some((one) => one.id === id);
		if (!held) return;
		// `openAll` reads the stored folds; it is not this effect's business to watch them.
		untrack(() => folds.openAll(ancestorIds(pages, id)));
		unfolded = true;
	});

	function refreshTree(): void {
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
	}

	/**
	 * `create` through TanStack, answering the new page — or null when the call failed, which is the signal
	 * to change nothing on screen. A failure is a trace for whoever looks; there is no toast yet.
	 */
	async function create(input: PageCreateInput): Promise<Page | null> {
		try {
			const created = await createPage.mutateAsync(input);
			refreshTree();
			return created;
		} catch (error) {
			console.warn('could not create a page', error);
			return null;
		}
	}

	/** The head's `+`: a new page at the top level, standing after the last top-level page. */
	async function newPage(): Promise<void> {
		const after = lastChildId(pages, null);
		const input: PageCreateInput = after === null ? {} : { after_id: after };
		const created = await create(input);
		if (created === null) return;
		void goto(`/p/${created.id}`);
	}

	/** A row's `+`: a new page under that page, after its last child; the parent unfolds for it. */
	async function addInside(parent: TreePage): Promise<void> {
		const after = lastChildId(pages, parent.id);
		const input: PageCreateInput =
			after === null ? { parent_id: parent.id } : { parent_id: parent.id, after_id: after };
		const created = await create(input);
		if (created === null) return;
		folds.openAll([parent.id]);
		void goto(`/p/${created.id}`);
	}

	/** A row's trash: the page and its whole subtree leave the tree; the page open inside them goes home. */
	async function moveToTrash(target: TreePage): Promise<void> {
		const held = subtreeIds(pages, target.id);
		try {
			await trashPage.mutateAsync({ id: target.id });
		} catch (error) {
			console.warn('could not move a page to the trash', error);
			return;
		}
		refreshTree();
		if (openId !== null && held.has(openId)) void goto('/');
	}

	/** The row's title: the live one while the editor holds that page, *Untitled* while nothing names it. */
	function rowTitle(row: TreeRow): string {
		const title = openTitle.id === row.page.id ? openTitle.title : row.page.title;
		return title === '' ? m.editor_ph_title() : title;
	}
</script>

<div class="side-label">
	<span class="sl-name">{m.tree_section_pages()}</span>
	<span class="sl-a">
		<button
			type="button"
			title={m.tree_new_page()}
			aria-label={m.tree_new_page()}
			disabled={createPage.isPending}
			onclick={() => void newPage()}
		>
			<Plus size={16} />
		</button>
	</span>
</div>
{#if tree.isPending}
	<!-- The answer is still on its way: the head stands alone, promising no tree and no emptiness. -->
{:else if tree.isError}
	<p class="side-empty">{m.tree_load_failed()}</p>
	<button class="retry" type="button" onclick={() => void tree.refetch()}>{m.session_try_again()}</button>
{:else if rows.length === 0}
	<p class="side-empty">{m.shell_pages_empty()}</p>
{:else}
	{#each rows as row (row.page.id)}
		<div class="tnode" class:on={row.page.id === openId} data-id={row.page.id} style:--d={row.depth}>
			{#if row.hasChildren}
				<!-- The fold stands where offidia's `.tw` sits: a click folds or unfolds, and opens nothing. -->
				<button
					class="tw"
					class:open={row.open}
					type="button"
					aria-expanded={row.open}
					title={row.open ? m.tree_collapse() : m.tree_expand()}
					aria-label={row.open ? m.tree_collapse() : m.tree_expand()}
					onclick={() => folds.toggle(row.page.id)}
				>
					<ChevronRight size={12} />
				</button>
			{:else}
				<span class="tw" aria-hidden="true"></span>
			{/if}
			{#if row.page.icon}
				<span class="ti">{row.page.icon}</span>
			{:else}
				<span class="ti default-icon"><FileText size={16} /></span>
			{/if}
			<!-- The title is the row's one destination: its `::after` covers the whole row, so a click
			     anywhere opens the page, and Enter, a new-tab click and SvelteKit's own handling come free. -->
			<a class="tt" href="/p/{row.page.id}" aria-current={row.page.id === openId ? 'page' : undefined}>
				{rowTitle(row)}
			</a>
			<span class="ta">
				<button
					type="button"
					title={m.tree_add_inside()}
					aria-label={m.tree_add_inside()}
					disabled={createPage.isPending}
					onclick={() => void addInside(row.page)}
				>
					<Plus size={16} />
				</button>
				<button
					type="button"
					title={m.tree_move_to_trash()}
					aria-label={m.tree_move_to_trash()}
					onclick={() => void moveToTrash(row.page)}
				>
					<Trash2 size={16} />
				</button>
			</span>
		</div>
	{/each}
{/if}

<style>
	/* offidia's css/sidebar.css: the section head and the tree row, `.tw` `.ti` `.tt` `.ta` and their parts. */
	.side-label {
		display: flex;
		align-items: center;
		gap: 4px;
		height: 30px;
		margin-top: 10px;
		padding: 0 4px 0 8px;
		border-radius: 5px;
		font-size: 12px;
		font-weight: 600;
		color: var(--faint);
	}

	.side-label:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.side-label .sl-a {
		display: flex;
		align-items: center;
		gap: 2px;
		margin-left: auto;
		opacity: 0;
		pointer-events: none;
	}

	.side-label:hover .sl-a,
	.side-label:focus-within .sl-a {
		opacity: 1;
		pointer-events: auto;
	}

	@media (hover: none) {
		.side-label .sl-a {
			opacity: 1;
			pointer-events: auto;
		}
	}

	/* The 22×22 marks offidia gives a head and a row alike: quiet, pressing to the page's own tone. */
	.sl-a button,
	.tnode .ta button {
		display: grid;
		place-items: center;
		width: 22px;
		height: 22px;
		border: 0;
		border-radius: 4px;
		background: none;
		padding: 0;
		cursor: pointer;
		color: var(--muted);
	}

	.sl-a button:hover {
		background: var(--press);
		color: var(--fg);
	}

	/* offidia's row buttons change only their background on hover. */
	.tnode .ta button:hover {
		background: var(--press);
	}

	/* An empty section, or one whose answer failed, in the tone offidia gives a line that names nothing
	   to click; the failed one is followed by a small way back. */
	.side-empty {
		padding: 8px;
		color: var(--faint);
	}

	.retry {
		margin: 0 8px;
		padding: 2px 10px;
		font: inherit;
		font-size: 12px;
		color: var(--fg);
		background: var(--hover);
		border: 0;
		border-radius: 5px;
		cursor: pointer;
	}

	.retry:hover {
		background: var(--press);
	}

	/* One page: 30px tall, indented one step of 14px per depth, in the tree's muted text. The row is the
	   title's link's picture: the anchor's `::after` covers it, so this is the box the link answers for. */
	.tnode {
		position: relative;
		display: flex;
		align-items: center;
		gap: 2px;
		height: 30px;
		border-radius: 5px;
		cursor: pointer;
		color: var(--muted);
		padding-right: 4px;
		padding-left: calc(var(--d, 0) * 14px + 2px);
	}

	.tnode:hover {
		background: var(--hover);
	}

	/* The page open in the editor. */
	.tnode.on {
		background: var(--press);
		color: var(--fg);
		font-weight: 500;
	}

	.tnode .tw {
		position: relative; /* above the title link's `::after`, so its own clicks stay its own */
		z-index: 1;
		width: 20px;
		height: 20px;
		flex: none;
		display: grid;
		place-items: center;
		border: 0;
		border-radius: 4px;
		background: none;
		padding: 0;
		font-size: 10px;
		color: var(--faint);
		cursor: pointer;
	}

	.tnode .tw:hover {
		background: var(--press);
	}

	/* The fold turning: the chevron inside the slot takes the turn, as offidia's `.icn` does — off the
	   button, so the hover square stands still, and off entirely for a reader who asked for less motion. */
	.tnode .tw :global(svg) {
		transition: transform 0.16s ease;
	}

	.tnode .tw.open :global(svg) {
		transform: rotate(90deg);
	}

	@media (prefers-reduced-motion: reduce) {
		.tnode .tw :global(svg) {
			transition: none;
		}
	}

	.tnode .ti {
		width: 20px;
		flex: none;
		text-align: center;
		margin-right: 6px;
	}

	.tnode .ti.default-icon {
		color: var(--muted);
	}

	/* The title is the row's link: the row's own text, no anchor's colours, and a `::after` stretched
	   over the whole row so a click anywhere on it opens the page. */
	.tnode .tt {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: inherit;
		text-decoration: none;
	}

	.tnode .tt::after {
		content: '';
		position: absolute;
		inset: 0;
	}

	.tnode .ta {
		position: relative; /* above the title link's `::after`, so the actions answer their own clicks */
		z-index: 1;
		display: flex;
		gap: 2px;
		opacity: 0;
		pointer-events: none;
	}

	.tnode:hover .ta,
	.tnode:focus-within .ta {
		opacity: 1;
		pointer-events: auto;
	}

	@media (hover: none) {
		.tnode .ta {
			opacity: 1;
			pointer-events: auto;
		}
	}
</style>
