<!--
	@component
	offidia's Ctrl+P dialog (`js/search.js`): type words, the best pages come back from the server's
	search (D-018) with those words marked in the title and in one block's snippet, the page's path
	beneath, and "Showing n of total results" when the limit cut the list. With nothing typed the
	member's Recent pages (D-015) come first under *Recent pages*, the standing pages not among them
	under *All pages* (offidia's two heads) — but only while the filter bar rests: with any control
	moved the empty query shows the server's listing alone, since the window cannot filter Recent.
	A hit naming a block asks for the jump to it (offidia's
	`if (id !== S.pageId || !block) go(id)`), which the page's view carries out. A hit in a comment (D-035) wears the
	comments' glyph and opens its thread, as an Inbox entry does.

	Tags (D-047, offidia's search.js:17-32): `#name`, `#"two words"` and `-#name` in the query are taken out of its words
	and sent as the tags a page must wear or must not; a `#` with no name yet narrows nothing, and more than ten of a kind
	says so under the field. The *Tags* button in the bar lists the workspace's tags, asked when the dialog opens, and a
	pick puts its token in the query. A hit shows up to four of its page's tags.

	A third scope, *In current page* — offered only while a page is open — searches the open
	document's own blocks in the browser (offidia's in-page hits, search.js:174-179): every word
	in one block, the block's snippet as the row, and the row asks for the jump to its block on
	the page already open, with no navigation. The comments the page's view has loaded follow its blocks, as offidia's
	`commentsOf` does; such a row opens its thread.

	A modal from `@ui-sdk/svelte/dialog`, not the menu kit's popup: a modal makes everything outside it
	inert, the kit's one popup included, and the results sit inside the dialog as in offidia. The rows
	keep the kit's keyboard rules (D-016): ↑/↓ move and wrap, Enter picks, Escape closes, the keys of an
	input method's composition are left alone, and the pointer moving over a row makes it active.

	Typing is debounced (`SEARCH_DEBOUNCE_MS`) before a search is sent; the previous answer stays shown
	underneath until the next arrives. Every open starts with an empty query and the first row active,
	and each new answer sends the active row back to the first. Choosing a row closes the dialog and
	goes to the page.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
	import { FileText, MessageSquare } from '@lucide/svelte';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { tick } from 'svelte';
	import { api } from '#lib/api';
	import { RpcError } from '#lib/api/generated';
	import type { PageDateField, PageSearchSort } from '#lib/api/generated';
	import { requestBlockJump } from '#lib/editor/block-jump.svelte';
	import TagPill from '#lib/editor/TagPill.svelte';
	import { wornTags } from '#lib/editor/model/tag';
	import { datesInWords } from '#lib/editor/date-text';
	import { commentsOptions } from '#lib/collab/comments.svelte';
	import { openDocument } from '#lib/collab/open-document.svelte';
	import { requestThreadJump } from '#lib/collab/thread-jump.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { withPlaces } from '#lib/shell/places.svelte';
	import { templatesOptions } from '#lib/templates/actions';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { closeSearch, searchDialog } from './search-dialog.svelte';
	import { filtersSet, NO_FILTERS, searchInput, shownMoment } from './filters';
	import type { DateRange, SearchFilters, SearchScope } from './filters';
	import AuthorPicker from './AuthorPicker.svelte';
	import PlacePicker from './PlacePicker.svelte';
	import TagPicker from './TagPicker.svelte';
	import { tagQuery, toggleTag } from './tag-query';
	import { inPageCommentHits, inPageHits } from './in-page';
	import { emptyQueryRows, moreCount, resultRows, SEARCH_DEBOUNCE_MS, SEARCH_LIMIT, stepActive } from './search';
	import type { ResultRow } from './search';

	let input: HTMLInputElement | undefined = $state();
	let results: HTMLDivElement | undefined = $state();
	let query = $state('');
	let debounced = $state('');
	let active = $state(0);
	// The filter bar's state and the moment it last changed. "Now" is read at a change, not on
	// every render, so the search's key — and with it its answer on screen — holds still.
	let filters = $state<SearchFilters>({ ...NO_FILTERS });
	let stamp = $state(Date.now());

	// Every open starts clean, offidia's fresh `openSearch`: the field as the opener asked (blank, or a
	// tag's `#tag `), and every control back at its first option (offidia builds a new `st` each open).
	$effect(() => {
		if (searchDialog.open) {
			query = searchDialog.init;
			debounced = searchDialog.init;
			active = 0;
			filters = { ...NO_FILTERS };
			stamp = Date.now();
		}
	});

	// *In current page* stands only while a page is open; if the page closes while it is chosen,
	// the scope falls back to the first and the dialog returns to the server's search.
	$effect(() => {
		if (filters.scope === 'page' && openDocument.id === null) {
			filters = { ...filters, scope: 'all' };
		}
	});

	// The answer follows typing only after a pause (offidia renders on every keystroke; the server
	// answers in ~10 ms, up to ~1 s for one letter, so 150 ms of silence goes first).
	$effect(() => {
		const words = query;
		const timer = setTimeout(() => {
			debounced = words;
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	});

	const tree = createQuery(() => ({
		...api.pagesservice.tree.queryOptions(),
		enabled: searchDialog.open
	}));
	// The templates, read from the cache the shell keeps and never asked from here: a page of theirs is no row to
	// ask `places` about.
	const templates = createQuery(() => ({ ...templatesOptions(), enabled: false }));
	const search = createQuery(() => ({
		...api.pagesservice.search.queryOptions(searchInput(debounced, filters, new Date(stamp))),
		// The in-page scope searches the open document in the browser: the server is not asked.
		enabled: searchDialog.open && filters.scope !== 'page',
		placeholderData: keepPreviousData,
		staleTime: 0
	}));
	// The workspace's tags (D-047), asked again at every open, never while the member types in a page.
	const tagList = createQuery(() => ({
		...api.pagesservice.tags.queryOptions(),
		enabled: searchDialog.open,
		staleTime: 0
	}));
	const workspaceTags = $derived(wornTags(tagList.data ?? []));

	// The member's Recent pages (D-015, at most the server's default 30): a convenience — while it
	// is out or has failed, the empty query just shows the listing, with no head and no error line.
	const recent = createQuery(() => ({
		...api.recentservice.list.queryOptions({}),
		enabled: searchDialog.open,
		staleTime: 0
	}));

	// A query of tags alone is no empty query: it narrows the listing. In the page, tokens are plain words.
	const empty = $derived.by(() => {
		if (filters.scope === 'page') return debounced.trim() === '';
		const split = tagQuery(debounced);
		return split.rest === '' && split.tags.length === 0;
	});
	// The Recent pages' ids, in the server's order: the location list ranks them right after the
	// chosen page (offidia's `recent`, search.js:122).
	const recentIds = $derived((recent.data ?? []).map((one) => one.page.id));
	// Recent stands only while the bar rests: the server's window cannot filter the Recent list,
	// and a Recent page outside the window would contradict the filter. With any control moved the
	// empty query shows the server's listing alone, heads away.
	// The tree's pages, with each found or Recent page the tree leaves out — a row of a database, a page under one
	// (D-052) — and those above it, where `places` says it stands: what a row's path is read from.
	const pathPages = $derived(
		withPlaces(tree.data, templates.data, [
			...(search.data?.pages ?? []).map((hit) => hit.page.id),
			...(recent.data ?? []).map((one) => one.page.id)
		])
	);
	const emptyRows = $derived(
		empty && search.data && !filtersSet(filters)
			? emptyQueryRows(recent.data ?? [], search.data, pathPages, m.editor_ph_title())
			: null
	);
	// The open page's own blocks holding every typed word, found in the browser (offidia's in-page
	// hits, search.js:174-178): the rows of the third scope, each a block with its marked snippet.
	const pageModel = $derived(filters.scope === 'page' ? openDocument.model : null);
	const pageHits = $derived(pageModel === null ? [] : inPageHits(pageModel.blocks(), debounced));
	// The open page's comments as its view loaded them: read from the cache, never asked for here.
	const pageComments = createQuery(() => ({ ...commentsOptions(openDocument.id ?? ''), enabled: false }));
	const commentHits = $derived(pageModel === null ? [] : inPageCommentHits(pageComments.data ?? [], debounced));
	/** A piece of a block's text as a row shows it: each whole stored date in the reader's words (D-044). A page's title
	 * holds no date, and stays as it is. */
	const inWords = (text: string): string => datesInWords(text, new Date(), getLocale());
	const inPageRows: ResultRow[] = $derived(
		[
			...pageHits.map((one) => ({
				id: one.blockId,
				icon: null, // a block of the open page, not a page: its row wears the `¶` mark
				title: one.snippet,
				path: '',
				snippet: null,
				blockId: one.blockId,
				threadId: null,
				editedAt: null,
				createdAt: '',
				tags: []
			})),
			// A comment of the open page: its row wears the comments' glyph.
			...commentHits.map((one) => ({
				id: one.commentId,
				icon: null,
				title: one.snippet,
				path: '',
				snippet: null,
				blockId: null,
				threadId: one.threadId,
				editedAt: null,
				createdAt: '',
				tags: []
			}))
		].slice(0, SEARCH_LIMIT)
	);
	const rows: ResultRow[] = $derived(
		pageModel !== null
			? inPageRows
			: emptyRows !== null
				? emptyRows.rows
				: search.data
					? resultRows(search.data, pathPages, m.editor_ph_title())
					: []
	);
	// How many rows, from the first, are Recent pages — and so where the *All pages* head sits.
	const recentCount = $derived(emptyRows === null ? 0 : emptyRows.recentCount);
	// A new answer is a new list: the first row is active again (offidia's `render` sets `active = 0`).
	$effect(() => {
		void search.data;
		active = 0;
	});

	const tooLong = $derived(
		search.isError && search.error instanceof RpcError && search.error.is('query_too_long')
	);
	const tooManyTags = $derived(
		search.isError && search.error instanceof RpcError && search.error.is('too_many_tags')
	);
	const counts = $derived(
		pageModel !== null
			? pageHits.length > SEARCH_LIMIT
				? { n: SEARCH_LIMIT, total: pageHits.length }
				: null
			: emptyRows !== null
				? emptyRows.more
				: search.data
					? moreCount(search.data)
					: null
	);
	// Which moment a row shows at its end, or none (offidia's `dated ? st.sort : st.field`); the
	// in-page rows show no date at all (offidia's `!inPage &&`, search.js:223).
	const moment = $derived(filters.scope === 'page' ? null : shownMoment(filters));

	/** The row's date as the member reads its day; null when the row lacks that moment (Recent has no last edit). */
	function rowDate(row: ResultRow, when: PageDateField): string | null {
		const iso = when === 'created' ? row.createdAt : row.editedAt;
		if (iso === null) return null;
		return new Date(iso).toLocaleDateString(getLocale());
	}

	/** One control moved: the search re-runs under the new bar, and the field takes the focus back. */
	function setFilter<K extends keyof SearchFilters>(key: K, value: SearchFilters[K]): void {
		const next: SearchFilters = { ...filters };
		next[key] = value;
		filters = next;
		stamp = Date.now();
		input?.focus();
	}

	/** A new sort starts the right way round: `reverse` goes back to false in the same update, so
	    the search re-runs once, not twice. */
	function setSort(sort: PageSearchSort): void {
		filters = { ...filters, sort, reverse: false };
		stamp = Date.now();
		input?.focus();
	}

	// The direction the button stands for now, named for the sort in force: the button only stands
	// where a sort has a direction to flip.
	const directionLabel = $derived(
		filters.sort === 'title'
			? filters.reverse
				? m.search_sort_za()
				: m.search_sort_az()
			: filters.reverse
				? m.search_sort_oldest()
				: m.search_sort_newest()
	);

	// A picker's pick re-runs the search under the new filter too, but the focus is the picker's
	// until its popover closes — its `onClosed` below is what returns it to the field.
	function setUnder(id: string | null): void {
		filters = { ...filters, under: id };
		stamp = Date.now();
	}

	/** A tag picked in the *Tags* list: its token in the query, or out of it (offidia's `openTagPick`). */
	function pickTag(name: string): void {
		query = toggleTag(query, name);
	}

	function toggleAuthor(id: string): void {
		const has = filters.createdBy.includes(id);
		const createdBy = has
			? filters.createdBy.filter((one) => one !== id)
			: [...filters.createdBy, id];
		filters = { ...filters, createdBy };
		stamp = Date.now();
	}

	async function onKeydown(event: KeyboardEvent): Promise<void> {
		// offidia's guard: the arrows belong to the input method while it composes.
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const delta: 1 | -1 = event.key === 'ArrowDown' ? 1 : -1;
			active = stepActive(active, delta, rows.length);
			await tick();
			const row = results?.querySelectorAll('.res')[active];
			row?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			event.preventDefault();
			choose(active);
		}
		// Escape is the dialog's own.
	}

	function choose(index: number): void {
		const row = rows[index];
		if (row === undefined) return;
		closeSearch();
		// In current page: the hit is a block of the page already open — the jump stays there
		// (offidia's `if (it.p.id !== S.pageId || !it.block) go(it.p.id)`: never a navigation).
		if (filters.scope === 'page') {
			const pageId = openDocument.id;
			const blockId = row.blockId;
			if (pageId !== null && row.threadId !== null) requestThreadJump(pageId, row.threadId);
			else if (pageId !== null && blockId !== null) requestBlockJump(pageId, blockId);
			return;
		}
		// A comment opens its thread wherever it stands now, as an Inbox entry does; its page is gone to as a plain
		// row's is, and the page already open takes the jump where it stands.
		if (row.threadId !== null) {
			requestThreadJump(row.id, row.threadId);
			void goto(`/p/${row.id}`);
			return;
		}
		if (row.blockId !== null) requestBlockJump(row.id, row.blockId);
		// offidia's rule: a block jump on the page already open stays put — its own view takes the
		// jump; everything else, a plain row above all, goes to the page.
		const stays = row.blockId !== null && page.params.id === row.id;
		if (!stays) void goto(`/p/${row.id}`);
	}
</script>

<Dialog bind:open={searchDialog.open} modal>
	<DialogBackdrop class="search-back" />
	<DialogContent class="search-dialog" aria-label={m.search_label()} initialFocus={() => input}>
		<input
			bind:this={input}
			bind:value={query}
			class="search-input"
			type="text"
			spellcheck="false"
			maxlength="200"
			placeholder={filters.scope === 'page'
				? m.search_in_page()
				: workspaceTags.length > 0
					? m.search_placeholder_tags()
					: m.search_placeholder()}
			role="combobox"
			aria-expanded="true"
			aria-controls="search-results"
			aria-activedescendant={rows.length > 0 ? `search-row-${active}` : undefined}
			onkeydown={onKeydown}
		/>
		<!-- offidia's bar under the field (search.js:58-73): scope, the two pickers — the location
		     where offidia had it and the author where it had kind — the date window, the date it
		     reads, the custom days, and the sort — each a native control or a popover button, one
		     wearing `on` while its value is not its first option. A change re-runs the search. -->
		<div class="sf">
			<select
				class:on={filters.scope !== 'all'}
				title={m.search_scope()}
				aria-label={m.search_scope()}
				value={filters.scope}
				onchange={(event) => setFilter('scope', event.currentTarget.value as SearchScope)}
			>
				<option value="all">{m.search_scope_all()}</option>
				<option value="titles">{m.search_scope_titles()}</option>
				{#if openDocument.id !== null}
					<option value="page">{m.search_scope_page()}</option>
				{/if}
			</select>
			<!-- The other controls stand only outside *In current page*: the page's blocks are
			     searched whole, with nothing to narrow. -->
			{#if filters.scope !== 'page'}
				<PlacePicker
					tree={tree.data ?? []}
					recentIds={recentIds}
					chosen={filters.under}
					onPick={setUnder}
					onClosed={() => input?.focus()}
				/>
				<AuthorPicker
					tree={tree.data ?? []}
					chosen={filters.createdBy}
					onToggle={toggleAuthor}
					onClosed={() => input?.focus()}
				/>
				{#if workspaceTags.length > 0}
					<TagPicker tags={workspaceTags} {query} onPick={pickTag} onClosed={() => input?.focus()} />
				{/if}
				<select
					class:on={filters.range !== ''}
					title={m.search_date()}
					aria-label={m.search_date()}
					value={filters.range}
					onchange={(event) => setFilter('range', event.currentTarget.value as DateRange)}
				>
					<option value="">{m.search_date_any()}</option>
					<option value="today">{m.search_date_today()}</option>
					<option value="7">{m.search_date_7()}</option>
					<option value="30">{m.search_date_30()}</option>
					<option value="custom">{m.search_date_custom()}</option>
				</select>
				{#if filters.range !== ''}
					<!-- Which date the window and the row read — only in play while a window is. -->
					<select
						class:on={filters.field !== 'edited'}
						title={m.search_field()}
						aria-label={m.search_field()}
						value={filters.field}
						onchange={(event) => setFilter('field', event.currentTarget.value as PageDateField)}
					>
						<option value="edited">{m.search_field_edited()}</option>
						<option value="created">{m.search_field_created()}</option>
					</select>
				{/if}
				{#if filters.range === 'custom'}
					<input
						type="date"
						class:on={filters.from !== ''}
						title={m.search_date_from()}
						aria-label={m.search_date_from()}
						value={filters.from}
						onchange={(event) => setFilter('from', event.currentTarget.value)}
					/>
					<input
						type="date"
						class:on={filters.to !== ''}
						title={m.search_date_to()}
						aria-label={m.search_date_to()}
						value={filters.to}
						onchange={(event) => setFilter('to', event.currentTarget.value)}
					/>
				{/if}
				<select
					class:on={filters.sort !== 'relevance'}
					title={m.search_sort()}
					aria-label={m.search_sort()}
					value={filters.sort}
					onchange={(event) => setSort(event.currentTarget.value as PageSearchSort)}
				>
					<option value="relevance">{m.search_sort_relevance()}</option>
					<option value="edited">{m.search_sort_edited()}</option>
					<option value="created">{m.search_sort_created()}</option>
					<option value="title">{m.search_sort_title()}</option>
				</select>
				<!-- The sort's direction (Notion's and Outline's toggle): it stands only where a sort
				     has one to flip, wears `on` reversed like the bar's other moved controls, and names
				     the way now in force. -->
				{#if filters.sort !== 'relevance'}
					<button
						type="button"
						class="dir"
						class:on={filters.reverse}
						aria-pressed={filters.reverse}
						title={directionLabel}
						aria-label={directionLabel}
						onclick={() => setFilter('reverse', !filters.reverse)}
					>
						{filters.reverse ? '↑' : '↓'}
					</button>
				{/if}
			{/if}
		</div>
		<div class="results" id="search-results" role="listbox" bind:this={results}>
			{#each rows as row, i (row.id)}
				<!-- The two heads of the empty query (offidia's `sec` rows): they are not rows, so the
				     arrows and `active` pass over them. -->
				{#if i === 0 && recentCount > 0}
					<div class="sec">{m.search_recent()}</div>
				{/if}
				{#if recentCount > 0 && i === recentCount && recentCount < rows.length}
					<div class="sec">{m.search_all()}</div>
				{/if}
				<!-- The keys are the menu kit's rules on a keyboard row (D-016): the dialog's input
				     drives them, so the row carries no handler of its own beyond the pointer; like
				     `MenuHost`'s keyboard rows it wears `tabindex="-1"` for the interactive role. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="res"
					class:active={i === active}
					id="search-row-{i}"
					role="option"
					tabindex="-1"
					aria-selected={i === active}
					onmousemove={() => (active = i)}
					onclick={() => choose(i)}
				>
					<span class="ri">{#if pageModel !== null && row.threadId !== null}<MessageSquare size={16} />{:else if pageModel !== null}¶{:else if drawableIcon(row.icon) !== null}<IconMark value={row.icon} />{:else}<FileText size={16} />{/if}</span>
					<div class="rb">
						{#each row.title as part, j (j)}
							{@const text = pageModel !== null ? inWords(part.text) : part.text}
							{#if part.hit}<mark>{text}</mark>{:else}{text}{/if}
						{/each}
						{#if row.path}<small class="rp">{row.path}</small>{/if}
						{#if row.snippet}
							<small class="rs">
								{#if row.threadId !== null}<span class="rc" title={m.search_comment()}><MessageSquare size={12} /></span>{/if}{#each row.snippet as part, j (j)}
									{#if part.hit}<mark>{inWords(part.text)}</mark>{:else}{inWords(part.text)}{/if}
								{/each}
							</small>
						{/if}
						{#if row.tags.length > 0}
							<span class="rtags" data-row-tags>
								{#each row.tags as name (name)}<TagPill {name} small />{/each}
							</span>
						{/if}
					</div>
					{#if moment !== null}
						<!-- The row's date at its end (offidia's `rd`): what the sort or the window
						     reads; a Recent row has no last edit to show. -->
						{@const when = rowDate(row, moment)}
						{#if when !== null}<span class="rd">{when}</span>{/if}
					{/if}
				</div>
			{/each}
		</div>
		{#if tooLong}
			<div class="msg">{m.search_too_long()}</div>
		{:else if tooManyTags}
			<div class="msg">{m.search_too_many_tags()}</div>
		{:else if search.isError}
			<div class="msg">{m.search_failed()}</div>
		{:else if filters.scope === 'page' && empty}
			<div class="msg">{m.search_type_something()}</div>
		{:else if search.data && rows.length === 0}
			<div class="msg">{m.menu_no_results()}</div>
		{:else if counts}
			<div class="sec">{m.search_more({ n: counts.n, total: counts.total })}</div>
		{/if}
	</DialogContent>
</Dialog>

<style>
	/* offidia's `.search .res .rtags` (page-tags.css:17): the hit's tags in a row under its text. */
	.rtags {
		display: flex;
		flex-wrap: wrap;
		gap: 3px;
		margin-top: 3px;
	}

	/* A comment's snippet opens with the comments' glyph, on the line of its words (offidia writes 💬 there). */
	.rc {
		display: inline-flex;
		vertical-align: -2px;
		margin-right: 4px;
	}

	/* The direction button wears the bar's own control (popups.css:464 — the same height, border
	   and radius the selects and day fields make); `.on` brings the accent popups.css gives every
	   moved control in the bar. */
	.dir {
		width: auto;
		max-width: 210px;
		font: inherit;
		font-size: 13px;
		color: var(--muted);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 3px 6px;
		outline: none;
		cursor: pointer;
	}
</style>
