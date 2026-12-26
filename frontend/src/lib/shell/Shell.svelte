<!--
	@component
	The app's frame, as offidia builds it: the sidebar at the left, the main area beside it, and inside the main area a
	46px head row and a scroll box holding whatever the route shows.

	The keys work here, all offidia's: Ctrl with the backslash key (Command on a Mac) shows or hides the sidebar,
	Ctrl+Shift+L switches the appearance. offidia takes Ctrl+Alt+L for the same flip as well, because Edge hands
	Ctrl+Shift+L to its own search-and-paste, so that one goes in with it. Ctrl+P (or Ctrl+K) opens the search
	dialog. Ctrl+[ and Ctrl+] walk the visit history wherever the focus is, and Ctrl+Shift+U opens the open page's
	parent — the tree query answers it from the cache, `places` for a row of a database or a page under one (D-052),
	which the breadcrumbs have asked already. Ctrl+Alt+N makes a new page as the sidebar's `+` does, and
	Ctrl+Alt+Shift+N opens the page shown in a new window.

	A hidden sidebar stays mounted, as offidia's does: the page tree keeps its scroll and what is expanded in it.
	The shell also holds the app's one menu, its one toast, and its one search, trash and Library dialogs,
	whose hosts stand outside the frame they open over. The topbar's right end holds the open page's ☆ star —
	filled while the page is a favourite — and its ⋯ menu, and only while a page offers one; left of the star, the
	open page's lock badge while its view puts one up (D-039). Between the
	toggle and the star the breadcrumbs show the open page's ancestors and itself, or *Tasks* on its page. Opening another page puts the
	scroll box back at its top. A template's page, and a page under one, has no star (D-050): no list of favourites
	shows a template. The shell holds the one Templates dialog too.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { Ellipsis, Lock, PanelLeft, Star } from '@lucide/svelte';
	import { goto } from '$app/navigation';
	import { onDestroy, untrack } from 'svelte';
	import { Button } from '@ui-sdk/svelte/button';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import type { Snippet } from 'svelte';
	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import { openTitle } from '#lib/collab/open-title.svelte';
	import { altGrText } from '#lib/editor/keys';
	import ExportDialog from '#lib/export/ExportDialog.svelte';
	import ImportDialog from '#lib/import/ImportDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { isSearchShortcut } from '#lib/search/search';
	import { openSearch } from '#lib/search/search-dialog.svelte';
	import SearchDialog from '#lib/search/SearchDialog.svelte';
	import { templatesOptions } from '#lib/templates/actions';
	import TemplatesDialog from '#lib/templates/TemplatesDialog.svelte';
	import { templateOf } from '#lib/templates/templates';
	import { rowTemplateIn } from '#lib/database/row-templates';
	import { theme } from '#lib/theme/theme.svelte';
	import { menuState } from '#lib/ui/menu-state.svelte';
	import MenuHost from '#lib/ui/MenuHost.svelte';
	import ToastHost from '#lib/ui/ToastHost.svelte';
	import Breadcrumbs from './Breadcrumbs.svelte';
	import LibraryDialog from './LibraryDialog.svelte';
	import MembersDialog from './MembersDialog.svelte';
	import Sidebar from './Sidebar.svelte';
	import ShortcutHelp from './ShortcutHelp.svelte';
	import TrashDialog from './TrashDialog.svelte';
	import { favoritesQuery, setFavorite } from './favorites.svelte';
	import { inboxPanel } from './inbox.svelte';
	import { newPageFromKeys } from './new-page';
	import { openPageMenu, pageMenu } from './page-menu.svelte';
	import { pageLock } from './page-lock.svelte';
	import { placeOutside } from './places.svelte';
	import RowPanel from './RowPanel.svelte';
	import { panelRoom, panelRow, panelShown } from './row-panel.svelte';
	import { PEEK_EDGE, PEEK_IN_MS, PEEK_OUT_MS, sidebar } from './sidebar.svelte';
	import { closeShortcutHelp, openShortcutHelp, shortcutHelp } from './shortcut-help.svelte';

	let { children }: { children: Snippet } = $props();

	// Reads the sidebar's tree query from the cache — no query of its own, no refetch.
	const queryClient = useQueryClient();

	// The open page's favourite state, from the one favourites cache the sidebar's section and the tree's
	// menu read; the star stands only while a page is open, and disabled until that cache answers.
	const openId = $derived(page.params.id ?? null);
	const favs = createQuery(() => favoritesQuery());
	const isFav = $derived(openId !== null && (favs.data ?? []).some((one) => one.id === openId));
	// A template's page stands outside every list of favourites (D-050): it offers no star; nor does a row template, nor a
	// page under one, which `places` tells (D-060).
	const templates = createQuery(() => templatesOptions());
	const treeAnswer = createQuery(() => api.pagesservice.tree.queryOptions());
	const inRowTemplate = $derived.by(() => {
		if (openId === null) return false;
		const place = placeOutside(openId, treeAnswer.data, templates.data);
		return place !== undefined && place !== null && rowTemplateIn(place.page, place.above) !== null;
	});
	const starred = $derived(openId !== null && templateOf(templates.data, openId) === null && !inRowTemplate);

	/** The scroll box the route's page shows in. */
	let scrollerEl = $state<HTMLDivElement | null>(null);

	// offidia's `go` (nav.js:24): every page opens at its top. The window is not what scrolls here, so the
	// router's own reset never reaches the page; a hash move on the same page keeps its place.
	$effect(() => {
		void openId;
		const el = untrack(() => scrollerEl);
		if (el !== null) el.scrollTop = 0;
	});

	/** The row the address opens beside the page. */
	const askedRow = $derived(openId === null ? null : panelRow(page.url));
	/** The row the side panel shows: the one asked, when there is room for it as the address comes. A window made narrow
	 * later keeps its panel: taken down with no navigation, it would take what is typed in it and not stored along. */
	const shownRow = $derived(askedRow !== null && panelRoom() ? askedRow : null);
	$effect.pre(() => {
		panelShown.database = shownRow === null ? null : openId;
		panelShown.row = shownRow;
	});
	// An address with a row met where the panel has no room goes to the row's page, in its place.
	$effect(() => {
		const row = askedRow;
		if (row !== null && shownRow === null) void goto(`/p/${encodeURIComponent(row)}`, { replace: true });
	});

	/** The topbar button's look, the ⋯ and the star's alike; `ml-auto` rides the lock badge while it stands, else the
	 * star while it stands, and the ⋯ alone when neither does, so the right-hand group keeps together at the end of
	 * the bar. */
	const topbarButton =
		'grid h-[28px] w-[30px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--fg)] hover:bg-[color:var(--hover)]';

	/** The modifier as offidia's shortcut labels write it: `⌘\\` on a Mac, `Ctrl+\\` elsewhere. */
	function modifierPrefix(): string {
		const hardware = navigator.platform || navigator.userAgent;
		return /Mac|iPhone|iPad/i.test(hardware) ? '⌘' : 'Ctrl+';
	}

	const sidebarLabel = m.shell_sidebar_toggle({ mod: modifierPrefix() });

	let peekIn: ReturnType<typeof setTimeout> | undefined;
	let peekOut: ReturnType<typeof setTimeout> | undefined;
	/**
	 * offidia's `SP.block`: a sidebar just put away does not peek out again under a pointer that never left
	 * the edge or the toggle since — it would float back while sliding out. Set by every collapse, wherever
	 * it came from; let go by the first move outside the peek's zone.
	 */
	let peekBlocked = false;
	let wasOpen = sidebar.open;
	$effect(() => {
		const open = sidebar.open;
		if (wasOpen && !open) peekBlocked = true;
		wasOpen = open;
	});

	function cancelPeekIn(): void {
		clearTimeout(peekIn);
		peekIn = undefined;
	}

	function cancelPeekOut(): void {
		clearTimeout(peekOut);
		peekOut = undefined;
	}

	function toggleSidebar(): void {
		cancelPeekIn();
		cancelPeekOut();
		sidebar.toggle();
	}

	/** offidia's `openPageWindow` (ui-page-menu.js:32-35): this address, without a block's hash, in a window of this
	 * one's size, 32px down and right of it. */
	function openThisInNewWindow(): void {
		const at = (n: number): number => Math.max(0, Math.round(n));
		const features = `noopener,popup,width=${at(window.innerWidth)},height=${at(window.innerHeight)},left=${at(window.screenX + 32)},top=${at(window.screenY + 32)}`;
		window.open(`${location.origin}${location.pathname}`, '_blank', features);
	}

	function onResize(): void {
		cancelPeekIn();
		cancelPeekOut();
	}

	function peekLater(): void {
		if (peekOut !== undefined) return;
		peekOut = setTimeout(() => {
			peekOut = undefined;
			if (!sidebar.peeking) return;
			if (menuState.open || inboxPanel.open || document.body.classList.contains('side-resizing')) peekLater();
			else sidebar.setPeeking(false);
		}, PEEK_OUT_MS);
	}

	function onPointerMove(event: PointerEvent): void {
		if (event.pointerType !== 'mouse' || sidebar.open || sidebar.narrow) {
			cancelPeekIn();
			return;
		}
		const target = event.target instanceof Element ? event.target : null;
		const onToggle = target?.closest('[data-sidebar-toggle]') !== null && target !== null;
		const inside = sidebar.peeking && target?.closest('.sidebar') !== null && target !== null;
		if (!onToggle && event.clientX > PEEK_EDGE && !inside) {
			peekBlocked = false;
			cancelPeekIn();
			if (sidebar.peeking) peekLater();
			return;
		}
		cancelPeekOut();
		if (sidebar.peeking || peekBlocked) return;
		if (onToggle) {
			cancelPeekIn();
			sidebar.setPeeking(true);
		} else if (peekIn === undefined) {
			peekIn = setTimeout(() => {
				peekIn = undefined;
				sidebar.setPeeking(true);
			}, PEEK_IN_MS);
		}
	}

	function onWindowOut(event: MouseEvent): void {
		if (event.relatedTarget !== null) return;
		cancelPeekIn();
		if (sidebar.peeking) peekLater();
	}

	function onMainPress(event: PointerEvent): void {
		if (!sidebar.narrow || !sidebar.open) return;
		if (event.target instanceof Element && event.target.closest('[data-sidebar-toggle]')) return;
		event.preventDefault();
		event.stopPropagation();
		sidebar.setOpen(false);
	}

	onDestroy(() => {
		cancelPeekIn();
		cancelPeekOut();
		sidebar.setPeeking(false);
	});

	/**
	 * The open page's parent, as the cached tree answer knows it, or `places` for a page standing outside the tree and
	 * the templates (a row: its database): `null` when no page is open, the tree has not answered yet, the page is
	 * in none of them, or it stands at the top level.
	 */
	function openPageParentId(): string | null {
		const id = openTitle.id;
		if (id === null) return null;
		const pages = queryClient.getQueryData<Page[]>(api.pagesservice.tree.queryKey());
		if (pages === undefined) return null;
		const here = pages.find((one) => one.id === id);
		if (here !== undefined) return here.parent_id ?? null;
		const place = placeOutside(id, pages, templates.data);
		if (place === undefined || place === null || !place.standing) return null;
		return place.page.parent_id ?? null;
	}

	/** Ctrl+Shift+/ (offidia's shortcuts.js) opens and closes the shortcut help. It listens in the capture phase: the
	 * editor's Ctrl+/ (the block command) would otherwise take the same key with Shift held. */
	function onHelpKey(event: KeyboardEvent): void {
		if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.code !== 'Slash') return;
		event.preventDefault();
		event.stopPropagation();
		commitComposition(event);
		if (shortcutHelp.open) closeShortcutHelp();
		else openShortcutHelp();
	}

	// A global key pressed mid-composition commits the composed text first, as offidia's shortcuts.js:16-21 does:
	// the editable is blurred, so its IME hands the text over before the key acts. Every global key that is taken
	// calls `commitComposition`.
	let composing: EventTarget | null = null;
	function onCompositionStart(event: CompositionEvent): void {
		composing = event.target;
	}
	function onCompositionEnd(event: CompositionEvent): void {
		if (composing === event.target) composing = null;
	}
	function commitComposition(event: KeyboardEvent): void {
		const active = document.activeElement;
		if ((event.isComposing || event.keyCode === 229 || composing === active) && active instanceof HTMLElement && active.isContentEditable) {
			active.blur();
			composing = null;
		}
	}

	/**
	 * offidia's global keys. With Shift the letter is read off the physical key, so a keyboard layout cannot change
	 * what was pressed. With Alt it must be the plain letter itself: where AltGr arrives as Ctrl+Alt, the same key may
	 * type a character of its own (Polish `ł`), and that is typing, not a shortcut.
	 */
	function onWindowKeydown(event: KeyboardEvent): void {
		// offidia's events.js:54 — Ctrl/Cmd+P always, Ctrl/Cmd+K while nobody took the key; the print
		// dialog Ctrl+P would open is prevented, as offidia and Notion do.
		if (isSearchShortcut(event)) {
			event.preventDefault();
			if ((event.key ?? '').toLowerCase() === 'p' || event.code === 'KeyP') commitComposition(event);
			openSearch();
			return;
		}
		const mod = event.ctrlKey || event.metaKey;
		if (!mod) return;
		// offidia's shortcuts.js:31-32 — the browser keeps Ctrl+N and Ctrl+Shift+N (a new window, a private one), so
		// Alt rides with them: Ctrl+Alt+N is the sidebar's new page, Ctrl+Alt+Shift+N this page in a new window. The
		// physical key is read; an AltGr that types a character is typing (`altGrText`).
		if (event.altKey && event.code === 'KeyN' && !altGrText(event)) {
			if (event.shiftKey) {
				event.preventDefault();
				commitComposition(event);
				openThisInNewWindow();
				return;
			}
			const taken = newPageFromKeys();
			if (!taken) return;
			event.preventDefault();
			commitComposition(event);
			if (sidebar.narrow) sidebar.setOpen(false);
			return;
		}
		const key = (event.key ?? '').toLowerCase();
		if (key === '\\' && !event.altKey) {
			event.preventDefault();
			commitComposition(event);
			toggleSidebar();
			return;
		}
		// offidia's shortcuts.js:23 — Ctrl+[ and Ctrl+] walk the visit history wherever the focus is
		// (Notion has the same keys).
		if (!event.altKey && !event.shiftKey && (event.code === 'BracketLeft' || key === '[')) {
			event.preventDefault();
			commitComposition(event);
			history.back();
			return;
		}
		if (!event.altKey && !event.shiftKey && (event.code === 'BracketRight' || key === ']')) {
			event.preventDefault();
			commitComposition(event);
			history.forward();
			return;
		}
		// offidia's shortcuts.js:24 — Ctrl+Shift+U opens the open page's parent. With no parent known
		// (no page open, a top-level page, the tree still on its way) the key is not taken.
		if (event.shiftKey && !event.altKey && (event.code === 'KeyU' || key === 'u')) {
			const parentId = openPageParentId();
			if (parentId !== null) {
				event.preventDefault();
				commitComposition(event);
				void goto(`/p/${parentId}`);
			}
			return;
		}
		const withShift = event.shiftKey && !event.altKey && (event.code === 'KeyL' || key === 'l');
		const withAlt = event.altKey && !event.shiftKey && key === 'l';
		if (withShift || withAlt) {
			event.preventDefault();
			commitComposition(event);
			theme.toggle();
		}
	}

	/** The topbar's ⋯: the open page's entries, built now, under the button. */
	function onPageMore(event: MouseEvent): void {
		const entries = pageMenu.entries;
		const anchor = event.currentTarget;
		if (entries === null || !(anchor instanceof HTMLElement)) return;
		openPageMenu(anchor, entries());
	}
