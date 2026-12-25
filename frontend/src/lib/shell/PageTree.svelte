<!--
	@component
	The page tree in the sidebar's middle: offidia's section head (*Pages* and its hover ↗, `⋯` and `+`)
	over one row per page, as `.tnode`s — the fold toggle, the icon, the title (the page's link, its
	`::after` stretched over the whole row), and the hover actions: `+` adds a page inside, and `⋯` opens the page menu — the same
	menu a right-click opens at the pointer: add a page inside, a page inside from a template (the Templates dialog, its
	tick on this page), duplicate it with the pages under it, save it as a template (D-050), move up
	or down one step among the siblings, rename it (title and icon, in a popover at the row), move to another
	page, add the page to or remove it from the member's favourites, copy the link, open in a new tab, and
	move to trash. The order and nesting are the
	server's `tree` answer; a page whose parent is absent from it is not drawn. While that answer is on its
	way the head stands alone; one that failed names itself and offers *Try again*, and only an answered empty tree says *No pages yet*.

	Folds are this browser's (`titus:expanded`); every arrival at a page unfolds its ancestors, offidia's
	`expandAncestors`, so the open row stands visible again even after a fold by hand. The open page's row is
	`.on`, and once the editor's document has synced its title is the live one from there (`openTitle`) until
	the server's copy catches up.

	Dragging a page: a left press anywhere on a row — save its fold toggle and its actions — that travels
	5px starts a drag; the whole row is the grip, and the title link carries no handle of its own. The row
	under the pointer takes the page before it (top 28%), after it (bottom 28%), or inside it (the middle),
	shown by a drop line or the row's own highlight; the dragged page and its whole subtree are no target.
	A release sends one `setPlace`, the new parent unfolds for the page, and the refetched tree shows where
	it stands; a page that changed parent says where it went in a toast, a new order among the same siblings
	says nothing. A click on the tree within 300ms of a drag is the drag letting go, not a wish to open a page.

	Every mutation goes through TanStack; on success the tree query is invalidated and refetched. A refusal
	says so in a toast of its own words: the page gone meanwhile (`not_found`, `page_trashed`) says that and
	reads the tree again, and an ended session says nothing here — the session gate's watcher answers it.
	Trashing needs no confirm: it ends in a toast naming the page and offering *Undo* — the trash keeps the
	whole subtree and restore brings it back (D-012). Trashing and restoring read Favorites and Recent again.

	With the Pages section hidden the tree stays mounted with `headless`, drawing nothing: it is still the
	page menu the Favorites and Recent rows open, its *Rename* and *Move to…* included.

	The head's ↗ opens the Library on Pages and its `⋯` the section menu (`side-sections.svelte.ts`). The section
	menu and a row's menu offer *New database* (D-053): a database there, its first three rows, opened with its title
	selected; a database's row without an icon wears a database's mark, named to a screen reader. Its
	*Show* and *Sort* reach the top-level rows only, as offidia's `renderTree` does: *Show* draws that many
	top-level pages, the rest named by a last row, "N more", that opens the Library on Pages; *Recently
	edited* orders them by their last edit, newest first, their children keeping the server's order. While
	that sort stands the rows do not drag: a drop would land in the server's order, which the rows no longer
	show.

	Ctrl+Alt+N is the head's `+`, handed to the shell.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onDestroy, untrack } from 'svelte';
	import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import {
		ArrowDown,
		ArrowUp,
		ArrowUpRight,
		ChevronRight,
		Copy,
		Database,
		CornerDownRight,
		Ellipsis,
		FileText,
		LayoutTemplate,
		Link,
		Pencil,
		Plus,
		Star,
		StarOff,
		Trash2,
		Upload
	} from '@lucide/svelte';
	import {
		AlertDialog,
		AlertDialogBackdrop,
		AlertDialogClose,
		AlertDialogContent,
		AlertDialogDescription,
		AlertDialogTitle
	} from '@ui-sdk/svelte/alert-dialog';
	import { api } from '#lib/api';
	import { RpcError } from '#lib/api/generated';
	import type { Page, PageCreateInput, PageSetPlaceInput } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { openTitle } from '#lib/collab/open-title.svelte';
	import { openWithTitleSelect } from '#lib/collab/title-select';
	import { faultOf } from '#lib/database/rows-api';
	import { faultText } from '#lib/database/ui/DatabaseView.svelte';
	import { noSession } from '#lib/session/session.svelte';
	import { bodyDrop } from '#lib/editor/page-drop';
	import { openExport } from '#lib/export/export-dialog.svelte';
	import { readPage } from '#lib/export/read-page.svelte';
	import { saveAsTemplate } from '#lib/templates/actions';
	import { openTemplates } from '#lib/templates/templates-dialog.svelte';
	import { copyText } from '#lib/ui/clipboard';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { sdkAnchor } from '#lib/ui/menu';
	import type { MenuAnchor, MenuEntry, SdkAnchor } from '#lib/ui/menu';
	import { openFilterMenu } from '#lib/ui/menu-filter';
	import { closeMenu, menuState, openMenu } from '#lib/ui/menu-state.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import { favoritesQuery, refreshFavorites, setFavorite } from './favorites.svelte';
	import { folds } from './page-tree-folds.svelte';
	import { ancestorIds, lastChildId, moveTargets, siblingPlace, subtreeIds, treeRows } from './page-tree';
	import type { TreePage } from './page-tree';
	import { openLibrary } from './library-dialog.svelte';
	import { registerNewPage } from './new-page';
	import RenamePopover from './RenamePopover.svelte';
	import { registerRowMenu } from './row-menu';
	import { sectionMenu, sectionMenuOpenAt, sideSections } from './side-sections.svelte';
	import type { SectionKey } from './side-sections.svelte';
	import {
		CLICK_GUARD_MS,
		DRAG_START_PX,
		canDropOn,
		dropLine,
		dropPlace,
		dropZone
	} from './tree-drag';
	import type { DropLine, DropTarget } from './tree-drag';

	/** The sections the head menu's moves walk, as the sidebar shows them; mounted alone, the ones not hidden.
	 * `headless`: the Pages section is hidden — nothing is drawn, the row menu and its popovers still stand. */
	let {
		shownKeys = sideSections.order.filter((key) => !sideSections.hidden(key)),
		headless = false
	}: { shownKeys?: readonly SectionKey[]; headless?: boolean } = $props();

	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	const favs = createQuery(() => favoritesQuery());
	const createPage = createMutation(() => api.pagesservice.create.mutationOptions());
	const createDatabase = createMutation(() => api.databasesservice.create.mutationOptions());
	const copyPage = createMutation(() => api.pagesservice.createCopy.mutationOptions());
	const trashPage = createMutation(() => api.pagesservice.delete.mutationOptions());
	const restorePage = createMutation(() => api.pagesservice.restore.mutationOptions());
	const placePage = createMutation(() => api.pagesservice.setPlace.mutationOptions());
	const queryClient = useQueryClient();
	/** The empty rows a new database starts with, as offidia's. */
	const START_ROWS = 3;

	/** The tree's pages, in the server's order; no answer yet is no pages to draw. */
	const pages: TreePage[] = $derived(
		(tree.data ?? []).map((one: Page): TreePage => {
			return { id: one.id, parentId: one.parent_id ?? null, title: one.title, icon: one.icon ?? null, database: one.database };
		})
	);
	const expanded = $derived.by(() => {
		const ids = new Set<string>();
		for (const one of pages) if (folds.isOpen(one.id)) ids.add(one.id);
		return ids;
	});
	/** Each page's last edit, for the *Recently edited* sort; a stamp that does not parse reads as the oldest. */
	const editedAt = $derived(new Map((tree.data ?? []).map((one) => [one.id, Date.parse(one.edited_at) || 0])));
	/** The top-level pages in the section's sort: the server's order, or the last edit first. */
	const topLevel = $derived.by(() => {
		const top = pages.filter((one) => (one.parentId ?? null) === null);
		if (sideSections.pagesSort !== 'edited') return top;
		return [...top].sort((a, b) => (editedAt.get(b.id) ?? 0) - (editedAt.get(a.id) ?? 0));
	});
	// The top-level pages *Show* leaves (0: all of them), and how many it hides.
	const limit = $derived(sideSections.show('pages'));
	const shownTop = $derived(limit === 0 ? topLevel : topLevel.slice(0, limit));
	const more = $derived(topLevel.length - shownTop.length);
	// `treeRows` walks each parent's children in the order it is handed them: the shown top-level pages in
	// the section's sort, every page below in the server's.
	const rows = $derived(
		treeRows([...shownTop, ...pages.filter((one) => (one.parentId ?? null) !== null)], expanded)
	);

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

	/** A page trashed or restored changes what Favorites and Recent hold: both are read again. */
	function refreshSeats(): void {
		refreshFavorites();
		void queryClient.invalidateQueries({ queryKey: ['recentservice', 'list'] });
	}

	/**
	 * A refused tree call, said: an ended session is the session gate's watcher's to answer, so nothing
	 * here; a page gone meanwhile (`not_found`, `page_trashed`) says so and the tree is read again;
	 * anything else says `words`.
	 */
	function sayRefused(error: unknown, words: string): void {
		if (noSession(error) !== null) return;
		console.warn('a page tree call was refused', error);
		const gone = error instanceof RpcError && (error.is('not_found') || error.is('page_trashed'));
		if (gone) {
			toast(m.tree_page_gone());
			refreshTree();
			return;
		}
		toast(words);
	}

	/** `create` through TanStack, answering the new page — or null when the call was refused, said in a toast. */
	async function create(input: PageCreateInput): Promise<Page | null> {
		try {
			const created = await createPage.mutateAsync(input);
			refreshTree();
			return created;
		} catch (error) {
			sayRefused(error, m.tree_create_failed());
			return null;
		}
	}

	/** `restore` through TanStack (the trash toast's *Undo*), answering the page — or null when the call was
	 * refused, said in a toast. */
	async function restore(id: string): Promise<Page | null> {
		try {
			const restored = await restorePage.mutateAsync({ id });
			refreshTree();
			refreshSeats(); // a restored page returns to its seats in Favorites and Recent
			return restored;
		} catch (error) {
			sayRefused(error, m.toast_restore_failed());
			return null;
		}
	}

	/** The head's `+`: a new page at the top level, standing after the last top-level page, and it opens with its
	 * title selected. */
	async function newPage(): Promise<void> {
		const after = lastChildId(pages, null);
		const input: PageCreateInput = after === null ? {} : { after_id: after };
		const created = await create(input);
		if (created === null) return;
		void openWithTitleSelect(created.id);
	}

	/** A row's `+`: a new page under that page, after its last child; the parent unfolds for it, and it opens with
	 * its title selected. */
	async function addInside(parent: TreePage): Promise<void> {
		const after = lastChildId(pages, parent.id);
		const input: PageCreateInput =
			after === null ? { parent_id: parent.id } : { parent_id: parent.id, after_id: after };
		const created = await create(input);
		if (created === null) return;
		folds.openAll([parent.id]);
		void openWithTitleSelect(created.id);
	}

	/**
	 * *New database* (offidia's `addRootDatabase`, D-053): a database at the top level or under `parent`, after the last
	 * page there, its title empty and no view (a table over every property is what stands), then three empty rows, as
	 * offidia starts one; it opens with its title selected. Rows that cannot be made leave the database standing, and
	 * say so; a database that cannot be made says so as a page does.
	 */
	async function newDatabase(parent: TreePage | null): Promise<void> {
		const parentId = parent?.id ?? null;
		const after = lastChildId(pages, parentId);
		let created: Page;
		try {
			created = await createDatabase.mutateAsync({
				id: crypto.randomUUID(),
				parent_id: parentId ?? undefined,
				after_id: after ?? undefined,
				title: '',
				properties: [],
				views: []
			});
		} catch (error) {
			sayRefused(error, m.tree_create_failed());
			return;
		}
		refreshTree();
		try {
			await api.databasesservice.createRows.call({
				database_id: created.id,
				rows: Array.from({ length: START_ROWS }, () => ({ id: crypto.randomUUID(), title: '' }))
			});
		} catch (error) {
			if (noSession(error) === null) toast(m.db_rows_start_failed({ fault: faultText(faultOf(error)) }));
		}
		if (parent !== null) folds.openAll([parent.id]);
		void openWithTitleSelect(created.id);
	}

	/** The menu row of *New database*, under `parent` or at the top level. */
	function newDatabaseEntry(parent: TreePage | null): MenuEntry {
		return {
			label: m.db_new_database(),
			icon: Database,
			disabled: createDatabase.isPending,
			action: () => void newDatabase(parent)
		};
	}

	/**
	 * *Duplicate* (offidia's `duplicatePage`): the server copies the page with the pages under it, right
	 * after it, titled "<title> (copy)" in the member's language (D-030); the tree refetches and the copy
	 * opens. A copy past the server's limits says so in a toast, as any other refusal does in its own words.
	 */
	async function duplicate(target: TreePage): Promise<void> {
		let copy: Page;
		try {
			copy = await copyPage.mutateAsync({ id: target.id, title: m.tree_copy_title({ title: rowTitle(target) }) });
		} catch (error) {
			if (error instanceof RpcError && error.is('copy_too_large')) toast(m.toast_copy_too_large());
			else sayRefused(error, m.tree_duplicate_failed());
			return;
		}
		refreshTree();
		void goto(`/p/${copy.id}`);
	}

	/** The locked page whose trash waits for the member's word, and whether the question stands. */
	let lockedAsk = $state.raw<TreePage | null>(null);
	let asking = $state(false);

	/** A row's *Move to trash*: a locked page asks first, in offidia's words (D-039); one whose lock cannot be read goes
	 * as any other, the toast's *Undo* and the trash keeping it. */
	async function askTrash(target: TreePage): Promise<void> {
		let locked = false;
		try {
			const read = await readPage(target.id);
			locked = read.look?.locked === true;
		} catch (error) {
			console.warn('could not read whether the page is locked', target.id, error);
		}
		if (!locked) {
			await moveToTrash(target);
			return;
		}
		lockedAsk = target;
		asking = true;
	}

	/**
	 * A row's trash: the page and its whole subtree leave the tree; the page open inside them goes home.
	 * Success says so in a toast naming the page (offidia's `trashToast`) and offering *Undo*, 7000ms of
	 * a hand's reach; a refusal says so in a toast.
	 */
	async function moveToTrash(target: TreePage): Promise<void> {
		const held = subtreeIds(pages, target.id);
		const title = rowTitle(target);
		const under = held.size - 1;
		try {
			await trashPage.mutateAsync({ id: target.id });
		} catch (error) {
			sayRefused(error, m.tree_trash_failed());
			return;
		}
		toast(
			under > 0 ? m.toast_trashed_more({ title, n: under }) : m.toast_trashed_one({ title }),
			{ action: { label: m.toast_undo(), run: () => void restore(target.id) } }
		);
		refreshTree();
		refreshSeats(); // a trashed page leaves Favorites and Recent
		if (openId !== null && held.has(openId)) void goto('/');
	}

	/**
	 * The row's page menu, in offidia's order (ui-page-menu.js:20-29) — only the entries the server and
	 * Titus support today: the rest of offidia's list joins with lane 10. *Move up* and *Move down* stand
	 * disabled at the end of the row they could not leave; picked, each works its place out from the tree as it
	 * stands then, as *Move to…* does, and does nothing where the page can no longer go that way (a sibling
	 * moved or trashed meanwhile). *Move to…* opens the picker under the row.
	 */
	function pageMenu(target: TreePage): MenuEntry[] {
		const up = siblingPlace(pages, target.id, -1);
		const down = siblingPlace(pages, target.id, 1);
		// The favourite row, offidia's item 7: by the favourites list as it stands when the menu opens;
		// while that answer has not come, the row stands disabled with the *add* label.
		const held = favs.data;
		const isFav = held !== undefined && held.some((one) => one.id === target.id);
		return [
			{
				label: m.tree_add_inside(),
				icon: Plus,
				disabled: createPage.isPending,
				action: () => void addInside(target)
			},
			// a database inside a database would be one of its rows
			...(target.database === true ? [] : [newDatabaseEntry(target)]),
			{
				label: m.tpl_new_page(),
				icon: LayoutTemplate,
				action: () => openTemplates({ kind: 'new', under: { id: target.id, title: rowTitle(target) } })
			},
			{
				label: m.tree_duplicate(),
				icon: Copy,
				disabled: copyPage.isPending,
				action: () => void duplicate(target)
			},
			{
				label: m.tpl_save_as(),
				icon: LayoutTemplate,
				action: () => void saveAsTemplate(queryClient, target.id)
			},
			{
				label: m.tree_move_up(),
				icon: ArrowUp,
				disabled: up === null,
				action: () => {
					const place = siblingPlace(pages, target.id, -1);
					if (place !== null) void sendPlace(target.id, place);
				}
			},
			{
				label: m.tree_move_down(),
				icon: ArrowDown,
				disabled: down === null,
				action: () => {
					const place = siblingPlace(pages, target.id, 1);
					if (place !== null) void sendPlace(target.id, place);
				}
			},
			{
				label: m.tree_rename(),
				icon: Pencil,
				action: () => openRename(target)
			},
			{
				label: m.tree_move_to(),
				icon: CornerDownRight,
				action: () => openMoveTo(target)
			},
			{
				label: isFav ? m.tree_favorite_remove() : m.tree_favorite_add(),
				icon: isFav ? StarOff : Star,
				disabled: held === undefined,
				action: () => void setFavorite(target.id, !isFav)
			},
			{
				label: m.tree_copy_link(),
				icon: Link,
				action: () => void copyText(`${location.origin}/p/${target.id}`, m.toast_link_copied())
			},
			{
				label: m.tree_open_new_tab(),
				icon: ArrowUpRight,
				action: () => window.open(`/p/${target.id}`, '_blank', 'noopener')
			},
			{ label: m.tree_export(), icon: Upload, hint: 'Markdown · HTML · PDF', action: () => openExport(target.id) },
			{
				label: m.tree_move_to_trash(),
				icon: Trash2,
				danger: true,
				action: () => void askTrash(target)
			}
		];
	}

	/** The box a menu anchor stands for: an element's own box, a box as is, a point as an empty box there. */
	function anchorRect(anchor: MenuAnchor): DOMRectReadOnly {
		if (anchor instanceof HTMLElement) return anchor.getBoundingClientRect();
		if (anchor instanceof DOMRectReadOnly) return anchor;
		return new DOMRect(anchor.x, anchor.y, 0, 0);
	}

	/**
	 * *Move to…* (offidia's `openMovePop` as a filter menu, G3C's model): pages outside the row's own
	 * subtree, the picked one taking the page as its last child; *Top level* stands after the last
	 * top-level page. A menu opened in this tree anchors it under the row's own box; one opened from the
	 * Favorites or Recent rows, or for a row a folded parent hides, under the point or box the menu stood at.
	 */
	function openMoveTo(target: TreePage): void {
		const held = menuFor !== null && menuFor.id === target.id ? menuFor : null;
		const row = held !== null && !held.inTree ? null
			: (treeEl?.querySelector<HTMLElement>(`.tnode[data-id="${CSS.escape(target.id)}"]`) ?? null);
		const under = row !== null ? row.getBoundingClientRect() : held !== null ? anchorRect(held.anchor) : null;
		if (under === null) return;
		const allowed = moveTargets(pages, target.id);
		openFilterMenu({
			under,
			placeholder: m.tree_move_to_placeholder(),
			label: m.tree_move_to_label(),
			entries: (query) => moveToMenuEntries(target, allowed, query)
		});
	}

	/** The page the rename popover stands for, where it stands and the title its field starts from; null: closed. */
	let renaming: { id: string; title: string; icon: string | null; anchor: SdkAnchor } | null = $state.raw(null);

	/**
	 * *Rename* (offidia's `openRenamePop` at its `pageAnchor`): the popover stands at the row itself when
	 * this tree shows it, else where the menu stood — the Favorites and Recent rows, or a row a folded
	 * parent hides. The field starts from the live title while this tab holds the page open.
	 */
	function openRename(target: TreePage): void {
		const held = menuFor !== null && menuFor.id === target.id ? menuFor : null;
		const row = held !== null && !held.inTree ? null
			: (treeEl?.querySelector<HTMLElement>(`.tnode[data-id="${CSS.escape(target.id)}"]`) ?? null);
		const anchor = row !== null ? row : held !== null ? sdkAnchor(held.anchor) : null;
		if (anchor === null) return;
		renaming = {
			id: target.id,
			title: openTitle.id === target.id ? openTitle.title : target.title,
			icon: target.icon ?? null,
			anchor
		};
	}

	/** The *Move to…* rows for `query`: a section head, then *Top level* — on an empty query, for a page
	 * not there yet — then the allowed pages whose shown title holds the query, at most 30, each hinted
	 * with its parent's shown title. Nothing matches: one disabled line, offidia's *No results* row. */
	function moveToMenuEntries(target: TreePage, allowed: TreePage[], query: string): MenuEntry[] {
		const q = query.trim().toLowerCase();
		const found = allowed
			.filter((one) => rowTitle(one).toLowerCase().includes(q))
			.slice(0, 30)
			.map((one) => {
				const parentId = one.parentId ?? null;
				const parent = parentId === null ? undefined : pages.find((p) => p.id === parentId);
				return {
					label: rowTitle(one),
					hint: parent === undefined ? undefined : rowTitle(parent),
					action: () =>
						void sendPlace(target.id, { parentId: one.id, afterId: lastChildId(pages, one.id) })
				};
			});
		const atTop = (target.parentId ?? null) === null;
		const top =
			q === '' && !atTop
				? {
						label: m.tree_move_to_top(),
						action: () =>
							void sendPlace(target.id, { parentId: null, afterId: lastChildId(pages, null) })
					}
				: null;
		const entries: MenuEntry[] = [{ section: m.tree_move_to_section() }];
		if (top !== null) entries.push(top);
		if (found.length > 0) entries.push(...found);
		else if (top === null) entries.push({ label: m.move_to_none(), disabled: true });
		return entries;
	}

	/** Which page the menu was opened for, and at which anchor; null until a menu is opened here. */
	let menuFor: { id: string; anchor: MenuAnchor; inTree: boolean } | null = $state.raw(null);

	/** The head's `⋯`: it says `aria-expanded` while the menu it opened stands. */
	let menuButton: HTMLButtonElement | null = $state(null);

	/**
	 * The row's `⋯` and the right-click both open the page's menu through here: the store gets the
	 * menu, and this component remembers the page — its `⋯` stands lit while the menu is open, and
	 * the menu closes when the page leaves the tree.
	 */
	function openPageMenu(anchor: MenuAnchor, target: TreePage, inTree = true): void {
		menuFor = { id: target.id, anchor, inTree };
		openMenu(anchor, pageMenu(target));
	}

	/** The row whose own menu is open now: its `⋯` says `aria-expanded="true"`. */
	const menuRowId = $derived.by(() => {
		const held = menuFor;
		const anchor = menuState.anchor;
		return held !== null &&
			menuState.open &&
			anchor === held.anchor &&
			anchor instanceof Element
			? held.id
			: null;
	});

	// The menu must not outlive its page: when another member trashes it, its row leaves the tree and
	// the open menu goes with it — its entries would act on a page that is gone.
	$effect(() => {
		const held = menuFor;
		const anchor = menuState.anchor;
		const here = pages.some((one) => one.id === held?.id);
		if (held !== null && anchor === held.anchor && !here) {
			closeMenu();
			menuFor = null;
		}
	});

	// The rename popover goes with its page as well: a title written to a page that is gone is lost.
	$effect(() => {
		const held = renaming;
		if (held !== null && !pages.some((one) => one.id === held.id)) renaming = null;
	});

	// While this tree stands, it is the row menu's opener: the Favorites and Recent sections ask it
	// for the same menu a row's `⋯` opens — `openPageMenu` and its `menuFor` bookkeeping — and a page
	// this tree does not hold answers false, leaving the browser's own menu in place.
	$effect(() => {
		const unregister = registerRowMenu((anchor, id) => {
			const target = pages.find((one) => one.id === id);
			if (target === undefined) return false;
			openPageMenu(anchor, target, false);
			return true;
		});
		return unregister;
	});

	// While this tree stands, Ctrl+Alt+N is its head's `+` (`new-page.ts`), disabled as the `+` is while a create
	// is on its way: a held key makes one page, not one per repeat. A headless tree has no head and takes no key.
	$effect(() => {
		if (headless) return;
		const unregister = registerNewPage(() => {
			if (!createPage.isPending) void newPage();
		});
		return unregister;
	});

	/** A right-click anywhere in the tree opens that row's page menu at the pointer, keeping the
	 * browser's own away — one delegated handler, as offidia's `onSideContext` (favorites.js:63-71). */
	function onTreeContextmenu(event: MouseEvent): void {
		const row = rowUnder(event.target);
		if (row === null) return;
		const target = pages.find((one) => one.id === row.dataset.id);
		if (target === undefined) return;
		event.preventDefault();
		openPageMenu({ x: event.clientX, y: event.clientY }, target);
	}

	/** A page's title as its row shows it: the live one while the editor holds the page, *Untitled* while nothing names it. */
	function rowTitle(target: TreePage): string {
		const title = openTitle.id === target.id ? openTitle.title : target.title;
		return title === '' ? m.editor_ph_title() : title;
	}

	// ---- Drag: a grabbed row moves before, after or inside another (offidia `drag-sidebar.js`) ----

	/** A tree drag in progress: the page, the press point and where the pointer stands now. */
	interface TreeDrag {
		id: string;
		x0: number;
		y0: number;
		started: boolean;
		x: number;
		y: number;
		target: DropTarget | { body: true } | null;
		line: DropLine | null;
	}

	let drag: TreeDrag | null = $state(null);
	/** When the last *started* drag let go: a click on the tree soon after is its echo. */
	let dragEndedAt = 0;
	let treeEl: HTMLDivElement | undefined = $state(undefined);
	/** A pending body placement owns the seam until its server answer arrives. */
	let bodyMovePending = false;

	/** The row a press or a point stands on, this tree's own rows only by the caller's leave. */
	function rowUnder(node: EventTarget | null): HTMLElement | null {
		if (!(node instanceof Element)) return null;
		return node.closest<HTMLElement>('.tnode[data-id]');
	}

	/** The ghost the pointer drags: the row's icon and title, and the drop line when the target wants one. */
	const ghost = $derived.by(() => {
		const current = drag;
		if (current === null || !current.started) return null;
		const row = rows.find((one) => one.page.id === current.id);
		if (row === undefined) return null;
		return {
			icon: row.page.icon ?? null,
			title: rowTitle(row.page),
			x: current.x + 12,
			y: current.y + 8,
			line: current.line
		};
	});

	/** The row the drop would land *in* right now: the one that stands highlighted. */
	function dropInTarget(id: string): boolean {
		const current = drag;
		if (current === null || !current.started) return false;
		const target = current.target;
		return target !== null && !('body' in target) && target.id === id && target.zone === 'in';
	}

	/** A left press on a row: the seed of a drag, which only a `DRAG_START_PX` move starts. The fold and
	 * the actions keep their own clicks (offidia ds:5–19). */
	function onTreePointerDown(event: PointerEvent): void {
		if (event.button !== 0 || bodyMovePending || sideSections.pagesSort === 'edited') return;
		if (!(event.target instanceof Element)) return;
		if (event.target.closest('.tw, .ta') !== null) return;
		const grip = rowUnder(event.target);
		if (grip === null) return;
		const id = grip.dataset.id;
		if (id === undefined) return;
		drag = {
			id,
			x0: event.clientX,
			y0: event.clientY,
			started: false,
			x: event.clientX,
			y: event.clientY,
			target: null,
			line: null
		};
		window.addEventListener('pointermove', onDragMove);
		window.addEventListener('pointerup', onDragUp);
		window.addEventListener('pointercancel', onDragCancel);
		window.addEventListener('keydown', onDragKey, true);
	}

	function onDragMove(event: PointerEvent): void {
		const current = drag;
		if (current === null) return;
		if (!current.started) {
			const travel = Math.hypot(event.clientX - current.x0, event.clientY - current.y0);
			if (travel < DRAG_START_PX) return;
			// Started: the ghost appears, the cursor takes the grabbing tone.
			current.started = true;
			document.body.classList.add('block-dragging');
		}
		current.x = event.clientX;
		current.y = event.clientY;
		updateTarget(event.clientX, event.clientY);
	}

	/** What the pointer stands over: the target row and its zone (offidia ds:50–62), or nothing. Its own
	 * page and that page's subtree are no target at all. */
	function updateTarget(x: number, y: number): void {
		const current = drag;
		if (current === null) return;
		current.target = null;
		current.line = null;
		const hit = document.elementFromPoint(x, y);
		const rowEl = rowUnder(hit);
		const body = bodyDrop();
		if (rowEl === null || treeEl === undefined || !treeEl.contains(rowEl)) {
			if (body !== null && !subtreeIds(pages, current.id).has(body.pageId) && body.over(x, y, current.id)) {
				current.target = { body: true };
			} else body?.clear();
			return;
		}
		body?.clear();
		const id = rowEl.dataset.id;
		if (id === undefined) return;
		const allowed = canDropOn(pages, current.id, id);
		if (!allowed) return;
		const rect = rowEl.getBoundingClientRect();
		const zone = dropZone(y - rect.top, rect.height);
		current.target = { id, zone };
		if (zone === 'before' || zone === 'after') {
			const row = rows.find((one) => one.page.id === id);
			const depth = row === undefined ? 0 : row.depth;
			current.line = dropLine(rect, depth, zone);
		}
	}

	/** The drag lets go: the listeners, the ghost and the body's tone go; a real drop moves the page. */
	function endDrag(drop: boolean): void {
		window.removeEventListener('pointermove', onDragMove);
		window.removeEventListener('pointerup', onDragUp);
		window.removeEventListener('pointercancel', onDragCancel);
		window.removeEventListener('keydown', onDragKey, true);
		const current = drag;
		drag = null;
		if (current === null || !current.started) {
			bodyDrop()?.clear();
			return;
		}
		dragEndedAt = Date.now();
		document.body.classList.remove('block-dragging');
		if (drop && current.target !== null && 'body' in current.target) {
			void movePageToBody(current.id);
		} else {
			bodyDrop()?.clear();
			if (drop && current.target !== null) void movePage(current.id, current.target as DropTarget);
		}
	}

	function onDragUp(): void {
		endDrag(true);
	}

	function onDragCancel(): void {
		endDrag(false);
	}

	/** Escape ends a started drag with nothing sent — and the press behind it was never a click for the
	 * tree anyway (offidia ds:45). */
	function onDragKey(event: KeyboardEvent): void {
		const current = drag;
		if (event.key === 'Escape' && current !== null && current.started) {
			event.preventDefault();
			event.stopPropagation();
			endDrag(false);
		}
	}

	/** The place as one `setPlace` (offidia `movePageTo`): keys absent rather than null, the new parent
	 * unfolding for the page, and the tree answering again. A page that changed parent says where it went
	 * (offidia ui-page-menu.js:138-147); a new order among the same siblings says nothing. A refusal says so
	 * in a toast, and the tree shows what the server holds all the same. The drag and the row's menu moves
	 * all send here. */
	async function sendPlace(
		id: string,
		place: { parentId: string | null; afterId: string | null }
	): Promise<boolean> {
		const input: PageSetPlaceInput = { id };
		if (place.parentId !== null) input.parent_id = place.parentId;
		if (place.afterId !== null) input.after_id = place.afterId;
		// Read before the call: the refetched tree may already stand where the page went.
		const before = pages.find((one) => one.id === id);
		const parent = place.parentId === null ? undefined : pages.find((one) => one.id === place.parentId);
		const moved = before !== undefined && (before.parentId ?? null) !== place.parentId;
		const where = parent === undefined ? m.tree_moved_top() : m.tree_moved_under({ title: rowTitle(parent) });
		try {
			await placePage.mutateAsync(input);
		} catch (error) {
			sayRefused(error, m.tree_move_failed());
			refreshTree();
			return false;
		}
		if (place.parentId !== null) folds.openAll([place.parentId]);
		refreshTree();
		if (moved) toast(where);
		return true;
	}

	/** Keep the seam's remembered place until the server accepts the re-parenting. */
	async function movePageToBody(id: string): Promise<void> {
		const body = bodyDrop();
		if (body === null) return;
		bodyMovePending = true;
		try {
			const dragged = pages.find((one) => one.id === id);
			if (dragged === undefined || subtreeIds(pages, id).has(body.pageId)) return;
			if ((dragged.parentId ?? null) !== body.pageId) {
				const ok = await sendPlace(id, { parentId: body.pageId, afterId: lastChildId(pages, body.pageId) });
				if (!ok) return;
			}
			if (bodyDrop() === body) body.drop(id);
		} finally {
			body.clear();
			bodyMovePending = false;
		}
	}

	/** The drag's drop (offidia `movePageTo`): `dropPlace` reads where the pointer left it, and
	 * `sendPlace` sends that. */
	async function movePage(id: string, target: DropTarget): Promise<void> {
		const place = dropPlace(pages, expanded, id, target);
		if (place === null) return;
		await sendPlace(id, place);
	}

	/** A click on the tree within `CLICK_GUARD_MS` of a drag's end is that drag letting go over a row's
	 * link — it opens nothing (offidia ds:30, view-sidebar.js:52). */
	function swallowClickAfterDrag(event: MouseEvent): void {
		if (Date.now() - dragEndedAt > CLICK_GUARD_MS) return;
		event.preventDefault();
		event.stopPropagation();
	}

	onDestroy(() => endDrag(false));
