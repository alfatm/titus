<!--
	The editor over one page model: the page's icon above its title and, on the live page, the line saying
	when it was last edited and by whom, then the page's blocks in order, as offidia's `renderRange` draws them
	(`view-page.js:109-138`) — the deeper blocks after a closed toggle are not rendered (`hideBelow`), and the
	numbered-list counter runs per visual indent level.

	The list is re-read whenever `model.observe` reports a change; the blocks keep their DOM (the `each` is
	keyed by id), so the caret in an untouched block survives every re-render. The undo keys are routed
	here: `Ctrl/Cmd+Z` undoes, `Ctrl+Y`, `Ctrl/Cmd+Shift+Z` redo — and the browser's own
	`historyUndo`/`historyRedo` inputs are prevented, so no keystroke edits the DOM behind the model's
	back (offidia's events.js:20-25). A `Restore` with a caret puts it back in the named editable — in a
	table, in the cell it names —, one with a block selection selects those blocks again, and `null` leaves
	focus alone.

	It also hands every block and the title the `EditorNav` their keys ask for (`nav.ts`): the neighbour
	as the rows are drawn, and a caret put into an editable once the DOM caught up — the same door
	`applyRestore` walks for undo. The page's id rides the nav, so a block-level caller can name the page.

	Beside the rows stands the gutter (`Gutter.svelte`): `+` adds a block, `⋮⋮` opens the block menu.
	Files dragged from the desktop land on the blocks where the drop line shows, one block per file
	(`media/drop.ts`). Over a selection floats the format bar (`FormatBar.svelte`, offidia's
	ui-format-toolbar.js), mounted unless the editor is readonly; a plain click on a link leaves the
	caret and stands the link card under it, and Ctrl/⌘+click — a plain click in the preview — opens
	the link (D-027, `LinkCard.svelte`); a plain click on a page mention chip opens it at once, no card. A plain click
	on an equation opens its editor (`TexPopover.svelte`, D-040), one on a date its popover (`DatePopover.svelte`,
	D-044).

	The block selection (`block-select.svelte.ts`, offidia's select-blocks.js) stands over the rows:
	Escape or Ctrl+A in a block and Shift+click on a row select it and its neighbours; the covered
	rows wear `data-selected`, the keys of the selection — Escape, Enter (over an equation block, its editor),
	Backspace, Delete, the arrows, Ctrl+A — and its copy, cut and paste are answered while the off-screen sink holds the focus, and a
	plain click clears it through the sink's blur. The mouse drags it too (`rubber.ts`): a press on the
	page's own area draws the rubber band over the rows it crosses, and a text drag that leaves its
	block selects the spanned rows — both autoscroll near the scroller's edge. A plain click on the
	page's own area below the last row opens the page's next block (offidia's `onPageClick`); it never
	follows a band drag — the band swallows that click. Left for lane E1c and
	after: the arrows between blocks, the remaining Ctrl chords, inline format keys, auto-replace, block drag.

	Handed the page's comments (D-035), a block with open threads shows 💬 N in its right margin, and its comments open
	at the block (`CommentPopover.svelte`); what is typed there and not sent is kept by the page (`comments.drafts`).
	Closed by a key, the caret or the block selection goes back to where it stood; the selection stands while its
	comment is written. The words an open thread hangs on are lit (`comment-paint.ts`), and a plain click on them opens
	that thread alone at the words, the caret left in the text; a block's own popover shows its own threads and the
	resolved ones about its text. A paste keeps the marks of a thread whose words were cut from this page.
	A comment on selected words (`nav.comments.openText`) asks in the popover with the words lit beside the page's
	document (`comment-range.ts`), following them through other people's edits; the server marks them once it is sent.

	With `readonly` it draws a page that cannot change (the history panel's preview, offidia's `roBlocks`):
	no editable, no key, every toggle open; and the live editor leaves a keystroke inside a dialog alone.
	With `locked` it draws a locked page (D-039) as read-only, but each toggle opens and closes for this reader alone,
	starting as stored and writing nothing, and the comments take their writes. The page's look (D-039), read from
	its own model, rides the root as `data-font`, `data-small` and `data-wide` (wide too when the owner says, D-070); a
	lock arriving while someone types first takes the focus out of the page, so the editable hands over every character
	before it is replaced. Its cover
	(`PageCover.svelte`) stands before the page's column, as wide as the scroller, with its tools only where the page
	can change; *Add cover* in the head's hover row sets a gradient at random, one undo step. Its tags stand under the
	title (`PageTags.svelte`, D-047); *Add tag* in the hover row, while it wears none, opens their row and picker.
	A read-only page can carry the history's marks of what a version changed (`marks`, `titleDiff`, `tables`)
	and the characters changed inside a block.
	Handed a `body` (a database's view, D-052), the editor draws it where the blocks would stand and draws no block: nothing
	of the blocks works there (no slash, no paste of blocks, no click under the last row making one, no file drop, no block
	selection, no Ctrl+Alt+T); the cover, icon, title, tags and what the head is handed stay as on any page.
-->
<script lang="ts">
	import { flushSync, onDestroy, tick, untrack } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import type { Snippet } from 'svelte';
	import { keyOwner } from '#lib/shell/row-panel.svelte';

	import Block from './Block.svelte';
	import Columns from './Columns.svelte';
	import CommentPopover from './CommentPopover.svelte';
	import FormatBar from './FormatBar.svelte';
	import Gutter from './Gutter.svelte';
	import LinkCard from './LinkCard.svelte';
	import PageCover from './PageCover.svelte';
	import PageIcon from './PageIcon.svelte';
	import PageTags from './PageTags.svelte';
	import DatePopover from './DatePopover.svelte';
	import TexPopover from './TexPopover.svelte';
	import Title from './Title.svelte';
	import { editableCtx } from './assist';
	import { randomCover } from './cover';
	import { members, planDelete, planDuplicate, planIndent, planMoveRange, planTurn, runPlan } from './block-actions';
	import { isCommandKey, openSelectionCommand } from './block-command';
	import { insertBlocks, readBlocks, rebaseIndents, writeBlocks } from './block-clipboard';
	import { crumbsOf } from './breadcrumb';
	import { BlockSelection } from './block-select.svelte';
	import { caretOffset, codeOffsetAt, holdSelection, offsetOf, putSelection, readCodeText, setCaret } from './caret';
	import type { HeldSelection } from './caret';
	import { domRange, followRange, lightPending, storedText } from './comment-range';
	import type { SelectedText, StoredRange } from './comment-range';
	import {
		blockThreads,
		cutThreads,
		isCommentKey,
		openCount,
		openTexts,
		pasteMarks,
		rememberCut,
		replacedWords,
		threadOf
	} from './comments';
	import { acrossClip, editablesAcross, markedAcross, markedEditable, partIn, rangeHtml, wholeChips } from './mark-clip';
	import type { CommentRange, PageComments, TextCommentResult } from './comments';
	import { bar } from './format-bar.svelte';
	import { altGrText, isToggleAllKey, toggleAll, TURN_KEYS } from './keys';
	import type { SlashKind } from './kinds';
	import { openHref } from './link';
	import { openChip, openTexBlock } from './math-chip';
	import { setDiagramView } from './code-tools';
	import { diagramOnly } from './mermaid';
	import { DATE_SEL, openDateChip } from './date-chip';
	import { fileDrop } from './media/drop';
	import { playRows, snapshotRows } from './motion';
	import { SERIF_STACK } from './model/html';
	import { marksOf } from './model/comment-marks';
	import type { PageTitleOf } from './model/markdown';
	import type { BlockData, PageModel } from './model/page';
	import { lookupOf, pageNamed } from './page-ops';
	import type { BlockRefSource, PageOps } from './page-ops';
	import { markdownToBlocks, mdLineBlock, mdSplits } from './paste-markdown';
	import { clipTooLarge, pasteTooLarge, refusePaste } from './paste-blocks';
	import { readPaste } from './paste-html';
	import { htmlToText, textToHtml } from './model/sanitize';
	import { CAPTIONED, PLAIN_TYPES } from './model/schema';
	import type { BlockView, NewBlock } from './model/schema';
	import type { PageUndo, Restore } from './model/undo';
	import type { EditorNav } from './nav';
	import { setEditorNav } from './nav';
	import { insideView } from './inner-view';
	import type { PageDatabases } from '#lib/collab/page-databases.svelte';
	import { revealBlock, showRow } from './reveal';
	import { colAt, stacked } from './gutter';
	import type { ColBox } from './gutter';
	import { columnsOf, isRow } from './model/columns';
	import { findScroller, startRubberBand, watchTextDrag } from './rubber';
	import type { DragHooks } from './rubber';
	import { rowEl } from './rows';
	import type { DrawnCols, DrawnRow } from './rows';
	import { cellCaret, cellKey } from './table-cell';
	import { tableEntry } from './table-keys';
	import { turnIntoPage } from './turn-page';
	import type { DiffMark, TableDiff, TitleDiff } from './model/diff';

	let {
		model,
		undo,
		pageId,
		readonly = false,
		locked = false,
		ops = null,
		marks,
		titleDiff,
		meta,
		before,
		tables,
		headTools,
		headEnd,
		blockRefs,
		comments,
		body,
		databases,
		wide = false
	}: {
		model: PageModel;
		undo: PageUndo;
		pageId: string;
		readonly?: boolean;
		/** A locked page (D-039): drawn read-only, its toggles this reader's own, its comments writable. Bound to the
		 * initial value: the owner remounts the editor when the lock changes. */
		locked?: boolean;
		ops?: PageOps | null;
		/** The history's marks of what a version changed, by block id (the read-only preview). */
		marks?: ReadonlyMap<string, DiffMark>;
		/** What the title changed against the version before (the read-only preview). */
		titleDiff?: TitleDiff;
		/** The line under the title: when the page was last edited and by whom (the live page only). */
		meta?: string | null;
		/** Each changed block's text in the version before, by id (the read-only preview). */
		before?: ReadonlyMap<string, string>;
		/** What each changed table changed against the version before, by block id (the read-only preview). */
		tables?: ReadonlyMap<string, TableDiff>;
		/** Buttons for the hover row above the title (the live page's *Backlinks N*). */
		headTools?: Snippet;
		/** What stands at the end of the page head, under the title and the last-edited line (the backlinks list). */
		headEnd?: Snippet;
		/** The blocks of other pages linking to each block of this one, by block id (the live page only; D-034). */
		blockRefs?: ReadonlyMap<string, readonly BlockRefSource[]>;
		/** The threads on this page's blocks, who reads them and the writes they take (D-035); absent: no badge. */
		comments?: PageComments;
		/** What stands in the place of the blocks (a database's view, D-052): given, no block is drawn and nothing of the
		 * blocks works — no slash, no paste of blocks, no click under the last block making one, no file drop, no block
		 * selection. The head stays as on any page. */
		body?: Snippet;
		/** The databases the page's blocks show, kept by the live page (D-056); absent, a database block shows its title and
		 * a line with its link. */
		databases?: PageDatabases;
		/** Wide whatever the page's own look says: a row's page of a database whose rows' pages are (D-070). */
		wide?: boolean;
	} =
		$props();

	let root = $state<HTMLDivElement | null>(null);
	let blocksEl = $state<HTMLDivElement | null>(null);
	/** The gutter, asked to hide when a band or a text drag begins. */
	let gutter = $state<Gutter | null>(null);
	/** The block selection's sink: the off-screen textarea that holds its focus and keys. */
	let sinkEl = $state<HTMLTextAreaElement | null>(null);
	/** Bumped by every block change; it makes `rows` re-read the model. */
	let version = $state(0);

	// Observe from the moment this component comes into being, not from the first effect flush: a change
	// that arrives between `mount()` and the first tick still reaches the list. Deliberately bound to
	// the initial `model` — one editor instance per page.
	// svelte-ignore state_referenced_locally
	const stopObserve = model.observe(() => {
		version += 1;
	});
	onDestroy(stopObserve);

	/** Set when this editor is destroyed: a *Move to* call still in flight answers to nothing then
	 * (`nav.alive`, read by `move-to.ts` when its answer comes back). */
	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});

	/** Nothing of the page changes here: the history's preview, or a locked page. Bound to the initial props, like
	 * `locked` itself. */
	// svelte-ignore state_referenced_locally
	const still = readonly || locked;

	/** No block is drawn or made here: the page cannot change, or something else stands in the blocks' place. */
	const blocksOff = $derived(still || body !== undefined);

	/** The toggles this reader opened or closed on a locked page, by block id; the others stand as stored. */
	const readerOpen = new SvelteMap<string, boolean>();

	/** Whether toggle `view` shows open: every one in the preview, this reader's own on a locked page, else as stored. */
	function openOf(view: BlockView): boolean {
		if (readonly) return true;
		if (locked) return readerOpen.get(view.id) ?? view.open === true;
		return view.open === true;
	}

	/** The editor of an equation, on a page that can change. */
	let texPopover = $state<{ settle: () => void }>();
	/** The editor of a date, on a page that can change. */
	let datePopover = $state<{ settle: () => void }>();

	// The page's look (D-039), from this editor's own model: a version or the trash's page draws its own.
	// svelte-ignore state_referenced_locally
	let look = $state.raw(model.look());
	// svelte-ignore state_referenced_locally
	const stopLook = model.observeLook(() => {
		look = model.look();
		// A lock that arrives while someone types: the focus leaves the page now, before the editor is replaced, so the
		// editable (a running composition included) hands over what it holds.
		// An open equation is saved as a press outside it saves it.
		if (look.locked === true && !still) {
			texPopover?.settle();
			datePopover?.settle();
			leaveEditable();
		}
	});
	onDestroy(stopLook);

	/** *Add cover*: a gradient drawn at random, one undo step (offidia's `randomCover`). */
	function addCover(): void {
		undo.structural(null, () => model.setLook({ cover: randomCover() }));
	}

	// The page's tags (D-047): how many it wears, for *Add tag*, and the row *Add tag* asked for before any tag is on.
	// svelte-ignore state_referenced_locally
	let tagCount = $state(model.tags().length);
	// svelte-ignore state_referenced_locally
	const stopTags = model.observeTags(() => {
		tagCount = model.tags().length;
	});
	onDestroy(stopTags);
	let tagRow = $state(false);
	let pageTags = $state<PageTags>();

	/** *Add tag*: the row under the title opens with its picker; it goes again if nothing is picked. */
	async function addTag(): Promise<void> {
		tagRow = true;
		await tick();
		pageTags?.start();
	}

	/** Take the focus out of an editable of this page, which hands its text over on the way out. */
	function leaveEditable(): void {
		const active = document.activeElement;
		if (active instanceof HTMLElement && active.isContentEditable && root !== null && root.contains(active)) active.blur();
	}

	/** The page as it now reads, and as it is drawn: the drawing waits for an open composition the change would move
	 * (`held`). */
	const fresh = $derived(layoutOf(version, model));
	/** The layout last drawn, read by the next one; null before the first. */
	let drawn: Layout | null = null;
	/** The block an IME composition is open in, or null. */
	let composingIn: string | null = null;
	/** Bumped as a composition ends: the drawing catches up then. */
	let composed = $state(0);
	const layout = $derived.by(() => {
		void composed;
		const next = held(drawn, fresh, composingIn);
		drawn = next;
		return next;
	});
	const rows = $derived(layout.rows);

	/** The layout to draw: `next`, unless a composition is open in block `composing` and `next` would move that block
	 * into another column, out of one, or into one: its editable would be made anew and the composition lost, so the
	 * page stays drawn as `prev` until the composition ends (D-049). Typing goes on into the model meanwhile, and the
	 * blocks still show their own text as it changes. */
	function held(prev: Layout | null, next: Layout, composing: string | null): Layout {
		if (prev === null || composing === null) return next;
		const was = prev.where.get(composing);
		const now = next.where.get(composing);
		return was !== undefined && now !== undefined && was !== now ? prev : next;
	}

	/** A composition starts in a block of this page: the drawing will not move that block until it ends. */
	function onCompositionStart(event: CompositionEvent): void {
		const target = event.target;
		if (insideView(target)) return;
		composingIn = target instanceof Element ? (target.closest<HTMLElement>('.blk[data-id]')?.dataset.id ?? null) : null;
	}

	/** The composition ended, or the focus left its block (the browser may then send no `compositionend`): the page is
	 * drawn as it now reads. */
	function onCompositionEnd(): void {
		if (composingIn === null) return;
		composingIn = null;
		composed += 1;
	}

	function onFocusOut(event: FocusEvent): void {
		const target = event.target;
		if (composingIn === null || !(target instanceof Element)) return;
		if (target.closest<HTMLElement>('.blk[data-id]')?.dataset.id === composingIn) onCompositionEnd();
	}

	// A block that moves into a column, out of one or between two is drawn anew, and its editable with it: the caret
	// or the selection standing in an editable of the rows is read before the drawing changes and put back into the
	// same editable after, when the focus fell out with the old one. Another member's move or a peer's new row thus
	// leaves the member typing where they were.
	let keptCaret: { key: string; held: HeldSelection } | null = null;
	$effect.pre(() => {
		void layout;
		keptCaret = untrack(readCaret);
	});
	$effect(() => {
		void layout;
		const kept = keptCaret;
		keptCaret = null;
		if (kept !== null) untrack(() => putCaret(kept));
	});

	/** The caret or the selection in the focused editable of the rows, by its edit key, as plain-text offsets. */
	function readCaret(): { key: string; held: HeldSelection } | null {
		const el = document.activeElement;
		if (!(el instanceof HTMLElement) || !el.isContentEditable || blocksEl === null || !blocksEl.contains(el)) return null;
		const key = el.dataset.edit;
		if (key === undefined) return null;
		const code = el.getAttribute('contenteditable') === 'plaintext-only';
		const caret = holdSelection(el, (node, offset) => (code ? codeOffsetAt(el, node, offset) : offsetOf(el, node, offset)));
		return caret === null ? null : { key, held: caret };
	}

	/** The kept caret back in its editable, made anew, when the focus fell out of the page with the old one. */
	function putCaret(kept: { key: string; held: HeldSelection }): void {
		const active = document.activeElement;
		if (active !== null && active !== document.body && active.isConnected) return;
		const el = nav.el(kept.key);
		if (el === undefined) return;
		el.focus({ preventScroll: true });
		putSelection(el, kept.held, (offset) => offset);
	}

	// offidia's FLIP around the list re-render (motion.js:274-317, kept by `motion.ts`): the row
	// tops are measured while the DOM still stands as before, and replayed once the `each` caught
	// up — moved rows slide from where they stood, new ones fade in and rise. Typing rewrites a
	// block's text in its own DOM before reporting the change, so the snapshot already holds the
	// rows as they now stand and a keystroke starts no animation.
	let rowSnapshot: Map<string, DOMRectReadOnly> | null = null;
	$effect.pre(() => {
		rowSnapshot = rows.length === 0 || blocksEl === null ? null : snapshotRows(blocksEl);
	});
	$effect(() => {
		if (rows.length === 0 || blocksEl === null) return;
		playRows(blocksEl, rowSnapshot);
	});

	/** The page's block selection (offidia's `BS`), over the visible rows and this editor's sink. */
	// svelte-ignore state_referenced_locally
	const selection = new BlockSelection(
		model,
		() => rows.map((row) => row.view.id),
		() => sinkEl
	);

	/** The paint (offidia's `paintBlockSel`, select-blocks.js:38-44): every covered row wears
	 * `data-selected`, which the CSS below paints as `[data-picked]` does — one box per row, so a
	 * selection reads continuous down the rows. The rows are read here so a freshly rendered one is
	 * painted too. */
	$effect(() => {
		const covered = selection.covered();
		const scope = blocksEl;
		if (scope === null) return;
		for (const row of rows) {
			const el = rowEl(scope, row.view.id);
			if (el === null) continue;
			if (covered.has(row.view.id)) el.setAttribute('data-selected', '');
			else el.removeAttribute('data-selected');
		}
	});

	/** The page as drawn: the rows in page order, the parts they stand in (full-width rows and rows of columns), and
	 * where each row stands (`''` at full width, else its row of columns' `id` and the column's key). */
	interface Layout {
		rows: DrawnRow[];
		parts: Array<{ row: DrawnRow } | DrawnCols>;
		where: Map<string, string>;
	}

	/**
	 * The rows to render, in page order, read into full-width rows and rows of columns (`columnsOf`, D-049): offidia's
	 * `renderRange` — after a closed toggle the deeper blocks are skipped until a block at its depth or shallower, and
	 * the number marker counts per indent level, reset by any block that is not a `number` (`view-page.js:118-127`);
	 * both start anew in each column and after a row. `_version` is read only so the derived list re-runs on every
	 * change.
	 */
	function layoutOf(_version: number, page: PageModel): Layout {
		const rows: DrawnRow[] = [];
		const parts: Layout['parts'] = [];
		const where = new Map<string, string>();
		let counters: number[] = [];
		let hideBelow = -1;
		const take = (view: BlockView, into: DrawnRow[] | null, place: string): void => {
			const ind = view.indent;
			if (hideBelow >= 0) {
				if (ind > hideBelow) return;
				hideBelow = -1;
			}
			counters.length = ind + 1;
			counters[ind] = view.type === 'number' ? (counters[ind] ?? 0) + 1 : 0;
			const row = { view, num: counters[ind] };
			rows.push(row);
			where.set(view.id, place);
			if (into === null) parts.push({ row });
			else into.push(row);
			const headingToggle =
				view.toggle === true && (view.type === 'h1' || view.type === 'h2' || view.type === 'h3');
			// offidia's read-only preview: every toggle shows its children (`openOf`)
			if ((view.type === 'toggle' || headingToggle) && !openOf(view)) hideBelow = ind;
		};
		const restart = (): void => {
			counters = [];
			hideBelow = -1;
		};
		const met = new Map<string, number>();
		for (const part of columnsOf(page.blocks())) {
			if (!isRow(part)) {
				take(part.block, null, '');
				continue;
			}
			const nth = (met.get(part.row) ?? 0) + 1;
			met.set(part.row, nth);
			const id = nth === 1 ? part.row : `${part.row}:${nth}`;
			const cols = part.cols.map((col) => {
				restart();
				const into: DrawnRow[] = [];
				for (const view of col.blocks) take(view, into, `${id}/${col.key}`);
				return { key: col.key, share: col.share, rows: into };
			});
			restart();
			parts.push({ id, name: part.row, cols });
		}
		return { rows, parts, where };
	}

	/** Where row `id` stands among the drawn parts: the part, and in a row of columns the column and the place in it. */
	function locate(id: string): { part: number; col: number; at: number } | undefined {
		const parts = layout.parts;
		for (let p = 0; p < parts.length; p++) {
			const part = parts[p];
			if ('row' in part) {
				if (part.row.view.id === id) return { part: p, col: -1, at: 0 };
				continue;
			}
			for (let c = 0; c < part.cols.length; c++) {
				const at = part.cols[c].rows.findIndex((row) => row.view.id === id);
				if (at >= 0) return { part: p, col: c, at };
			}
		}
		return undefined;
	}

	/** The columns of the drawn row `id`, left to right; empty when it is not drawn. */
	function colBoxes(id: string): ColBox[] {
		const el = blocksEl?.querySelector<HTMLElement>(`:scope > .cols[data-row="${CSS.escape(id)}"]`) ?? null;
		const out: ColBox[] = [];
		for (const col of el?.querySelectorAll<HTMLElement>(':scope > .col') ?? []) {
			const r = col.getBoundingClientRect();
			out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, rows: [] });
		}
		return out;
	}

	/** The row ↑ (`dir` -1) or ↓ (1) reaches from row `id` with the caret at `x` (D-049): within a column, the row
	 * above or below in it; past a column's first or last row, the row before or after the row of columns; entering a
	 * row of columns, the column under `x`, its last row from below, its first from above — from the title too, which
	 * stands above the first part. A narrow window stacks the columns, and the page order is walked there (undefined).
	 * Null: nothing that way. */
	function vertical(id: string, dir: -1 | 1, x: number | null): string | null | undefined {
		const at = id === 'title' && dir > 0 ? { part: -1, col: -1, at: 0 } : locate(id);
		if (at === undefined) return undefined;
		const parts = layout.parts;
		const here = parts[at.part];
		if (here !== undefined && !('row' in here)) {
			if (stacked(colBoxes(here.id))) return undefined;
			const next = here.cols[at.col].rows[at.at + dir];
			if (next !== undefined) return next.view.id;
		}
		const part = parts[at.part + dir];
		if (part === undefined) return null;
		if ('row' in part) return part.row.view.id;
		const boxes = colBoxes(part.id);
		if (stacked(boxes)) return undefined;
		const hit = x === null ? undefined : colAt(boxes, x, 0);
		const col = part.cols[hit === undefined ? 0 : boxes.indexOf(hit)] ?? part.cols[0];
		const row = dir > 0 ? col?.rows[0] : col?.rows.at(-1);
		return row === undefined ? null : row.view.id;
	}

	/**
	 * What the block and title keys navigate by (`nav.ts`): the neighbour is read from `rows`, so a
	 * hidden subtree is skipped exactly as it is on screen; the editable is looked up under this
	 * editor's `root`, never on the whole document; `focus` flushes first — a change that re-
	 * creates or un-hides a block must have its editable in the DOM before the lookup — then puts the
	 * caret by the same `data-edit` key the undo restore uses. `pageId` and `ops` are bound to the initial
	 * props, like the observer above: one editor instance per page.
	 */
	const nav: EditorNav = {
		// svelte-ignore state_referenced_locally
		pageId,
		// svelte-ignore state_referenced_locally
		ops,
		selection,
		alive: () => !destroyed,
		neighbor: (id: string, dir: -1 | 1): string | undefined => {
			const i = rows.findIndex((row) => row.view.id === id);
			return i < 0 ? undefined : rows[i + dir]?.view.id;
		},
		vertical,
		el: (key: string): HTMLElement | undefined =>
			root?.querySelector<HTMLElement>(`[data-edit="${CSS.escape(key)}"]`) ?? undefined,
		tableEntry: (id: string, dir: -1 | 1, x: number | null): HTMLElement | undefined =>
			root === null ? undefined : tableEntry(root, id, dir, x),
		focus: (key: string, at: number | 'end'): void => {
			flushSync();
			const node = nav.el(key);
			if (node === undefined) return;
			setCaret(node, at === 'end' ? (node.textContent ?? '').length : at);
		},
		reveal: (id: string): boolean => reveal(id),
		get comments() {
			return comments === undefined ? undefined : commentsNav;
		},
		// svelte-ignore state_referenced_locally
		databases
	};
	setEditorNav(nav);

	/** The block whose comments stand open, and where the caret or the selection stood as they opened; null: closed.
	 * `thread`: the one thread a click on its marked words opened, in the row clicked in (a split or a merge moves
	 * marks, so the row is not the thread's own block). `text`: a new thread on the selected words of block `blockId`
	 * (of its cell `cell`), `at` where they stand in the stored text `shown` they were last measured on; `at` null once
	 * the words are lost, for good. `focus`: the thread's reply field takes the focus once it shows. */
	let commentAt = $state<{
		blockId: string;
		before: Restore;
		back?: HTMLElement;
		thread?: string;
		focus?: boolean;
		text?: { cell?: SelectedText['cell']; at: StoredRange | null; shown: string };
	} | null>(null);
	/** The block last opened: the popover keeps showing its threads while it closes. */
	let commentBlock = $state<string | null>(null);
	/** The thread last opened at its words, or null for a block's comments: kept while the popover closes. */
	let commentThread = $state<string | null>(null);

	/** The threads whose marks are lit, as one string: the set below keeps its identity while its members stay. */
	const openKey = $derived(comments === undefined ? '' : [...openTexts(comments.threads)].sort().join(' '));
	const openSet: ReadonlySet<string> = $derived(new Set(openKey === '' ? [] : openKey.split(' ')));
	/** The editables to repaint when the lit marks change. */
	const textWatchers = new Set<() => void>();
	$effect(() => {
		void openSet;
		for (const cb of [...textWatchers]) cb();
	});

	/** The popover's anchor at a thread's words: the box around its marks in row `id`, looked up at each call; none
	 * (the words gone) → the row's. A mark's value is compared, never put into a selector. */
	function markAnchor(id: string, thread: string): { getBoundingClientRect: () => DOMRectReadOnly } {
		return {
			getBoundingClientRect: () => {
				const row = blocksEl === null ? null : rowEl(blocksEl, id);
				let box: DOMRect | null = null;
				for (const span of row?.querySelectorAll<HTMLElement>('.txt span[data-comment]') ?? []) {
					if (span.getAttribute('data-comment') !== thread) continue;
					const r = span.getBoundingClientRect();
					if (box === null) {
						box = DOMRect.fromRect(r);
						continue;
					}
					const left = Math.min(box.left, r.left);
					const top = Math.min(box.top, r.top);
					box = new DOMRect(left, top, Math.max(box.right, r.right) - left, Math.max(box.bottom, r.bottom) - top);
				}
				return box ?? row?.getBoundingClientRect() ?? new DOMRect();
			}
		};
	}

	/** Where the caret stands as a mark is clicked: in a cell of this table, or in the block's own editable; else
	 * nothing (a read-only page holds no caret). As the badge reads it, so Escape gives the caret back. */
	function clickedCaret(id: string): Restore {
		const cell = cellCaret(id);
		if (cell !== null) return cell;
		const el = document.activeElement;
		if (!(el instanceof HTMLElement) || !el.isContentEditable) return null;
		if (el.getAttribute('data-edit') !== id || nav.el(id) !== el) return null;
		return { caret: { id, offset: caretOffset(el) } };
	}
	/** The popover's anchor: the block's badge while it has one, else its row, looked up at each call — the badge
	 * comes and goes while the popover stands. */
	function commentAnchor(id: string): { getBoundingClientRect: () => DOMRectReadOnly } {
		return {
			getBoundingClientRect: () => {
				const row = blocksEl === null ? null : rowEl(blocksEl, id);
				const badge = row?.querySelector<HTMLElement>(':scope > .marks > .cm-badge') ?? null;
				return (badge ?? row)?.getBoundingClientRect() ?? new DOMRect();
			}
		};
	}

	/** The stored text of block `id`, or of its cell `cell`; undefined when it no longer stands. */
	function storedHtml(id: string, cell: SelectedText['cell']): string | undefined {
		return cell === undefined ? model.block(id)?.html : model.cell(id, cell[0], cell[1]);
	}

	/** The editable of block `id`, or of its cell `cell`. */
	function textEl(id: string, cell: SelectedText['cell']): HTMLElement | undefined {
		return nav.el(cell === undefined ? id : cellKey(id, cell[0], cell[1]));
	}

	type PendingText = NonNullable<NonNullable<typeof commentAt>['text']>;

	/** The words being commented on followed to where the text now has them (`followRange`); lost, for good. */
	function follow(id: string, text: PendingText): void {
		const at = text.at;
		if (at === null) return;
		const html = storedHtml(id, text.cell);
		const now = html === undefined ? null : storedText(html);
		if (now === text.shown) return;
		text.at = now === null ? null : followRange(text.shown, now, at);
		if (now !== null) text.shown = now;
	}

	/** Where the words being commented on stand in their editable now; null when lost or not shown. */
	function pendingRange(id: string, text: PendingText): Range | null {
		const at = text.at;
		const el = textEl(id, text.cell);
		const html = storedHtml(id, text.cell);
		if (at === null || el === undefined || html === undefined) return null;
		return domRange(el, html, at);
	}

	/** The popover's anchor over the words being commented on, looked up at each call; lost → the row's. */
	function textAnchor(id: string, text: PendingText): { getBoundingClientRect: () => DOMRectReadOnly } {
		return {
			getBoundingClientRect: () => {
				const box = pendingRange(id, text)?.getBoundingClientRect();
				if (box !== undefined && (box.width > 0 || box.height > 0)) return box;
				const row = blocksEl === null ? null : rowEl(blocksEl, id);
				return row?.getBoundingClientRect() ?? new DOMRect();
			}
		};
	}

	/** Whether this editor lit the `comment-pending` highlight, which is the document's, not the editor's. */
	let pendingLit = false;

	/** The pending light over `range`, or off. */
	function light(range: Range | null): void {
		if (range === null && !pendingLit) return;
		pendingLit = range !== null;
		lightPending(range);
	}

	// The words being commented on stay lit while the popover asks about them, and follow other people's edits: once
	// the block has changed (`version`; its editable has re-synced by then), lit again where they stand now.
	$effect(() => {
		void version;
		const held = commentAt;
		const text = held?.text;
		if (held === null || text === undefined) {
			light(null);
			return;
		}
		untrack(() => {
			follow(held.blockId, text);
			light(pendingRange(held.blockId, text));
		});
	});
	onDestroy(() => light(null));

	/** Send the new thread on the words being commented on: their range asked once this tab's edits are stored.
	 * Made, the popover stays and shows the thread; refused, everything stays as it was. */
	async function sendText(body: string): Promise<TextCommentResult> {
		const held = commentAt;
		const text = held?.text;
		const writes = comments?.ops ?? null;
		if (held === null || text === undefined || writes === null || readonly) return { ok: false, reason: 'gone' };
		const range = (): CommentRange | null => {
			follow(held.blockId, text);
			const at = text.at;
			if (at === null) return null;
			const cell = text.cell;
			return cell === undefined ? { ...at } : { row: cell[0], col: cell[1], ...at };
		};
		const result = await writes.createOnText(held.blockId, body, range);
		if (result.ok && commentAt === held) {
			madeOnText = { thread: result.thread, answer: comments?.threads };
			commentAt = { blockId: held.blockId, before: null, thread: result.thread };
			commentThread = result.thread;
		}
		return result;
	}

	/** The thread last made on selected words, and the threads' answer that stood when it was made: until a newer answer
	 * comes, the thread missing from it is that answer being older than the thread, not the thread gone. Null once the
	 * thread has been seen in an answer. */
	let madeOnText: { thread: string; answer: PageComments['threads'] | undefined } | null = null;

	/** Whether thread `id`, missing from the threads, may only not have reached them yet. */
	function notArrived(id: string): boolean {
		return madeOnText !== null && madeOnText.thread === id && madeOnText.answer === comments?.threads;
	}

	const commentTarget = $derived(
		commentAt === null
			? null
			: {
					blockId: commentAt.blockId,
					anchor:
						commentAt.text !== undefined
							? textAnchor(commentAt.blockId, commentAt.text)
							: commentAt.thread === undefined
								? commentAnchor(commentAt.blockId)
								: markAnchor(commentAt.blockId, commentAt.thread),
					thread: commentAt.thread,
					focus: commentAt.focus,
					text: commentAt.text === undefined ? undefined : sendText
				}
	);

	/** The threads the popover shows: none for a new thread on words, the one opened at its words, else the block's
	 * own (`blockThreads`). */
	const popoverThreads = $derived.by(() => {
		if (comments === undefined || commentBlock === null) return [];
		if (commentAt?.text !== undefined) return [];
		if (commentThread === null) return blockThreads(comments.threads.get(commentBlock));
		const one = threadOf(comments.threads, commentThread);
		return one === undefined ? [] : [one];
	});

	/** What the nav answers while this editor shows comments. */
	const commentsNav: NonNullable<EditorNav['comments']> = {
		writable: () => !readonly && (comments?.ops ?? null) !== null,
		open: (id: string, before: Restore, back?: HTMLElement): void => {
			commentAt = { blockId: id, before, back };
			commentBlock = id;
			commentThread = null;
		},
		openText: (target: SelectedText): void => {
			bar.clear();
			const html = storedHtml(target.id, target.cell) ?? '';
			const text = { at: target.at, shown: storedText(html) };
			commentAt = {
				blockId: target.id,
				before: null,
				text: target.cell === undefined ? text : { ...text, cell: target.cell }
			};
			commentBlock = target.id;
			commentThread = null;
		},
		// Read untracked: an editable's first fill must not come to depend on it.
		openTexts: () => untrack(() => openSet),
		watchTexts: (cb: () => void): (() => void) => {
			textWatchers.add(cb);
			return () => textWatchers.delete(cb);
		},
		// a paste over commented words frees the marks wholly inside the words it replaces (`replacedWords`); the threads
		// this tab's last cut took are known before the page's comments are read (`cutThreads`)
		pasteMarks: () =>
			pasteMarks(model, comments?.threads ?? new Map(), root === null ? null : replacedWords(root), cutThreads(pageId))
	};

	/** Show block `blockId`: scrolled to and flashed, the folds hiding it opened first — on a locked page for this
	 * reader alone, writing nothing (D-039); in the preview every fold is open already. False when no row shows it. */
	export function reveal(blockId: string): boolean {
		const page = root;
		if (page === null) return false;
		if (readonly) return showRow(page, blockId);
		if (!locked) return revealBlock(page, model, undo, blockId);
		const blocks = model.blocks();
		const at = model.index(blockId);
		if (at < 0) return false;
		let ind = blocks[at].indent;
		for (let j = at - 1; j >= 0 && ind > 0; j--) {
			const it = blocks[j];
			if (it.indent >= ind) continue;
			ind = it.indent;
			if (!openOf(it)) readerOpen.set(it.id, true);
		}
		flushSync();
		return showRow(page, blockId);
	}

	/** Open thread `threadId` alone in row `blockId`, at its words or else the row, its reply field focused as after a
	 * comment on selected words was sent: the Inbox leads here. */
	export function openThread(blockId: string, threadId: string): void {
		commentAt = { blockId, before: null, thread: threadId, focus: true };
		commentBlock = blockId;
		commentThread = threadId;
	}

	/** Open the thread whose lit words were clicked in row `id`; the caret stays where the click put it. */
	function openAtMark(id: string, thread: string): void {
		commentAt = { blockId: id, before: clickedCaret(id), thread };
		commentBlock = id;
		commentThread = thread;
	}

	/** The popover closed: by a key, the caret or the selection goes back to where it stood, or, opened from its badge
	 * by the keyboard with neither standing, the focus to the badge; by a press elsewhere or
	 * the focus leaving, the focus stays where the member put it and a selection it stood over ends. */
	function closeComments(how: 'key' | 'away'): void {
		const held = commentAt;
		if (held === null) return;
		commentAt = null;
		const text = held.text;
		if (text !== undefined) {
			light(null);
			if (how === 'key') reselect(held.blockId, text);
			return;
		}
		if (how === 'key') {
			applyRestore(held.before);
			if (held.before === null && held.back?.isConnected === true) held.back.focus();
			return;
		}
		if (held.before !== null && 'selection' in held.before) selection.clear();
	}

	/** The words a comment was being written on selected again in their editable, the focus in it; lost → the caret
	 * at where they began, clamped to the text. */
	function reselect(id: string, text: PendingText): void {
		follow(id, text);
		const key = text.cell === undefined ? id : cellKey(id, text.cell[0], text.cell[1]);
		const range = pendingRange(id, text);
		const el = nav.el(key);
		if (range === null || el === undefined) {
			const at = text.at;
			nav.focus(key, at === null ? 0 : at.start);
			return;
		}
		el.focus({ preventScroll: true });
		const sel = document.getSelection();
		sel?.removeAllRanges();
		sel?.addRange(range);
	}

	// The commented block left the rows (deleted by another member, folded away): the popover closes and nothing is
	// restored; what was typed stays in the page's drafts.
	$effect(() => {
		const held = commentAt;
		if (held === null) return;
		if (!rows.some((row) => row.view.id === held.blockId)) commentAt = null;
	});

	// A thread opened at its words is resolved or gone from the answer, by anyone: the popover closes. One's own
	// *Resolve* or *Delete* closes it as a key does once its answer is in (the popover's own rule), so this waits a
	// turn for that; otherwise, the focus in the popover (a reply being written) closes it as a key too, and the
	// caret goes back to the words, else the focus stays where it is. A thread just made on selected words and missing
	// from an answer older than it is waited for, however late the next answer comes.
	$effect(() => {
		const held = commentAt;
		if (held === null || held.thread === undefined || comments === undefined) return;
		const thread = threadOf(comments.threads, held.thread);
		if (thread !== undefined && madeOnText?.thread === thread.id) madeOnText = null; // it has arrived
		if (thread !== undefined && thread.resolved === null) return;
		if (thread === undefined && notArrived(held.thread)) return;
		setTimeout(() => {
			if (destroyed || commentAt !== held || held.thread === undefined) return;
			const now = comments === undefined ? undefined : threadOf(comments.threads, held.thread);
			if (now !== undefined && now.resolved === null) return;
			if (now === undefined && notArrived(held.thread)) return;
			const active = document.activeElement;
			closeComments(active !== null && active.closest('.comments-pop') !== null ? 'key' : 'away');
		}, 0);
	});

	/** Put the caret the undo/redo step carried back where it belongs, clamped to the text there; a
	 * selection restore selects those blocks again (offidia keeps the selection at the undo point, so a
	 * delete's Ctrl+Z reselects what it took back), a caret restore clears a standing selection first,
	 * and no restore leaves focus alone. */
	function applyRestore(restore: Restore | undefined): void {
		if (restore === null || restore === undefined) return;
		if ('selection' in restore) {
			selection.select(restore.selection);
			return;
		}
		selection.clear();
		const cell = restore.caret.cell;
		const key = cell === undefined ? restore.caret.id : cellKey(restore.caret.id, cell[0], cell[1]);
		nav.focus(key, restore.caret.offset);
	}

	/** offidia's undo keys are global — they work outside the editables too (events.js:57-61) — so they
	 * ride the window, not just this editor's rows. They leave alone a keystroke in a text-entry field — a
	 * `textarea`, a text-like `input`, a contenteditable outside this page — whose own undo belongs there,
	 * and one in the middle of an IME composition. A checkbox, radio, button or select has no undo of its
	 * own, so the page's undo answers there: right after a to-do click, Ctrl+Z takes the click back. The
	 * rule goes by kind, not by place: later lanes put text fields inside the page too. */
	/** The `input` types that take no typed text: the page's undo answers keystrokes on them. */
	const NOT_TEXT_INPUTS: ReadonlySet<string> = new Set([
		'checkbox',
		'radio',
		'button',
		'submit',
		'reset',
		'range',
		'color',
		'file',
		'image'
	]);

	function onKeydown(event: KeyboardEvent): void {
		if (still) return; // the preview's editor, and a locked page's, answers no key
		if (event.isComposing) return;
		// A key never reaches the live page while a modal dialog is open — even with focus fallen to
		// `<body>` under the panel, the chord must not undo the page behind it. An open dialog marks
		// its content `data-open`; a closed one is out of the document and blocks nothing.
		const openDialog = document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]');
		if (openDialog !== null) return;
		const target = event.target;
		// Two editors stand in the window while a row is open beside its database: a key is the one view's it was pressed
		// in, and one pressed on nothing in particular the panel's, never both.
		const mine = root?.closest('[data-row-panel]') == null ? 'page' : 'panel';
		if (keyOwner(target) !== mine) return;
		// a key pressed in a view of its own (a database in a block, D-056) is that view's, its Ctrl+Z among them
		if (insideView(target)) return;
		if (target instanceof Element) {
			const name = target.tagName;
			const textInput = target instanceof HTMLInputElement && !NOT_TEXT_INPUTS.has(target.type);
			// The selection's sink is a textarea that is no text field: its keys belong to the
			// selection below, not to an undo of its own.
			if ((name === 'TEXTAREA' && !target.classList.contains('sel-sink')) || textInput) return;
			const editable = target instanceof HTMLElement && target.isContentEditable;
			if (editable && (root === null || !root.contains(target))) return;
		}
		// A keystroke a block's editable already answered (`blockKeydown` prevents what it takes, the
		// Ctrl+Alt+T chord included — it keeps the caret then) is not the page's to answer a second time.
		if (event.defaultPrevented) return;
		// While a block selection stands, the selection's keys answer first (offidia's `blockSelKeydown`);
		// the keys it does not answer — the undo keys included — fall through to the route below.
		if (selection.active && selectionKeydown(event)) return;
		// offidia's Ctrl+Alt+T is a global key: from the title, a checkbox, or nowhere in particular
		// it reaches here and flips the page's folds — one step, no caret to keep (`null` restore).
		if (body === undefined && isToggleAllKey(event)) {
			event.preventDefault();
			toggleAll(model, undo, null);
			return;
		}
		const mod = event.ctrlKey || event.metaKey;
		if (!mod || event.altKey) return;
		const key = (event.key ?? '').toLowerCase();
		if (key === 'z' && event.shiftKey) {
			event.preventDefault();
			applyRestore(undo.redo());
		} else if (key === 'z') {
			event.preventDefault();
			applyRestore(undo.undo());
		} else if (key === 'y') {
			event.preventDefault();
			applyRestore(undo.redo());
		}
	}

	/** Ctrl/⌘+Alt+digit and Ctrl/⌘+Shift+digit over a selection: turn every head into the digit's
	 * `TURN_KEYS` type in one step that keeps the selection at its undo point; the digit's type is
	 * looked up from `event.code`, so a digit outside the table turns nothing. */
	function turnHeads(event: KeyboardEvent): void {
		// every value TURN_KEYS holds is a SlashKind too (as `kindOf`'s own cast reads them)
		const type = TURN_KEYS[event.code.slice(5)] as SlashKind | undefined;
		if (type === undefined) return;
		const ids = [...selection.ids];
		const heads = selection
			.heads()
			.filter((id) => {
				const v = model.block(id);
				return v !== undefined && !CAPTIONED.has(v.type);
			});
		const plan = planTurn({ model, undo, nav }, heads, type);
		if (plan !== null) runPlan({ model, undo, nav }, { selection: ids }, plan);
		selection.select(ids);
	}

	/** The keys of a standing selection (offidia's `blockSelKeydown`, select-blocks.js:96-145): Escape
	 * clears; Enter clears and puts the caret at the focus block's end; Backspace and Delete remove the
	 * heads in one step that keeps the selection at its undo point; the arrows move the selection one
	 * row, Shift+arrows stretch it from the anchor; Tab and Shift+Tab indent and outdent every head that
	 * can shift; Ctrl/⌘+A takes every row, Ctrl/⌘+D duplicates the selection and selects the copies,
	 * Ctrl/⌘+Shift+M opens the comments of the first head, the selection standing until they close,
	 * Ctrl/⌘+Shift+arrows move the run one row, Ctrl/⌘+Alt+digit and Ctrl/⌘+Shift+digit turn every head,
	 * Ctrl/⌘+Shift+9 turns the first head into a page, Ctrl/⌘+/ opens the
	 * block command over the heads; a printable key is swallowed. Each changing chord is one undo step
	 * that keeps the selection at its undo point, and the sink keeps the focus. What the table leaves out
	 * is not the selection's keys (copy, cut and paste ride the sink's own clipboard events above), and
	 * the undo keys fall through to the window route below. */
	function selectionKeydown(event: KeyboardEvent): boolean {
		// offidia :100-104 — Ctrl/⌘+Alt+digit turns every head into the digit's type; an AltGr that
		// types a character is no chord, and a captioned block never turns (as `onTurn` in keys.ts does).
		if ((event.ctrlKey || event.metaKey) && event.altKey && /^Digit\d$/.test(event.code) && !altGrText(event)) {
			event.preventDefault();
			turnHeads(event);
			return true;
		}
		// offidia's shortcuts.js:35-42 — the global Ctrl/⌘+Shift+digit turns every head the same way,
		// and Ctrl/⌘+Shift+9 is *Turn into page* over the first head — the block menu's own row, anchored
		// on the selection (Gutter's `before` for a selected row). Alt held as well is neither chord;
		// the digit is read from `event.code`, where Shift leaves it a digit.
		if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && /^Digit\d$/.test(event.code)) {
			event.preventDefault();
			if (event.code === 'Digit9') {
				const first = selection.heads()[0];
				if (first !== undefined) {
					const ids = [...selection.ids];
					selection.clear();
					void turnIntoPage({ model, undo, nav }, first, { selection: ids });
				}
				return true;
			}
			turnHeads(event);
			return true;
		}
		const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
		if (mod) {
			if (event.key.toLowerCase() === 'a') {
				event.preventDefault();
				selection.all();
				return true;
			}
			// offidia :109 — Ctrl/⌘+D duplicates the selection and selects the copies (:163-173): they
			// stand right after each original run, with fresh ids.
			if (event.key.toLowerCase() === 'd') {
				event.preventDefault();
				const ids = [...selection.ids];
				const firsts = selection.heads();
				const plan = planDuplicate({ model, undo, nav }, firsts);
				if (plan === null) return true;
				runPlan({ model, undo, nav }, { selection: ids }, plan);
				const old = new Set(ids);
				const order = model.blocks().map((b) => b.id);
				const copies: string[] = [];
				for (const head of firsts) {
					const end = model.subtreeEnd(head);
					for (let j = end; j < order.length; j++) {
						if (!old.has(order[j])) {
							copies.push(order[j]);
							break;
						}
					}
				}
				selection.select(copies);
				return true;
			}
			// Ctrl/⌘+Shift+M comments on the selection's first block (D-035); the selection stands while the
			// comment is written. Where none can be written the key is the browser's.
			if (isCommentKey(event)) {
				const first = selection.heads()[0];
				const comments = nav.comments;
				if (comments?.writable() !== true || first === undefined) return false;
				event.preventDefault();
				comments.open(first, { selection: [...selection.ids] });
				return true;
			}
			// offidia :111 — Ctrl/⌘+Shift+↑/↓ moves the selection's run one row; the selection stays on
			// the moved blocks, which keep their ids.
			if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
				event.preventDefault();
				const dir: 1 | -1 = event.key === 'ArrowDown' ? 1 : -1;
				const ids = [...selection.ids];
				const plan = planMoveRange({ model, undo, nav }, selection.heads(), dir);
				if (plan !== null) runPlan({ model, undo, nav }, { selection: ids }, plan);
				selection.select(ids);
				return true;
			}
			// offidia's shortcuts.js — Ctrl/⌘+/ over a selection opens the block command over its heads,
			// under the focus row; on close the sink takes the focus back.
			if (isCommandKey(event)) {
				event.preventDefault();
				const focus = selection.focus;
				openSelectionCommand(
					{ model, undo, nav },
					selection,
					focus === null || blocksEl === null ? null : rowEl(blocksEl, focus)
				);
				return true;
			}
			return false;
		}
		const visible = rows.map((row) => row.view.id);
		const covered = selection.covered();
		switch (event.key) {
			case 'Escape':
				event.preventDefault();
				selection.clear();
				return true;
			case 'Enter': {
				event.preventDefault();
				const at = selection.focus;
				selection.clear();
				if (at !== null) {
					// offidia :118-127 — a selected page row opens its page instead of taking the caret
					// into it (offidia clicks the row's `.plink`); a database shown in the page opens its own.
					const v = model.block(at);
					if (v !== undefined && (v.type === 'page' || v.type === 'database') && v.page !== undefined && v.page !== '') {
						openHref('#p/' + v.page);
						return true;
					}
					// a selected equation block opens its editor (D-040), which selects it again when closed by a key
					if (v !== undefined && v.type === 'equation') {
						if (!still) void openTexBlock(at);
						return true;
					}
					// a selected diagram shown alone shows its code too, the caret at its end (D-048)
					if (v !== undefined && diagramOnly(v) && !still) setDiagramView({ model, undo, nav }, at, 'split', { selection: [at] });
					nav.focus(at, 'end');
				}
				return true;
			}
			case 'Backspace':
			case 'Delete': {
				event.preventDefault();
				// One step that keeps the selection at its undo point (offidia's `deleteSelection`,
				// :146-161): Ctrl+Z brings the blocks back and selects them again.
				const before: Restore = { selection: [...selection.ids] };
				const firsts = selection.heads();
				selection.clear();
				const plan = planDelete({ model, undo, nav }, firsts);
				if (plan !== null) runPlan({ model, undo, nav }, before, plan);
				return true;
			}
			case 'Tab': {
				event.preventDefault();
				// offidia :129 — Tab / Shift+Tab indent or outdent every head that can shift (:174-178),
				// in one step; the selection stays.
				const dir: 1 | -1 = event.shiftKey ? -1 : 1;
				const ids = [...selection.ids];
				const plan = planIndent({ model, undo, nav }, selection.heads(), dir);
				if (plan !== null) runPlan({ model, undo, nav }, { selection: ids }, plan);
				selection.select(ids);
				return true;
			}
			case 'ArrowUp':
			case 'ArrowDown': {
				event.preventDefault();
				const up = event.key === 'ArrowUp';
				if (event.shiftKey) {
					// Stretch from the anchor to the row past the focus (offidia :133-135); at the
					// page's edge nothing moves.
					const fi = visible.indexOf(selection.focus ?? '');
					const next = visible[fi + (up ? -1 : 1)];
					if (next !== undefined) selection.range(selection.anchor ?? next, next);
				} else {
					// The single row above the first covered or below the last (offidia :136-139);
					// nothing at the page's edge.
					const on = visible.map((id, i) => (covered.has(id) ? i : -1)).filter((i) => i >= 0);
					if (on.length > 0) {
						const next = visible[up ? on[0] - 1 : on[on.length - 1] + 1];
						if (next !== undefined) selection.select([next]);
					}
				}
				return true;
			}
		}
		// A printable key types nothing over a selection (offidia :143); the Ctrl/⌘ chords are above,
		// and an AltGr text is no chord here either (`altGrText` reads it).
		if ([...event.key].length === 1 && !event.ctrlKey && !event.metaKey && !altGrText(event)) {
			event.preventDefault();
			return true;
		}
		return false;
	}

	/** The native contenteditable undo of the same keys: prevented, and routed to the model instead, as
	 * offidia's `beforeinput` guard does (events.js:20-25). */
	function onBeforeInput(event: InputEvent): void {
		if (still || insideView(event.target)) return;
		// A field of its own (the search and the cells of a database's view, a tag being typed) keeps its own undo.
		const field = event.target instanceof HTMLInputElement || (event.target instanceof HTMLTextAreaElement && event.target !== sinkEl);
		if (field) return;
		// The same guard as `onKeydown`: an open modal dialog keeps its page's undo to itself.
		const openDialog = document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]');
		if (openDialog !== null) return;
		if (event.inputType === 'historyUndo') {
			event.preventDefault();
			applyRestore(undo.undo());
		} else if (event.inputType === 'historyRedo') {
			event.preventDefault();
			applyRestore(undo.redo());
		}
	}

	/** Where no rubber band starts (offidia's `NO_RUBBER`, select-blocks.js:294): the inputs, buttons,
	 * links, editables, figures, images and icons of the page — the gutter answers its own presses
	 * (`+` and `⋮⋮`), so it is out of the page's own area too. */
	const NO_RUBBER = 'input,button,a,select,textarea,summary,[contenteditable],figure,img,.c-icon,.page-icon,.col-gap';

	/** What the band and the text drag read from the editor, and the gutter they hide as they begin. */
	const dragHooks: DragHooks = { selection, blocks: () => blocksEl, hideGutter: () => gutter?.hide() };

	/** Ends the band or the text drag the last press began, or does nothing once it has ended: an editor destroyed
	 * while one runs takes its window listeners, its box, its autoscroll and `sel-dragging` with it. */
	let endPageDrag: (() => void) | null = null;
	onDestroy(() => endPageDrag?.());

	/** A primary press on the page (offidia's `onScrollerMouseDown`, :200-244). Shift+click on a block
	 * row selects the rows from the caret's block — or, a selection standing, its anchor — to the
	 * clicked one, the press prevented so the sink keeps the focus; inside the caret's own block the
	 * browser's stands (it extends the text selection). The toggle click (offidia's
	 * `blockToggleClickId`, :227-233 and :295-300) is answered ahead of it: Alt+Shift — Mac: ⌘+Shift —
	 * toggles the row's block in the selection. Without Shift the press is a drag's start (`rubber.ts`):
	 * inside a block's text it watches the text drag, on the page's own area it starts the rubber band.
	 * A plain click needs no answer of its own: the sink's blur clears the selection and the click does
	 * what it does today. */
	function onPageMousedown(event: MouseEvent): void {
		const target = event.target;
		// a press in a view of its own takes the page's selection away and is the view's
		if (insideView(target)) {
			selection.clear();
			return;
		}
		if (blocksOff || event.button !== 0) return;
		if (!(target instanceof Element)) return;
		if (target.closest('.gutter')) return; // `+` starts the band past a 5px move; `⋮⋮` drags the block
		const row = target.closest<HTMLElement>('.blk[data-id]');
		const id = row === null ? null : row.getAttribute('data-id');
		if (!event.shiftKey) {
			const editable = target.closest<HTMLElement>('[contenteditable="true"], [contenteditable="plaintext-only"]');
			if (editable !== null) {
				// The text drag: the title has no row — there the browser's selection stands.
				if (id !== null) endPageDrag = watchTextDrag(id, dragHooks, findScroller(target));
				return;
			}
			if (target.closest(NO_RUBBER) === null) {
				endPageDrag = startRubberBand(event, dragHooks, findScroller(target));
			}
			return;
		}
		if (id === null) return;
		// The toggle click: the row's block joins the selection or leaves it, with no selection standing
		// it starts one; the press is prevented, so the sink keeps the focus.
		if (isToggleClick(event) && !target.closest('input,button,select,textarea')) {
			event.preventDefault();
			selection.toggle(id);
			return;
		}
		let from: string | null = null;
		if (selection.active) {
			from = selection.anchor;
		} else if (document.activeElement instanceof HTMLElement) {
			from = document.activeElement.closest<HTMLElement>('.blk[data-id]')?.getAttribute('data-id') ?? null;
		}
		if (from === null || from === id) return; // the browser's: extends the text selection
		if (!rows.some((row) => row.view.id === from)) return; // the anchor left the screen: the browser's
		event.preventDefault();
		selection.range(from, id);
	}

	/** offidia's `blockToggleClickId` (:295-300) rule for the toggle click: Shift+click without Ctrl —
	 * Alt+Shift on Windows and Linux, ⌘+Shift on Mac (Ctrl+Shift and ⌥ are not it). */
	function isToggleClick(event: MouseEvent): boolean {
		const mac = /Mac/i.test(navigator.platform);
		return event.shiftKey && !event.ctrlKey && (mac ? event.metaKey && !event.altKey : event.altKey && !event.metaKey);
	}

	/** The sink takes no input of its own: every `beforeinput` but a composition's is prevented (offidia's
	 * `bindSink`, select-blocks.js:64). */
	function onSinkBeforeInput(event: Event): void {
		const inputType = (event as InputEvent).inputType ?? '';
		if (!/Composition/.test(inputType)) event.preventDefault();
	}

	/** The sink losing the focus (offidia's blur, :66-68): once the dust settles, a document that still
	 * holds the focus and an active element that is not the sink mean the selection is over — unless the
	 * block command's filter input holds it (offidia spares `blockCmd?.input`, :67): the command runs
	 * over the selection, which must stand while its input is open. */
	function onSinkBlur(): void {
		setTimeout(() => {
			const active = document.activeElement;
			if (!document.hasFocus() || active === sinkEl) return;
			if (active instanceof HTMLElement && active.classList.contains('menu-filter')) return;
			// A comment written on the selected blocks: the selection stands while it is written.
			if (active instanceof HTMLElement && active.closest('.comments-pop') !== null) return;
			selection.clear();
		}, 0);
	}

	/** The title a copied sub-page block reads in the Markdown and HTML: the tree's copy (`ops.pages`), else the one
	 * `ops.page` knows (a row of a database, D-052); null for a page neither holds, which is then written untitled. */
	const titleOf: PageTitleOf = (id) => pageNamed(nav.ops?.pages(), id, lookupOf(nav.ops))?.title ?? null;

	/** offidia's `bindSink` copy (select-blocks.js:57): the selection's blocks go to the clipboard —
	 * Titus's own JSON, Markdown and HTML — and the selection stands on. */
	function onSinkCopy(event: ClipboardEvent): void {
		if (!selection.active) return;
		event.preventDefault();
		const dt = event.clipboardData;
		const trail = crumbsOf(nav.ops?.trail?.(pageId), pageId, model.title(), model.icon());
		if (dt !== null) writeBlocks(dt, model, selection.heads(), titleOf, trail);
	}

	/** offidia's `bindSink` cut (:58-62): the same write, then the Backspace path — one step that keeps
	 * the selection at its undo point, so Ctrl+Z brings the blocks back selected. */
	function onSinkCut(event: ClipboardEvent): void {
		if (!selection.active) return;
		event.preventDefault();
		const dt = event.clipboardData;
		const trail = crumbsOf(nav.ops?.trail?.(pageId), pageId, model.title(), model.icon());
		if (dt !== null) writeBlocks(dt, model, selection.heads(), titleOf, trail);
		const before: Restore = { selection: [...selection.ids] };
		const firsts = selection.heads();
		selection.clear();
		const plan = planDelete({ model, undo, nav }, firsts);
		if (plan !== null) runPlan({ model, undo, nav }, before, plan);
	}

	/** offidia's `bindSink` paste (:63, `pasteIntoSelection` :197-212): own blocks, or a foreign clipboard
	 * read the way a block's paste reads it (§3) — HTML into blocks (`paste-html.ts`), plain text as
	 * Markdown: several lines one block per line (`markdownToBlocks`), one line one paragraph — go after
	 * the last covered row, at the first head's indent, in one step that restores the selection the
	 * paste began with; the pasted heads stand selected. A clipboard with neither does nothing; the
	 * prevent stops the sink's space being typed over either way. A paste past one edit's bytes — the
	 * clipboard's plain text, or the blocks as inserted — is refused whole, before the step, with a toast. */
	function onSinkPaste(event: ClipboardEvent): void {
		event.preventDefault();
		if (!selection.active) return;
		if (clipTooLarge(event.clipboardData)) {
			refusePaste(event);
			return;
		}
		const firsts = selection.heads();
		const covered = members(model, firsts);
		const last = covered[covered.length - 1];
		const first = firsts[0] === undefined ? undefined : model.block(firsts[0]);
		if (last === undefined || first === undefined) return;
		const ids = [...selection.ids];
		// which marks may stay is asked once, before the page changes (D-035); the blocks go after the selected ones,
		// which stay, so no words are replaced
		const keep = comments === undefined ? undefined : pasteMarks(model, comments.threads, null, cutThreads(pageId));
		const own = readBlocks(event.clipboardData, keep);
		let data: readonly BlockData[] | null = own;
		if (data === null || data.length === 0) {
			// another app's clipboard, read the way a block's paste reads it (§3)
			const dt = event.clipboardData;
			const read = dt === null ? null : readPaste(dt, keep);
			if (read === null) return;
			const made: NewBlock[] =
				'blocks' in read ? read.blocks : mdSplits(read.text) ? markdownToBlocks(read.text) : [mdLineBlock(read.text)];
			if (made.length === 0) return;
			data = made.map(
				(nb): BlockData => ({
					...nb,
					html: PLAIN_TYPES.has(nb.type) ? textToHtml(nb.text ?? '') : (nb.html ?? '')
				})
			);
		}
		const paste = data; // `let` narrowing does not carry into the step's closure
		if (pasteTooLarge(rebaseIndents(paste, first.indent))) {
			refusePaste(event);
			return;
		}
		let pasted: string[] = [];
		undo.structural({ selection: ids }, () => {
			pasted = insertBlocks(model, last, first.indent, paste);
		});
		if (pasted.length > 0) selection.select(pasted);
	}

	/** The clicked `<a>` the card stands under; null while the card hides. */
	let cardLink = $state<HTMLAnchorElement | null>(null);

	/** The caret as the click arrives — the block's or the title's editable holding the focus inside
	 * this page — or null when none does: the appended block's undo step is anchored there. */
	function clickAnchor(): Restore | null {
		const el = document.activeElement;
		if (!(el instanceof HTMLElement) || !el.isContentEditable) return null;
		const key = el.getAttribute('data-edit');
		if (key === null || root === null || !root.contains(el)) return null;
		return { caret: { id: key, offset: caretOffset(el) } };
	}

	/** The link rule (D-027): a plain click on an `<a href>` inside a `.txt` of this editor leaves the
	 * caret where the browser put it and stands the card under the link; a click of any other button stands
	 * none; a Ctrl/⌘+click — and, in the read-only preview, a plain click — is prevented and opens the
	 * link at once, no card. A page
	 * mention chip has no card either: a plain click opens it at once — no caret goes inside a chip,
	 * which is the reason the card exists for other links. Any other click leaves no card standing (the
	 * card answers its own clicks and stops them here).
	 *
	 * A click the link rule leaves alone lands on the page's own area below the rows (offidia's
	 * `onPageClick`, import-html-blocks.js:432-452): an empty unindented last `p` is entered, anything
	 * else appends one and focuses it, one step anchored at the caret as it stood. This is also an
	 * empty page's first block — offidia's `p` on render is not ported (two members would each add
	 * one). After a rubber band the click never arrives: `rubber.ts` swallows it (select-blocks.js
	 * :437-440), and a readonly page answers no click. */
	function onPageClick(event: MouseEvent): void {
		const target = event.target;
		if (!(target instanceof Element) || insideView(target)) return;
		cardLink = null;
		// A plain click on an equation in a text that can change opens its editor (D-040), on a date its popover (D-044),
		// a link around it or not.
		const plainClick = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
		const chip = !still && plainClick ? target.closest<HTMLElement>(`span[data-tex], ${DATE_SEL}`) : null;
		const chipText = chip?.closest<HTMLElement>('.txt[data-edit]') ?? null;
		if (chip !== null && chipText !== null && chipText.isContentEditable && root !== null && root.contains(chipText)) {
			const ctx = editableCtx({ model, undo, nav }, chipText);
			const opened = ctx !== null && (chip.matches(DATE_SEL) ? openDateChip(ctx, chip) : openChip(ctx, chip));
			if (opened) {
				event.preventDefault();
				return;
			}
		}
		const a = target.closest<HTMLAnchorElement>('a[href]');
		if (a !== null && a.closest('.txt') !== null) {
			// A middle click is the browser's open-in-new-tab (`onPageAuxClick`), never the card.
			if (event.button !== 0) return;
			const href = a.getAttribute('href') ?? '';
			if (still || event.ctrlKey || event.metaKey) {
				event.preventDefault();
				// Ctrl/⌘ opens a page of this workspace in a new tab, as any link; a plain read-only click in this one
				if (href !== '') openHref(href, { newTab: event.ctrlKey || event.metaKey });
				return;
			}
			if (event.shiftKey) return; // extending a selection, not asking for the card
			if (a.hasAttribute('data-page')) {
				// A plain click on a page mention chip: it opens at once, no card (D-027).
				event.preventDefault();
				if (href !== '') openHref(href);
				return;
			}
			cardLink = a;
			return;
		}
		// A plain click on lit words, the selection collapsed (not a drag's end): the innermost lit mark around the
		// click opens its thread there, the caret left where the browser put it; an unlit mark is climbed past.
		const plain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
		const mark = plain ? target.closest<HTMLElement>('span.commented') : null;
		const markRow = mark?.closest('.txt')?.closest<HTMLElement>('.blk[data-id]') ?? null;
		const markThread = mark?.getAttribute('data-comment') ?? null;
		if (markRow !== null && markThread !== null && comments !== undefined && root !== null && root.contains(markRow)) {
			if (document.getSelection()?.isCollapsed !== false) {
				openAtMark(markRow.getAttribute('data-id') ?? '', markThread);
				return;
			}
		}
		// The click below the last block: the page's own area (its padding below the rows), plain.
		if (
			blocksOff ||
			event.button !== 0 ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			event.shiftKey ||
			(target !== root && target !== blocksEl) ||
			blocksEl === null ||
			event.clientY < blocksEl.getBoundingClientRect().bottom
		)
			return;
		const blocks = model.blocks();
		const last = blocks[blocks.length - 1];
		if (last !== undefined && last.type === 'p' && last.indent === 0 && htmlToText(last.html ?? '') === '') {
			nav.focus(last.id, 0);
			return;
		}
		let newId = '';
		undo.structural(clickAnchor(), () => {
			newId = model.insert({}, [{ type: 'p', indent: 0 }])[0] ?? '';
		});
		if (newId !== '') nav.focus(newId, 0);
	}

	/** A copy or a cut from any editable of the page: the lit words lose their yellow until the browser has written
	 * the copied text's computed styles into its HTML, which it does after the event. Else the yellow would land in
	 * another app, or come back on a paste as a colour. A copy or a cut of commented words, of an equation or of a date, inside one
	 * text or across several, not answered already (the selection's sink answers its own), is written here instead
	 * (`writeMarked`); a page that cannot change answers a copy so too, and no cut. Whoever wrote a cut, the threads of the marks it put on the clipboard are noted
	 * (`rememberCut`): a paste may keep them before the page's comments are read. */
	function onPageCopy(event: ClipboardEvent): void {
		const page = root;
		if (page === null || insideView(event.target)) return;
		const written = (!still || event.type === 'copy') && !event.defaultPrevented && writeMarked(event);
		if (event.type === 'cut' && !still) {
			const dt = event.clipboardData;
			rememberCut(pageId, dt === null ? [] : clipMarks(dt));
		}
		if (written) return;
		page.setAttribute('data-copying', '');
		setTimeout(() => page.removeAttribute('data-copying'), 0);
	}

	/** The threads of the marks on the clipboard `dt`: in its HTML, and in the blocks it holds. */
	function clipMarks(dt: DataTransfer): string[] {
		const out = marksOf(dt.getData('text/html'));
		for (const block of readBlocks(dt, () => true) ?? []) {
			out.push(...marksOf(block.html));
			for (const row of block.table?.rows ?? []) for (const cell of row.cells) out.push(...marksOf(cell.html));
		}
		return out;
	}

	/** A copy or a cut of commented words, of an equation or of a date (`mark-clip.ts`): the clipboard gets their HTML
	 * with the mark, the equation's or the date's stored span and their formatting, and the selection's text, an
	 * equation's its TeX and a date's its stored text; a cut then deletes the selection through the editable's own
	 * input path, one undo step of its own. Words selected across several editables go as a paragraph per editable, a
	 * line each in the text; a cut of them is always written here, marked or not (`cutAcross`): the browser's own cut
	 * would delete only the part in the editable the selection began in while its clipboard holds every part. False:
	 * no commented words, no equation and no date inside one editable, or the page's editables do not hold the
	 * selection: the browser's. */
	function writeMarked(event: ClipboardEvent): boolean {
		const dt = event.clipboardData;
		const sel = document.getSelection();
		if (dt === null || sel === null || sel.rangeCount !== 1 || root === null) return false;
		const cut = event.type === 'cut';
		// an equation or a date goes whole or not at all: the selection takes in one an end stands inside (D-040, D-044)
		const asked = sel.getRangeAt(0);
		const range = wholeChips(asked);
		const take = (): void => {
			if (range === asked) return;
			sel.removeAllRanges();
			sel.addRange(range);
		};
		const el = markedEditable(range);
		if (el !== null) {
			if (!root.contains(el) || (cut && !el.isContentEditable)) return false;
			const html = rangeHtml(el, range);
			take();
			// an equation's TeX and a date's stored text are its text, which the screen shows otherwise
			dt.setData('text/html', html);
			dt.setData('text/plain', /data-(tex|date)/.test(html) ? htmlToText(html) : sel.toString());
			event.preventDefault();
			if (cut) cutSelection(el);
			return true;
		}
		const across = cut ? editablesAcross(root, range) : markedAcross(root, range);
		if (across === null) return false;
		take();
		const clip = acrossClip(across, range);
		dt.setData('text/html', clip.html);
		dt.setData('text/plain', clip.text);
		event.preventDefault();
		if (cut) cutAcross(across, range, sel.anchorNode);
		return true;
	}

	/** Delete the selection in `el` as the browser's cut does, its `beforeinput` and `input` read by the editable's
	 * typing path. An empty step on either side closes the typing run, so the cut is one undo step of its own. */
	function cutSelection(el: HTMLElement): void {
		const asked = el.dispatchEvent(
			new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteByCut' })
		);
		if (!asked) return;
		undo.structural(null, () => {});
		document.execCommand('delete');
		undo.structural(null, () => {});
	}

	/** The cut of `range` across the editables `els` (page order): each one loses exactly its part, the words
	 * `acrossClip` put on the clipboard, in one undo step. A block between the first and the last whose text went
	 * whole leaves the page with it, as the paragraph the clipboard holds of it, unless something of its subtree
	 * stays (a child not in the selection, one hidden under a closed toggle, a picture): then it stays, empty. A
	 * caption or a table cell is emptied and its block stays; the first and the last editables keep what lies
	 * outside the selection, nothing is joined. The caret goes where the selection began (`anchor`): where the cut
	 * part stood. */
	function cutAcross(els: readonly HTMLElement[], range: Range, anchor: Node | null): void {
		const first = els[0];
		const last = els[els.length - 1];
		if (first === undefined || last === undefined) return;
		const from = els.find((one) => anchor !== null && one.contains(anchor)) ?? first;
		const at = from === first ? offsetOf(first, range.startContainer, range.startOffset) : 0;
		const caretOf = (el: HTMLElement, offset: number): Restore => {
			const table = el.dataset.table;
			const row = el.dataset.row;
			const col = el.dataset.col;
			if (table !== undefined && row !== undefined && col !== undefined) return { caret: { id: table, offset, cell: [row, col] } };
			return { caret: { id: el.dataset.edit ?? '', offset } };
		};
		const before = caretOf(from, from === first ? at : offsetOf(last, range.endContainer, range.endOffset));
		const middle = new Set(
			els.slice(1, -1).flatMap((el) => {
				const id = el.dataset.edit ?? '';
				const v = el.dataset.table === undefined ? model.block(id) : undefined;
				return v === undefined || CAPTIONED.has(v.type) ? [] : [id];
			})
		);
		const blocks = model.blocks();
		const gone = new Set(
			[...middle].filter((id) => {
				const i = model.index(id);
				return i >= 0 && blocks.slice(i + 1, model.subtreeEnd(id)).every((child) => middle.has(child.id));
			})
		);
		// every part measured before any is deleted: a deletion moves the selection's own ends
		const parts = els.map((el) => ({ el, part: partIn(el, range) }));
		undo.structural(before, () => {
			for (const { el, part } of parts) {
				const id = el.dataset.edit ?? '';
				if (gone.has(id)) continue;
				part.deleteContents();
				const table = el.dataset.table;
				const row = el.dataset.row;
				const col = el.dataset.col;
				if (table !== undefined && row !== undefined && col !== undefined) {
					model.setCell(table, row, col, el.innerHTML);
				} else {
					model.setText(id, model.block(id)?.type === 'code' ? readCodeText(el) : el.innerHTML);
				}
			}
			if (gone.size > 0) model.remove([...gone]);
		});
		const after = caretOf(from, at);
		applyRestore(after);
	}

	/** A middle click on a chip (D-027): a page mention or a block mention inside a `.txt` of this editor opens its
	 * target in a new tab — `/p/<page>`, or `/p/<page>#<block>` — and nothing in this one. The anchor's own href
	 * (`#p/…`) is no route: left to the browser it would open the current page. Every other link and button is the
	 * browser's. */
	function onPageAuxClick(event: MouseEvent): void {
		if (event.button !== 1 || insideView(event.target)) return;
		const target = event.target;
		if (!(target instanceof Element)) return;
		const a = target.closest<HTMLAnchorElement>('a[data-page]');
		if (a === null || a.closest('.txt') === null) return;
		const page = a.getAttribute('data-page') ?? '';
		if (page === '') return;
		const block = a.getAttribute('data-block');
		event.preventDefault();
		const path = '/p/' + encodeURIComponent(page) + (block === null ? '' : '#' + encodeURIComponent(block));
		window.open(path, '_blank', 'noopener');
	}
