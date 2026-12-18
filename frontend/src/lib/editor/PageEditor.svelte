<!--
	The editor over one page model: the page's icon above its title, then the page's blocks in order,
	as offidia's `renderRange` draws them (`view-page.js:109-138`) — the deeper blocks after a closed
	toggle are not rendered (`hideBelow`), and the numbered-list counter runs per visual indent level.

	The list is re-read whenever `model.observe` reports a change; the blocks keep their DOM (the `each` is
	keyed by id), so the caret in an untouched block survives every re-render. The undo keys are routed
	here: `Ctrl/Cmd+Z` undoes, `Ctrl+Y`, `Ctrl/Cmd+Shift+Z` redo — and the browser's own
	`historyUndo`/`historyRedo` inputs are prevented, so no keystroke edits the DOM behind the model's
	back (offidia's events.js:20-25). A `Restore` with a caret puts it back in the named editable; a block
	selection is a later lane, and `null` leaves focus alone.

	It also hands every block and the title the `EditorNav` their keys ask for (`nav.ts`): the neighbour
	as the rows are drawn, and a caret put into an editable once the DOM caught up — the same door
	`applyRestore` walks for undo. The page's id rides the nav, so a block-level caller can name the page.

	Beside the rows stands the gutter (`Gutter.svelte`): `+` adds a block, `⋮⋮` opens the block menu.
	Files dragged from the desktop land on the blocks where the drop line shows, one block per file
	(`media/drop.ts`). Over a selection floats the format bar (`FormatBar.svelte`, offidia's
	ui-format-toolbar.js), mounted unless the editor is readonly; a plain click on a link leaves the
	caret and stands the link card under it, and Ctrl/⌘+click — a plain click in the preview — opens
	the link (D-027, `LinkCard.svelte`). Left for lane E1c and after: the arrows
	between blocks, the remaining Ctrl chords, inline format keys, auto-replace, Escape/Ctrl+A block
	selection, block drag.

	With `readonly` it draws a page that cannot change (the history panel's preview, offidia's `roBlocks`):
	no editable, no key, every toggle open; and the live editor leaves a keystroke inside a dialog alone.
	A read-only page can carry the history's marks of what a version changed (`marks`, `titleDiff`)
	and the characters changed inside a block.
-->
<script lang="ts">
	import { flushSync, onDestroy } from 'svelte';

	import Block from './Block.svelte';
	import FormatBar from './FormatBar.svelte';
	import Gutter from './Gutter.svelte';
	import LinkCard from './LinkCard.svelte';
	import PageIcon from './PageIcon.svelte';
	import Title from './Title.svelte';
	import { setCaret } from './caret';
	import { isToggleAllKey, toggleAll } from './keys';
	import { openHref } from './link';
	import { fileDrop } from './media/drop';
	import type { PageModel } from './model/page';
	import type { PageOps } from './page-ops';
	import type { BlockView } from './model/schema';
	import type { PageUndo, Restore } from './model/undo';
	import type { EditorNav } from './nav';
	import { setEditorNav } from './nav';
	import type { DiffMark, TitleDiff } from './model/diff';

	let {
		model,
		undo,
		pageId,
		readonly = false,
		ops = null,
		marks,
		titleDiff,
		before,
	}: {
		model: PageModel;
		undo: PageUndo;
		pageId: string;
		readonly?: boolean;
		ops?: PageOps | null;
		/** The history's marks of what a version changed, by block id (the read-only preview). */
		marks?: ReadonlyMap<string, DiffMark>;
		/** What the title changed against the version before (the read-only preview). */
		titleDiff?: TitleDiff;
		/** Each changed block's text in the version before, by id (the read-only preview). */
		before?: ReadonlyMap<string, string>;
	} =
		$props();

	let root = $state<HTMLDivElement | null>(null);
	let blocksEl = $state<HTMLDivElement | null>(null);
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

	const rows = $derived(rowsOf(version, model, readonly));

	/**
	 * The rows to render, in page order: offidia's `renderRange` without columns — after a closed toggle
	 * the deeper blocks are skipped until a block at its depth or shallower, and the number marker counts
	 * per indent level, reset by any block that is not a `number` (`view-page.js:118-127`). `_version` is
	 * read only so the derived list re-runs on every change.
	 */
	function rowsOf(_version: number, page: PageModel, readonly: boolean): Array<{ view: BlockView; num: number }> {
		const out: Array<{ view: BlockView; num: number }> = [];
		const counters: number[] = [];
		let hideBelow = -1;
		for (const view of page.blocks()) {
			const ind = view.indent;
			if (hideBelow >= 0) {
				if (ind > hideBelow) continue;
				hideBelow = -1;
			}
			counters.length = ind + 1;
			counters[ind] = view.type === 'number' ? (counters[ind] ?? 0) + 1 : 0;
			out.push({ view, num: counters[ind] });
			if (readonly) continue; // offidia's read-only preview: every toggle shows its children
			const headingToggle =
				view.toggle === true && (view.type === 'h1' || view.type === 'h2' || view.type === 'h3');
			if ((view.type === 'toggle' || headingToggle) && view.open !== true) hideBelow = ind;
		}
		return out;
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
		alive: () => !destroyed,
		neighbor: (id: string, dir: -1 | 1): string | undefined => {
			const i = rows.findIndex((row) => row.view.id === id);
			return i < 0 ? undefined : rows[i + dir]?.view.id;
		},
		el: (key: string): HTMLElement | undefined =>
			root?.querySelector<HTMLElement>(`[data-edit="${CSS.escape(key)}"]`) ?? undefined,
		focus: (key: string, at: number | 'end'): void => {
			flushSync();
			const node = nav.el(key);
			if (node === undefined) return;
			setCaret(node, at === 'end' ? (node.textContent ?? '').length : at);
		}
	};
	setEditorNav(nav);

	/** Put the caret the undo/redo step carried back where it belongs, clamped to the text there; a step
	 * without a caret (or with a block selection, a later lane) leaves focus alone. */
	function applyRestore(restore: Restore | undefined): void {
		if (restore === null || restore === undefined || !('caret' in restore)) return;
		nav.focus(restore.caret.id, restore.caret.offset);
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
		if (readonly) return; // the preview's editor answers no key
		if (event.isComposing) return;
		// A key never reaches the live page while a modal dialog is open — even with focus fallen to
		// `<body>` under the panel, the chord must not undo the page behind it. An open dialog marks
		// its content `data-open`; a closed one is out of the document and blocks nothing.
		const openDialog = document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]');
		if (openDialog !== null) return;
		const target = event.target;
		if (target instanceof Element) {
			const name = target.tagName;
			const textInput = target instanceof HTMLInputElement && !NOT_TEXT_INPUTS.has(target.type);
			if (name === 'TEXTAREA' || textInput) return;
			const editable = target instanceof HTMLElement && target.isContentEditable;
			if (editable && (root === null || !root.contains(target))) return;
		}
		// A keystroke a block's editable already answered (`blockKeydown` prevents what it takes, the
		// Ctrl+Alt+T chord included — it keeps the caret then) is not the page's to answer a second time.
		if (event.defaultPrevented) return;
		// offidia's Ctrl+Alt+T is a global key: from the title, a checkbox, or nowhere in particular
		// it reaches here and flips the page's folds — one step, no caret to keep (`null` restore).
		if (isToggleAllKey(event)) {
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

	/** The native contenteditable undo of the same keys: prevented, and routed to the model instead, as
	 * offidia's `beforeinput` guard does (events.js:20-25). */
	function onBeforeInput(event: InputEvent): void {
		if (readonly) return;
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

	/** The clicked `<a>` the card stands under; null while the card hides. */
	let cardLink = $state<HTMLAnchorElement | null>(null);

	/** The link rule (D-027): a plain click on an `<a href>` inside a `.txt` of this editor leaves the
	 * caret where the browser put it and stands the card under the link; a Ctrl/⌘+click — and, in the
	 * read-only preview, a plain click — is prevented and opens the link at once, no card. Any other
	 * click leaves no card standing (the card answers its own clicks and stops them here). */
	function onPageClick(event: MouseEvent): void {
		const target = event.target;
		if (!(target instanceof Element)) return;
		cardLink = null;
		const a = target.closest<HTMLAnchorElement>('a[href]');
		if (a === null || a.closest('.txt') === null) return;
		const href = a.getAttribute('href') ?? '';
		if (readonly || event.ctrlKey || event.metaKey) {
			event.preventDefault();
			if (href !== '') openHref(href);
			return;
		}
		if (event.shiftKey) return; // extending a selection, not asking for the card
		cardLink = a;
	}
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events: the page catches a click on a link wherever it sits
     (D-027); the keys of the cards and fields answer on their own window listeners. -->
<!-- svelte-ignore a11y_no_static_element_interactions: one click listener over the page is how the link
     rule (D-027) and the caret rule share one gate; every row keeps its own keys. -->
<div class="page" bind:this={root} onclick={onPageClick} onbeforeinput={onBeforeInput} use:fileDrop={{ model, undo, readonly }}>
	<div class="page-head">
		<PageIcon {model} {undo} {readonly} />
		<Title {model} {undo} {readonly} diff={titleDiff} />
	</div>
	<div class="blocks" bind:this={blocksEl}>
		{#if !readonly}
			<Gutter {model} {undo} {nav} area={root} blocks={blocksEl} {version} />
		{/if}
		{#each rows as row (row.view.id)}
			<Block {model} {undo} id={row.view.id} view={row.view} num={row.num} {readonly} mark={marks?.get(row.view.id)} before={before?.get(row.view.id)} />
		{/each}
	</div>
	{#if !readonly}
		<FormatBar {model} {undo} {nav} blocks={blocksEl} />
		<LinkCard {model} {undo} {nav} blocks={blocksEl} link={cardLink} onclose={() => (cardLink = null)} />
	{/if}
</div>

<style>
	/* offidia's main.css:41 — the page column centred in the scroller. */
	.page {
		max-width: 780px;
		margin: 0 auto;
		padding: 64px 72px 40vh;
		font-family: var(--font);
		color: var(--fg);
	}

	/* offidia's blocks.css:1 — the column the rows sit in, its own stacking context. */
	.blocks {
		position: relative;
	}

	/* offidia's `.bsel::after` (blocks.css:8): the row the open block menu acts on. */
	.blocks :global(.blk[data-picked]::after) {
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
</style>