</script>

{#if !headless}
<div class="side-label">
	<span class="sl-name">{m.tree_section_pages()}</span>
	<span class="sl-a">
		<button
			type="button"
			title={m.side_open_library()}
			aria-label={m.side_open_library()}
			onclick={() => openLibrary('pages')}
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
			onclick={(event) => openMenu(event.currentTarget, [newDatabaseEntry(null), ...sectionMenu('pages', shownKeys)])}
		>
			<Ellipsis size={16} />
		</button>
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
	<div
		class="tree"
		bind:this={treeEl}
		role="presentation"
		onpointerdown={onTreePointerDown}
		onclickcapture={swallowClickAfterDrag}
		oncontextmenu={onTreeContextmenu}
	>
		{#each rows as row (row.page.id)}
			<div
				class="tnode"
				class:on={row.page.id === openId}
				class:drop-in={dropInTarget(row.page.id)}
				data-id={row.page.id}
				style:--d={row.depth}
			>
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
				{#if drawableIcon(row.page.icon) !== null}
					<span class="ti"><IconMark value={row.page.icon} /></span>
				{:else if row.page.database === true}
					<span class="ti default-icon" role="img" aria-label={m.db_mark()} title={m.db_mark()}><Database size={16} aria-hidden="true" /></span>
				{:else}
					<span class="ti default-icon"><FileText size={16} /></span>
				{/if}
				<!-- The title is the row's one destination: its `::after` covers the whole row, so a click
				     anywhere opens the page, and Enter, a new-tab click and SvelteKit's own handling come free.
				     It carries no drag handle either: `draggable="false"` keeps the browser's own link drag
				     from taking the pointer stream away from the row's drag. -->
				<a
					class="tt"
					href="/p/{row.page.id}"
					draggable="false"
					aria-current={row.page.id === openId ? 'page' : undefined}
				>
					{rowTitle(row.page)}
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
						title={m.tree_page_menu()}
						aria-label={m.tree_page_menu()}
						aria-haspopup="menu"
						aria-expanded={row.page.id === menuRowId}
						onclick={(event) => openPageMenu(event.currentTarget as HTMLElement, row.page)}
					>
						<Ellipsis size={16} />
					</button>
				</span>
			</div>
		{/each}
	</div>
	{#if more > 0}
		<button type="button" class="side-more" title={m.side_open_library()} onclick={() => openLibrary('pages')}>
			<span class="tw" aria-hidden="true"></span>
			<span class="ti" aria-hidden="true"><Ellipsis size={16} /></span>
			<span class="tt">{m.side_more({ n: more })}</span>
		</button>
	{/if}
{/if}
{/if}
<RenamePopover target={renaming} onclose={() => (renaming = null)} />
<AlertDialog
	bind:open={asking}
	onOpenChange={(open, details) => {
		if (!open && details.returnValue === 'confirm' && lockedAsk !== null) void moveToTrash(lockedAsk);
	}}
>
	<AlertDialogBackdrop class="tree-ask-backdrop" />
	<AlertDialogContent class="tree-ask" data-locked-trash>
		<AlertDialogTitle class="tree-ask-title">{m.tree_trash_locked_title()}</AlertDialogTitle>
		<AlertDialogDescription class="tree-ask-body"
			>{m.tree_trash_locked_body({ name: lockedAsk === null ? '' : rowTitle(lockedAsk) })}</AlertDialogDescription
		>
		<div class="tree-ask-bar">
			<AlertDialogClose class="tree-ask-b">{m.tree_trash_locked_cancel()}</AlertDialogClose>
			<AlertDialogClose class="tree-ask-b danger" value="confirm">{m.tree_move_to_trash()}</AlertDialogClose>
		</div>
	</AlertDialogContent>
</AlertDialog>
{#if ghost !== null}
	<!-- The ghost rides the pointer, a hand's width to its right; the line marks the edge the page
	     would land at, and the row stands lit while the drop would land inside it. -->
	<div class="drag-ghost tree-ghost" style:transform={`translate(${ghost.x}px, ${ghost.y}px)`}>
		{#if drawableIcon(ghost.icon) !== null}
			<span class="ti"><IconMark value={ghost.icon} size={18} /></span>
		{:else}
			<span class="ti default-icon"><FileText size={18} /></span>
		{/if}
		<span class="tt">{ghost.title}</span>
	</div>
	{@const line = ghost.line}
	{#if line !== null}
		<div class="drop-line" style:top={`${line.top}px`} style:left={`${line.left}px`} style:width={`${line.width}px`}></div>
	{/if}
{/if}

<style>
	/* The locked page's question, as the history panel's restore question looks (offidia's `.modal`, `.xb`). */
	:global(.tree-ask-backdrop) {
		position: fixed;
		inset: 0;
		z-index: 60;
		background: rgba(15, 15, 15, 0.35);
	}
	:global(.tree-ask) {
		position: fixed;
		z-index: 61;
		top: 30vh;
		left: 50%;
		translate: -50% 0;
		width: min(420px, calc(100% - 40px));
		padding: 18px 20px 16px;
		background: var(--bg);
		color: var(--fg);
		border-radius: 12px;
		box-shadow: var(--glass-shadow);
		font-family: var(--font);
	}
	:global(.tree-ask-title) {
		margin: 0 0 8px;
		font-size: 16px;
		font-weight: 600;
	}
	:global(.tree-ask-body) {
		margin: 0 0 14px;
		font-size: 14px;
		line-height: 1.5;
		color: var(--muted);
	}
	:global(.tree-ask-bar) {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	:global(.tree-ask-b) {
		border: 1px solid var(--line);
		background: var(--bg);
		color: inherit;
		border-radius: 6px;
		padding: 3px 9px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	:global(.tree-ask-b:hover) {
		background: var(--hover);
	}
	:global(.tree-ask-b.danger) {
		background: var(--danger);
		border-color: var(--danger);
		color: #fff;
	}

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

	/* The last row past the limit, offidia's `.side-more`: a row's height in the faint tone, its icon where
	   a top-level row's stands. */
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

	.side-more .tw {
		width: 20px;
		flex: none;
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

	/* While the row's own menu is open, focus sits inside the menu and `:focus-within` has let go:
	   the `⋯` that opened it stays shown and clickable, as offidia keeps it. */
	.tnode:has(.ta [aria-expanded='true']) .ta {
		opacity: 1;
		pointer-events: auto;
	}

	@media (hover: none) {
		.tnode .ta {
			opacity: 1;
			pointer-events: auto;
		}
	}

	/* The line at the edge a `before`/`after` drop lands at (offidia gutter-select.css:7): thin, in the
	   accent, and nowhere the pointer can catch on it. */
	.drop-line {
		position: fixed;
		z-index: 60;
		height: 4px;
		background: var(--accent);
		opacity: 0.6;
		border-radius: 2px;
		pointer-events: none;
	}

	/* The ghost the pointer drags (offidia gutter-select.css:9 and sidebar.css:65–69): it rides at the
	   pointer's translate, holds the row's icon and title as the row shows them, and answers nothing. */
	.drag-ghost {
		position: fixed;
		left: 0;
		top: 0;
		z-index: 70;
		pointer-events: none;
		opacity: 0.6;
		background: var(--bg);
		border-radius: 6px;
		box-shadow: var(--shadow);
		max-height: 260px;
		overflow: hidden;
	}

	.tree-ghost {
		display: flex;
		align-items: center;
		gap: 6px;
		max-width: 260px;
		padding: 4px 10px;
		font-size: 14px;
	}

	.tree-ghost .ti {
		width: 20px;
		flex: none;
		text-align: center;
	}

	.tree-ghost .tt {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Dragging: no line of a row gets picked into a selection while the pointer drags across the tree
	   (offidia sidebar.css:63). */
	.tree {
		user-select: none;
	}

	/* The row a drop would land *inside*: offidia's `.drop-in` (sidebar.css:64). */
	.tnode.drop-in {
		background: var(--sel);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
</style>