</script>

<svelte:window onkeydown={onKeydown} />

<PageCover {model} {undo} cover={look.cover} pos={look.coverPos} tools={!still} />
<!-- svelte-ignore a11y_click_events_have_key_events: the page catches a click on a link wherever it sits
     (D-027); the keys of the cards and fields answer on their own window listeners. -->
<!-- svelte-ignore a11y_no_static_element_interactions: the listeners over the page are how the link
     rule (D-027), the caret rule and the Shift+click block selection share one gate; every row keeps
     its own keys. -->
<div class="page" bind:this={root} onclick={onPageClick} onauxclick={onPageAuxClick} oncopy={onPageCopy} oncut={onPageCopy} onmousedown={onPageMousedown} onbeforeinput={onBeforeInput} oncompositionstart={onCompositionStart} oncompositionend={onCompositionEnd} onfocusout={onFocusOut} use:fileDrop={{ model, undo, readonly: blocksOff, locked }} data-font={look.font} data-small={look.smallText ? '' : undefined} data-wide={look.fullWidth || wide ? '' : undefined} data-cover={look.cover !== undefined ? '' : undefined} style:--page-serif={SERIF_STACK}>
	<div class="page-head">
		<PageIcon {model} {undo} {readonly} {locked} tools={headTools} addCover={still || look.cover !== undefined ? undefined : addCover} addTag={still || tagCount > 0 || tagRow ? undefined : () => void addTag()} />
		<Title {model} {undo} readonly={still} diff={titleDiff} />
		<PageTags bind:this={pageTags} {model} {undo} editable={!still} row={tagRow} onRowDone={() => (tagRow = false)} />
		{#if meta}<p class="page-meta" data-page-meta>{meta}</p>{/if}
		{@render headEnd?.()}
	</div>
	{#if body !== undefined}
		<div class="page-body" data-page-body>{@render body()}</div>
	{:else}
		<div class="blocks" bind:this={blocksEl}>
			{#if !still}
				<Gutter bind:this={gutter} {model} {undo} {nav} area={root} blocks={blocksEl} {version} />
			{/if}
			{#snippet drawRow(row: DrawnRow)}
				<Block {model} {undo} id={row.view.id} view={row.view} num={row.num} readonly={still} open={locked ? openOf(row.view) : undefined} onToggle={locked ? () => readerOpen.set(row.view.id, !openOf(row.view)) : undefined} mark={marks?.get(row.view.id)} before={before?.get(row.view.id)} tableDiff={tables?.get(row.view.id)} refs={readonly ? undefined : blockRefs?.get(row.view.id)} commentCount={openCount(comments?.threads.get(row.view.id))} />
			{/snippet}
			{#each layout.parts as part ('row' in part ? part.row.view.id : 'row:' + part.id)}
				{#if 'row' in part}
					{@render drawRow(part.row)}
				{:else}
					<Columns {model} {undo} {part} {still} draw={drawRow} />
				{/if}
			{/each}
		</div>
	{/if}
	{#if !blocksOff}
		<!-- svelte-ignore a11y_label_has_associated_control: the sink is the selection's focus holder,
		     hidden from assistive tech on purpose (offidia's sink wears the same attributes). -->
		<textarea
			class="sel-sink"
			aria-hidden="true"
			tabindex="-1"
			spellcheck="false"
			bind:this={sinkEl}
			onbeforeinput={onSinkBeforeInput}
			onblur={onSinkBlur}
			oncopy={onSinkCopy}
			oncut={onSinkCut}
			onpaste={onSinkPaste}
		></textarea>
		<FormatBar {model} {undo} {nav} blocks={blocksEl} />
		<LinkCard {model} {undo} {nav} blocks={blocksEl} link={cardLink} onclose={() => (cardLink = null)} />
	{/if}
</div>
<!-- Outside the page: a field inside it would send its `beforeinput` to the page's own. -->
{#if !still}
	<TexPopover bind:this={texPopover} />
	<DatePopover bind:this={datePopover} />
{/if}
{#if comments !== undefined}
	<CommentPopover
		target={commentTarget}
		threads={popoverThreads}
		me={comments.me}
		ops={readonly ? null : comments.ops}
		drafts={comments.drafts}
		onclose={closeComments}
	/>
{/if}

<style>
	/* offidia's main.css:41 — the page column centred in the scroller. */
	.page {
		max-width: 780px;
		margin: 0 auto;
		padding: 64px 72px 40vh;
		font-family: var(--font);
		color: var(--fg);
	}

	/* offidia's page look (page-look.css, D-039): the page's own font for the title, the text and the tables (code
	   keeps its monospace); the blocks at 14px with the title as it is; the width of the window less 96px at each
	   side, where a narrow window keeps the column it has. */
	.page[data-font='serif'] {
		font-family: var(--page-serif);
	}

	.page[data-font='mono'] {
		font-family: var(--mono);
	}

	.page[data-small] .blocks {
		font-size: 14px;
	}

	@media (min-width: 761px) {
		.page[data-wide] {
			max-width: none;
			padding-left: 96px;
			padding-right: 96px;
		}
	}

	/* offidia's page under a cover (page-look.css): the head comes up close, and an icon stands over the cover's lower
	   edge. */
	.page[data-cover] {
		padding-top: 18px;
	}

	.page[data-cover]:has(> .page-head > :global(.page-icon)) {
		padding-top: 0;
	}

	.page[data-cover] > .page-head > :global(.page-icon) {
		margin-top: -38px;
		position: relative;
		z-index: 1;
	}

	/* offidia's main.css:56 — the faint line under the title. */
	.page-meta {
		margin: 2px 2px 14px;
		font-size: 12px;
		color: var(--faint);
	}

	/* offidia's blocks.css:1 — the column the rows sit in, its own stacking context. */
	.blocks {
		position: relative;
	}

	/* offidia's `.sel-sink` (gutter-select.css:15): the block selection's focus holder, off-screen. */
	.sel-sink {
		position: fixed;
		left: -9999px;
		top: 0;
		width: 1px;
		height: 1px;
		opacity: 0;
	}

	/* offidia's `.bsel::after` (blocks.css:8): the row the open block menu acts on, and every row a
	   block selection covers — one box per row, so the selection reads continuous. */
	.blocks :global(.blk[data-picked]::after),
	.blocks :global(.blk[data-selected]::after) {
		content: '';
		position: absolute;
		top: -1px;
		bottom: -1px;
		left: calc(var(--indent, 0) * 26px - 3px);
		right: -3px;
		background: var(--sel);
		border-radius: 4px;
		pointer-events: none;
		z-index: 1;
	}

	/* offidia's `.rubber` (gutter-select.css:11): the band from the press point to the pointer, drawn
	   by `rubber.ts` on the body. */
	:global(.rubber) {
		position: fixed;
		z-index: 60;
		background: rgba(35, 131, 226, 0.1);
		border: 1px solid rgba(35, 131, 226, 0.5);
		pointer-events: none;
	}

	/* offidia's body rules (gutter-select.css:12-14): no text selection while a band or a text drag is
	   in flight — and the gutter stays out of sight with it (the drag's start hid it, offidia's `hideGutter`). */
	:global(body.sel-dragging .page),
	:global(body.sel-dragging .page *) {
		user-select: none;
	}

	:global(body.sel-dragging .gutter) {
		display: none;
	}

	/* Print: the page runs the full width of the sheet — the centred column and its screen padding
	   belong to the reading view, and the scroller above no longer clips. */
	@media print {
		.page {
			max-width: none;
			padding: 0;
		}

		.page[data-cover] > .page-head > :global(.page-icon) {
			margin-top: 0;
		}
	}
</style>
