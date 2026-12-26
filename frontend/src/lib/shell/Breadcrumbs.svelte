<!--
	@component
	The topbar's breadcrumbs: where the open page sits, its ancestors root down and itself, `/` between.
	Each crumb is the page's icon and title (the live title for the open page, as the tree shows it,
	*Untitled* while nothing names it); the ancestors are links, the last crumb is plain text marked
	`aria-current="page"`.

	Notion's rule for deep pages: past four crumbs the trail folds to the first crumb, a `…` button and the
	last two; the `…` opens the menu kit's menu listing the hidden pages, root-most first, each going to its
	page. The tree query is read here itself — the cache the sidebar's tree fills serves it too — so
	nothing shows while no page is open, until the query has answered, or when the open page is not in
	the tree: no flicker of a lone title. The Tasks page (D-046) is one crumb, *Tasks*. A template's page, and a page
	under one, stands outside the tree (D-050): its trail is read from `templates` and starts with *Templates*, which
	opens the Templates dialog. A row of a database, and a page under one, stands outside both (D-052): its trail is
	where `places` says it stands, from the top through its database to itself; nothing shows until it has answered. A
	row template (D-060), and a page under one, stands at no parent: its trail runs through the database it is for, as a
	row's does.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { createQuery } from '@tanstack/svelte-query';
	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { openTitle } from '#lib/collab/open-title.svelte';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { tasksView } from '#lib/tasks/tasks.svelte';
	import { templatesOptions } from '#lib/templates/actions';
	import { openTemplates } from '#lib/templates/templates-dialog.svelte';
	import { treePagesOf } from '#lib/templates/templates';
	import { crumbTrail, foldTrail } from './breadcrumbs';
	import type { TreePage } from './page-tree';
	import { rowTemplateIn } from '#lib/database/row-templates';
	import { placeOutside } from './places.svelte';

	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	const templates = createQuery(() => templatesOptions());

	/** The tree's pages, in the server's order; no answer yet is no pages to draw. */
	const pages: TreePage[] = $derived(
		(tree.data ?? []).map((one: Page): TreePage => {
			return { id: one.id, parentId: one.parent_id ?? null, title: one.title, icon: one.icon ?? null };
		})
	);

	/** The open page's trail among the templates' pages, empty when it stands in none or the tree holds it. */
	const templateTrail = $derived.by(() => {
		const id = openTitle.id;
		if (id === null || crumbTrail(pages, id).length > 0) return [];
		return crumbTrail(treePagesOf(templates.data ?? []), id);
	});

	/** The open page's trail as `places` answers it, while neither the tree nor the templates hold it: empty until it
	 * has answered, and for a page that does not stand. */
	const placedTrail = $derived.by((): TreePage[] => {
		const id = openTitle.id;
		if (id === null) return [];
		const place = placeOutside(id, tree.data, templates.data);
		if (place === undefined || place === null || !place.standing) return [];
		const own = [...place.above, place.page].map((one) => {
			return { id: one.id, parentId: one.parent_id ?? null, title: one.title, icon: one.icon ?? null };
		});
		const template = rowTemplateIn(place.page, place.above);
		return template === null ? own : [...databaseTrail(template.database), ...own];
	});

	/** The trail of database `id`, from the tree or where `places` says it stands; empty while nothing tells it. */
	function databaseTrail(id: string): TreePage[] {
		const inTree = crumbTrail(pages, id);
		if (inTree.length > 0) return inTree;
		const place = placeOutside(id, tree.data, templates.data);
		if (place === undefined || place === null) return [];
		return [...place.above, place.page].map((one) => {
			return { id: one.id, parentId: one.parent_id ?? null, title: one.title, icon: one.icon ?? null };
		});
	}

	/** The crumbs to draw, folded; null while nothing here can answer: no page open, no answer yet, or the page
	 * standing nowhere. A template's page folds its trail after the *Templates* crumb. */
	const folded = $derived.by(() => {
		const id = openTitle.id;
		if (id === null) return null;
		const inTree = crumbTrail(pages, id);
		const trail = templateTrail.length > 0 ? templateTrail : inTree.length > 0 ? inTree : placedTrail;
		return trail.length === 0 ? null : foldTrail(trail);
	});

	/** A crumb's title as the tree shows it: the live one while the editor holds the page, *Untitled* while nothing names it. */
	function crumbTitle(page: TreePage): string {
		const title = openTitle.id === page.id ? openTitle.title : page.title;
		return title === '' ? m.editor_ph_title() : title;
	}

	/** The `…` of a folded trail: the menu kit's menu with the hidden pages, root-most first, each going to its page. */
	function openHidden(event: MouseEvent): void {
		const current = folded;
		const anchor = event.currentTarget;
		if (current === null || !(anchor instanceof HTMLElement)) return;
		const entries: MenuEntry[] = current.hidden.map((page): MenuEntry => {
			return { label: crumbTitle(page), action: () => void goto(`/p/${page.id}`) };
		});
		openMenu(anchor, entries);
	}
