<!--
	One open page: the live document of `id` in this tab (D-013). The editor appears only after the
	first `Synced` — an empty one that fills a second later invites typing the page again — and once
	shown it stays shown, whatever the status. The status line above it names where the edits stand;
	leaving with unsaved ones warns: a `leave` navigation is cancelled so the browser asks natively,
	an in-app one asks through the confirm. A page the room calls gone (D-028) shows under the banner
	with *Restore* — its words naming the kept edits mid-edit — while the page stands in the trash; one
	deleted for good shows the gone line only. The editor stays exactly as it is when it was open, one
	opened while gone shows its newest version read-only, and one restored elsewhere rejoins once the
	tree shows the page again. A new id is a new page: the route
	keys this view by id, and leaving the view destroys the provider. A jump asked for this page (from
	the search dialog or a block link) reveals its block once the document shows, however long that takes, and only
	once; a view left first drops it. A block that is not in the document but was moved is followed to where it went,
	the address replaced (D-022). A page just made opens with its title focused and selected. Under the title stands
	when the page was last edited and by whom, from the tree's answer. Above the title, *Backlinks N* opens the list
	of blocks of other pages that link here, under the title (D-034), and a block others link to shows how many, in its
	right margin; before that, a block with open comments shows how many, and they open there to be read and answered,
	or only read while the page is in the trash (D-035).
	The open threads of the page as a whole stand under the title, after the backlinks list; *Add comment* above the
	title opens the field for a new one. The ⋯'s *Comments* row, with how many threads are open, opens every thread of the
	page in one panel, where each leads to its place, and those whose text was deleted can still be answered. A thread
	the Inbox leads to opens where it stands now, and its entries are read once it shows (D-036); a change of the
	member's Inbox the room tells of asks the Inbox again.
	The page's history opens from here — the topbar ⋯'s *Version history* row and Ctrl+Alt+H — and so does its export:
	the ⋯'s *Copy as Markdown* and *Export…* rows, while this view stands; *Export…* is the tree's dialog on this page.
	The page's look and lock (D-039) head the ⋯: three font tiles, *Small text*, *Full width* and *Lock page*, the menu
	standing again in place with the new ticks. A locked page shows only *Lock page*; its editor is drawn locked, made
	afresh at each lock and unlock where the scroll stood, and the topbar's badge says so, a click on it unlocking; the
	badge then offers to lock again until it is clicked or another page opens.
	The ⋯'s foot tells how long the page is, read as it opens: words, characters, blocks and reading time, the selection's
	first when something is selected, and who made the page and last edited it, when, as the tree tells it.
	A row of a database, and a page under one (D-052), reads its last edit and who made it from `places`, and rejoins
	after a restore elsewhere once `places`, asked again on each fresh tree answer while the banner stands, says it
	stands again.
	A page of a template (D-050) reads its last edit and the pages around it from `templates`, says above its title that
	it is a template, with *Use*, and offers no *Save as template*; any other page offers it in the ⋯. A blank page shows
	the templates' hint under its line while it is live, unlocked and no template's.
	A row template (D-060) is read from `places`: above its title it says whose template it is, the database a link, and it
	shows the database's properties under its title as a row does, the other sides of relations and the *ID* left out; it
	offers no *Save as template* and no hint, nor does a page under it. A row's own ⋯ offers *Save as template* as a template
	of its database's rows, and a blank row's hint offers that database's templates, none when it has none.
	A database's page (D-052) draws its view where the blocks would stand, full width, and nothing there until the tree,
	the templates or `places` tell what the page is; a failed read says so and is tried again. Its rows are kept here,
	not in the view, so a lock that remakes the editor loses nothing typed in a cell: the leave question, the session's
	gate and the status line count them, an open cell is written before the question, and they go again after a sign-in.
	Its ⋯ counts the rows, with no *Copy as Markdown*, *Small text* or *Full width*.
	A row's page (D-052: the last page above it is a database) shows the row's properties under its title, the database's
	document joined beside the page's and kept here for the same reason as the rows: an edit of the database's properties,
	or a value's open editor, counts as unsaved as the rows do and is settled before the leave question and a lock. A row
	moved out of its database loses those lines at once; a database it left while holding an edit of this tab stays joined,
	unseen, until the page closes.
	A view in the side panel beside its database (`panel`) leaves to the page behind it everything that stands once in a
	window: the tab's title and icon, the topbar's ⋯ and lock badge, the history, the panel of comments, the search's
	document, and the jumps to a block or a thread, which lead to the page itself. It keeps the rest. Its `leave` settles
	what is open, waits a moment for the edits to be stored and asks only then; one navigation asks at most one question,
	however many views hold something.
	The databases the page's blocks show (D-056) are kept here too (`PageDatabases`), each joined once, for the same
	reason as the rows: what they hold and is not stored counts as the page's own, is settled before the leave question and
	a lock, and goes again after a sign-in.
-->
<script lang="ts" module>
	import * as m from '#lib/paraglide/messages.js';

	/** The answer each navigation got: the page and the panel beside it both weigh it, and only the first one asks. */
	const answers = new WeakMap<object, boolean>();

	/** The member said to leave as the panel asked, before the navigation that follows: it asks no second time. */
	let granted = false;

	/** A leave already granted is this navigation's answer, whichever view weighs it first. */
	function takeGrant(navigation: object): void {
		if (!granted) return;
		granted = false;
		answers.set(navigation, true);
	}

	/** Whether the member leaves with what is not stored, asked once a navigation. */
	function askOnce(navigation: object): boolean {
		const was = answers.get(navigation);
		if (was !== undefined) return was;
		const go = confirm(m.page_leave_confirm());
		answers.set(navigation, go);
		return go;
	}
</script>

