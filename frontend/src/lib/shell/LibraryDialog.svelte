<!--
	@component
	The Library, offidia's *Library* dialog (library.js): the whole of each sidebar section —
	Favorites, Recent, Pages — in one dialog, while the sidebar shows only a few rows. The tabs carry
	each section's count after the filter is ignored; one field filters the rows by title and a pick
	orders them (the default, the last edit, the name); each row stars and unstars its page without
	opening it, and Enter or a click opens it. Beside the sort, *Hide from sidebar* hides the tab's section
	in the sidebar and *Add to sidebar* brings a hidden one back (offidia's `lib-pin`).

	While a tab's query is on its way the dialog shows nothing for it; a failed one says so, an empty
	one says so, and words that leave no row say *No pages match*. Paths read against the tree's
	answer, and for a row of a database or a page under one (D-052) where `places` says it stands: a
	page standing nowhere shows no path.

	A modal from `@ui-sdk/svelte/dialog`, the trash dialog's shape: the backdrop and the content
	portal outside this component, so the rules below are `:global`, keyed by the classes the parts
	carry as their own.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { createQuery } from '@tanstack/svelte-query';
	import { FileText, Library, Star } from '@lucide/svelte';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { favoritesQuery, setFavorite } from './favorites.svelte';
	import { closeLibrary, libraryDialog } from './library-dialog.svelte';
	import type { LibraryTab } from './library-dialog.svelte';
	import { LIBRARY_MAX, libraryDay, libraryRows, pathOf, treeOrder } from './library';
	import { withPlaces } from './places.svelte';
	import { RECENT_READ, sideSections } from './side-sections.svelte';
	import { templatesOptions } from '#lib/templates/actions';
	import type { LibrarySort } from './library';

	let input: HTMLInputElement | undefined = $state();
	let list: HTMLDivElement | undefined = $state();
	let query = $state('');
	let sort = $state<LibrarySort>('default');
	/** The row the arrows and the mouse leave active, an index into `shown`. */
	let active = $state(0);

	// The three lists are the dialog's while it stands: the tree and the Recent list are asked on the
	// first open; Favorites ride the one cache the sidebar's section already keeps.
	const tree = createQuery(() => ({
		...api.pagesservice.tree.queryOptions(),
		enabled: libraryDialog.open
	}));
	const favorites = createQuery(() => ({
		...favoritesQuery(),
		enabled: libraryDialog.open
	}));
	const recent = createQuery(() => ({
		...api.recentservice.list.queryOptions({ limit: RECENT_READ }),
		enabled: libraryDialog.open
	}));

	// Every open starts clean: a blank field, the sort back to *Default*, the active row at the head.
	$effect(() => {
		if (libraryDialog.open) {
			query = '';
			sort = 'default';
			active = 0;
		}
	});

	/** A row's title: the page's own, the placeholder while nothing names it. */
	function titleOf(page: Page): string {
		return page.title === '' ? m.editor_ph_title() : page.title;
	}

	// The tab's pages and the count on its head, after the filter is ignored (offidia's `libPages`
	// and its `small`): Favorites in their own order, Recent newest first, the tree unfolded.
	const treePages = $derived(treeOrder(tree.data ?? []));
	// The templates, read from the cache the shell keeps and never asked from here: a page of theirs is no row to
	// ask `places` about.
	const templates = createQuery(() => ({ ...templatesOptions(), enabled: false }));
	const tabPages = $derived(
		libraryDialog.tab === 'favorites'
			? favorites.data ?? []
			: libraryDialog.tab === 'recent'
				? (recent.data ?? []).map((one) => one.page)
				: treePages
	);
	const counts = $derived({
		favorites: favorites.data?.length ?? 0,
		recent: recent.data?.length ?? 0,
		pages: treePages.length
	});
	// The tree's pages with each of the tab's pages it leaves out, and those above it, where `places` says it stands;
	// a row of a page standing nowhere shows no path.
	const pathPages = $derived(
		withPlaces(tree.data === undefined ? undefined : treePages, templates.data, tabPages.map((one) => one.id))
	);
	const pathIds = $derived(new Set(pathPages.map((one) => one.id)));
	/** The tab's own query: what shows nothing while it is on its way, and its failure line. */
	const tabQuery = $derived(
		libraryDialog.tab === 'favorites' ? favorites : libraryDialog.tab === 'recent' ? recent : tree
	);
	/** The empty line of the tab that holds nothing. */
	const emptyWord = $derived(
		libraryDialog.tab === 'favorites'
			? m.library_empty_favorites()
			: libraryDialog.tab === 'recent'
				? m.library_empty_recent()
				: m.library_empty_pages()
	);

	/** Whether the tab's section stands hidden from the sidebar: the pin's word and its tone. */
	const tabHidden = $derived(sideSections.hidden(libraryDialog.tab));

	const terms = $derived(query.trim().toLowerCase().split(/\s+/).filter((word) => word !== ''));
	const all = $derived(libraryRows(tabPages, query, sort, m.editor_ph_title(), getLocale()));
	/** The rows drawn: at most `LIBRARY_MAX`, the rest the note names. */
	const shown = $derived(all.length > LIBRARY_MAX ? all.slice(0, LIBRARY_MAX) : all);
	/** The active index, held inside the drawn rows the way offidia's `paint` clamps it. */
	const current = $derived(Math.max(0, Math.min(active, shown.length - 1)));
	/** The ids the member favours: the row's star reads it. */
	const favIds = $derived(new Set((favorites.data ?? []).map((one) => one.id)));

	/**
	 * A row's second line: where it stands — no path for a page standing nowhere — and
	 * when it was last edited, offidia's `path · libDay`.
	 */
	function rowMeta(page: Page): string {
		const parts: string[] = [];
		if (pathIds.has(page.id)) {
			parts.push(pathOf(pathPages, page.id, m.editor_ph_title(), m.library_top()));
		}
		parts.push(libraryDay(page.edited_at, getLocale()));
		return parts.join(' · ');
	}

	/**
	 * The title in pieces: each stretch a query's word holds, marked (offidia's `markTerms`); an
	 * empty query leaves the whole title unmarked.
	 */
	function titleParts(title: string, words: readonly string[]): { text: string; mark: boolean }[] {
		const lower = title.toLowerCase();
		const marks = new Array<boolean>(title.length).fill(false);
		for (const word of words) {
			if (word === '') continue;
			let at = lower.indexOf(word);
			while (at !== -1) {
				for (let i = at; i < at + word.length; i++) marks[i] = true;
				at = lower.indexOf(word, at + 1);
			}
		}
		const parts: { text: string; mark: boolean }[] = [];
		for (let i = 0; i < title.length; i++) {
			const last = parts[parts.length - 1];
			if (last !== undefined && last.mark === marks[i]) last.text += title[i];
			else parts.push({ text: title[i], mark: marks[i] });
		}
		return parts;
	}

	/** Open the page and close the dialog (offidia's `openPage`). */
	function openPage(page: Page): void {
		closeLibrary();
		void goto(`/p/${page.id}`);
	}

	/** A tab pick: the tab switches, the active row resets, the field takes focus (offidia's tab
	 * click); the store keeps the tab for the next open. */
	function pickTab(tab: LibraryTab): void {
		libraryDialog.tab = tab;
		active = 0;
		input?.focus();
	}

	/** The sort pick: the rows reorder, the active row resets, the field takes focus (offidia's
	 * `sort` change). */
	function pickSort(event: Event): void {
		const value = (event.currentTarget as HTMLSelectElement).value;
		if (value !== 'default' && value !== 'edited' && value !== 'name') return;
		sort = value;
		active = 0;
		input?.focus();
	}

	async function onInputKey(event: KeyboardEvent): Promise<void> {
		// offidia's guard: the arrows belong to the input method while it composes.
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (shown.length === 0) return;
			const delta: 1 | -1 = event.key === 'ArrowDown' ? 1 : -1;
			active = (current + delta + shown.length) % shown.length;
			await tick();
			list?.querySelectorAll('.lib-row')[active]?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			const page = shown[current];
			if (page === undefined) return;
			event.preventDefault();
			openPage(page);
		}
		// Escape is the dialog's own.
	}