</script>

{#if tasksView.shown}
	<nav class="crumbs" aria-label={m.shell_breadcrumbs()}>
		<span class="crumb"><span class="tt" aria-current="page">{m.tasks_title()}</span></span>
	</nav>
{:else if folded !== null}
	<nav class="crumbs" aria-label={m.shell_breadcrumbs()}>
		{#if templateTrail.length > 0}
			<span class="crumb">
				<button type="button" class="tt more" onclick={() => openTemplates()} data-crumb-templates>{m.tpl_crumb()}</button>
			</span>
			<span class="sep" aria-hidden="true">/</span>
		{/if}
		{#each folded.head as page, index (page.id)}
			{@const last = folded.hidden.length === 0 && index === folded.head.length - 1}
			{#if index > 0}
				<span class="sep" aria-hidden="true">/</span>
			{/if}
			{@render crumb(page, last)}
		{/each}
		{#if folded.hidden.length > 0}
			<span class="sep" aria-hidden="true">/</span>
			<button
				type="button"
				class="more"
				title={m.shell_breadcrumbs_more()}
				aria-label={m.shell_breadcrumbs_more()}
				aria-haspopup="menu"
				onclick={openHidden}
			>
				…
			</button>
			<span class="sep" aria-hidden="true">/</span>
		{/if}
		{#each folded.tail as page, index (page.id)}
			{@const last = index === folded.tail.length - 1}
			{@render crumb(page, last)}
			{#if !last}
				<span class="sep" aria-hidden="true">/</span>
			{/if}
		{/each}
	</nav>
{/if}

{#snippet crumb(page: TreePage, current: boolean)}
	<span class="crumb">
		{#if drawableIcon(page.icon) !== null}
			<span class="ti"><IconMark value={page.icon} /></span>
		{/if}
		{#if current}
			<span class="tt" aria-current="page">{crumbTitle(page)}</span>
		{:else}
			<a class="tt" href="/p/{page.id}">{crumbTitle(page)}</a>
		{/if}
	</span>
{/snippet}

<style>
	/* One line, never wrapping; each crumb cuts its title with an ellipsis past 160px. */
	.crumbs {
		display: flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		white-space: nowrap;
	}

	.crumb {
		display: flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		max-width: 160px;
	}

	.ti {
		flex: none;
	}

	.tt {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	a.tt {
		color: var(--muted);
		text-decoration: none;
	}

	a.tt:hover {
		color: var(--fg);
	}

	[aria-current='page'] {
		color: var(--fg);
	}

	.sep {
		color: var(--faint);
	}

	.more {
		border: 0;
		background: none;
		padding: 0 2px;
		font: inherit;
		color: var(--muted);
		cursor: pointer;
	}

	.more:hover {
		color: var(--fg);
	}
</style>
