<!--
	@component
	The sidebar's Recent section (D-015, offidia's `recent`): the member's most recently opened pages,
	kept on the server, so every device shows the same list. The head folds the section for this browser,
	offidia's `side-fold`; the rows are the server's order — most recent first — with the open page left
	out (the tree below already lights its row) and five at most, offidia's `SIDE_SHOW_DEFAULT.recent`.

	Nothing at all shows while the answer is on its way, when it failed, or when no row is left: offidia
	hides an empty section with its head, and a section with nothing to name has no fold to promise.

	The fold is this browser's, not the member's: `titus:side-fold-recent` holds `'1'` when folded and
	nothing when open. A storage that refuses the read takes the section open; one that refuses the write
	leaves the fold to this tab alone.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { ChevronDown, FileText } from '@lucide/svelte';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { openRowMenu } from './row-menu';

	/** Rows the section shows (offidia's `SIDE_SHOW_DEFAULT.recent`); the read asks for one more, so
	 * five stay after the open page is left out. */
	const RECENT_SHOWN = 5;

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

	// The member's recent pages, one more than shown: the open page gives up its row to the tree.
	const recent = createQuery(() => api.recentservice.list.queryOptions({ limit: 6 }));

	const openId = $derived(page.params.id ?? null);

	// The server's order, the open page left out, five at most. No answer — on its way or refused —
	// leaves no rows, which is what hides the whole section with its head.
	const rows = $derived(
		(recent.data ?? [])
			.map((one) => one.page)
			.filter((one) => one.id !== openId)
			.slice(0, RECENT_SHOWN)
	);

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
			onclick={() => {
				folded = !folded;
				storeFold(folded);
			}}
		>
			{m.side_section_recent()}
			<span class="fold" class:shut={folded} aria-hidden="true"><ChevronDown size={14} /></span>
		</button>
	</div>
	{#if !folded}
		<div class="recent-rows" role="presentation" oncontextmenu={onRowContextmenu}>
			{#each rows as row (row.id)}
				<div class="tnode" data-id={row.id}>
					{#if row.icon}
						<span class="ti"><IconMark value={row.icon} /></span>
					{:else}
						<span class="ti default-icon"><FileText size={16} /></span>
					{/if}
					<a class="tt" href="/p/{row.id}">{row.title === '' ? m.editor_ph_title() : row.title}</a>
				</div>
			{/each}
		</div>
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

	/* offidia's head button: the name and its chevron, on the head's own text, no button's chrome.
	   There are no hover buttons in this head, so `@media (hover: none)` changes nothing here. */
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