</script>

<Dialog bind:open={libraryDialog.open} modal>
	<DialogBackdrop class="lib-back" />
	<DialogContent class="library-dialog" aria-label={m.library_title()} initialFocus={() => input}>
		<h2 class="lib-title"><Library size={16} /> {m.library_title()}</h2>
		<div class="lib-tabs" role="tablist" aria-label={m.library_title()}>
			{#each [
				{ key: 'favorites' as LibraryTab, label: m.library_tab_favorites(), count: counts.favorites },
				{ key: 'recent' as LibraryTab, label: m.library_tab_recent(), count: counts.recent },
				{ key: 'pages' as LibraryTab, label: m.library_tab_pages(), count: counts.pages }
			] as tab (tab.key)}
				<button
					type="button"
					role="tab"
					aria-selected={libraryDialog.tab === tab.key}
					onclick={() => pickTab(tab.key)}
				>
					{tab.label} <small>{tab.count}</small>
				</button>
			{/each}
		</div>
		<div class="lib-bar">
			<input
				bind:this={input}
				bind:value={query}
				class="lib-input"
				type="search"
				spellcheck="false"
				placeholder={m.library_find()}
				aria-label={m.library_find()}
				oninput={() => (active = 0)}
				onkeydown={onInputKey}
			/>
			<select class="lib-sort" title={m.library_sort()} value={sort} onchange={pickSort}>
				<option value="default">{m.library_sort_default()}</option>
				<option value="edited">{m.library_sort_edited()}</option>
				<option value="name">{m.library_sort_name()}</option>
			</select>
			<button
				class="lib-pin"
				class:primary={tabHidden}
				type="button"
				onclick={() => sideSections.setHidden(libraryDialog.tab, !tabHidden)}
			>
				{tabHidden ? m.side_add() : m.side_hide()}
			</button>
		</div>
		{#if all.length > LIBRARY_MAX}
			<div class="lib-note">{m.library_more({ shown: shown.length, n: all.length })}</div>
		{/if}
		<div class="lib-list" role="listbox" aria-label={m.library_title()} bind:this={list}>
			{#if tabQuery.isPending}
				<!-- The answer is still on its way: the dialog promises nothing yet. -->
			{:else if tabQuery.isError}
				<div class="msg">{m.library_failed()}</div>
			{:else if shown.length === 0}
				<div class="msg">{terms.length > 0 ? m.library_no_match() : emptyWord}</div>
			{:else}
				{#each shown as page, i (page.id)}
					<!-- The rows keep the kit's keyboard rules (D-016): the dialog's field drives them,
					     so a row carries no handler of its own beyond the pointer; like `SearchDialog`'s
					     rows it wears `tabindex="-1"` for the interactive role. -->
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<div
						class="lib-row"
						class:active={i === current}
						role="option"
						tabindex="-1"
						aria-selected={i === current}
						data-id={page.id}
						onmousemove={() => (active = i)}
						onclick={() => openPage(page)}
					>
						<span class="li">
							{#if drawableIcon(page.icon) !== null}<IconMark value={page.icon} />{:else}<FileText size={16} />{/if}
						</span>
						<div class="lb">
							<b>
								{#each titleParts(titleOf(page), terms) as part, j (j)}
									{#if part.mark}<mark>{part.text}</mark>{:else}{part.text}{/if}
								{/each}
							</b>
							<small>{rowMeta(page)}</small>
						</div>
						<button
							class="lib-star"
							type="button"
							title={favIds.has(page.id) ? m.tree_favorite_remove() : m.tree_favorite_add()}
							onclick={(event) => {
								event.stopPropagation();
								void setFavorite(page.id, !favIds.has(page.id));
							}}
						>
							<Star size={16} fill={favIds.has(page.id) ? 'currentColor' : 'none'} />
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
	:global(.lib-back[data-slot='dialog-backdrop']) {
		position: fixed;
		inset: 0;
		z-index: 80;
		background: rgba(15, 15, 15, 0.45);
	}

	:global(.library-dialog[data-slot='dialog-content']) {
		position: fixed;
		top: 10vh;
		left: 50%;
		transform: translateX(-50%);
		z-index: 81;
		width: min(680px, calc(100% - 48px));
		background: var(--bg);
		border-radius: 12px;
		box-shadow: var(--shadow);
		padding: 18px 24px 14px;
		font-size: 14px;
		color: var(--fg);
	}

	:global(.library-dialog .lib-title) {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 10px;
		font-size: 15px;
		font-weight: 600;
		color: var(--faint);
	}

	/* The tabs (offidia's `lib-tabs`): the name and its count, the shown one told to assistive
	   tech by `aria-selected` and to the eye by its tone. */
	:global(.library-dialog .lib-tabs) {
		display: flex;
		gap: 4px;
		border-bottom: 1px solid var(--line);
	}

	:global(.library-dialog .lib-tabs button) {
		display: flex;
		align-items: center;
		gap: 5px;
		border: 0;
		background: none;
		padding: 6px 10px;
		font: inherit;
		color: var(--muted);
		cursor: pointer;
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
	}

	:global(.library-dialog .lib-tabs button[aria-selected='true']) {
		color: var(--fg);
		font-weight: 600;
		border-bottom-color: var(--fg);
	}

	:global(.library-dialog .lib-tabs small) {
		font-size: 12px;
		color: var(--faint);
	}

	/* The bar (offidia's `xp-bar`): the field takes the room, the sort keeps its own. */
	:global(.library-dialog .lib-bar) {
		display: flex;
		gap: 8px;
		margin-top: 10px;
	}

	:global(.library-dialog .lib-input) {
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

	:global(.library-dialog .lib-sort) {
		flex: none;
		font: inherit;
		font-size: 13px;
		padding: 6px 8px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		cursor: pointer;
	}

	/* The sidebar pin (offidia's `lib-pin`): the sort's frame, and the accent while the section is hidden. */
	:global(.library-dialog .lib-pin) {
		flex: none;
		font: inherit;
		font-size: 13px;
		padding: 6px 10px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
		color: var(--fg);
		cursor: pointer;
	}

	:global(.library-dialog .lib-pin:hover) {
		background: var(--hover);
	}

	:global(.library-dialog .lib-pin.primary) {
		border-color: var(--accent);
		background: var(--accent);
		color: #fff;
	}

	/* The note under the limit (offidia's `lib-note`). */
	:global(.library-dialog .lib-note) {
		margin-top: 8px;
		font-size: 12px;
		color: var(--faint);
	}

	:global(.library-dialog .lib-list) {
		margin-top: 8px;
		max-height: 50vh;
		overflow: auto;
	}

	:global(.library-dialog .lib-row) {
		padding: 8px 10px;
		border-radius: 6px;
		display: flex;
		gap: 8px;
		align-items: center;
		cursor: pointer;
	}

	:global(.library-dialog .lib-row:hover),
	:global(.library-dialog .lib-row.active) {
		background: var(--hover);
	}

	:global(.library-dialog .lib-row .lb) {
		min-width: 0;
		flex: 1;
		overflow: hidden;
	}

	:global(.library-dialog .lib-row .lb b) {
		display: block;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.library-dialog .lib-row small) {
		display: block;
		color: var(--faint);
		font-size: 12px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.library-dialog .lib-row .li) {
		flex: none;
		width: 20px;
		text-align: center;
		color: var(--muted);
	}

	/* The row's star (offidia's `lib-star`): bare, filled while the page is a favourite. */
	:global(.library-dialog .lib-star) {
		flex: none;
		display: grid;
		place-items: center;
		border: 0;
		background: none;
		padding: 4px;
		color: var(--muted);
		cursor: pointer;
	}

	:global(.library-dialog .lib-star:hover) {
		color: var(--fg);
	}

	:global(.library-dialog .msg) {
		padding: 8px 10px 2px;
		font-size: 12px;
		font-weight: 600;
		color: var(--faint);
	}
</style>