</script>

<svelte:window onkeydowncapture={onHelpKey} onkeydown={onWindowKeydown} oncompositionstart={onCompositionStart} oncompositionend={onCompositionEnd} onpointermove={onPointerMove} onmouseout={onWindowOut} onresize={onResize} />

<div id="app">
	<Sidebar hidden={!sidebar.open} />
	<main class="main" class:side-hidden={!sidebar.open} onpointerdowncapture={onMainPress}>
		<div class="topbar">
			<!-- The button floats over the sidebar's head row and the main area alike, offidia's side-toggle. A
			     `@ui-sdk/svelte` part takes its look from utilities: a class named in this file's own style would say
			     nothing to an element another component renders. -->
			<Button
				class="fixed top-[9px] left-[10px] z-[41] grid h-[28px] w-[30px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--fg)] hover:bg-[color:var(--hover)]"
				onclick={toggleSidebar}
				title={sidebarLabel}
				aria-label={sidebarLabel}
				aria-expanded={sidebar.open}
				data-sidebar-toggle
			>
				<PanelLeft size={18} />
			</Button>
			<Breadcrumbs />
			{#if pageLock.badge !== null}
				{@const badge = pageLock.badge}
				<!-- The lock badge (offidia's `lock-badge`): the page is locked, a click unlocks; just unlocked from here, a
				     click locks it again. -->
				<button
					type="button"
					class="lock-badge ml-auto"
					title={badge.relock ? m.page_lock_again_hint() : m.page_unlock_hint()}
					onclick={badge.click}
					data-lock-badge
				>
					<Lock size={13} aria-hidden="true" />{badge.relock ? m.page_lock_again() : m.page_locked()}
				</button>
			{/if}
			{#if openId !== null && starred}
				<!-- The open page's favourite star (offidia's `favBtn`): filled while the page is one of the
				     member's favourites, disabled until the favourites list answers. -->
				<Button
					class={pageLock.badge === null ? `ml-auto ${topbarButton}` : topbarButton}
					onclick={() => void setFavorite(openId, !isFav)}
					title={isFav ? m.shell_favorite_remove() : m.shell_favorite_add()}
					aria-label={isFav ? m.shell_favorite_remove() : m.shell_favorite_add()}
					aria-pressed={isFav}
					disabled={favs.data === undefined}
					data-page-favorite
				>
					<Star size={18} fill={isFav ? 'currentColor' : 'none'} />
				</Button>
			{/if}
			{#if pageMenu.entries !== null}
				<Button
					class={!starred && pageLock.badge === null ? `ml-auto ${topbarButton}` : topbarButton}
					onclick={onPageMore}
					title={m.shell_page_more()}
					aria-label={m.shell_page_more()}
					aria-haspopup="menu"
					data-page-more
				>
					<Ellipsis size={18} />
				</Button>
			{/if}
		</div>
		<!-- The route's page and, beside it, the row its address opens in the side panel. -->
		<div class="split">
			<div class="scroller" bind:this={scrollerEl} data-page-scroller>
				{@render children()}
			</div>
			{#if shownRow !== null && openId !== null}
				<RowPanel row={shownRow} database={openId} />
			{/if}
		</div>
	</main>
</div>

<MenuHost />
<ToastHost />
<SearchDialog />
<TrashDialog />
<TemplatesDialog />
<LibraryDialog />
<ShortcutHelp />
<MembersDialog />
<ExportDialog />
<ImportDialog />

<style>
	/* offidia's main.css: the main area takes the rest of the row and is never squeezed below its own content. */
	.main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		position: relative;
	}

	.topbar {
		height: 46px;
		flex: none;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 0 10px;
		font-size: 14px;
		user-select: none;
	}

	/* offidia's `.lock-badge` (page-look.css): a quiet word with its padlock, a ground only under the pointer. */
	.lock-badge {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: none;
		padding: 3px 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		font-size: 13px;
		white-space: nowrap;
		cursor: pointer;
	}

	.lock-badge:hover {
		background: var(--hover);
	}

	/* With the sidebar gone, the head row keeps its left 46px clear of the button that floats there. */
	.main.side-hidden .topbar {
		padding-left: 46px;
	}

	/* The page and the side panel beside it share the rest of the main area's height. */
	.split {
		flex: 1;
		min-height: 0;
		display: flex;
		position: relative;
	}

	/* The scroll box is a stacking context of its own. offidia's note: without it, a block-level composited video or
	   iframe can paint over the sidebar and its peeking cover in some browsers. */
	.scroller {
		flex: 1;
		min-width: 0;
		overflow: auto;
		position: relative;
		isolation: isolate;
	}

	/* offidia's narrow screen: the sidebar lies over the page, and the page behind it is dimmed. */
	@media (max-width: 760px) {
		.main:not(.side-hidden)::after {
			content: '';
			position: absolute;
			inset: 0;
			z-index: 39;
			background: rgba(15, 15, 15, 0.35);
		}
	}

	@media print {
		.topbar {
			display: none;
		}

		.split {
			display: block;
		}

		.scroller {
			overflow: visible;
		}

		/* Everything that frames the page goes: the sidebar hides under its own print rule
		   (Sidebar.svelte); the block gutter, the format bar, the menu and the toast belong to other
		   components, so they are reached globally by the classes those components already wear. */
		:global(.gutter),
		:global(.fmtbar),
		:global(.menu[data-slot='menu-content']),
		:global(.toast-region) {
			display: none;
		}
	}
</style>
