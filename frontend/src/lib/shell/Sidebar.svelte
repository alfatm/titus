<!--
	@component
	The left column, as offidia's sidebar: its own tone edged by a hairline, a head row at the top that stands where the
	fixed sidebar button of `Shell.svelte` sits and holds the member's Inbox (D-036), a scrolling middle that holds the page tree, and the workspace name
	at the bottom, over a hairline of its own.

	The middle holds the three sections in this browser's order (`side-sections.svelte.ts`), a hidden one
	not at all: the member's favourite pages in their own order, in `FavoritesSection` (reordered by
	dragging its rows), the member's recent pages, in `RecentSection`, and the *Pages* head and its rows,
	in `PageTree` — Favorites, Recent, Pages until the member moves them. Each head's menu moves its
	section among the shown ones: not hidden, and with rows to show (an empty Favorites or Recent hides
	with its head). A hidden Pages keeps its tree mounted, drawing nothing: the Favorites and Recent rows'
	page menu is that tree's. The buttons at the foot are the
	trash door, the member's sign-out and the appearance flip, offidia's theme switch; the ⋯ menu that carries
	them in offidia opens from the workspace name for theme and shortcut help, the members and the page templates. The name shows the server's version as a
	hover tip once the query answers; while the answer is unknown or failed it carries none — a missing version
	is not worth a broken corner.

	The member row above the workspace belongs to the session gate: the sidebar under it shows who is signed in,
	and a sign-out POST ends that session at the server. The row follows the gate's latest answer, and drops out
	for the moment sign-out clears the cache while the gate takes the page down.

	The Search item under the head row opens the search dialog, offidia's `side-btn`; its key hint is the
	shell's Ctrl+P. The Library item under it opens the Library dialog — the whole of each section in
	one dialog, offidia's library.js. The Tasks item under that is a link to `/tasks` (D-046), marked while that page
	stands.

	The strip over the right border is offidia's `.side-rz`: drag it to set the width, press it without dragging
	to close the sidebar, or drive the same width from the keyboard once it has focus.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { Library, ListTodo, LogOut, Moon, Search, Sun, Trash2 } from '@lucide/svelte';
	import { Button } from '@ui-sdk/svelte/button';
	import type { ComponentProps } from 'svelte';
	import type { TooltipTrigger } from '@ui-sdk/svelte/tooltip';
	import { api } from '#lib/api';
	import { DRAWER, reducedMotion } from '#lib/editor/motion';
	import { openImport } from '#lib/import/import-dialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale, locales, setLocale } from '#lib/paraglide/runtime.js';
	import { openSearch } from '#lib/search/search-dialog.svelte';
	import { openTemplates } from '#lib/templates/templates-dialog.svelte';
	import { useMember } from '#lib/session/session.svelte';
	import { anyUnsaved } from '#lib/session/unsaved';
	import { tasksView } from '#lib/tasks/tasks.svelte';
	import { theme } from '#lib/theme/theme.svelte';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';
	import Tip from '#lib/ui/Tip.svelte';
	import FavoritesSection from './FavoritesSection.svelte';
	import InboxButton from './InboxButton.svelte';
	import PageTree from './PageTree.svelte';
	import RecentSection from './RecentSection.svelte';
	import { favoritesQuery } from './favorites.svelte';
	import { openLibrary } from './library-dialog.svelte';
	import { openMembers } from './members-dialog.svelte';
	import { clampWidth, SIDE_MIN, SIDE_SHUT, sideMax, sidebar } from './sidebar.svelte';
	import { openShortcutHelp } from './shortcut-help.svelte';
	import { RECENT_READ, sideSections } from './side-sections.svelte';
	import type { SectionKey } from './side-sections.svelte';
	import { shortcutLabel as helpShortcutLabel } from './shortcuts';
	import { openTrash } from './trash-dialog.svelte';

	/** The trigger props `Tip` hands its snippet; the workspace name spreads them onto its button. */
	type TipTriggerProps = Parameters<NonNullable<ComponentProps<typeof TooltipTrigger>['render']>>[0]['props'];

	let { hidden = false }: { hidden?: boolean } = $props();

	let dark = $derived(theme.current === 'dark');
	let switchLabel = $derived(dark ? m.shell_theme_switch_light() : m.shell_theme_switch_dark());

	// The context is only readable while the component initialises; its `member` is read where it renders, so a
	// refetched name or picture shows.
	const session = useMember();
	let member = $derived(session.member);
	// The first character, a whole emoji included; a blank name still shows a mark rather than an empty circle.
	let initial = $derived(Array.from(member?.name.trim() ?? '')[0]?.toUpperCase() ?? '?');
	// A picture that fails to load gives way to the initial, not a broken image; a new address gets its own try.
	let failedPicture = $state<string | null | undefined>();

	// The public answer of the instance this shell runs against; a failed query leaves `data` unset, which is the
	// same look as "not answered yet": no tip.
	const instance = createQuery(() => api.instanceservice.info.queryOptions());
	let versionTitle = $derived(
		instance.data ? m.shell_workspace_version({ version: instance.data.version }) : undefined
	);

	const queryClient = useQueryClient();

	// The sections a head's *Move up* and *Move down* walk (offidia's `shown`): not hidden, and with rows to
	// show — the same two answers the sections read, Recent with the open page left out as it leaves it.
	const favs = createQuery(() => favoritesQuery());
	const recent = createQuery(() => api.recentservice.list.queryOptions({ limit: RECENT_READ }));
	const shownKeys: SectionKey[] = $derived.by(() => {
		const openId = page.params.id ?? null;
		const hasRows: Record<SectionKey, boolean> = {
			favorites: (favs.data ?? []).length > 0,
			recent: (recent.data ?? []).some((one) => one.page.id !== openId),
			pages: true
		};
		return sideSections.order.filter((key) => !sideSections.hidden(key) && hasRows[key]);
	});

	/** The locales each name their own tongue with, offidia's `UI_LANGS`: these words never translate. */
	const LANGUAGE_NAMES: Record<(typeof locales)[number], string> = { en: 'English', ru: 'Русский' };

	function openWorkspaceMenu(event: MouseEvent): void {
		const anchor = event.currentTarget;
		if (!(anchor instanceof HTMLElement)) return;
		openMenu(anchor, [
			{ label: m.shell_theme(), submenu: [
				{ label: m.shell_theme_system(), checked: theme.choice === 'system', action: () => theme.choose('system') },
				{ label: m.shell_theme_light(), checked: theme.choice === 'light', action: () => theme.choose('light') },
				{ label: m.shell_theme_dark(), checked: theme.choice === 'dark', action: () => theme.choose('dark') }
			] },
			// The choice the `localStorage` strategy keeps in this browser; `setLocale` reloads by default,
			// which is what re-renders every string and re-runs the layout's `document.documentElement.lang`.
			{ label: m.shell_language(), submenu: locales.map((one) => ({
				label: LANGUAGE_NAMES[one],
				checked: getLocale() === one,
				action: () => setLocale(one)
			})) },
			{ label: m.import_menu(), action: () => openImport(page.params.id ?? null) },
			{ label: m.shortcuts_title(), hint: helpShortcutLabel('Ctrl+Shift+/'), action: openShortcutHelp },
			{ label: m.shell_members(), action: openMembers },
			{ label: m.tpl_menu(), action: () => openTemplates() }
		]);
	}

	/**
	 * End the session at the server, forget everything it answered, and stand at the sign-in page. The bare
	 * `fetch` is the one the page is on: same origin, credentials default — the session cookie rides along, and
	 * that is what lets the server delete the session this browser belongs to.
	 *
	 * Sign-out is a teardown the page cannot survive with an unsaved edit, so when the tab holds one it asks
	 * first and stays put on a "no". A failed sign-out says nothing and changes nothing: the session is
	 * probably still live, the member is who they were, and the button is where they left it — trying again
	 * needs no explaining.
	 */
	async function signOut(): Promise<void> {
		const unsaved = anyUnsaved();
		if (unsaved) {
			const leave = confirm(m.signout_unsaved_confirm());
			if (!leave) return;
		}
		try {
			const response = await fetch('/v1/auth/sign-out', { method: 'POST' });
			if (!response.ok) {
				// Nothing for the member to act on, but a trace for whoever looks: a 403 here usually means the
				// page's origin is not the one the server is configured with.
				console.warn(`sign-out refused: ${response.status}`);
				return;
			}
		} catch {
			return;
		}
		queryClient.clear();
		void goto('/sign-in');
	}

	// The width the aside wears: the store's, or the one the live drag is showing. Only the release hands a
	// width to the store, so a drag that ends closed leaves the stored one at its pre-drag value — the sidebar
	// reopens as wide as it was, not at the hair's-breadth width it had the moment before it shut.
	let dragWidth = $state<number | null>(null);
	let shownWidth = $derived(dragWidth ?? sidebar.width);
	let peekLeaving = $state(false);
	let wasPeeking = false;
	let peekLeavingTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const peeking = sidebar.peeking;
		const hidden = !sidebar.open && !sidebar.narrow;
		clearTimeout(peekLeavingTimer);
		if (wasPeeking && !peeking && hidden) {
			peekLeaving = true;
			peekLeavingTimer = setTimeout(() => { peekLeaving = false; }, 180);
		} else peekLeaving = false;
		wasPeeking = peeking;
	});

	// offidia's `moSide` (motion.js:516-538): the docked sidebar leaves and returns by its own left
	// margin over 340ms `DRAWER`, and the page reflows with it. While it slides out it stays drawn
	// under `side-leaving` and hides as today when the slide is through; a toggle mid-slide takes
	// up the running animation's place and continues from there. The peek docks in place, the
	// narrow overlay needs no room, and reduced motion takes the slide away.
	let asideEl = $state<HTMLElement | null>(null);
	let sideLeaving = $state(false);
	let sideSlide: Animation | null = null;
	/** What the pass before this one saw; null until the first, so the first render never slides. */
	let sideWas: { hidden: boolean; peeking: boolean } | null = null;
	/** The margin the slide on its way in starts from: the running one's place, or fully away. */
	let sideFrom: string | null = null;
	/** The margin the pending slide ends at; null stands for no slide in this update. */
	let sideTo: string | null = null;

	$effect.pre(() => {
		const el = asideEl;
		const was = sideWas;
		sideWas = { hidden, peeking: sidebar.peeking };
		if (el === null || was === null || was.hidden === hidden) return;
		sideFrom = sideSlide === null ? null : getComputedStyle(el).marginLeft;
		if (sideSlide !== null) {
			sideSlide.cancel();
			sideSlide = null;
		}
		if (sidebar.narrow || was.peeking || reducedMotion()) {
			sideLeaving = false;
			sideTo = null;
			return;
		}
		sideLeaving = hidden;
		sideTo = hidden ? `${-shownWidth}px` : '0px';
	});
	$effect(() => {
		const el = asideEl;
		const to = sideTo;
		sideTo = null;
		if (el === null || to === null) return;
		const from = sideFrom ?? (hidden ? '0px' : `-${shownWidth}px`);
		sideSlide = el.animate([{ marginLeft: from }, { marginLeft: to }], { duration: 340, easing: DRAWER });
		const leaving = sideLeaving;
		sideSlide.finished.then(
			() => {
				sideSlide = null;
				// Out of the way at last: the aside hides the way it always did.
				if (leaving) sideLeaving = false;
			},
			() => {
				/* Superseded by a toggle mid-slide; that slide owns the state now. */
			}
		);
	});

	/** Detaches the window listeners of the press being tracked; null when no press stands. `onDestroy` uses it. */
	let endRz: (() => void) | null = null;

	/**
	 * offidia's `sideRzDown` (view-shell.js:195-216): a left press on the handle tracks the pointer across the
	 * window. Moves under 3px are not a drag; once one starts, `document.body` wears `side-resizing` until the
	 * release. Wanted widths under SIDE_SHUT put the sidebar away, and back over them in the same drag open it
	 * again; anything else follows `clampWidth`. The release decides what was asked: a press that never dragged
	 * closes the sidebar, a drag that ends closed stores nothing, and a drag that ends open keeps its width.
	 * The handle captures the pointer, so a release outside the window still ends the drag; a `pointercancel`
	 * ends it as a release would, and a second press while one runs ends the first before it starts.
	 */
	function sideRzDown(event: PointerEvent): void {
		if (event.button !== 0) return;
		event.preventDefault();
		if (endRz !== null) endRz();
		const handle = event.currentTarget;
		if (handle instanceof Element) {
			try {
				handle.setPointerCapture(event.pointerId);
			} catch {
				/* A pointer already gone has nothing to capture; the window's listeners still see its end. */
			}
		}
		const x0 = event.clientX;
		const w0 = sidebar.width;
		let nw = w0;
		let moved = false;

		const move = (ev: PointerEvent): void => {
			const want = w0 + ev.clientX - x0;
			if (!moved) {
				if (Math.abs(want - w0) < 3) return;
				moved = true;
				document.body.classList.add('side-resizing');
			}
			if (want < SIDE_SHUT) {
				if (sidebar.open) sidebar.setOpen(false);
				return;
			}
			if (!sidebar.open) sidebar.setOpen(true);
			nw = clampWidth(want, window.innerWidth);
			dragWidth = nw;
		};
		const up = (ev: PointerEvent): void => {
			stop();
			if (!moved) {
				// A press alone is offidia's click-to-close on the handle; a cancelled press closes nothing.
				if (ev.type === 'pointerup') sidebar.setOpen(false);
				return;
			}
			// Ended closed: the width keeps its pre-drag value — nothing is stored.
			if (!sidebar.open) return;
			if (nw !== w0) sidebar.setWidth(nw);
		};
		const stop = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			document.body.classList.remove('side-resizing');
			dragWidth = null;
			endRz = null;
		};
		endRz = stop;
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
	}

	/** Keys on the focused handle: the arrows walk 10px, Home and End go to the bounds; each stores at once. */
	function sideRzKey(event: KeyboardEvent): void {
		let want: number;
		if (event.key === 'ArrowLeft') want = sidebar.width - 10;
		else if (event.key === 'ArrowRight') want = sidebar.width + 10;
		else if (event.key === 'Home') want = SIDE_MIN;
		else if (event.key === 'End') want = sideMax(window.innerWidth);
		else return;
		event.preventDefault();
		sidebar.setWidth(clampWidth(want, window.innerWidth));
	}

	/** *Tasks* is a link the router follows; on a narrow window a plain press puts the floating sidebar away too. */
	function onTasksClick(event: MouseEvent): void {
		if (!sidebar.narrow || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		sidebar.setOpen(false);
	}

	function onRowClick(event: MouseEvent): void {
		if (!sidebar.narrow || event.defaultPrevented || event.button !== 0 ||
			event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		if (event.target instanceof Element && event.target.closest('.tnode a.tt')) sidebar.setOpen(false);
	}

	onDestroy(() => {
		if (endRz !== null) endRz();
		clearTimeout(peekLeavingTimer);
		sideSlide?.cancel();
		sideSlide = null;
	});
</script>

<aside
	class="sidebar"
	class:hidden
	class:side-leaving={sideLeaving}
	class:peeking={sidebar.peeking}
	class:peek-leaving={peekLeaving}
	aria-label={m.shell_sidebar_label()}
	style={`--side-w: ${shownWidth}px`}
	bind:this={asideEl}
>
	<div class="side-header"><InboxButton /></div>
	<button type="button" class="side-btn" onclick={() => openSearch()}>
		<span class="si" aria-hidden="true"><Search size={17} /></span>
		<span class="sl">{m.search_open()}</span>
		<span class="sk">{shortcutLabel('Ctrl+P', isApplePlatform())}</span>
	</button>
	<button type="button" class="side-btn" onclick={() => openLibrary()}>
		<span class="si" aria-hidden="true"><Library size={17} /></span>
		<span class="sl">{m.library_open()}</span>
	</button>
	<a href="/tasks" class="side-btn" aria-current={tasksView.shown ? 'page' : undefined} onclick={onTasksClick}>
		<span class="si" aria-hidden="true"><ListTodo size={17} /></span>
		<span class="sl">{m.tasks_title()}</span>
	</a>
	<div class="side-scroll" role="presentation" onclick={onRowClick}>
		{#each sideSections.order as key (key)}
			{#if !sideSections.hidden(key)}
				{#if key === 'favorites'}
					<FavoritesSection {shownKeys} />
				{:else if key === 'recent'}
					<RecentSection {shownKeys} />
				{:else}
					<PageTree {shownKeys} />
				{/if}
			{/if}
		{/each}
		{#if sideSections.hidden('pages')}
			<!-- The hidden Pages section draws nothing, but its tree still opens the page menu the Favorites
			     and Recent rows ask for, with *Rename* and *Move to…* in it. -->
			<PageTree {shownKeys} headless />
		{/if}
	</div>
	{#if member}
		<div class="member">
			{#if member.picture_url && member.picture_url !== failedPicture}
				<img
					class="avatar"
					src={member.picture_url}
					alt=""
					referrerpolicy="no-referrer"
					onerror={() => (failedPicture = member?.picture_url)}
				/>
			{:else}
				<span class="avatar initial" aria-hidden="true">{initial}</span>
			{/if}
			<span class="member-name">{member.name}</span>
			<div class="ws-actions">
				<Button
					class="grid h-7 w-[26px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)]"
					onclick={() => void signOut()}
					title={m.shell_sign_out()}
					aria-label={m.shell_sign_out()}
				>
					<LogOut size={16} />
				</Button>
			</div>
		</div>
	{/if}
	<div class="ws">
		{#if versionTitle !== undefined}
			<Tip text={versionTitle} trigger={wsName} />
		{:else}
			<button type="button" class="ws-name" aria-haspopup="menu" onclick={openWorkspaceMenu}>{m.shell_workspace_name()}</button>
		{/if}
		<div class="ws-actions">
			<Button
				class="grid h-7 w-[26px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)]"
				onclick={() => openTrash()}
				title={m.trash_open()}
				aria-label={m.trash_open()}
			>
				<Trash2 size={16} />
			</Button>
			<Button
				class="grid h-7 w-[26px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)]"
				onclick={() => theme.toggle()}
				title={switchLabel}
				aria-label={switchLabel}
			>
				{#if dark}
					<Sun size={16} />
				{:else}
					<Moon size={16} />
				{/if}
			</Button>
		</div>
	</div>
	<!-- A focusable `separator` carrying values is interactive — a slider on the border, which is what
	     the two a11y rules below read as a plain `div`. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="side-rz"
		role="separator"
		aria-orientation="vertical"
		aria-label={m.shell_sidebar_width()}
		aria-valuemin={SIDE_MIN}
		aria-valuemax={sideMax(innerWidth)}
		aria-valuenow={shownWidth}
		title={m.shell_sidebar_width_hint()}
		tabindex="0"
		onpointerdown={sideRzDown}
		onkeydown={sideRzKey}
	></div>
</aside>

{#snippet wsName(props: TipTriggerProps)}
	<button {...props} type="button" class="ws-name" aria-haspopup="menu" onclick={openWorkspaceMenu}>{m.shell_workspace_name()}</button>
{/snippet}

<style>
	/* offidia's css/sidebar.css, the rules this column lives by. */
	.sidebar {
		position: relative;
		width: var(--side-w, 250px);
		flex: none;
		background: var(--side);
		border-right: 1px solid var(--line);
		display: flex;
		flex-direction: column;
		min-height: 0;
		font-size: 14px;
		user-select: none;
	}

	.sidebar.hidden {
		display: none;
	}

	/* offidia's `mo-side-leaving` (motion.css:46): while the closing slide plays the hidden sidebar
	   stays drawn, past the pointer; the slide itself rides `margin-left`, so the page reflows with
	   it. The script beside it adds and drops the class. */
	.sidebar.hidden.side-leaving {
		display: flex;
		pointer-events: none;
	}

	.sidebar.hidden.peeking,
	.sidebar.hidden.peek-leaving {
		display: flex;
		position: fixed;
		top: 0;
		left: 0;
		bottom: 0;
		z-index: 40;
		box-shadow: var(--shadow);
	}

	.sidebar.hidden.peek-leaving {
		pointer-events: none;
	}

	@media (prefers-reduced-motion: no-preference) {
		.sidebar.hidden.peeking {
			animation: peek-in 300ms ease-out;
		}

		.sidebar.hidden.peek-leaving {
			animation: peek-out 180ms ease-in forwards;
		}

		@keyframes peek-in {
			from { transform: translateX(-100%); }
		}

		@keyframes peek-out {
			to { transform: translateX(-100%); }
		}
	}

	@media (max-width: 760px) {
		.sidebar {
			position: absolute;
			z-index: 40;
			height: 100%;
			max-width: calc(100vw - 48px);
			box-shadow: var(--shadow);
		}

		/* The floating column has no edge to pull: offidia hides the handle on a narrow window. */
		.side-rz {
			display: none;
		}
	}

	@media print {
		.sidebar {
			display: none;
		}
	}

	/* The head row: 46px, with the left 46px kept clear for the sidebar button that floats over it; the Inbox's button
	   stands right after that. */
	.side-header {
		height: 46px;
		flex: none;
		display: flex;
		align-items: center;
		padding: 0 8px 0 46px;
	}

	/* The Search item under the head row (offidia sidebar.css:37-38,83): a bare row, its key hint at the
	   right edge; the icon box is icons.css:27. */
	.side-btn {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 6px;
		padding: 5px 8px;
		border: 0;
		background: none;
		border-radius: 5px;
		cursor: pointer;
		color: var(--muted);
		text-align: left;
		width: calc(100% - 12px);
		font: inherit;
		flex: none;
	}

	a.side-btn {
		text-decoration: none;
	}

	.side-btn:hover {
		background: var(--hover);
	}

	/* The item of the page that stands: *Tasks* while its page is open. */
	.side-btn[aria-current='page'] {
		color: var(--fg);
		background: var(--hover);
	}

	.si {
		width: 18px;
		height: 18px;
		display: grid;
		place-items: center;
		flex: none;
	}

	.sk {
		margin-left: auto;
		font-size: 12px;
		color: var(--faint);
	}

	/* The section list and the tree, inside one scroll box. A row picks the text off the left edge, as a tree row does. */
	.side-scroll {
		flex: 1;
		min-height: 0;
		overflow: auto;
		padding: 0 6px 12px;
		user-select: none;
	}

	/* The member above the workspace: their face or initial, their name, and the door out. */
	.member {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: none;
		padding: 6px 8px 6px 12px;
		border-top: 1px solid var(--line);
	}

	/* 20px round, offidia's avatar size: the photo the provider sent, or the initial over its hover tone. */
	.avatar {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		flex: none;
		object-fit: cover;
	}

	.initial {
		display: grid;
		place-items: center;
		background: var(--hover);
		color: var(--muted);
		font-size: 11px;
		font-weight: 600;
	}

	.member-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 6px 2px;
	}

	/* The workspace at the foot: its name, and the actions beside it. */
	.ws {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: none;
		padding: 6px 8px 6px 14px;
		border-top: 1px solid var(--line);
		font-weight: 600;
	}

	.ws-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 6px 2px;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.ws-actions {
		display: flex;
		flex: none;
		gap: 2px;
		margin-left: auto;
	}

	/* offidia's `.side-rz` (sidebar.css:13-17): a strip straddling the right border, its own line showing in
	   the border's colour and darkening under the pointer or a live drag. */
	.side-rz {
		position: absolute;
		top: 0;
		bottom: 0;
		right: -4px;
		width: 8px;
		z-index: 6;
		cursor: col-resize;
		touch-action: none;
	}

	.side-rz::after {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		left: 3px;
		width: 2px;
		background: var(--line);
		transition: background-color 0.12s;
	}

	.side-rz:hover::after,
	.side-rz:focus-visible::after,
	:global(body.side-resizing) .side-rz::after {
		background: var(--press);
	}

	/* Offidia's drag rule for the whole page: every cursor reads as the resize, and nothing selects on the way. */
	:global(body.side-resizing),
	:global(body.side-resizing) * {
		cursor: col-resize !important;
		user-select: none !important;
	}
</style>