<script lang="ts">
	import { beforeNavigate, goto } from '$app/navigation';
	import { ALargeSmall, Copy, LayoutTemplate, Lock, MessageSquare, MoveHorizontal, Upload } from '@lucide/svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { onDestroy, tick, untrack } from 'svelte';

	import { api } from '#lib/api';
	import type { CommentThread as CommentThreadWire, Page } from '#lib/api/generated';
	import { queryClient } from '#lib/api/query-client';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { blockIdOf } from '#lib/editor/block-link';
	import { blockJump, dropBlockJump, holdBlockJump, requestBlockJump, takeBlockJump } from '#lib/editor/block-jump.svelte';
	import { crumbsOf } from '#lib/editor/breadcrumb';
	import { heads, members } from '#lib/editor/block-actions';
	import { blockText, rangeText, statsNotes } from '#lib/editor/stats';
	import type { Selected } from '#lib/editor/stats';
	import { workspaceLinks } from '#lib/editor/model/export-links';
	import { SERIF_STACK } from '#lib/editor/model/html';
	import { pageToMarkdown } from '#lib/editor/model/markdown';
	import { openExport } from '#lib/export/export-dialog.svelte';
	import { placeThreads } from '#lib/editor/comments';
	import type { PageComments, PlacedThread, ThreadView } from '#lib/editor/comments';
	import { PageUndo } from '#lib/editor/model/undo';
	import PageEditor from '#lib/editor/PageEditor.svelte';
	import { FLASH_KEYFRAMES, FLASH_MS, revealBlock } from '#lib/editor/reveal';
	import PageHistory from '#lib/history/PageHistory.svelte';
	import { inboxOptions, readBlock, readThread } from '#lib/shell/inbox.svelte';
	import { offerPageMenu, reopenPageMenu } from '#lib/shell/page-menu.svelte';
	import { showLockBadge } from '#lib/shell/page-lock.svelte';
	import { useMember } from '#lib/session/session.svelte';
	import { askAgain, holdUnsaved, onSignedInAgain } from '#lib/session/unsaved';
	import { pageFromTemplate, refreshTemplates, saveAsTemplate, templatesOptions } from '#lib/templates/actions';
	import TemplateHint from '#lib/templates/TemplateHint.svelte';
	import { withTemplatePages } from '#lib/templates/template-ops';
	import { isBlank, templateOf } from '#lib/templates/templates';
	import { rowTemplateIn } from '#lib/database/row-templates';
	import { makeRowTemplate, templateName } from '#lib/database/ui/row-template-acts';
	import { copyText } from '#lib/ui/clipboard';
	import { emojiFavicon, pageFavicon } from '#lib/ui/favicon';
	import { parseIcon } from '#lib/ui/page-icon';
	import type { MenuEntry } from '#lib/ui/menu';
	import { toast } from '#lib/ui/toast.svelte';
	import BacklinksList from './BacklinksList.svelte';
	import BacklinksTool from './BacklinksTool.svelte';
	import { backlinksOptions, refsByBlock, watchTreeForBacklinks } from './backlinks.svelte';
	import { PageDrafts } from './comment-drafts.svelte';
	import { commentOps, commentsOptions, pageThreads, threadsByBlock, viewOf } from './comments.svelte';
	import CommentsPanel from './CommentsPanel.svelte';
	import PageDiscussion from './PageDiscussion.svelte';
	import { movedTo } from './block-forward';
	import { openDocument } from './open-document.svelte';
	import { MentionTells, sendLeftPicks } from './mention-tells';
	import { livePageOps } from './page-ops';
	import { openTitle } from './open-title.svelte';
	import { takeTitleSelect } from './title-select';
	import { dropThreadJump, holdThreadJump, takeThreadJump, threadJump } from './thread-jump.svelte';
	import { editOf, lastEditedLine, lastEditOf } from './last-edited';
	import { placeOutside, whereIs } from '#lib/shell/places.svelte';
	import { panelRow } from '#lib/shell/row-panel.svelte';
	import { databaseKind } from '#lib/database/kind';
	import DatabaseView, { PageRows } from '#lib/database/ui/DatabaseView.svelte';
	import { versionStamp } from '#lib/history/history';
	import type { PlaceAnswer } from '#lib/shell/places.svelte';
	import { leaveBlocked, LivePage } from './live-page.svelte';
	import RowHead, { RowDatabase } from './RowHead.svelte';
	import { PageDatabases } from './page-databases.svelte';
	import { RelatedDatabases } from '#lib/database/related.svelte';
	import type { CollabStatus } from './provider';
	import type { LivePageDeps } from './live-page.svelte';
	import { TrashedPage } from './trashed-page.svelte';
	import type { TrashedDeps, TrashedState, TrashedView } from './trashed-page.svelte';

	/** How long the kind of a page may stay unknown before it is said and asked again: `places`' own wait after a failed
	 * read. */
	const KIND_RETRY_MS = 10_000;
	/** The tab icon of a database that has no icon of its own. */
	const DATABASE_ICON = 'icon:database';

	let {
		id,
		deps,
		hash = '',
		trashed: trashedDeps = {},
		panel = false,
		lockShown = $bindable(false)
	}: {
		id: string;
		deps?: LivePageDeps;
		hash?: string;
		trashed?: Partial<TrashedDeps>;
		/** Shown in the side panel beside its database, the page behind it holding what stands once in a window. */
		panel?: boolean;
		/** Whether the page is drawn locked, for the panel's bar to say. */
		lockShown?: boolean;
	} = $props();
	/** What stands once in a window is this view's: it is no panel. Bound to the first value, as the view stands as
	 * the one or the other for its life. */
	// svelte-ignore state_referenced_locally
	const windowsOwn = !panel;

	// Deliberately bound to the initial `id` and `deps`: a new id is a new page — the route remounts
	// this view under `{#key}` — and the deps stand for the life of the connection.
	// svelte-ignore state_referenced_locally
	const live = new LivePage(id, deps);
	// The pages around this one, for the editor's *Move to*, and the members picked in its text, told until answered
	// (D-036), kept under the member who picked: bound to the initial id, like the live page.
	// svelte-ignore state_referenced_locally
	const tells = new MentionTells(id, undefined, () => member.member?.id ?? null);
	// The pages a template's page reads around it come from `templates` (D-050).
	// svelte-ignore state_referenced_locally
	const ops = withTemplatePages(livePageOps(id, tells), id, queryClient);
	// The read of the page while the room calls it gone (D-028): bound to the initial id, like the two above.
	// svelte-ignore state_referenced_locally
	const trashedPage = new TrashedPage(id, trashedDeps);

	// What the gone read answered, null while it is on its way or before the page went gone; the undo
	// of its version model, made with it (the editor takes one read-only too). A restore under way.
	// Both `raw`: the model and the undo are class instances the editor and Yjs read by identity.
	let trashedView = $state.raw<TrashedView | null>(null);
	let trashedUndo = $state.raw<PageUndo | null>(null);
	let trashedLoadStarted = false;
	let restoring = $state(false);

	// The mid-edit probe (D-028): what a page gone while open answers — trashed, deleted for good,
	// or a read that failed (unknown: the way back stays). Null while it is on its way; set once per
	// `gone` stop. A `restore` answering `deleted` takes the banner down for the gone line too.
	let probeState = $state<TrashedState | null>(null);
	let probedGone = false;
	let restoreDeleted = $state(false);

	// The gone page read once, only when it went before the editor ever showed (D-028): its newest
	// version, or the word that it holds none. A page trashed while open keeps its editor as it is.
	$effect(() => {
		if (trashedLoadStarted || live.ready || live.status.kind !== 'gone') return;
		trashedLoadStarted = true;
		void trashedPage.load().then((view) => {
			trashedView = view;
			if (view.kind === 'version') trashedUndo = new PageUndo(view.model);
		});
	});

	// The mid-edit probe, once per `gone` stop (not on every render): deleted for good leaves the
	// gone line, trashed or unknown keeps the banner (D-028's 2b).
	$effect(() => {
		if (live.status.kind !== 'gone') {
			probedGone = false;
			probeState = null;
			return;
		}
		if (!live.ready || probedGone) return;
		probedGone = true;
		void trashedPage.probe().then((state) => {
			probeState = state;
		});
	});

	/** The banner: mid-edit, the probe says the page still stands (or its read failed — unknown keeps
	 * the way back); opened while gone, the read found something to show (a version, or the empty
	 * trash). Deleted for good — probed or restored into — leaves today's gone line. */
	const trashBanner = $derived(
		live.status.kind === 'gone' &&
			!restoreDeleted &&
			(live.ready
				? probeState === 'trashed' || probeState === 'failed'
				: trashedView?.kind === 'version' || trashedView?.kind === 'empty')
	);

	/** The banner's words: the edits-matter line mid-edit (they stay in this tab until the page is
	 * restored), the plain one while the page was opened in the trash. */
	const trashBannerText = $derived(live.ready ? m.page_in_trash_editing() : m.page_in_trash());

	/** *Restore*: the page back into the tree (D-028), then the provider rejoins with every edit it
	 * kept; a page the server no longer knows takes the banner down for the gone line; a failure
	 * leaves the banner standing for another click. */
	function restoreNow(): void {
		if (restoring) return;
		restoring = true;
		void trashedPage.restore().then((result) => {
			restoring = false;
			if (result === 'restored') {
				live.reconnect();
				// a template restored comes back among the templates, which the tree does not hold
				refreshTemplates(client);
			}
			else if (result === 'deleted') restoreDeleted = true;
		});
	}

	// A restore made elsewhere — the Trash dialog, another member (D-028): while the status is gone
	// and the banner stands, the shared tree query (the cache the sidebar already fills) is watched;
	// the page's id in a tree answer fetched after this gone stop means the page is back, and the tab
	// rejoins. An answer from before the stop still holds the page it has not yet seen trashed: it is
	// ignored, so a stale cache neither spends the rejoin nor loops one (each new gone stop starts later).
	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	// A template and the pages under it stand outside the tree (D-050): `templates` answers them, the same way.
	const templates = createQuery(() => templatesOptions());
	/** The template this page stands in, itself or above it; null for a page of no template. */
	const template = $derived(templateOf(templates.data, id));

	/** Whether this page is a database (D-052): known once the tree, the templates or `places` tell it, and kept, as the
	 * kind never changes; null while nothing tells it. Until it is known nothing stands where the blocks would. */
	let isDatabase = $state<boolean | null>(null);
	/** Bumped while the kind is unknown: `places` is read again, and asks again after a failed read. */
	let kindAsk = $state(0);
	/** A retry of the kind has come round and it is still unknown: said where the blocks would stand. */
	let kindLate = $state(false);
	/** The kind could not be read: a read failed, or a retry came round with nothing told. Set here from the start, not
	 * worked out where it is shown: a query tells only of the fields read before they changed, and nothing is shown
	 * before the room has spoken. */
	let kindFailed = $state(false);
	$effect(() => {
		void kindAsk;
		if (isDatabase !== null) return;
		const known = databaseKind(id, tree.data, templates.data);
		if (known !== undefined) isDatabase = known;
		const failed = (tree.isError && tree.data === undefined) || (templates.isError && templates.data === undefined);
		kindFailed = known === undefined && (kindLate || failed);
	});
	$effect(() => {
		if (isDatabase !== null) return;
		const timer = setInterval(() => {
			kindLate = true;
			kindAsk += 1;
			if (tree.isError) void tree.refetch();
			if (templates.isError) void templates.refetch();
		}, KIND_RETRY_MS);
		return () => clearInterval(timer);
	});

	/** The rows of this database, made once the page is known to be one and kept while the page stands: the editor and
	 * the view in it are made afresh at each lock and unlock, and what was typed in a cell must not go with them. */
	let pageRows = $state.raw<PageRows | null>(null);
	/** The databases its relations name, read beside it for as long as the page stands (D-055). */
	let pageRelated = $state.raw<RelatedDatabases | null>(null);
	$effect(() => {
		if (isDatabase !== true || pageRows !== null) return;
		untrack(() => {
			const made = new PageRows(id);
			live.onRows = (ids) => made.store.ask(ids);
			made.store.ask(null);
			pageRelated = new RelatedDatabases(id, {
				page: (target) => new LivePage(target, deps === undefined ? undefined : { open: deps.open, loc: deps.loc }),
				rows: (target) => new PageRows(target),
				own: { page: live, rows: made }
			});
			pageRows = made;
		});
	});
	/** The database's view in the live editor. */
	let dbView = $state<DatabaseView | undefined>();
	/** The databases the page's blocks show, joined once each and kept while the page stands. Bound to the initial id. */
	// svelte-ignore state_referenced_locally
	const pageDbs = new PageDatabases(id, { panel, deps: deps === undefined ? undefined : { open: deps.open, loc: deps.loc } });
	/** A cell is on its way to the server: the status line says *Saving…* meanwhile. */
	const rowsSaving = $derived(
		(pageRows !== null && [...pageRows.store.unstored.values()].some((cells) => [...cells.values()].some((cell) => cell.fault === null))) ||
			pageRelated?.saving === true ||
			rowRelatedSaving()
	);
	/** Whether the tree held this page at some answer while this view stood: a page of the tree, never asked of
	 * `places`, in the trash or not. */
	let seenInTree = false;
	/** This page as `places` answers it while neither the tree nor the templates hold it: a row of a database, a page
	 * under one (D-052); undefined for a page one of them holds or held here, and while nothing is known. */
	const placed = $derived.by(() => {
		if (tree.data?.some((one) => one.id === id) === true) seenInTree = true;
		return seenInTree ? undefined : placeOutside(id, tree.data, templates.data);
	});
	/** Where this page stands, from the tree, the templates or `places`. */
	const here = $derived(whereIs(id, tree.data, templates.data));
	/** The database this page is a row of (D-052): the last page above it, when that is one; null for a page that is no
	 * row, undefined while nothing tells it. */
	const rowOf = $derived.by((): string | null | undefined => {
		if (here === undefined) return undefined;
		const parent = here?.above.at(-1);
		return parent !== undefined && parent.database ? parent.id : null;
	});
	/** The row template this page is or stands under (D-060), and its database; null for none, and while nothing tells. */
	const inRowTemplate = $derived(here === undefined || here === null ? null : rowTemplateIn(here.page, here.above));
	/** This page is a row template itself: its database's properties stand under its title. */
	const ownRowTemplate = $derived(inRowTemplate !== null && inRowTemplate.template.id === id ? inRowTemplate : null);
	/** The database whose properties this page shows under its title: a row's, or a row template's; undefined while unknown. */
	const propsOf = $derived(ownRowTemplate !== null ? ownRowTemplate.database : rowOf);
	/** The database a row template is for, where it stands: its name for the line above the title. */
	const templateDb = $derived(ownRowTemplate === null ? undefined : whereIs(ownRowTemplate.database, tree.data, templates.data));
	/** The database's document beside a row's page, made once the page is known to be its row and kept while it stays
	 * one: the editor and the row's head in it are made afresh at each lock and unlock. */
	let rowDb = $state.raw<RowDatabase | null>(null);
	/** A row's page of a database whose rows' pages are wide (D-070): wide as a page's own setting makes it. */
	const rowWide = $derived(rowDb?.layout.wide === true);
	/** Databases the row was moved out of while they held an edit of this tab: still joined, unseen, until the page closes. */
	const leftDbs: RowDatabase[] = [];
	$effect(() => {
		const dbId = propsOf;
		if (dbId === undefined) return;
		untrack(() => {
			const was = rowDb;
			if (was !== null && was.id === dbId) return;
			if (was !== null && was.unsaved()) leftDbs.push(was);
			else was?.destroy();
			rowDb = dbId === null ? null : new RowDatabase(dbId, deps === undefined ? undefined : { open: deps.open, loc: deps.loc });
		});
	});
	/** The row's head in the live editor. */
	let rowHead = $state<RowHead | undefined>();
	/** A database beside the row holds an edit of this tab not stored. */
	function rowDbUnsaved(): boolean {
		return rowDb?.unsaved() === true || leftDbs.some((one) => one.unsaved());
	}
	/** A cell typed into a database related to the row's is on its way. */
	function rowRelatedSaving(): boolean {
		return rowDb?.related.saving === true || leftDbs.some((one) => one.related.saving);
	}

	/** When the current gone stop came, 0 while the status is anything else. */
	let goneAt = 0;
	/** `placed` as it stood when the current gone stop came: an answer from before it may not know the trash yet. */
	let goneFrom: PlaceAnswer = undefined;

	$effect(() => {
		if (live.status.kind !== 'gone') {
			goneAt = 0;
			return;
		}
		const place = placed;
		if (goneAt === 0) {
			goneAt = Date.now();
			goneFrom = place;
		}
		if (!trashBanner) return;
		const inTree = tree.data !== undefined && tree.dataUpdatedAt >= goneAt && tree.data.some((one) => one.id === id);
		const inTemplates =
			templates.data !== undefined && templates.dataUpdatedAt >= goneAt && templates.data.some((one) => one.id === id);
		// a row: a fresh answer of `places` that it stands
		const inPlaces = place !== undefined && place !== null && place !== goneFrom && place.standing;
		if (!inTree && !inTemplates && !inPlaces) return;
		goneAt = Number.POSITIVE_INFINITY; // this stop rejoins once; the next gone stop starts afresh
		live.reconnect();
	});

	// The line under the title: the tree's last edit of this page (D-032), the templates' for a template's page, or the
	// one `places` answers for a row standing; null while none holds the page.
	const lastEdit = $derived(
		lastEditOf(tree.data, id) ?? lastEditOf(templates.data, id) ?? (placed?.standing === true ? editOf(placed.page) : null)
	);
	/** The present day the line words its moment against: read when the view opens and again at each local
	 * midnight, so a page left open into a new day or a new year does not go on wording it against the old one. */
	let today = $state(new Date());
	$effect(() => {
		const now = today;
		const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
		// A timer that fires early or late reads the clock again and arms for the midnight after that.
		const timer = setTimeout(() => (today = new Date()), Math.max(0, midnight - Date.now()));
		return () => clearTimeout(timer);
	});
	const metaLine = $derived(lastEdit === null ? null : lastEditedLine(lastEdit, today, getLocale()));

	// The backlinks above and under the title (D-034) are asked again whenever the tree takes a fresh answer: a page
	// renamed, linked or trashed elsewhere shows there. The context's client, the one the bar's queries read.
	const client = useQueryClient();
	$effect(() => watchTreeForBacklinks(client));

	// The same answer by block of this page: a block others link to shows how many, in its right margin. The live
	// editor only; the trash's read-only version gets none.
	const backlinks = createQuery(() => backlinksOptions(id));
	const blockRefs = $derived(refsByBlock(backlinks.data));

	// The page's comment threads (D-035), read once this tab has joined the room and again each time the room says
	// they changed (`commentsAsk`), never by a timer; the trash's read-only version reads them once. A read that fails
	// keeps the badges it had. Writes go while the page stands; a page gone to the trash takes none.
	const comments = createQuery(() => ({
		...commentsOptions(id),
		enabled: live.commentsAsk > 0 || trashedView?.kind === 'version'
	}));
	// a later ask reads again; the first one only enables the query
	$effect(() => {
		if (live.commentsAsk > 1) untrack(() => void client.invalidateQueries({ queryKey: commentsOptions(id).queryKey }));
	});
	const member = useMember();
	// A comment on selected text waits for this tab's own edits to be stored: the server reads the words it holds. A
	// write that fails while the tab is offline says so.
	// svelte-ignore state_referenced_locally
	const writes = commentOps(id, client, undefined, () => live.saved(), () => live.offline());
	const threads = $derived(threadsByBlock(comments.data));
	const me = $derived(member.member?.id ?? null);
	// What was typed in a comment field and not sent: the signed-in member's, kept in this browser beyond the page.
	// svelte-ignore state_referenced_locally
	const pageDrafts = new PageDrafts(id);
	$effect.pre(() => {
		const who = me;
		untrack(() => pageDrafts.follow(who));
	});
	// The member's picks an earlier page, tab or load could not tell, kept in this browser (D-036): sent as a page opens.
	$effect(() => {
		const who = me;
		if (who !== null) untrack(() => sendLeftPicks(who));
	});
	const drafts = $derived(pageDrafts.map);
	const liveComments = $derived<PageComments>({
		threads,
		me,
		ops: live.status.kind === 'gone' ? null : writes,
		drafts
	});
	const trashedComments = $derived<PageComments>({ threads, me, ops: null, drafts });
	// The page's own threads, under its title; *Add comment* above it opens the field for a new one.
	const ownThreads = $derived(pageThreads(comments.data));
	let composing = $state(false);
	let discussion = $state<PageDiscussion | undefined>();
	/** The live editor, which opens a thread the Inbox leads to. */
	let editor = $state<PageEditor | undefined>();

	// The room says this member's Inbox changed (D-036): the sidebar's number and list are asked again at once.
	$effect(() => {
		if (live.inboxAsk > 0) untrack(() => void client.invalidateQueries({ queryKey: inboxOptions().queryKey }));
	});

	// Every thread of the page in one panel, from the ⋯'s *Comments*: where each stands is read from the page shown,
	// the live one or the trash's version, which takes no writes.
	const allThreads = $derived((comments.data ?? []).map(viewOf));
	// The threads could not be read and none are on hand: the panel says so, with *Retry*; the badges stay as they are.
	const commentsFailed = $derived(
		comments.isError && comments.data === undefined
			? { retry: () => void comments.refetch(), retrying: comments.isFetching }
			: null
	);
	let panelOpen = $state(false);
	/** The thread the panel opens at; null: none, as from the ⋯. */
	let panelAt = $state<string | null>(null);
	const shownModel = $derived(
		live.ready ? live.model : trashedView?.kind === 'version' && trashedUndo !== null ? trashedView.model : null
	);
	const shownUndo = $derived(live.ready ? live.undo : trashedUndo);
	// The titles a page block reads, asked again each time the tree answers; none before its first answer.
	const panelPages = $derived(tree.data === undefined ? undefined : ops.pages());

	/** The ⋯'s *Comments*, with how many threads are open; disabled until the threads were answered, or could not be
	 * read. */
	function commentsEntries(): MenuEntry[] {
		const answer = comments.data;
		const open = answer === undefined ? 0 : answer.filter((thread) => (thread.resolved_at ?? null) === null).length;
		return [
			{
				label: m.comments_title(),
				icon: MessageSquare,
				hint: open > 0 ? m.comments_tab_open({ count: open }) : undefined,
				disabled: answer === undefined && commentsFailed === null,
				action: () => {
					panelAt = null;
					panelOpen = true;
				}
			}
		];
	}

	/** Whether the page is locked (D-039). */
	const locked = $derived(live.look.locked === true);
	/** Whether the editor is drawn locked, made afresh when this changes: it follows `locked`. */
	let drawnLocked = $state(false);

	/** A look row's change, then the menu again in place with the new ticks (offidia's `openMoreMenu(anchor)`), the
	 * focus on the row `label` picked. */
	function changeLook(label: string, change: () => void): () => void {
		return () => {
			change();
			reopenPageMenu(label);
		};
	}

	/** The ⋯ rows of the page's look and lock (offidia's `pageLookItems` and its font tiles): disabled until the document
	 * has arrived and while the page is gone; on a locked page only the lock, as offidia hides the rest. */
	function lookEntries(): MenuEntry[] {
		const off = !live.ready || live.status.kind === 'gone';
		const look = live.look;
		const lockRow: MenuEntry = {
			label: m.page_lock(),
			icon: Lock,
			hint: m.page_lock_hint(),
			checked: look.locked === true,
			disabled: off,
			action: changeLook(m.page_lock(), () => live.model.setLocked(look.locked !== true))
		};
		if (look.locked === true) return [lockRow];
		// A database stands at full width whatever its look says, and holds no text to make small.
		const database = isDatabase === true;
		const font = (value: 'serif' | 'mono' | null, label: string, style?: string): MenuEntry => ({
			label,
			tile: { style },
			checked: (look.font ?? null) === value,
			disabled: off,
			action: changeLook(label, () => live.model.setLook({ font: value }))
		});
		const fonts = [
			font(null, m.page_font_default()),
			font('serif', m.page_font_serif(), `font-family: ${SERIF_STACK}`),
			font('mono', m.page_font_mono(), 'font-family: var(--mono)')
		];
		if (database) return [...fonts, lockRow];
		return [
			...fonts,
			{
				label: m.page_small_text(),
				icon: ALargeSmall,
				checked: look.smallText === true,
				disabled: off,
				action: changeLook(m.page_small_text(), () => live.model.setLook({ smallText: look.smallText !== true }))
			},
			{
				label: m.page_full_width(),
				icon: MoveHorizontal,
				checked: look.fullWidth === true,
				disabled: off,
				action: changeLook(m.page_full_width(), () => live.model.setLook({ fullWidth: look.fullWidth !== true }))
			},
			lockRow
		];
	}

	/** The page was unlocked from the topbar's badge: the badge offers to lock it again until it is clicked or another
	 * page opens. A lock from anywhere ends the offer. */
	let relock = $state(false);
	$effect(() => {
		if (locked) relock = false;
	});
	// A panel says its lock in its own bar.
	$effect(() => {
		if (panel) lockShown = drawnLocked;
	});
	// The badge stands while the page is locked or the offer to lock again stands; this view's own, taken back with it.
	$effect(() => {
		if (!windowsOwn || !live.ready || (!locked && !relock)) return;
		const again = !locked;
		return showLockBadge({
			relock: again,
			click: () => {
				relock = !again;
				live.model.setLocked(again);
			}
		});
	});

	/** Show block `blockId` of the live page: through its editor, which on a locked page opens the folds for this
	 * reader alone, writing nothing (D-039). */
	function reveal(blockId: string): boolean {
		return editor !== undefined ? editor.reveal(blockId) : revealBlock(document, live.model, live.undo, blockId);
	}

	/** A thread's place, from the panel: a block revealed and flashed; the page's open discussion scrolled to and
	 * flashed; the title, for a resolved thread of the page, which the discussion does not show. */
	function goToThread(at: PlacedThread['at'], thread: ThreadView): void {
		const model = shownModel;
		const undo = shownUndo;
		if (at.kind === 'block') {
			if (model === live.model && editor !== undefined) editor.reveal(at.blockId);
			else if (model !== null && undo !== null) revealBlock(document, model, undo, at.blockId);
			return;
		}
		if (at.kind !== 'page') return;
		const box = thread.resolved === null ? pageRoot().querySelector<HTMLElement>('.page-discussion') : null;
		if (box === null) {
			pageRoot().querySelector<HTMLElement>('[data-edit="title"]')?.scrollIntoView({ block: 'center' });
			return;
		}
		box.scrollIntoView({ block: 'center' });
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (!reduced) box.animate(FLASH_KEYFRAMES, { duration: FLASH_MS, easing: 'ease-out' });
	}

	// The gate's registry: this page answers "do I hold an unsaved edit?" so an ended session holds the page
	// instead of taking it down, and it reconnects once the member is signed in again. A reconnect resumes
	// a `signed-out` or a `gone` stop — a sign-in resumes a gone page too, harmless: unless the page was
	// restored, the next `check()` answers `gone` again and the provider stops `gone` again. The page's own
	// Reconnect asks the gate, which resends only to the same member. A member picked in the text and not told yet
	// holds the page too, and is told once the member is back. All answers are released when the view is destroyed.
	const releaseUnsaved = holdUnsaved(
		() => live.unsaved() || tells.pending() || rowsUnsaved() || dbView?.editing() === true || rowDbUnsaved() || rowHead?.editing() === true || pageDbs.unsaved()
	);
	const releaseSignedIn = onSignedInAgain(() => {
		live.reconnect();
		tells.retry();
		pageRows?.store.resend();
		pageRelated?.resend();
		rowDb?.live.reconnect();
		rowDb?.related.resend();
		for (const one of leftDbs) {
			one.live.reconnect();
			one.related.resend();
		}
		pageDbs.reconnect();
	});

	/** A database's rows hold what was typed and not stored (D-052): a cell, an act on a row, a refused creation. */
	function rowsUnsaved(): boolean {
		return pageRows?.unsaved() === true || pageRelated?.unsaved() === true;
	}

	/** The page's title as the cached tree knows it, or `ops.page` for a page it leaves out (a row, D-052); null for a
	 * page neither knows. */
	function titleOf(pageId: string): string | null {
		const pages = queryClient.getQueryData<Page[]>(api.pagesservice.tree.queryKey());
		if (pages === undefined) return null;
		const here = pages.find((one) => one.id === pageId);
		return here === undefined ? (ops.page?.(pageId)?.title ?? null) : here.title;
	}

	/** The open page as Markdown, read at the click, its links leading to this workspace (D-037). */
	function markdown(): string {
		const links = workspaceLinks(location.origin, m.export_picture());
		const trail = crumbsOf(ops.trail?.(id), id, live.model.title(), live.model.icon());
		return pageToMarkdown(live.model.title(), live.model.blocks(), m.editor_ph_title(), titleOf, links, trail);
	}

	/** *Copy as Markdown* (offidia's `moreMenuPageX` row). */
	function copyMarkdown(): void {
		const text = markdown();
		void copyText(text, m.toast_markdown_copied());
	}

	/** The ⋯ rows this view offers (offidia's): the page copied as Markdown, and *Export…*, the tree's dialog on this
	 * page, which reads it from this tab's live model. Disabled until the document has arrived. */
	function exportEntries(): MenuEntry[] {
		const waiting = !live.ready;
		return [
			...(isDatabase === true ? [] : [{ label: m.page_copy_markdown(), icon: Copy, disabled: waiting, action: copyMarkdown }]),
			{
				label: m.tree_export(),
				icon: Upload,
				hint: 'Markdown · HTML · PDF',
				disabled: waiting,
				action: () => openExport(id)
			}
		];
	}

	/** The ⋯'s *Save as template* (offidia's `saveAsTemplate`): a copy of the page and what stands under it as a template
	 * (D-050). Not on a template's page, nor before the templates answered, which tells whether it is one. On a row, a
	 * template of its database's rows instead (D-060), unless that database is locked; none on a row template. */
	function templateEntries(): MenuEntry[] {
		if (templates.data === undefined || template !== null || here === undefined || inRowTemplate !== null) return [];
		const database = rowOf;
		if (database === undefined || database === null) {
			return [{ label: m.tpl_save_as(), icon: LayoutTemplate, action: () => void saveAsTemplate(client, id) }];
		}
		if (rowDb?.live.look.locked === true) return [];
		return [{ label: m.tpl_save_as(), icon: LayoutTemplate, action: () => void saveRowAsTemplate(database) }];
	}

	/** *Save as template* on a row: a copy of it, a template of `database`'s rows, titled as the row. */
	async function saveRowAsTemplate(database: string): Promise<void> {
		const made = await makeRowTemplate(client, database, id);
		if (made !== null) toast(m.db_tpl_saved({ name: templateName(made) }));
	}

	/** Whether the page's blocks are blank (offidia's `isBlankPage`): read at once and again at each change of them. */
	let blank = $state(false);
	$effect(() => {
		if (!live.ready) return;
		const model = live.model;
		blank = isBlank(model.blocks());
		return model.observe(() => {
			blank = isBlank(model.blocks());
		});
	});
	/** The templates' hint shows on a blank page that is live, unlocked and no template's — once the templates have
	 * answered whether it is one. Their answer, not the query's state: a read under way with no answer yet stands
	 * pending, and the hint, which reads the templates too, would come and go with each read. */
	const showHint = $derived(
		live.ready &&
			isDatabase === false &&
			blank &&
			!locked &&
			live.status.kind !== 'gone' &&
			templates.data !== undefined &&
			template === null &&
			here !== undefined &&
			inRowTemplate === null
	);
	/** *Use* on a template's page: a new page from the template, at the top level, opened. */
	let using = $state(false);
	async function useTemplate(templateId: string): Promise<void> {
		using = true;
		try {
			await pageFromTemplate(client, templateId, null);
		} finally {
			using = false;
		}
	}

	/** What is selected on the live page now: whole blocks, their subtrees with them, or words of its title or blocks;
	 * null for nothing. */
	function selectedNow(): Selected | null {
		const root = entryEl;
		if (root === null || !live.ready) return null;
		const model = live.model;
		const ids = [...root.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.dataset.id ?? '');
		if (ids.length > 0) {
			const blocks = members(model, heads(model, ids)).flatMap((one) => model.block(one) ?? []);
			return { text: blocks.map(blockText).join('\n'), blocks: blocks.length };
		}
		const selection = document.getSelection();
		if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
		const range = selection.getRangeAt(0);
		const common = range.commonAncestorContainer;
		const at = common instanceof Element ? common : common.parentElement;
		if (at === null || !root.contains(at) || at.closest('.blocks, [data-edit="title"]') === null) return null;
		return { text: rangeText(range), blocks: 0 };
	}

	/** What was selected as the ⋯ was pressed, and when: the press takes the focus, and a block selection ends with it
	 * before the menu is built (offidia's `selSnap`). */
	let pressed: { selected: Selected | null; at: number } | null = null;
	$effect(() => {
		if (!windowsOwn) return;
		const onPress = (event: PointerEvent): void => {
			const target = event.target;
			if (target instanceof Element && target.closest('[data-page-more]') !== null) {
				pressed = { selected: selectedNow(), at: Date.now() };
			}
		};
		window.addEventListener('pointerdown', onPress, { capture: true });
		return () => window.removeEventListener('pointerdown', onPress, { capture: true });
	});

	/** The ⋯'s foot (offidia's `pageStatsEl`): how long the page is, read now, and the tree's creation and last edit;
	 * nothing until the document has arrived. */
	function statsEntries(): MenuEntry[] {
		if (!live.ready) return [];
		const press = pressed;
		const recent = press !== null && Date.now() - press.at < 1500 ? press.selected : null;
		const page = tree.data?.find((one) => one.id === id) ?? (placed?.standing === true ? placed.page : undefined);
		if (isDatabase === true) return databaseNotes(page);
		return statsNotes({
			title: live.model.title(),
			blocks: live.model.blocks(),
			selected: selectedNow() ?? recent,
			created: page === undefined ? null : { at: page.created_at, by: page.created_by.name },
			edited: lastEdit,
			now: new Date(),
			locale: getLocale()
		});
	}

	/** The ⋯'s foot of a database: how many rows it holds, once they are read, instead of words and characters; then
	 * who made the page and last edited it, as for any page. */
	function databaseNotes(page: Page | undefined): MenuEntry[] {
		const now = new Date();
		const locale = getLocale();
		const notes: string[] = [];
		const store = pageRows?.store;
		if (store !== undefined && store.loaded) {
			const count = store.rows.length;
			notes.push(m.db_stats_rows({ count, shown: count.toLocaleString(locale) }));
		}
		if (page !== undefined) {
			notes.push(m.page_stats_created({ time: versionStamp(page.created_at, now, locale), name: page.created_by.name }));
		}
		if (lastEdit !== null) notes.push(m.page_last_edited({ time: versionStamp(lastEdit.at, now, locale), name: lastEdit.by }));
		return notes.map((note) => ({ note }));
	}

	// The page's offers to the topbar's ⋯, while this view stands, each at its rank: the look and lock above everything
	// else, as offidia's; the comments before the export rows, as its *View comments*; the export rows before history's;
	// *Save as template* after them; how long the page is at the foot, under every row. A view in the side panel offers
	// none: the ⋯ is the page's behind it.
	const releaseMenus = windowsOwn
		? [
				offerPageMenu(lookEntries, 1),
				offerPageMenu(commentsEntries, 5),
				offerPageMenu(exportEntries, 10),
				offerPageMenu(templateEntries, 15),
				offerPageMenu(statsEntries, 100)
			]
		: [];

	// The tree's row for this page shows the title as typed here, before the server's copy catches up — but
	// only once the document has arrived: until the first sync the live title is empty, and the row is
	// better off keeping the server's copy than flashing *Untitled*. The document itself stands here too,
	// for the search dialog's *In current page* scope to search inside. The page's own: a panel's row claims neither.
	$effect(() => {
		if (!windowsOwn || !live.ready) return;
		openTitle.id = id;
		openTitle.title = live.title;
		openDocument.id = id;
		openDocument.model = live.model;
	});

	// The server noted this open when the editor connected (D-015): Recent, here and in search, reads it again.
	$effect(() => {
		if (live.ready) void queryClient.invalidateQueries({ queryKey: ['recentservice', 'list'] });
	});

	/** The block of the jump this view last made while the address named another: the Inbox, a block link and a
	 * backlink ask for the jump first and then go to the block's address, whose hash then asks for nothing more. */
	let hashFollows: string | null = null;
	/** The block the app's own last navigation (`goto`) went to the address of. A search hit on this page changes no
	 * address: the hash typed by hand after it is no `goto`, and reveals its block. */
	let gotoHash: string | null = null;

	// A block link's hash (`#<blockId>`), fresh from the URL or moved by a hash-only navigation: ask
	// for the jump; the effect below reveals it, the document shown or not. The hash a `goto` brings right after a jump
	// already made reveals the block no second time.
	$effect(() => {
		const blockId = blockIdOf(hash);
		untrack(() => {
			const made = hashFollows;
			const went = gotoHash;
			hashFollows = null;
			gotoHash = null;
			const follows = blockId !== null && blockId === made && blockId === went;
			if (blockId !== null && !follows) requestBlockJump(id, blockId);
		});
	});

	/** The document shows: it has arrived, and what the page is is known, so its blocks stand where it has any. */
	const shows = $derived(live.ready && isDatabase !== null);
	/** Set once the view is destroyed: a late answer to the jump's forward read then does nothing. */
	let destroyed = false;

	// A jump asked for this page (search, the Inbox; block links arrive as the hash above): this view holds it while
	// the document is on its way, however long that takes; once the document shows, reveal the block; one the document
	// lacks may have been moved, and is followed where it went. The Inbox's jump reads the member's entry about the
	// block once it shows, never before (D-036).
	$effect(() => {
		const pending = blockJump.pending;
		if (!windowsOwn || pending === null || pending.pageId !== id) return;
		if (!shows) {
			untrack(() => holdBlockJump(id));
			return;
		}
		untrack(() => {
			const jump = takeBlockJump(id);
			if (jump === null) return;
			const { pageId, blockId, told } = jump;
			if (blockIdOf(hash) !== blockId) hashFollows = blockId;
			void tick().then(() => {
				const shown = reveal(blockId);
				if (shown) {
					if (told) void readBlock(client, pageId, blockId);
					return;
				}
				const asked = id;
				void movedTo(asked, blockId).then((went) => {
					// A late answer never pulls the member back: the view left, or showing another page, does nothing.
					if (destroyed || id !== asked) return;
					if (went === null) {
						toast(m.search_block_missing());
						return;
					}
					// The entry went with the block: it is read where the block shows.
					requestBlockJump(went.pageId, went.blockId, told);
					void goto(`/p/${went.pageId}#${went.blockId}`, { replace: true });
				});
			});
		});
	});

	// A thread the Inbox leads to (D-036): held while the document is on its way, as the block's jump above; once the
	// document shows, the threads are read afresh — the cache may be older than the entry — and the thread opens where
	// it stands now. The entry is read once the thread shows, never before: a read that fails, a view gone meanwhile, or
	// a thread no longer here leaves it unread.
	$effect(() => {
		const pending = threadJump.pending;
		if (!windowsOwn || pending === null || pending.pageId !== id) return;
		if (!shows) {
			untrack(() => holdThreadJump(id));
			return;
		}
		untrack(() => {
			const threadId = takeThreadJump(id);
			if (threadId === null) return;
			void openFromInbox(threadId);
		});
	});

	/** Show thread `threadId`: open at its block, the discussion for the page's own, the panel for a resolved one, one
	 * whose place is gone or one on a block no row shows; then read its entries. */
	async function openFromInbox(threadId: string): Promise<void> {
		const asked = id;
		let answer: CommentThreadWire[];
		try {
			answer = await client.fetchQuery(commentsOptions(asked));
		} catch {
			if (!destroyed && id === asked) toast(m.comments_failed_action());
			return;
		}
		if (destroyed || id !== asked) return;
		const views = answer.map(viewOf);
		const thread = views.find((one) => one.id === threadId);
		if (thread === undefined) {
			// A thread moved with its block leads to its new page the next time the Inbox is read.
			toast(m.inbox_gone());
			void client.invalidateQueries({ queryKey: inboxOptions().queryKey });
			return;
		}
		// The fresh answer shown first: the discussion and the popover read it from the cache.
		await tick();
		if (destroyed) return;
		const placed = placeThreads(live.model.blocks(), views).find((one) => one.thread.id === threadId);
		const at: PlacedThread['at'] = placed?.at ?? { kind: 'gone' };
		const open = thread.resolved === null;
		let shown = false;
		if (open && at.kind === 'block') {
			shown = reveal(at.blockId);
			if (shown) editor?.openThread(at.blockId, threadId);
		} else if (open && at.kind === 'page') {
			goToThread(at, thread);
			shown = true;
		}
		if (!shown) {
			panelAt = threadId;
			panelOpen = true;
		}
		void readThread(client, threadId);
	}

	/** The live editor's entry, where the title is looked for. */
	let entryEl = $state<HTMLDivElement | null>(null);
	/** The trash's read-only version's entry. */
	let trashedEl = $state<HTMLDivElement | null>(null);
	/** Where this view's own elements are looked for: never the document, which may show a second view beside. */
	function pageRoot(): ParentNode {
		return entryEl ?? trashedEl ?? document;
	}

	/** Where the scroller stood as the editor is made afresh for a lock or an unlock: put back once it shows. */
	let scrollAt: { el: Element; top: number } | null = null;
	$effect.pre(() => {
		const next = locked;
		if (next === drawnLocked) return;
		// The editor, the database's view and the row's head in it are made afresh: what an open editor of a cell or a
		// value holds is written first, and one holding what is no value stays, the lock drawn once it closes.
		const editing = dbView?.editing() === true || rowHead?.editing() === true;
		const written = untrack(() => dbView?.settle() !== false && rowHead?.settle() !== false);
		// a database shown in a block keeps its open editor through the lock as the page's own view does
		const shownWritten = untrack(() => pageDbs.settle());
		if ((editing && !written) || !shownWritten) return;
		drawnLocked = next;
		const el = untrack(() => entryEl?.closest('.scroller') ?? null);
		scrollAt = el === null ? null : { el, top: el.scrollTop };
	});
	$effect(() => {
		void drawnLocked;
		const at = scrollAt;
		if (at !== null) at.el.scrollTop = at.top;
	});

	// A page just made (`title-select.ts`): once its document shows, the title takes the focus with all of its
	// text selected, so typing names the page (offidia's `go(id, { focusTitle: 'select' })`).
	$effect(() => {
		if (!live.ready) return;
		untrack(() => {
			const asked = takeTitleSelect(id); // it takes: bound first, never called inside the condition
			if (!asked) return;
			void tick().then(() => {
				const title = entryEl?.querySelector<HTMLElement>('[data-edit="title"]') ?? null;
				if (title === null) return;
				title.focus();
				document.getSelection()?.selectAllChildren(title);
			});
		});
	});

	// On a page that is no ordinary one — a database, or one whose kind is not known yet — the title's own ways into the
	// blocks (Enter, ↓ at its end) would make a block where none may stand: Enter goes to the view's first cell instead,
	// and ↓ stays the browser's. Heard before the title hears it.
	$effect(() => {
		const el = entryEl;
		if (el === null) return;
		const onKey = (event: KeyboardEvent): void => {
			const target = event.target;
			if (isDatabase === false || !(target instanceof HTMLElement) || target.dataset.edit !== 'title') return;
			if (event.isComposing || event.keyCode === 229) return;
			const down = event.key === 'ArrowDown' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
			if (event.key !== 'Enter' && !down) return;
			event.stopPropagation();
			if (down) return;
			event.preventDefault();
			dbView?.focusFirst();
		};
		el.addEventListener('keydown', onKey, true);
		return () => el.removeEventListener('keydown', onKey, true);
	});

	onDestroy(() => {
		destroyed = true;
		// A jump this view held goes with it: opening the page later by hand jumps nowhere. A panel holds none, and the
		// page of its row may hold one now.
		if (windowsOwn) {
			dropBlockJump(id);
			dropThreadJump(id);
		}
		live.onRows = null;
		pageRows?.destroy();
		pageRelated?.destroy();
		rowDb?.destroy();
		for (const one of leftDbs) one.destroy();
		pageDbs.destroy();
		pageDrafts.close();
		live.destroy();
		tells.close();
		releaseUnsaved();
		releaseSignedIn();
		for (const release of releaseMenus) release();
		// Let the id go only if it is still this view's own: a new id mounts its view before the old one is
		// destroyed, and that view's claim must stand. The document goes with it, by the same rule.
		if (windowsOwn && openTitle.id === id) openTitle.id = null;
		if (windowsOwn && openDocument.id === id) {
			openDocument.id = null;
			openDocument.model = null;
		}
	});

	/** The tab's title: the document's, or the placeholder while it is empty, kept live. */
	const headTitle = $derived(live.title === '' ? m.editor_ph_title() : live.title);

	/** The way back for a sign-in opened in a new tab: this page's own path. */
	const signInHref = $derived(`/sign-in?return_to=${encodeURIComponent(`/p/${id}`)}`);

	/** What is typed here and not stored, once what an open editor of a cell or a value holds is handed on: one still
	 * open holds what is no value. A pick not told yet stops nothing: it is kept in this browser for the member's next
	 * page. */
	function holding(): boolean {
		dbView?.settle();
		rowHead?.settle();
		pageDbs.settle();
		return live.unsaved() || rowsUnsaved() || dbView?.editing() === true || rowDbUnsaved() || rowHead?.editing() === true || pageDbs.unsaved();
	}

	/** How long `leave` waits for the edits to be stored before it asks. */
	const LEAVE_WAIT_MS = 2000;
	/** How often `leave` looks whether the rows of a database shown here are stored. */
	const LEAVE_LOOK_MS = 50;

	/** The rows on their way to the server stored, or `ms` gone by. */
	async function rowsSaved(ms: number): Promise<void> {
		for (let left = ms; left > 0 && (rowsSaving || pageDbs.saving()); left -= LEAVE_LOOK_MS) {
			await new Promise((resolve) => setTimeout(resolve, LEAVE_LOOK_MS));
		}
	}

	/** The panel leaves this page by the navigation `go`: what is open is settled, the edits are given a moment to be
	 * stored, and only what is still not stored asks the leave question. Declined, nothing goes. */
	export async function leave(go: () => Promise<void>): Promise<void> {
		if (holding()) {
			await Promise.all([live.saved(LEAVE_WAIT_MS), rowDb?.live.saved(LEAVE_WAIT_MS), rowsSaved(LEAVE_WAIT_MS), pageDbs.saved(LEAVE_WAIT_MS)]);
			// gone meanwhile by another navigation, which weighed what it held
			if (destroyed) return;
			if (holding()) {
				const free = confirm(m.page_leave_confirm());
				if (!free) return;
				granted = true;
			}
		}
		try {
			await go();
		} finally {
			granted = false;
		}
	}

	beforeNavigate((navigation) => {
		// A hash or a query change keeps a page open: nothing is left, nothing to ask. One that reloads the document
		// (another origin, a reload link) does leave it. The panel's row stays only while the address names it.
		const to = navigation.willUnload ? null : navigation.to;
		const stays = to !== null && (panel ? panelRow(to.url) === id : to.url.pathname === navigation.from?.url.pathname);
		const unsaved = holding();
		takeGrant(navigation);
		const blocked = leaveBlocked(unsaved, navigation.type, stays, () => askOnce(navigation));
		if (blocked) navigation.cancel();
		gotoHash = !blocked && navigation.type === 'goto' ? blockIdOf(navigation.to?.url.hash ?? '') : null;
	});

	/** The statuses that need the reader: only these are announced; `Saving…` / `Saved` on every
	 * keystroke would drown a screen reader. */
	const alarm = $derived(['offline', 'signed-out', 'gone', 'refused'].includes(live.status.kind));

	/** The status the line tells: *Saving…* too while a cell of the database's rows is on its way. */
	const shownStatus = $derived<CollabStatus>(live.status.kind === 'synced' && rowsSaving ? { kind: 'saving' } : live.status);

	/** The status line's text, one message per status; `refused` names the server's code. */
	function statusLine(status: CollabStatus): string {
		switch (status.kind) {
			case 'connecting':
				return m.page_status_connecting();
			case 'synced':
				return m.page_status_saved();
			case 'saving':
				return m.page_status_saving();
			case 'offline':
				return m.page_status_offline();
			case 'signed-out':
				return m.page_status_signed_out();
			case 'gone':
				return m.page_status_gone();
			case 'refused':
				return m.page_status_refused({ code: status.code });
		}
	}

	/** The tab icon for the page's icon: an emoji's at once, a named icon's once it has drawn; null while
	 * there is none (the default tab icon stands). */
	let faviconHref = $state<string | null>(null);
	$effect(() => {
		const icon = live.icon ?? (isDatabase === true ? DATABASE_ICON : null);
		if (icon === null || parseIcon(icon) === null) {
			faviconHref = icon === null ? null : emojiFavicon(icon);
			return;
		}
		faviconHref = null;
		let alive = true;
		void pageFavicon(icon).then((href) => {
			if (alive) faviconHref = href === '' ? null : href;
		});
		return () => {
			alive = false;
		};
	});
