<!--
	@component
	offidia's Ctrl+P dialog (`js/search.js`): type words, the best pages come back from the server's
	search (D-018) with those words marked in the title and in one block's snippet, the page's path
	beneath, and "Showing n of total results" when the limit cut the list. With nothing typed the
	member's Recent pages (D-015) come first under *Recent pages*, the standing pages not among them
	under *All pages* (offidia's two heads). A hit naming a block asks for the jump to it (offidia's
	`if (id !== S.pageId || !block) go(id)`), which the page's view carries out. The filter bar is S4c.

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
	import { FileText } from '@lucide/svelte';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { tick } from 'svelte';
	import { api } from '#lib/api';
	import { RpcError } from '#lib/api/generated';
	import { requestBlockJump } from '#lib/editor/block-jump.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { closeSearch, searchDialog } from './search-dialog.svelte';
	import {
		emptyQueryRows,
		moreCount,
		resultRows,
		SEARCH_DEBOUNCE_MS,
		SEARCH_LIMIT,
		stepActive
	} from './search';
	import type { ResultRow } from './search';

	let input: HTMLInputElement | undefined = $state();
	let results: HTMLDivElement | undefined = $state();
	let query = $state('');
	let debounced = $state('');
	let active = $state(0);

	// Every open starts clean, offidia's fresh `openSearch`: a blank field and the whole list.
	$effect(() => {
		if (searchDialog.open) {
			query = '';
			debounced = '';
			active = 0;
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
	const search = createQuery(() => ({
		...api.pagesservice.search.queryOptions({ query: debounced.trim(), limit: SEARCH_LIMIT }),
		enabled: searchDialog.open,
		placeholderData: keepPreviousData,
		staleTime: 0
	}));
	// The member's Recent pages (D-015, at most the server's default 30): a convenience — while it
	// is out or has failed, the empty query just shows the listing, with no head and no error line.
	const recent = createQuery(() => ({
		...api.recentservice.list.queryOptions({}),
		enabled: searchDialog.open,
		staleTime: 0
	}));

	const empty = $derived(debounced.trim() === '');
	const emptyRows = $derived(
		empty && search.data
			? emptyQueryRows(recent.data ?? [], search.data, tree.data ?? [], m.editor_ph_title())
			: null
	);
	const rows: ResultRow[] = $derived(
		emptyRows !== null
			? emptyRows.rows
			: search.data
				? resultRows(search.data, tree.data ?? [], m.editor_ph_title())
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
	const counts = $derived(
		emptyRows !== null ? emptyRows.more : search.data ? moreCount(search.data) : null
	);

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
			placeholder={m.search_placeholder()}
			role="combobox"
			aria-expanded="true"
			aria-controls="search-results"
			aria-activedescendant={rows.length > 0 ? `search-row-${active}` : undefined}
			onkeydown={onKeydown}
		/>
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
					<span class="ri">{row.icon}{#if !row.icon}<FileText size={16} />{/if}</span>
					<div class="rb">
						{#each row.title as part, j (j)}
							{#if part.hit}<mark>{part.text}</mark>{:else}{part.text}{/if}
						{/each}
						{#if row.path}<small class="rp">{row.path}</small>{/if}
						{#if row.snippet}
							<small class="rs">
								{#each row.snippet as part, j (j)}
									{#if part.hit}<mark>{part.text}</mark>{:else}{part.text}{/if}
								{/each}
							</small>
						{/if}
					</div>
				</div>
			{/each}
		</div>
		{#if tooLong}
			<div class="msg">{m.search_too_long()}</div>
		{:else if search.isError}
			<div class="msg">{m.search_failed()}</div>
		{:else if search.data && rows.length === 0}
			<div class="msg">{m.menu_no_results()}</div>
		{:else if counts}
			<div class="sec">{m.search_more({ n: counts.n, total: counts.total })}</div>
		{/if}
	</DialogContent>
</Dialog>
