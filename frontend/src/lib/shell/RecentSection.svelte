<!--
	@component
	The sidebar's Recent section (D-015, offidia's `recent`): the member's most recently opened pages,
	kept on the server, so every device shows the same list. The head folds the section for this browser,
	offidia's `side-fold`; the rows are the server's order — most recent first — with the open page left
	out (the tree below already lights its row) and as many as the section menu's *Show* says, five until
	the member picks (offidia's `SIDE_SHOW_DEFAULT.recent`). Past the limit a last row, "N more", opens the
	Library on Recent; the head's hover buttons are ↗, the Library on Recent, and `⋯`, the section menu
	(`side-sections.svelte.ts`).

	Nothing at all shows while the answer is on its way, when it failed, or when no row is left: offidia
	hides an empty section with its head, and a section with nothing to name has no fold to promise.

	The fold is this browser's, not the member's: `titus:side-fold-recent` holds `'1'` when folded and
	nothing when open. A storage that refuses the read takes the section open; one that refuses the write
	leaves the fold to this tab alone.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { ArrowUpRight, ChevronDown, Ellipsis, FileText } from '@lucide/svelte';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { openLibrary } from './library-dialog.svelte';
	import { openRowMenu } from './row-menu';
	import { openSectionMenu, sectionMenuOpenAt, RECENT_READ, sideSections } from './side-sections.svelte';
	import type { SectionKey } from './side-sections.svelte';

	/** The sections the head menu's moves walk, as the sidebar shows them; mounted alone, the ones not hidden. */
	let {
		shownKeys = sideSections.order.filter((key) => !sideSections.hidden(key))
	}: { shownKeys?: readonly SectionKey[] } = $props();

	/** This browser's fold of the section: `'1'` when folded, absent when open. */
	const STORAGE_KEY = 'titus:side-fold-recent';

	/** What this browser was last told; a storage that refuses every read reads as open. */
	function readStoredFold(): boolean {
		try {
			return localStorage.getItem(STORAGE_KEY) === '1';
		} catch {
			return false;
		}
	}

	/** Keeps the choice; a storage that will not take it leaves the fold to this tab alone. */
	function storeFold(folded: boolean): void {
		try {
			if (folded) localStorage.setItem(STORAGE_KEY, '1');
			else localStorage.removeItem(STORAGE_KEY);
		} catch {
			/* Nothing to say: the fold stands for this tab. */
		}
	}

	// Read once at mount: the section opens as the last visit left it, and a click keeps state and store
	// in step from then on.
	let folded = $state(readStoredFold());

	/** The head's `⋯`: it says `aria-expanded` while the menu it opened stands. */
	let menuButton: HTMLButtonElement | null = $state(null);

	// The member's recent pages, as many as the server answers: "N more" counts the rest, and the Library
	// reads the same answer.
	const recent = createQuery(() => api.recentservice.list.queryOptions({ limit: RECENT_READ }));

	const openId = $derived(page.params.id ?? null);

	// The server's order, the open page left out. No answer — on its way or refused — leaves no rows,
	// which is what hides the whole section with its head.
	const rows = $derived((recent.data ?? []).map((one) => one.page).filter((one) => one.id !== openId));
	// The rows *Show* leaves (0: all of them), and how many it hides.
	const limit = $derived(sideSections.show('recent'));
	const shown = $derived(limit === 0 ? rows : rows.slice(0, limit));
	const more = $derived(rows.length - shown.length);

	/** A right-click on a row asks the tree for that page's menu (offidia's `onSideContext`); when the
	 * tree answers that it holds the page, the browser's own menu stays away. A page it does not hold
	 * keeps the browser's menu, as it stands today. */
	function onRowContextmenu(event: MouseEvent): void {
		const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.tnode[data-id]') : null;
		const id = row?.dataset.id;
		if (id === undefined) return;
		if (openRowMenu({ x: event.clientX, y: event.clientY }, id)) event.preventDefault();
	}
</script>

{#if rows.length > 0}
	<div class="side-label">
		<button
			type="button"
			class="sl-name"
			aria-expanded={!folded}
			title={folded ? m.tree_expand() : m.tree_collapse()}
			onclick={() => {
				folded = !folded;
				storeFold(folded);
			}}
		>
			{m.side_section_recent()}
			<span class="fold" class:shut={folded} aria-hidden="true"><ChevronDown size={14} /></span>
		</button>
		<span class="sl-a">
			<button
				type="button"
				title={m.side_open_library()}
				aria-label={m.side_open_library()}
				onclick={() => openLibrary('recent')}
			>
				<ArrowUpRight size={16} />
			</button>
			<button
				type="button"
				title={m.side_section_menu()}
				aria-label={m.side_section_menu()}
				aria-haspopup="menu"
				aria-expanded={sectionMenuOpenAt(menuButton)}
				bind:this={menuButton}
				onclick={(event) => openSectionMenu(event.currentTarget, 'recent', shownKeys)}
			>
				<Ellipsis size={16} />
			</button>
		</span>
	</div>
	{#if !folded}
		<div class="recent-rows" role="presentation" oncontextmenu={onRowContextmenu}>
			{#each shown as row (row.id)}
				<div class="tnode" data-id={row.id}>
					{#if drawableIcon(row.icon) !== null}
						<span class="ti"><IconMark value={row.icon} /></span>
					{:else}
						<span class="ti default-icon"><FileText size={16} /></span>
					{/if}
					<a class="tt" href="/p/{row.id}">{row.title === '' ? m.editor_ph_title() : row.title}</a>
				</div>
			{/each}
		</div>
		{#if more > 0}
			<button type="button" class="side-more" title={m.side_open_library()} onclick={() => openLibrary('recent')}>
				<span class="ti" aria-hidden="true"><Ellipsis size={16} /></span>
				<span class="tt">{m.side_more({ n: more })}</span>
			</button>
		{/if}
	{/if}
{/if}

<style>
	/* PageTree's head and tree row, copied here: its styles are scoped to that component, and the
	   Recent rows borrow the same look — offidia draws both sections from one markup. */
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

	/* offidia's head button: the name and its chevron, on the head's own text, no button's chrome. */
	.sl-name {
		display: flex;
		align-items: center;
		gap: 4px;
		border: 0;
		background: none;
		padding: 0;
		margin: 0;
		font: inherit;
		color: inherit;
		cursor: pointer;
		min-width: 0;
	}

	/* The fold turning with the section: the chevron takes the turn off the button, as PageTree's
	   `.tw` does, and off entirely for a reader who asked for less motion. */
	.sl-name .fold {
		display: grid;
		place-items: center;
	}

	.sl-name .fold :global(svg) {
		transition: transform 0.16s ease;
	}

	.sl-name .fold.shut :global(svg) {
		transform: rotate(-90deg);
	}

	@media (prefers-reduced-motion: reduce) {
		.sl-name .fold :global(svg) {
			transition: none;
		}
	}

	/* The head's hover buttons, PageTree's `.sl-a`: shown on hover or focus, and always where nothing hovers. */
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

	/* While the section's own menu is open, focus sits in the menu and the pointer may be gone: its `⋯`
	   stays shown and lit, as a page row's does. */
	.side-label:has(.sl-a [aria-expanded='true']) .sl-a {
		opacity: 1;
		pointer-events: auto;
	}

	.sl-a button[aria-expanded='true'] {
		background: var(--press);
		color: var(--fg);
	}

	@media (hover: none) {
		.side-label .sl-a {
			opacity: 1;
			pointer-events: auto;
		}
	}

	.sl-a button {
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

	/* The last row past the limit, offidia's `.side-more`: a row's height in the faint tone. */
	.side-more {
		display: flex;
		align-items: center;
		gap: 2px;
		width: 100%;
		height: 30px;
		border: 0;
		border-radius: 5px;
		background: none;
		cursor: pointer;
		color: var(--faint);
		padding: 0 4px 0 2px;
		font: inherit;
		font-size: 13px;
		text-align: left;
	}

	.side-more:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.side-more .ti {
		width: 20px;
		flex: none;
		display: grid;
		place-items: center;
		margin-right: 6px;
	}

	.side-more .tt {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* One row, in the tree's look: 30px tall, muted, the title's link covering it. There is no fold
	   slot and no hover action here, so the row starts where the tree's depth-0 row does. */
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
		padding-left: 2px;
	}

	.tnode:hover {
		background: var(--hover);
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
</style>