</script>

<svelte:head>
	{#if windowsOwn}
		<title>{headTitle}</title>
		{#if faviconHref !== null}
			<link rel="icon" href={faviconHref} />
		{/if}
	{/if}
</svelte:head>

<p class="status" class:wide={live.look.fullWidth === true || isDatabase === true || rowWide} data-status-line>
	<span>{#if !alarm}{statusLine(shownStatus)}{/if}</span>
	<span role="status">{#if alarm && trashBanner}{trashBannerText}{:else if alarm}{statusLine(live.status)}{/if}</span>
	{#if live.status.kind === 'signed-out'}
		<a class="sign-in" href={signInHref} target="_blank" rel="noopener">{m.signin_button()}</a>
		<button class="reconnect" type="button" onclick={() => askAgain()}>{m.page_reconnect()}</button>
	{/if}
</p>

{#if trashBanner}
	<div class="trash-banner">
		<button class="reconnect" type="button" disabled={restoring} onclick={restoreNow}>{m.page_restore()}</button>
	</div>
{/if}

{#snippet headTools()}
	{#if liveComments.ops !== null}
		<button type="button" onclick={() => void discussion?.focusNew()}><MessageSquare size={16} />{m.comments_add_page()}</button>
	{/if}
	<BacklinksTool {id} />
{/snippet}
{#snippet headEnd()}
	{#if rowDb !== null}
		{#key rowDb}
			<RowHead bind:this={rowHead} {live} db={rowDb} page={here?.page} locked={drawnLocked} {today} template={ownRowTemplate !== null} beside={panel} rightTaken={panelOpen} />
		{/key}
	{/if}
	<BacklinksList {id} />
	<PageDiscussion bind:this={discussion} threads={ownThreads} {me} ops={liveComments.ops} {drafts} bind:composing />
{/snippet}
{#snippet trashedHeadEnd()}
	{#if rowDb !== null && trashedView?.kind === 'version'}
		{@const model = trashedView.model}
		{#key rowDb}
			<RowHead live={{ id, doc: model.doc, undo: null, title: model.title(), icon: model.icon() }} db={rowDb} page={here?.page} locked {today} readonly template={ownRowTemplate !== null} beside={panel} rightTaken={panelOpen} />
		{/key}
	{/if}
	<PageDiscussion threads={ownThreads} {me} ops={null} {drafts} composing={false} />
{/snippet}

{#if template !== null}
	{@const held = template}
	<!-- A template's page says so above its title (D-050), with the way to make a page from it. -->
	<div class="template-line" class:wide={live.look.fullWidth === true || isDatabase === true} data-template-line>
		<LayoutTemplate size={14} aria-hidden="true" />
		<span>{held.id === id ? m.tpl_line() : m.tpl_line_under({ name: held.title === '' ? m.tpl_untitled() : held.title })}</span>
		<button class="reconnect" type="button" disabled={using} onclick={() => void useTemplate(held.id)}>{m.tpl_use()}</button>
	</div>
{:else if ownRowTemplate !== null}
	{@const dbTitle = templateDb?.page.title ?? ''}
	{@const [before, after] = m.db_tpl_banner({ db: '\u0000' }).split('\u0000')}
	<!-- A row template's page says whose it is (D-060): the database named in the sentence, as a link to it. -->
	<div class="template-line" class:wide={live.look.fullWidth === true || rowWide} data-row-template-line>
		<LayoutTemplate size={14} aria-hidden="true" />
		<span>{before}<a class="template-db" href="/p/{encodeURIComponent(ownRowTemplate.database)}">{dbTitle === '' ? m.editor_ph_title() : dbTitle}</a>{after}</span>
	</div>
{/if}

{#snippet liveBody()}
	{#if isDatabase === true && pageRows !== null && pageRelated !== null}
		<DatabaseView bind:this={dbView} doc={live.doc} {id} rows={pageRows} related={pageRelated} locked={drawnLocked} {today} {panel} />
	{:else if kindFailed}
		<p class="kind-line" role="status" data-kind-failed>{m.db_kind_unknown_failed()}</p>
	{/if}
{/snippet}
{#snippet trashedBody()}
	{#if isDatabase === true && pageRows !== null && pageRelated !== null && trashedView?.kind === 'version'}
		<DatabaseView doc={trashedView.model.doc} {id} rows={pageRows} related={pageRelated} readonly {today} />
	{/if}
{/snippet}

{#if live.ready}
	<div class="page-entry" class:db={isDatabase === true} bind:this={entryEl}>
		{#key drawnLocked}
			<PageEditor bind:this={editor} model={live.model} undo={live.undo} pageId={id} {ops} locked={drawnLocked} meta={metaLine} {headTools} {headEnd} {blockRefs} comments={liveComments} body={isDatabase === false ? undefined : liveBody} databases={pageDbs} wide={rowWide} />
		{/key}
		{#if showHint && entryEl !== null}
			<TemplateHint pageId={id} entry={entryEl} database={rowOf ?? undefined} now={() => ({ blank, locked, hasIcon: live.icon !== null })} />
		{/if}
	</div>
{:else if live.status.kind === 'gone' && trashedView?.kind === 'version' && trashedUndo !== null}
	<div class="page-entry" class:db={isDatabase === true} bind:this={trashedEl}>
		<PageEditor model={trashedView.model} undo={trashedUndo} pageId={id} {ops} readonly headEnd={trashedHeadEnd} comments={trashedComments} body={isDatabase === false ? undefined : trashedBody} wide={rowWide} />
	</div>
{/if}

{#if windowsOwn}
	<CommentsPanel
		open={panelOpen}
		model={shownModel}
		threads={allThreads}
		{me}
		ops={live.ready ? liveComments.ops : null}
		{drafts}
		pages={panelPages}
		onclose={() => (panelOpen = false)}
		ongo={goToThread}
		at={panelAt}
		failed={commentsFailed}
	/>

	<PageHistory {id} {live} row={rowOf ?? null} database={isDatabase === true} />
{/if}

<style>
	/* offidia's faint tone: one quiet line above the title, nothing to click unless the session died. */
	.status {
		max-width: 780px;
		margin: 0 auto;
		padding: 12px 72px 0;
		color: var(--faint);
		font-size: 13.5px;
		font-family: var(--font);
	}

	/* A database's page stands at full width whatever its look says (offidia's `.db-page`), as a page at full width does. */
	@media (min-width: 761px) {
		.page-entry.db :global(.page) {
			max-width: none;
			padding-left: 96px;
			padding-right: 96px;
		}
	}

	/* The line where the view will stand, while what the page is cannot be read. */
	.kind-line {
		margin: 8px 0 0;
		color: var(--faint);
		font-size: 13.5px;
	}

	/* A page at full width (D-039): the line stands over the page's own edge, as the page does. */
	@media (min-width: 761px) {
		.status.wide {
			max-width: none;
			padding-left: 96px;
			padding-right: 96px;
		}
	}

	/* What this tab's connection is doing is no part of the page on paper, nor is the trash's way back. */
	@media print {
		.status,
		.trash-banner,
		.template-line {
			display: none;
		}
	}

	/* A template's line (D-050): the status line's column and tone, its way out at the end. */
	.template-line {
		display: flex;
		align-items: center;
		gap: 6px;
		max-width: 780px;
		margin: 0 auto;
		padding: 12px 72px 0;
		color: var(--muted);
		font-size: 13.5px;
		font-family: var(--font);
	}

	.template-db {
		color: var(--fg);
		font-weight: 600;
	}

	@media (min-width: 761px) {
		.template-line.wide {
			max-width: none;
			padding-left: 96px;
			padding-right: 96px;
		}
	}

	.sign-in {
		margin-inline-start: 8px;
		color: inherit;
		text-decoration: underline;
	}

	.reconnect {
		margin-inline-start: 8px;
		padding: 2px 10px;
		font: inherit;
		color: var(--fg);
		background: var(--hover);
		border: none;
		border-radius: 5px;
		cursor: pointer;
	}

	/* The trash banner (D-028): the gone line's place; its words stand in the status line above (one
	   announcement), so this holds the way back only. */
	.trash-banner {
		max-width: 780px;
		margin: 0 auto;
		padding: 12px 72px 0;
		color: var(--fg);
		font-size: 13.5px;
		font-family: var(--font);
	}

	/* offidia's page entry (motion.js:176-178): opening a page fades it in and rises it 10px over
	   380ms `EASE_OUT`. The route keys this view by id, so the entry plays once per page opened and
	   never on a sync; under reduced motion the rise is dropped and the fade stays, as motion.css:126. */
	.page-entry {
		position: relative;
		animation: page-in 380ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	@keyframes page-in {
		from {
			opacity: 0;
			transform: translateY(10px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.page-entry {
			animation: page-fade 380ms ease-out;
		}

		@keyframes page-fade {
			from {
				opacity: 0;
			}
		}
	}
</style>
