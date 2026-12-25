<!--
	@component
	The sidebar's Favorites section (D-015, offidia's `fav`): the member's favourites, in the member's own
	order, kept on the server — every one shows up to the *Show* limit, the open page included (it is a
	favourite of its own, not a duplicate of the tree's row). A row's title and icon come from the tree's
	answer when the tree holds the page, from `places` for a row of a database or a page under one (D-052),
	and from the favourites answer otherwise, so a rename shows at once.

	Dragging a row reorders it, offidia's `onFavPointerDown`: a left press that travels 5px starts the drag,
	the drop line follows the pointer where offidia places it, `Escape` and a cancelled press end it with
	nothing sent, and the release asks the server to stand the row where `dropAfter` says. The answer is the
	new list and the rows show it; a refusal re-reads the list and says so in a toast. A click that never
	moved 5px is the row's ordinary link click, and a drag swallows the click that follows (offidia's
	`treeDragEnd`).

	Nothing at all shows while the answer is on its way, when it failed, or when the list is empty, as
	`RecentSection` hides an empty section with its head. The fold is this browser's:
	`titus:side-fold-favorites` holds `'1'` when folded and nothing when open; a storage that refuses the
	read takes the section open, one that refuses the write leaves the fold to this tab alone. A
	right-click on a row asks the page tree for that page's menu (offidia's `onSideContext`), the same
	menu the Pages rows open; a page the tree does not hold leaves the browser's own menu.

	The head's hover buttons are offidia's: ↗ opens the Library on Favorites, and `⋯` the section menu
	(`side-sections.svelte.ts`). *Show* limits the rows; past the limit a last row, "N more", opens the
	Library on Favorites.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { ArrowUpRight, ChevronDown, Ellipsis, FileText } from '@lucide/svelte';
	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { dropAfter, favoritesQuery, placeFavorite } from './favorites.svelte';
	import { openLibrary } from './library-dialog.svelte';
	import { placeOutside } from './places.svelte';
	import { openRowMenu } from './row-menu';
	import { templatesOptions } from '#lib/templates/actions';
	import { openSectionMenu, sectionMenuOpenAt, sideSections } from './side-sections.svelte';
	import type { SectionKey } from './side-sections.svelte';
	import { CLICK_GUARD_MS, DRAG_START_PX } from './tree-drag';

	/** The sections the head menu's moves walk, as the sidebar shows them; mounted alone, the ones not hidden. */
	let {
		shownKeys = sideSections.order.filter((key) => !sideSections.hidden(key))
	}: { shownKeys?: readonly SectionKey[] } = $props();

	/** This browser's fold of the section: `'1'` when folded, absent when open. */
	const STORAGE_KEY = 'titus:side-fold-favorites';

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

	// The member's favourites, and the tree — the same two answers `PageTree` reads.
	const favs = createQuery(() => favoritesQuery());
	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	// The templates, read from the cache the shell keeps and never asked from here: a page of theirs is no row to
	// ask `places` about.
	const templates = createQuery(() => ({ ...templatesOptions(), enabled: false }));

	/** Page `id` as `places` answers it while it stands outside the tree and the templates; undefined otherwise. */
	function placed(id: string): Page | undefined {
		const place = placeOutside(id, tree.data, templates.data);
		return place !== undefined && place !== null && place.standing ? place.page : undefined;
	}

	// The favourites' order, every row's title and icon from the tree when the tree holds the page, from `places` for a
	// row of a database.
	const rows = $derived.by(() => {
		const held = tree.data ?? [];
		return (favs.data ?? []).map((one) => {
			const source = held.find((t) => t.id === one.id) ?? placed(one.id) ?? one;
			return { id: one.id, title: source.title, icon: source.icon ?? null };
		});
	});

	// The rows *Show* leaves (0: all of them), and how many it hides.
	const limit = $derived(sideSections.show('favorites'));
	const shown = $derived(limit === 0 ? rows : rows.slice(0, limit));
	const more = $derived(rows.length - shown.length);

	let rowsEl: HTMLDivElement | undefined = $state(undefined);

	// ---- Drag: the member reorders by dragging a row (offidia favorites.js:23-62) ----

	/** A drag in progress. Plain state, not `$state`: the drop line is the DOM's own, nothing renders from it. */
	interface FavDrag {
		id: string;
		x0: number;
		y0: number;
		started: boolean;
		to: number;
		line: HTMLElement | null;
	}

	let drag: FavDrag | null = null;
	/** When the last *started* drag let go: a click on the section soon after is its echo. */
	let dragEndedAt = 0;

	/** The section's rows right now, in their drawn order. */
	function favRows(): HTMLElement[] {
		return rowsEl === undefined ? [] : [...rowsEl.querySelectorAll<HTMLElement>('.tnode[data-fav]')];
	}

	/** A left press on a row: the seed of a drag, which only a `DRAG_START_PX` move starts. */
	function onFavPointerDown(event: PointerEvent): void {
		if (event.button !== 0) return;
		if (!(event.target instanceof Element)) return;
		const row = event.target.closest<HTMLElement>('.tnode[data-fav]');
		if (row === null || rowsEl === undefined || !rowsEl.contains(row)) return;
		const id = row.dataset.id;
		if (id === undefined) return;
		drag = { id, x0: event.clientX, y0: event.clientY, started: false, to: -1, line: null };
		window.addEventListener('pointermove', onDragMove);
		window.addEventListener('pointerup', onDragUp);
		window.addEventListener('pointercancel', onDragCancel);
		window.addEventListener('keydown', onDragKey, true);
	}

	function onDragMove(event: PointerEvent): void {
		const current = drag;
		if (current === null) return;
		if (!current.started) {
			if (Math.hypot(event.clientX - current.x0, event.clientY - current.y0) < DRAG_START_PX) return;
			// Started: the line appears and the body takes the dragging tone (offidia favorites.js:32-34).
			const line = document.createElement('div');
			line.className = 'drop-line';
			document.body.append(line);
			document.body.classList.add('block-dragging');
			current.started = true;
			current.line = line;
		}
		const line = current.line;
		if (line === null) return; // only a started drag wears one, and a stopped press styles nothing
		// Offidia favorites.js:37-39: `k` the first row whose middle is below the pointer, the end past the last.
		const rows = favRows();
		let k = rows.findIndex((one) => {
			const b = one.getBoundingClientRect();
			return event.clientY < b.top + b.height / 2;
		});
		if (k < 0) k = rows.length;
		current.to = k;
		const ref = (rows[k] ?? rows[rows.length - 1]).getBoundingClientRect();
		Object.assign(line.style, {
			top: `${k < rows.length ? ref.top - 2 : ref.bottom - 2}px`,
			left: `${ref.left + 24}px`,
			width: `${Math.max(30, ref.width - 24)}px`
		});
	}

	/** The drag lets go: the listeners and the line go; a real drop asks the server for the new place. */
	function endDrag(drop: boolean): void {
		window.removeEventListener('pointermove', onDragMove);
		window.removeEventListener('pointerup', onDragUp);
		window.removeEventListener('pointercancel', onDragCancel);
		window.removeEventListener('keydown', onDragKey, true);
		const current = drag;
		drag = null;
		if (current === null || !current.started) return;
		dragEndedAt = Date.now();
		current.line?.remove();
		document.body.classList.remove('block-dragging');
		if (!drop || current.to < 0) return;
		// Offidia's `reorderFav`: the row's place now, the drop's place, and `dropAfter`'s answer — nothing
		// when the drop leaves the row where it stands.
		const ids = rows.map((one) => one.id);
		const from = ids.indexOf(current.id);
		if (from < 0) return;
		const after = dropAfter(ids, from, Math.min(current.to, ids.length));
		if (after !== undefined) void placeFavorite(current.id, after);
	}

	function onDragUp(): void {
		endDrag(true);
	}

	function onDragCancel(): void {
		endDrag(false);
	}

	/** Escape ends a started drag with nothing sent (offidia favorites.js:57). */
	function onDragKey(event: KeyboardEvent): void {
		const current = drag;
		if (event.key === 'Escape' && current !== null && current.started) {
			event.preventDefault();
			event.stopPropagation();
			endDrag(false);
		}
	}

	/** A click within `CLICK_GUARD_MS` of a drag's end is the drag's echo over a row's link, not a wish to
	 * open the page (offidia view-sidebar.js:52). */
	function swallowClickAfterDrag(event: MouseEvent): void {
		if (Date.now() - dragEndedAt > CLICK_GUARD_MS) return;
		event.preventDefault();
		event.stopPropagation();
	}

	/** A right-click on a row asks the tree for that page's menu (offidia's `onSideContext`); when the
	 * tree answers that it holds the page, the browser's own menu stays away. A page it does not hold
	 * keeps the browser's menu, as it stands today. */
	function onRowContextmenu(event: MouseEvent): void {
		const row =
			event.target instanceof Element ? event.target.closest<HTMLElement>('.tnode[data-fav]') : null;
		const id = row?.dataset.id;
		if (id === undefined) return;
		if (openRowMenu({ x: event.clientX, y: event.clientY }, id)) event.preventDefault();
	}

	onDestroy(() => endDrag(false));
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
			{m.side_section_favorites()}
			<span class="fold" class:shut={folded} aria-hidden="true"><ChevronDown size={14} /></span>
		</button>
		<span class="sl-a">
			<button
				type="button"
				title={m.side_open_library()}
				aria-label={m.side_open_library()}
				onclick={() => openLibrary('favorites')}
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
				onclick={(event) => openSectionMenu(event.currentTarget, 'favorites', shownKeys)}
			>
				<Ellipsis size={16} />
			</button>
		</span>
	</div>
	{#if !folded}
		<div
			class="fav-rows"
			role="presentation"
			bind:this={rowsEl}
			onpointerdown={onFavPointerDown}
			onclickcapture={swallowClickAfterDrag}
			oncontextmenu={onRowContextmenu}
		>
			{#each shown as row (row.id)}
				<div class="tnode" data-fav data-id={row.id}>
					{#if drawableIcon(row.icon) !== null}
						<span class="ti"><IconMark value={row.icon} /></span>
					{:else}
						<span class="ti default-icon"><FileText size={16} /></span>
					{/if}
					<!-- The title is the row's link, its `::after` stretched over the whole row; a started
					     drag swallows the click that follows, so the link carries no handle of its own. -->
					<a class="tt" href="/p/{row.id}" draggable="false">
						{row.title === '' ? m.editor_ph_title() : row.title}
					</a>
				</div>
			{/each}
		</div>
		{#if more > 0}
			<button type="button" class="side-more" title={m.side_open_library()} onclick={() => openLibrary('favorites')}>
				<span class="ti" aria-hidden="true"><Ellipsis size={16} /></span>
				<span class="tt">{m.side_more({ n: more })}</span>
			</button>
		{/if}
	{/if}
{/if}

<style>
	/* PageTree's head and tree row and RecentSection's copies of them: its styles are scoped to that
	   component, and the Favorites rows borrow the same look — offidia draws the sections from one markup. */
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

	/* One row, in the tree's look: 30px tall, muted, the title's link covering it. */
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

	/* The line at the edge a drop lands at and the dragging tone (PageTree's `.drop-line`, offidia
	   gutter-select.css:7): the drag places it in `document.body`, so it wears this rule globally. */
	:global(.drop-line) {
		position: fixed;
		z-index: 60;
		height: 4px;
		background: var(--accent);
		opacity: 0.6;
		border-radius: 2px;
		pointer-events: none;
	}
</style>
