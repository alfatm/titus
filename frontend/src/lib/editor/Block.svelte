<!--
	One block, rendered as offidia renders it (`view-page.js:174-275`): a `div.blk[data-id][data-type]` with
	`--indent`, a marker for the list kinds, and the text in a `.txt` editable — `contenteditable="true"` for
	the rich types, `"plaintext-only"` for code, spellcheck off there as offidia sets it. Stored HTML goes
	through `sanitizeInline` before it touches the DOM; stored text never goes in as HTML.

	Typing is the data-safety part: the caret is captured on the keystroke's `beforeinput` (offidia's
	`preInput`), the editable is read on every `input` — rich: `innerHTML`; code: `readCodeText` — always
	written to the model, an open IME composition included (`compositionend` reads once more as the final
	read, as offidia's `onInput` syncs before its `isComposing` return). While a composition is open a peer's
	change to this text is stored but not drawn: the DOM is the IME's until the composition ends (or the
	editable loses the focus), and what is composed meanwhile goes into the text as it stands without taking
	the peer's change back. What the sanitiser strips from what was
	typed or pasted is re-synced back out of the model, the caret mapped along; only a format input is a
	`structural` step of its own, the rest run through `PageUndo.typing`. A change from elsewhere replaces
	the content and puts the caret after the same character it was after; a change this block made itself
	never touches its DOM. These guarantees live in `text-sync.ts`, shared with a table cell.
	The checkbox and the toggle marker are `structural` steps too, and record a caret
	only when the caret really sits in this block, and so is the callout icon's emoji pick. The language
	button opens the language menu (`code-lang.ts`) and the callout icon the emoji picker; the copy and wrap
	tools (`code-tools.ts`) stand at the top right of a code block, shown on hover and hidden in print. With
	`readonly` the block cannot change (the history preview, a locked page); a locked page's toggle opens and closes
	for its reader alone (`open`, `onToggle`).
	Read-only with `before`, the block marks the characters changed since then (the history's *Show changes*).

	The block keys answer through `keys.ts` on the editable's `keydown`, offidia's behaviour as it
	stands: Enter, Backspace, Delete and Tab split, merge and indent; the arrows cross into the
	editable above or below; Ctrl+Enter, Ctrl+D, Ctrl+Shift+↑↓ and Ctrl+Alt+digit check, duplicate,
	move and convert; Ctrl+E, Ctrl+Shift+S/X and Ctrl+Shift+H toggle the inline `code`, `s` and
	`mark`, and a Backspace right after an auto-replace takes it back. Typing answers after the write
	through `text-input.ts`, which dispatches the menus and `assist.ts`' rules as a table cell's typing
	does too: a markdown line start (`# `, `- `, `---` …) converts the block and
	`->`-style pairs rewrite what was just typed. Every key that changes the page is one undo step.
	A `/` typed anywhere in a text block opens the slash menu (`slash.ts`), which then takes the block's input
	and keys; a `:` typed at the line's start or after a space starts the emoji menu listening (`emoji-menu.ts`),
	which shows once the half-typed name matches and takes the input and keys as the slash menu does; a `[[`
	or an `@` at the line's start or after a space opens the mention menu (`mention.ts`), whose pick puts
	a live chip in the text — the page's current title, shown through `decorateMentions` (`mention-chip.ts`)
	and opened by a plain click (D-027), or after an `@` a person's current name, which opens nothing. A paste whose clipboard carries Titus's own blocks goes in as those
	blocks — after this one, or in its place when it is an empty paragraph (`block-clipboard.ts`); a paste
	whose clipboard carries files and no text
	beside them (a copied picture) is the editor's — the files go into blocks after this one, or in its place when
	it is an empty paragraph (`media/paste.ts`, `media/insert.ts`); a paste with text beside the files is left to
	the browser. Plain text with a newline in it is read as Markdown — one block per line (`paste-markdown.ts`) —
	and HTML from another app is read into blocks (`paste-html.ts`), both going in at the caret through
	`pasteBlocks.ts`; a one-line plain paste and a code editor's HTML (read as its plain text) stay the browser's.
	The block wears its colour as offidia does:
	`data-fg` and `--tc` paint its text, `data-bg` and `--bgc` a rounded ground behind the row.
	A block others link to shows `↩ N` in its right margin, which lists them (`BlockRefs.svelte`, D-034); before it, a
	block with open comments shows 💬 N, which opens them (`CommentBadge.svelte`, D-035).

	An `image` block is offidia's figure — `media/ImageBlock.svelte`: the picture at its natural size or its
	`width`, placed left, centre or right, with the dark tool pill on hover (add, download, replace).
	A `file` block is offidia's file card, `media/FileBlock.svelte`: the icon its extension picks, the name,
	the size, and Download or Open.
	A `video` and an `audio` block are the browser's own player, `media/PlayerBlock.svelte`, and a `pdf` block the
	browser's viewer over the file card, `media/PdfBlock.svelte` (D-041). A `bookmark` is offidia's link card and an
	`embed` another site's page in a sandboxed frame, `media/BookmarkBlock.svelte` and `media/EmbedBlock.svelte` (D-043).
	All of them show the block's own shared text as a caption under what they draw, once it has text or once the
	person asks for one (`media/caption.svelte.ts`, D-026): the caption is the block's `.txt` editable, so it
	edits, undoes and searches like a paragraph's text, and an empty one asked for closes when it is left.

	A `page` block is offidia's page row, `PageLinkBlock.svelte`: the linked page's icon and current title
	as a link that opens it — *Loading…* while the tree has not answered, struck *missing* when the tree no
	longer holds the page.

	A `database` block is `DatabaseBlock.svelte` (D-056): the database it names, its name and its view, which keeps its
	keys and its undo to itself.

	A `table` block is `TableBlock.svelte` (D-031), its cells this component's `.txt` snippet `cellText`. Each
	cell has its own typing path over the cell's text (`table-cell.ts`).

	A `toc` block is `TocBlock.svelte`: the page's headings as links, following every change to them.

	A `breadcrumb` block is `BreadcrumbBlock.svelte`: the page's path, its ancestors as links from the tree's
	answer, re-read with each fresh answer as the page row is, and the page itself named by its own document.

	An `equation` block is `EquationBlock.svelte` (D-040): its plain text drawn as a displayed formula, which a click
	opens in the equation's editor.

	A known limit: a peer's change that cannot be followed through its own Yjs delta (one that replaced the
	block's shared text, or one met while this tab's picture of the text was already off) is still drawn at
	once, under an open composition. Nothing is lost then either (the composed-so-far text is already stored),
	but the IME may put its word in a second time.
-->
<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import { onDestroy } from 'svelte';

	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import EmojiPicker from '#lib/ui/EmojiPicker.svelte';
	import { dropZwsp } from './assist';
	import { members, restoreAt } from './block-actions';
	import { insertBlocks, readBlocks, rebaseIndents } from './block-clipboard';
	import { caretInside, offsetOf, setCaret } from './caret';
	import { openLangMenu } from './code-lang';
	import { copyCode, setDiagramView, toggleWrap } from './code-tools';
	import { blockColor } from './color';
	import { closeEmojiIn } from './emoji-menu';
	import { blockKeydown } from './keys';
	import { closeCaption, openCaption, openCaptions } from './media/caption.svelte';
	import BookmarkBlock from './media/BookmarkBlock.svelte';
	import EmbedBlock from './media/EmbedBlock.svelte';
	import FileBlock from './media/FileBlock.svelte';
	import ImageBlock from './media/ImageBlock.svelte';
	import PdfBlock from './media/PdfBlock.svelte';
	import PlayerBlock from './media/PlayerBlock.svelte';
	import { insertFiles } from './media/insert';
	import type { FilePlace } from './media/insert';
	import { popIn } from './motion';
	import { pastedFiles } from './media/paste';
	import { clipTooLarge, PASTE_MAX_BYTES, pasteBlocksAt, pasteCaret, pasteTooLarge, refusePaste } from './paste-blocks';
	import { markdownToBlocks, mdSplits } from './paste-markdown';
	import { readPaste } from './paste-html';
	import { dropCaret, isOwnDrag, markedPaste, markOwnDrag, rangeHtml, wholeChips } from './mark-clip';
	import { closeSlashIn } from './slash';
	import { closeMentionIn } from './mention';
	import { pasteBlockMention } from './block-mention';
	import { pasteAddress } from './media/link-place';
	import BlockRefs from './BlockRefs.svelte';
	import BreadcrumbBlock from './BreadcrumbBlock.svelte';
	import CommentBadge from './CommentBadge.svelte';
	import EquationBlock from './EquationBlock.svelte';
	import MermaidView from './MermaidView.svelte';
	import { isMermaid, shownView } from './mermaid';
	import PageLinkBlock from './PageLinkBlock.svelte';
	import DatabaseBlock from '#lib/database/ui/DatabaseBlock.svelte';
	import TableBlock from './TableBlock.svelte';
	import TocBlock from './TocBlock.svelte';
	import { cellKey, tableCell } from './table-cell';
	import type { CellHost } from './table-cell';
	import { LOCAL } from './model/page';
	import { marksOf } from './model/comment-marks';
	import type { MarkFilter } from './model/comment-marks';
	import type { BlockData, PageModel } from './model/page';
	import { escHtml } from './model/html';
	import { htmlToText, sanitizeInline, textToHtml } from './model/sanitize';
	import { CAPTIONED, TEXT_TYPES } from './model/schema';
	import type { BlockType, BlockView, DiagramView, NewBlock } from './model/schema';
	import type { PageUndo, Restore } from './model/undo';
	import { getEditorNav } from './nav';
	import { lookupOf, pageNamed } from './page-ops';
	import type { BlockRefSource } from './page-ops';
	import { blockTarget, TextSync } from './text-sync';
	import { afterInput } from './text-input';
	import type { InputPlace } from './text-input';
	import type { DiffMark, TableDiff } from './model/diff';

	let {
		model,
		undo,
		id,
		view,
		num,
		readonly = false,
		mark,
		before,
		tableDiff,
		refs,
		commentCount,
		open,
		onToggle
	}: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		view: BlockView;
		num: number;
		readonly?: boolean;
		/** The history's mark of what a version changed (the read-only preview); absent, no mark. */
		mark?: DiffMark;
		/** The block's text in the version before; read-only, the characters changed since are marked. */
		before?: string;
		/** A table's rows, columns and cells changed since the version before (the read-only preview); absent, none
		 * marked. */
		tableDiff?: TableDiff;
		/** The blocks of other pages linking here; the counter shows while there is one. */
		refs?: readonly BlockRefSource[];
		/** How many comments the block's open threads hold (D-035); the badge shows while there is one. */
		commentCount?: number;
		/** Whether a toggle shows open to this reader alone (a locked page, D-039); absent: as stored, every one open
		 * when read-only. */
		open?: boolean;
		/** What the marker does instead of writing the fold (a locked page): set, it answers even when read-only. */
		onToggle?: () => void;
	} = $props();

	/** The tooltip of a marked block (offidia's `DIFF_LABEL`). */
	const MARK_TITLE: Record<DiffMark, () => string> = {
		add: m.history_diff_block_add,
		del: m.history_diff_block_del,
		chg: m.history_diff_block_chg
	};

	let txt = $state<HTMLDivElement | null>(null);
	// The page's nav for this block's keys; asked once, while this component initialises.
	const nav = getEditorNav();
	// One component per block: these props do not change while it is mounted.
	// svelte-ignore state_referenced_locally
	const sync = new TextSync(blockTarget(model, undo, id), {
		readonly,
		pages: () => nav.ops?.pages(),
		page: lookupOf(nav.ops),
		blocks: (p, b) => nav.ops?.block?.(p, b),
		people: () => nav.ops?.people?.(),
		openTexts: () => nav.comments?.openTexts()
	});

	/** The block keys (`keys.ts`). A handled keydown arrives `preventDefault`ed; typing and the undo keys
	 * are untouched. */
	function onKeydown(event: KeyboardEvent): void {
		const node = txt;
		if (node === null) return;
		blockKeydown({ model, undo, nav, id, el: node }, event);
	}

	/** The bullet glyph by indent level (offidia's `['•','◦','▪'][ind%3]`, view-page.js:193-194). */
	const BULLETS = ['•', '◦', '▪'];

	/** offidia's `numLabel` (view-page.js:164-165): `1. / a. / i.` cycling by visual indent level. */
	function roman(n: number): string {
		const table: Array<[number, string]> = [
			[10, 'x'],
			[9, 'ix'],
			[5, 'v'],
			[4, 'iv'],
			[1, 'i']
		];
		let out = '';
		let rest = n;
		for (const [value, mark] of table) {
			while (rest >= value) {
				out += mark;
				rest -= value;
			}
		}
		return out;
	}

	function numLabel(n: number, ind: number): string {
		const level = ind % 3;
		const label = level === 1 ? String.fromCharCode(97 + ((n - 1) % 26)) : level === 2 ? roman(n) : String(n);
		return label + '.';
	}

	/** Placeholders per offidia's `PH` (view-shell.js:5-6); code and the non-text types have none. */
	const PH: Partial<Record<BlockType, () => string>> = {
		p: m.editor_ph_paragraph,
		h1: m.editor_ph_heading1,
		h2: m.editor_ph_heading2,
		h3: m.editor_ph_heading3,
		bullet: m.editor_ph_list,
		number: m.editor_ph_list,
		todo: m.editor_ph_todo,
		toggle: m.editor_ph_toggle,
		quote: m.editor_ph_quote,
		callout: m.editor_ph_callout,
		// the caption the media types show their shared text in (D-026)
		image: m.editor_ph_caption,
		file: m.editor_ph_caption,
		video: m.editor_ph_caption,
		audio: m.editor_ph_caption,
		pdf: m.editor_ph_caption
	};

	/** A fresh tree answer bumps this; `pages` below reads it, so the page link row repaints with it —
	 * the same subscription also re-paints the mention chips. */
	let pagesTick = $state(0);
	/** The pages the tree has answered with (`nav.ops`' cached answer), re-read on every fresh answer. */
	const pages = $derived.by(() => {
		void pagesTick;
		return nav.ops?.pages();
	});
	/** The page a `page` block links to, re-read with every fresh answer: the tree's, else as `ops.page` knows it (a
	 * row of a database, D-052). */
	const linked = $derived.by(() => {
		void pagesTick;
		if (view.type !== 'page') return undefined;
		return view.page === undefined ? (pages === undefined ? undefined : null) : pageNamed(pages, view.page, lookupOf(nav.ops));
	});
	/** The open page's path from the same answer, re-read with it; a breadcrumb draws it. */
	const trail = $derived.by(() => {
		void pagesTick;
		return nav.ops?.trail?.(nav.pageId);
	});

	const isCode = $derived(view.type === 'code');
	/** A code block in Mermaid's language draws its code as a diagram (D-048). */
	const diagram = $derived(isCode && isMermaid(view));
	/** How the diagram's block is shown: as chosen, or by default; a changed one in the history shows its code with the
	 * marks and the diagram of that version. */
	const shownAs = $derived<DiagramView>(readonly && before !== undefined ? 'split' : shownView(view, readonly));
	/** Whether the caret stands in the code: a switch to the diagram alone (a peer's) leaves the code until it leaves. */
	let holding = $state(false);
	const showCode = $derived(!diagram || shownAs !== 'preview' || holding);
	const showDiagram = $derived(diagram && shownAs !== 'code');
	const ph = $derived(PH[view.type]?.() ?? '');
	const isHeading = $derived(view.type === 'h1' || view.type === 'h2' || view.type === 'h3');
	const isToggle = $derived(view.type === 'toggle' || (isHeading && view.toggle === true));
	const shownOpen = $derived(open ?? (readonly || view.open === true));
	const paint = $derived(blockColor(view.color));

	/** Whether this type shows its shared text as a caption (D-026). */
	const captioned = $derived(CAPTIONED.has(view.type));
	/** The caption shows while it has text, in a page that can change while it stands open, and in *Show changes* while
	 * the version before had one: a caption the version emptied shows its struck words. */
	const showCaption = $derived(
		captioned &&
			(htmlToText(view.html ?? '') !== '' ||
				(!readonly && openCaptions.has(id)) ||
				(readonly && before !== undefined && htmlToText(before) !== ''))
	);

	/** Left an open caption with nothing in it: it closes again, as Notion and AFFiNE leave one (D-026).
	 * What was typed is already in the block's shared text, so nothing goes with it. */
	function onCaptionOut(): void {
		if ((txt?.textContent ?? '') === '') closeCaption(id);
	}

	/** The content of a fresh editable: sanitised HTML for a rich block, highlighted text for code. An action, run once
	 * per element — deliberately not an `$effect`: an effect that reads props re-runs whenever the parent
	 * updates any prop, and rewriting the editable's content would drop the caret under the user's feet.
	 * From here on only the `input` handlers and the observer below touch this content. */
	const firstContent = (node: HTMLDivElement): void => sync.fill(node, readonly ? before : undefined);

	// Watch this block for changes made elsewhere, from the moment this component comes into being (not
	// from the first effect flush, so no change slips through). This component's own edits (`selfEdit`)
	// are skipped: the DOM already shows them, and rewriting it would drop the caret the browser just placed.
	// Deliberately bound to the initial `model`: one editor instance per page, so the prop never
	// changes while this component is mounted — and an `$effect` would register too late to catch a
	// change landing between `mount()` and the first tick.
	// svelte-ignore state_referenced_locally
	const stopObserve = model.observe((changed, origin) => {
		if (!changed.has(id)) return;
		if (origin === LOCAL && sync.selfEdit) return;
		// A change from elsewhere moves the text under the menu's `/`, `:` or `[[`/`@`.
		closeSlashIn(id);
		closeEmojiIn(id);
		closeMentionIn(id);
		if (txt !== null) sync.sync(txt);
	});
	onDestroy(stopObserve);
	onDestroy(() => closeSlashIn(id));
	onDestroy(() => closeEmojiIn(id));
	onDestroy(() => closeMentionIn(id));
	onDestroy(() => closeCaption(id));

	// A fresh tree or member list answer changes what the chips show — their pages' titles and icons, which ids
	// stand at all, and people's names. Re-paint; the decoration writes nothing (`mention-chip.ts`).
	if (nav.ops !== null) {
		const ops = nav.ops;
		onDestroy(
			ops.watchPages(() => {
				pagesTick++;
				if (txt !== null) sync.paint(txt);
			})
		);
		// A fresh answer of the server's index changes what the block chips show (D-034): re-paint them too.
		const stopBlocks = ops.watchBlocks?.(() => {
			if (txt !== null) sync.paint(txt);
		});
		if (stopBlocks !== undefined) onDestroy(stopBlocks);
	}
	// A thread resolved or reopened lights its words or puts them out (D-035), in a read-only page too; the page's
	// text is not touched.
	const stopTexts = nav.comments?.watchTexts(() => {
		if (txt !== null) sync.paint(txt);
	});
	if (stopTexts !== undefined) onDestroy(stopTexts);

	function onBeforeInput(event: Event): void {
		if (txt !== null) sync.beforeInput(txt, event as InputEvent);
	}

	function onInput(event: Event): void {
		const input = event as InputEvent;
		// The keystroke's own character lands in the DOM before this handler: with it in the node that
		// also holds the inline markdown's U+200B holder, the holder goes out before the read below
		// (offidia calls `dropZwsp` first too; mid-composition it must not touch the IME's DOM).
		if (!input.isComposing) dropZwsp();
		if (txt === null) return;
		sync.write(txt, input.inputType ?? '');
		// The menus, the typing assists and the model-vs-DOM check, as this block's type allows (`text-input.ts`).
		const type = model.block(id)?.type;
		const place: InputPlace =
			type !== undefined && TEXT_TYPES.has(type)
				? 'text'
				: type !== undefined && CAPTIONED.has(type)
					? 'caption'
					: 'none';
		afterInput({ model, undo, nav, id, el: txt }, sync, input, place);
	}

	function onCompositionStart(): void {
		sync.compositionStart();
	}

	function onCompositionEnd(): void {
		// An IME run finalises with the composition: the last read, then the DOM drawn from the model when a
		// change was held back, else the model-vs-DOM check the `input`s skipped while it was open.
		if (txt !== null) sync.compositionEnd(txt);
	}

	/** A focus leaving with a composition still open ends it (the browser may send no `compositionend`); an
	 * open caption with nothing in it closes. */
	function onFocusOut(): void {
		holding = false;
		if (txt !== null) sync.blur(txt);
		if (captioned) onCaptionOut();
	}

	/** A paste carrying Titus's own blocks (lane CP1, `block-clipboard.ts`): they go in as blocks in one
	 * `structural` step that restores the caret where it stood — in this empty paragraph's place (it is
	 * removed in the same step), else right after this block and its subtree, at its indent — and the
	 * caret ends where `pasteCaret` puts it in the last pasted block that holds one (a text's or a
	 * code's end, a table's first cell). Blocks past one edit's bytes are refused whole, before the
	 * step (`pasteTooLarge`). */
	function pasteOwnBlocks(event: ClipboardEvent, blocks: readonly BlockData[]): void {
		const node = txt;
		if (node === null) return;
		if (pasteTooLarge(rebaseIndents(blocks, view.indent))) {
			refusePaste(event);
			return;
		}
		const offset = sync.caretOffset(node); // the caret before anything changes
		const empty = view.type === 'p' && (node.textContent ?? '') === '';
		event.preventDefault();
		let placed: string[] = [];
		undo.structural({ caret: { id, offset } }, () => {
			if (empty) {
				// Insert first, remove after — `insertFiles`' order for the same place: the anchor naming
				// this paragraph still finds it, and the blocks take its very spot, before any children.
				placed = model.insert({ after: id }, rebaseIndents(blocks, view.indent));
				if (placed.length > 0) model.remove([id]);
			} else {
				placed = insertBlocks(model, id, view.indent, blocks);
			}
		});
		let to: { key: string; at: number | 'end' } | null = null;
		for (const one of placed) to = pasteCaret(model, one) ?? to;
		if (to !== null) nav.focus(to.key, to.at);
	}

	/** Hand the block's own-edit flag to `pasteBlocksAt`, whose writes run under the paste's one step
	 * (`assist.ts`'s `AssistCtx.selfEdit`). */
	function setSelfEdit(on: boolean): void {
		sync.selfEdit = on;
	}

	/** Type `html` at the caret as a paste (`insertHTML`): the block's input path writes it as an undo step of its
	 * own, joining neither the typing before it nor the typing after (`sync.pasting`). */
	function typePaste(html: string): void {
		// the browser's `input` runs inside the command, so the flag is up exactly while the block writes the paste
		sync.pasting = true;
		try {
			document.execCommand('insertHTML', false, html);
		} finally {
			sync.pasting = false;
		}
	}

	/** A one-line paste whose HTML holds a comment's mark: typed at the caret as that HTML sanitised, its marks
	 * through `keep` (`markedPaste`); one past one edit's bytes is refused whole. */
	function pasteMarked(event: ClipboardEvent, html: string, keep: MarkFilter | undefined): void {
		const out = markedPaste(html, keep);
		if (new TextEncoder().encode(out).length > PASTE_MAX_BYTES) {
			refusePaste(event);
			return;
		}
		event.preventDefault();
		if (out !== '') typePaste(out);
	}

	/** Whether the browser's own paste of `dt` would store more than one edit's bytes: its HTML as the sanitiser keeps
	 * it, formatting and link addresses included, else its plain text escaped. */
	function storesTooMuch(dt: DataTransfer | null): boolean {
		if (dt === null) return false;
		const html = dt.getData('text/html');
		const stored = html === '' ? escHtml(dt.getData('text/plain')) : sanitizeInline(html);
		return new TextEncoder().encode(stored).length > PASTE_MAX_BYTES;
	}

	/**
	 * A rich text block's paste of another app's clipboard (offidia's `onPaste`,
	 * import-html-blocks.js:355-371): `readPaste` reads it — HTML that is not a code editor's becomes
	 * blocks (`paste-html.ts`), else the plain text. A text without a newline is the browser's, as
	 * today; with one, `markdownToBlocks` reads it line by line. A result of one plain paragraph goes
	 * in at the caret as text — the clipboard's own leading and trailing whitespace kept around it only
	 * while the plain text says the same as the paragraph; several blocks or one non-paragraph go in
	 * through `pasteBlocksAt`. A one-line text whose HTML holds a comment's mark goes in through `pasteMarked`. A
	 * caption keeps the browser's paste, but HTML holding a comment's mark goes in through `pasteMarked` with no mark
	 * kept: captions take no comments. The browser's own paste, here and in a caption, is refused whole when what it
	 * would store is past one edit's bytes (`storesTooMuch`); so is code's plain-text paste, measured escaped.
	 */
	function pasteForeign(event: ClipboardEvent, keep: MarkFilter | undefined): void {
		const node = txt;
		if (node !== null && captioned) {
			const html = event.clipboardData?.getData('text/html') ?? '';
			if (html.includes('data-comment')) pasteMarked(event, html, undefined);
			else if (storesTooMuch(event.clipboardData)) refusePaste(event);
			return;
		}
		if (node !== null && isCode) {
			// code keeps the plain-text paste, measured as code stores it: escaped, `<` as `&lt;`, a newline as `<br>`
			const plain = event.clipboardData?.getData('text/plain') ?? '';
			if (new TextEncoder().encode(textToHtml(plain)).length > PASTE_MAX_BYTES) refusePaste(event);
			return;
		}
		if (node === null || captioned) return;
		const v = model.block(id);
		if (v === undefined || !TEXT_TYPES.has(v.type)) return;
		const dt = event.clipboardData;
		if (dt === null) return;
		const read = readPaste(dt, keep);
		if (read === null) return;
		let blocks: NewBlock[];
		if ('text' in read) {
			const plain = read.text;
			if (!mdSplits(plain)) {
				// one line: the browser's, as today, unless its HTML holds a comment's mark: no mark enters a page
				// by the browser's own insertion (D-035)
				const html = dt.getData('text/html');
				if (html.includes('data-comment')) pasteMarked(event, html, keep);
				else if (storesTooMuch(dt)) refusePaste(event);
				return;
			}
			blocks = markdownToBlocks(plain);
			if (blocks.length === 0) {
				event.preventDefault(); // all of it was markup that reads as nothing
				return;
			}
		} else {
			blocks = read.blocks;
		}
		event.preventDefault();
		const one = blocks[0] as NewBlock;
		if (blocks.length === 1 && one.type === 'p' && one.color === undefined) {
			// one plain paragraph: inline at the caret (offidia :363-370) — its HTML is the reader's own
			// (marks kept, everything else escaped and sanitised); the whitespace the reader stepped
			// over is the clipboard's own only while its plain text says the same as the paragraph
			const plain = dt.getData('text/plain');
			const inner = one.html ?? '';
			const same = htmlToText(inner) === plain.trim();
			const pad = (re: RegExp): string =>
				same
					? (plain.match(re)?.[0] ?? '').replace(/[\r\n]/g, '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c)
					: '';
			const out = pad(/^\s*/) + inner + pad(/\s*$/);
			// one line: the text's own diff is the paste, so its bytes are all the step writes
			if (new TextEncoder().encode(out).length > PASTE_MAX_BYTES) {
				refusePaste(event);
				return;
			}
			if (out !== '') typePaste(out);
			return;
		}
		// measured once, there, with the text of this block the same step writes again
		const put = pasteBlocksAt({ model, undo, nav, id, el: node, selfEdit: setSelfEdit }, blocks);
		if (!put) refusePaste(event);
	}

	/** A paste of Titus's own blocks goes in as blocks (`pasteOwnBlocks`). Then a block's address of this
	 * workspace, pasted into the text of a rich block, becomes its chip (`pasteBlockMention`). Else a paste carrying files
	 * and no plain text beside them (offidia's paste of picture files, import-html-blocks.js:345-346):
	 * they go in through `insertFiles` — in an empty paragraph's place, else as blocks right after this
	 * one, at its indent — and the event is prevented. A paste that also carries text is left to the
	 * plain-text rule below: cells copied from a spreadsheet carry a rendered picture beside their
	 * text, and the text is what was meant. First of all, a clipboard whose plain text is past one
	 * edit's bytes is refused whole (`clipTooLarge`): every paste of the block, the browser's own among
	 * them. */
	function onPaste(event: ClipboardEvent): void {
		if (clipTooLarge(event.clipboardData)) {
			refusePaste(event);
			return;
		}
		// which marks may stay is asked once, before the page changes (D-035)
		const keep = nav.comments?.pasteMarks();
		// own blocks go in beside this text, which keeps its selection: a mark standing in it stays out of them, though
		// `keep` lets go of one wholly inside the selection a paste replaces
		const here = new Set(marksOf(view.html ?? ''));
		const own = readBlocks(
			event.clipboardData,
			keep === undefined ? undefined : (thread) => keep(thread) && !here.has(thread)
		);
		if (own !== null && own.length > 0) {
			pasteOwnBlocks(event, own);
			return;
		}
		// A block's address of this workspace becomes its chip (D-034); code and the captions keep the plain paste.
		const editable = txt;
		if (editable !== null && !isCode && !captioned && TEXT_TYPES.has(view.type) && !readonly) {
			const chip = pasteBlockMention({ model, undo, nav, id, el: editable, selfEdit: setSelfEdit }, event);
			if (chip) return;
			// one bare web address: a link, and a menu to make it a bookmark, an embed or a player (D-043)
			const address = pasteAddress({ model, undo, nav, id, el: editable, selfEdit: setSelfEdit }, event, typePaste);
			if (address) return;
		}
		const files = pastedFiles(event.clipboardData);
		if (files.length === 0) {
			pasteForeign(event, keep);
			return;
		}
		const node = txt;
		if (node === null) return;
		const offset = sync.caretOffset(node); // the caret before anything changes
		const empty = view.type === 'p' && (node.textContent ?? '') === '';
		const place: FilePlace = empty
			? { at: { after: id }, indent: view.indent, replace: id }
			: { at: { after: id }, indent: view.indent };
		event.preventDefault();
		void insertFiles({ model, undo }, files, place, { caret: { id, offset } });
	}

	/** A drag of selected words out of this block's text or a cell of its table carries the page's own HTML of them, as
	 * the page's copy writes it (`rangeHtml`): their formatting, the stored span of an equation or a date (taken whole,
	 * `wholeChips`) and a comment's mark, which the browser's own drag HTML would give as computed styles or leave out. */
	function onDragStart(event: DragEvent): void {
		const dt = event.dataTransfer;
		const el = event.currentTarget;
		const sel = document.getSelection();
		if (dt === null || !(el instanceof HTMLElement) || sel === null || sel.rangeCount !== 1) return;
		const range = sel.getRangeAt(0);
		if (range.collapsed || !el.contains(range.startContainer) || !el.contains(range.endContainer)) return;
		if (el === txt && isCode) return; // code drags its plain text
		const whole = wholeChips(range);
		const html = rangeHtml(el, whole);
		dt.setData('text/html', html);
		dt.setData('text/plain', /data-(tex|date)/.test(html) ? htmlToText(html) : whole.toString());
		markOwnDrag(dt);
	}

	/** The text editable of the page holding the whole of `range`, when it can change; null otherwise. */
	function editableHolding(range: Range): HTMLElement | null {
		const of = (node: Node): HTMLElement | null =>
			(node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.txt[data-edit]') ?? null;
		const el = of(range.startContainer);
		return el !== null && el.isContentEditable && of(range.endContainer) === el ? el : null;
	}

	/** A drop on this block's text or on a cell of its table (D-035). Words moved from a text of the page (no Ctrl, no ⌥)
	 * go here, never by the browser's own move, which in Chromium writes them back as computed styles and so loses
	 * their bold: they leave their place through their editable's own input path, then go in at the drop point as a
	 * paste of the drag's HTML (`onDragStart`) does, their formatting, chips and marks with them (a mark is kept as a
	 * cut one is: it no longer stands where they came from); into a caption without a mark, as captions take none. A
	 * drop back inside the words themselves changes nothing. Code takes the browser's plain text, and a drag from
	 * outside the page is the browser's. Any other drop (a copy: Ctrl, ⌥ on a Mac) whose HTML holds a comment's mark goes
	 * in here, at the drop point, as a paste of it would: sanitised and without the mark, which stays on the words
	 * copied. */
	function onDrop(event: DragEvent): void {
		const dt = event.dataTransfer;
		const el = event.currentTarget;
		if (dt === null || !(el instanceof HTMLElement)) return;
		const html = dt.getData('text/html');
		if (dt.dropEffect === 'move') {
			if (html !== '' && isOwnDrag(dt) && !(el === txt && isCode)) dropMove(event, el, html);
			return;
		}
		if (!html.includes('data-comment')) return;
		const at = dropCaret(el, event.clientX, event.clientY);
		if (at === null) return;
		event.preventDefault();
		const out = markedPaste(html, undefined);
		if (out === '') return;
		el.focus({ preventScroll: true });
		const sel = document.getSelection();
		sel?.removeAllRanges();
		sel?.addRange(at);
		// a cell's own input path writes what is typed into it
		if (el === txt) typePaste(out);
		else document.execCommand('insertHTML', false, out);
	}

	/** The move of `onDrop`: the selection being dragged, still standing, leaves its editable, and `html` goes in at the
	 * drop point on `el`, counted in characters so the deletion before it in the same text cannot shift it. */
	function dropMove(event: DragEvent, el: HTMLElement, html: string): void {
		const sel = document.getSelection();
		if (sel === null || sel.rangeCount !== 1) return;
		const source = wholeChips(sel.getRangeAt(0));
		const from = editableHolding(source);
		const at = dropCaret(el, event.clientX, event.clientY);
		if (from === null || at === null || source.collapsed) return;
		event.preventDefault();
		let offset = offsetOf(el, at.startContainer, at.startOffset);
		if (from === el) {
			const start = offsetOf(el, source.startContainer, source.startOffset);
			const end = offsetOf(el, source.endContainer, source.endOffset);
			if (offset >= start && offset <= end) return;
			if (offset > end) offset -= end - start;
		}
		from.focus({ preventScroll: true });
		sel.removeAllRanges();
		sel.addRange(source);
		document.execCommand('delete');
		// which marks may stay is asked once the words left their place: a mark that went with them is free again
		const out = markedPaste(html, el === txt && captioned ? undefined : nav.comments?.pasteMarks());
		if (out === '') return;
		setCaret(el, offset);
		if (el === txt) typePaste(out);
		else document.execCommand('insertHTML', false, out);
	}

	/** One checkbox click or marker click = one undo step (offidia's `commit`). It records a caret only
	 * when the caret actually sits in this block: a click from elsewhere must not pull the focus here
	 * when the step is taken back. */
	function structural(change: () => void): void {
		const node = txt;
		const caret = node !== null && caretInside(node) ? { caret: { id, offset: sync.caretOffset(node) } } : null;
		sync.selfEdit = true;
		try {
			undo.structural(caret, change);
		} finally {
			sync.selfEdit = false;
		}
	}

	function onCheck(event: Event): void {
		const box = event.currentTarget as HTMLInputElement;
		const checked = box.checked;
		structural(() => model.set(id, { checked }));
		// offidia's `moPop` (motion.js:225-237, 32): a box that was just checked springs; unchecking
		// just unchecks, and reduced motion keeps the plain change (`popIn`).
		if (checked) popIn(box, 0.6);
	}

	/** The row of this toggle's subtree, the toggle itself aside, that holds the caret; undefined when none does. */
	function caretChild(): string | undefined {
		const at = document.getSelection()?.anchorNode ?? null;
		const el = at instanceof Element ? at : (at?.parentElement ?? null);
		const row = el?.closest<HTMLElement>('.blk[data-id]')?.dataset.id;
		if (row === undefined || row === id) return undefined;
		return members(model, [id]).includes(row) ? row : undefined;
	}

	/** The marker opens or closes the toggle as one step. A close that hides the caret's row sends the caret to
	 * the end of the toggle's own text; a caret that stays in sight is left where it is (offidia's
	 * `toggleOpen`, view-page.js:277-283, moves it either way — a visible caret moved surprises). */
	function onToggleMarker(): void {
		const open = view.open !== true;
		const hidden = open ? undefined : caretChild();
		if (hidden === undefined) {
			structural(() => model.set(id, { open }));
			return;
		}
		undo.structural(restoreAt({ model, undo, nav }, hidden), () => model.set(id, { open }));
		nav.focus(id, 'end');
	}

	/** The language button opens the language menu under itself (`code-lang.ts`, offidia's `openLangMenu`). */
	function onLang(event: MouseEvent): void {
		const anchor = event.currentTarget;
		if (!(anchor instanceof HTMLElement)) return;
		openLangMenu({ model, undo, nav }, id, anchor);
	}

	/** The press on the button never moves the caret out of the code (offidia keeps it where it was). */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	/** Whether the copy button shows *Copied ✓* (offidia's 1.5 s pause before the label goes back). */
	let copyDone = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	/** The copy button (offidia's `copyCode`): copy the code, then hold the button at *Copied ✓* for
	 * 1.5 s once it is on the clipboard; a click meanwhile copies again and restarts the pause. */
	async function onCopy(): Promise<void> {
		const copied = await copyCode(model, id);
		if (!copied || gone) return;
		copyDone = true;
		clearTimeout(copyTimer);
		copyTimer = setTimeout(() => {
			copyDone = false;
		}, 1500);
	}
	let gone = false;
	onDestroy(() => {
		gone = true;
		clearTimeout(copyTimer);
	});

	/** The wrap button (offidia's `toggleCodeWrap`): one `structural` step restoring the caret where it
	 * sits (`code-tools.ts`); `selfEdit` keeps the observer from rewriting the text under that caret. */
	function onWrap(): void {
		const node = txt;
		const caret: Restore = node !== null && caretInside(node) ? { caret: { id, offset: sync.caretOffset(node) } } : null;
		sync.selfEdit = true;
		try {
			toggleWrap({ model, undo, nav }, id, caret);
		} finally {
			sync.selfEdit = false;
		}
	}

	/** The caret came into the code: it stays shown until the caret leaves, whatever view a peer picks meanwhile. */
	function onFocusIn(): void {
		if (diagram) holding = true;
	}

	/** One of the diagram's three buttons (`code-tools.ts`): one `structural` step restoring the caret where it sits. The
	 * diagram chosen alone from inside the code selects the block, so the code goes out of the way at once. */
	function onView(shown: DiagramView): void {
		const node = txt;
		const caret: Restore = node !== null && caretInside(node) ? { caret: { id, offset: sync.caretOffset(node) } } : null;
		sync.selfEdit = true;
		let changed = false;
		try {
			changed = setDiagramView({ model, undo, nav }, id, shown, caret);
		} finally {
			sync.selfEdit = false;
		}
		if (changed && shown === 'preview' && caret !== null) nav.selection?.select([id]);
	}

	/** The diagram's three views, as its buttons name them. */
	const VIEWS: ReadonlyArray<[DiagramView, () => string]> = [
		['code', m.mermaid_view_code],
		['split', m.mermaid_view_split],
		['preview', m.mermaid_view_diagram]
	];

	/** Whether the callout's emoji picker stands open. */
	let iconOpen = $state(false);

	/** What `PopoverTrigger`'s `render` snippet hands the icon's button to spread (as in `Tip`). */
	type IconTriggerProps = Parameters<NonNullable<ComponentProps<typeof PopoverTrigger>['render']>>[0]['props'];

	/** The trigger's own mousedown — the kit's, chained through `props` — then `preventDefault`: the
	 * caret and the selection stay where they were. */
	function pickIconMousedown(props: IconTriggerProps, event: MouseEvent): void {
		const original = props.onmousedown;
		if (typeof original === 'function') (original as (event: MouseEvent) => void)(event);
		event.preventDefault();
	}

	/** The picker's pick: close, and one `structural` step sets the icon, recording a caret only when
	 * the caret sits in this block. Picking the icon the callout already shows records nothing. */
	function pickIcon(emoji: string): void {
		iconOpen = false;
		const shown = view.icon ?? '💡';
		if (emoji === shown) return;
		structural(() => model.set(id, { icon: emoji }));
	}
</script>

<div
	class="blk"
	data-id={id}
	data-type={view.type}
	data-fg={paint.fg}
	data-bg={paint.bg}
	data-toggle={isHeading && view.toggle === true ? '' : undefined}
	class:done={view.type === 'todo' && view.checked === true}
	class:open={isToggle && shownOpen}
	class:wrap={isCode && view.wrap === true}
	class:d-add={mark === 'add'}
	class:d-del={mark === 'del'}
	class:d-chg={mark === 'chg'}
	title={mark === undefined ? undefined : MARK_TITLE[mark]()}
	style="--indent:{view.indent}"
	style:--tc={paint.fg === undefined ? undefined : 'var(--t-' + paint.fg + ')'}
	style:--bgc={paint.bg === undefined ? undefined : 'var(--b-' + paint.bg + ')'}
>
	{#if view.type === 'bullet'}
		<div class="marker">{BULLETS[view.indent % 3]}</div>
	{:else if view.type === 'number'}
		<div class="marker">{numLabel(num, view.indent)}</div>
	{:else if view.type === 'todo'}
		<div class="marker">
			<input
				type="checkbox"
				checked={view.checked === true}
				disabled={readonly}
				aria-label={m.editor_todo_done()}
				onchange={onCheck}
			/>
		</div>
	{:else if isToggle}
		<!-- The play-triangle marker (offidia's `svgIcon('play','tri')`, rotating 90° when open); its click
		     is the lane's whole toggle interaction — menus and drag come later. -->
		<button
			class="marker"
			type="button"
			title={m.editor_toggle_hint()}
			aria-expanded={shownOpen}
			disabled={readonly && onToggle === undefined}
			onclick={onToggle ?? onToggleMarker}>▶</button
		>
	{/if}

	{#snippet text()}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			class="txt"
			data-edit={id}
			data-ph={ph}
			role={readonly ? undefined : 'textbox'}
			aria-multiline={readonly ? undefined : 'true'}
			tabindex={readonly ? undefined : 0}
			contenteditable={readonly ? 'false' : isCode ? 'plaintext-only' : 'true'}
			spellcheck={isCode ? 'false' : undefined}
			use:firstContent
			bind:this={txt}
			onbeforeinput={readonly ? undefined : onBeforeInput}
			onkeydown={readonly ? undefined : onKeydown}
			oninput={readonly ? undefined : onInput}
			oncompositionstart={readonly ? undefined : onCompositionStart}
			oncompositionend={readonly ? undefined : onCompositionEnd}
			onpaste={readonly ? undefined : onPaste}
			ondragstart={readonly ? undefined : onDragStart}
			ondrop={readonly ? undefined : onDrop}
			onfocusin={readonly ? undefined : onFocusIn}
			onfocusout={readonly ? undefined : onFocusOut}
		></div>
	{/snippet}

	{#snippet cellText(host: CellHost, row: string, col: string)}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			class="txt"
			data-edit={cellKey(id, row, col)}
			data-table={id}
			data-row={row}
			data-col={col}
			role={readonly ? undefined : 'textbox'}
			aria-multiline={readonly ? undefined : 'true'}
			tabindex={readonly ? undefined : 0}
			contenteditable={readonly ? 'false' : 'true'}
			ondragstart={readonly ? undefined : onDragStart}
			ondrop={readonly ? undefined : onDrop}
			use:tableCell={{ host, row, col, before: tableDiff?.cells.get(`${row}:${col}`) }}
		></div>
	{/snippet}

	{#if view.type === 'callout'}
		<div class="body">
			{#if readonly}
				<div class="c-icon">{view.icon ?? '💡'}</div>
			{:else}
				<Popover bind:open={iconOpen}>
					<PopoverTrigger>
						{#snippet render({ props })}
							<button
								{...props}
								class="c-icon"
								aria-label={m.callout_icon_change()}
								onmousedown={(event) => pickIconMousedown(props, event)}
							>{view.icon ?? '💡'}</button>
						{/snippet}
					</PopoverTrigger>
					<PopoverContent side="bottom" align="start" sideOffset={4}>
						<EmojiPicker onPick={pickIcon} />
					</PopoverContent>
				</Popover>
			{/if}
			{@render text()}
		</div>
	{:else if isCode}
		<div class="body">
			<!-- Read-only, the language is a word to read, not a button that answers nothing. -->
			{#if readonly}
				<span class="lang">{view.lang ?? m.editor_code_plain()}</span>
			{:else}
				<button class="lang" type="button" tabindex="-1" onmousedown={keepCaret} onclick={onLang}
					>{view.lang ?? m.editor_code_plain()}</button
				>
			{/if}
			<!-- offidia's `codeExtras`: the tools at the block's top right, the caret kept by `keepCaret`. -->
			<div class="code-tools" contenteditable="false">
				{#if diagram && !readonly}
					<span class="mmd-modes" role="group" aria-label={m.mermaid_views()}>
						{#each VIEWS as [shown, label] (shown)}
							<button
								type="button"
								tabindex="-1"
								class:on={shownAs === shown}
								aria-pressed={shownAs === shown}
								onmousedown={keepCaret}
								onclick={() => onView(shown)}>{label()}</button
							>
						{/each}
					</span>
				{/if}
				<button type="button" tabindex="-1" class:done={copyDone} onmousedown={keepCaret} onclick={() => void onCopy()}>
					{copyDone ? m.code_copied() : m.code_copy()}
				</button>
				{#if !readonly}
					<button
						type="button"
						tabindex="-1"
						class:on={view.wrap === true}
						aria-pressed={view.wrap === true || undefined}
						onmousedown={keepCaret}
						onclick={onWrap}
					>{m.code_wrap()}</button>
				{/if}
			</div>
			{#if showCode}{@render text()}{/if}
			{#if showDiagram}<MermaidView code={view.text ?? ''} under={showCode} />{/if}
		</div>
	{:else if view.type === 'divider'}
		<div class="body"><hr /></div>
	{:else if view.type === 'image'}
		<div class="body">
			<ImageBlock
				{model}
				{undo}
				{id}
				{view}
				{readonly}
				caption={showCaption ? text : undefined}
				onCaption={readonly ? undefined : () => openCaption(nav, id)}
			/>
		</div>
	{:else if view.type === 'file'}
		<div class="body">
			<FileBlock
				{model}
				{undo}
				{id}
				{view}
				{readonly}
				caption={showCaption ? text : undefined}
				onCaption={readonly ? undefined : () => openCaption(nav, id)}
			/>
		</div>
	{:else if view.type === 'video' || view.type === 'audio'}
		<div class="body">
			<PlayerBlock
				{model}
				{undo}
				{id}
				{view}
				kind={view.type}
				{readonly}
				caption={showCaption ? text : undefined}
				onCaption={readonly ? undefined : () => openCaption(nav, id)}
			/>
		</div>
	{:else if view.type === 'pdf'}
		<div class="body">
			<PdfBlock
				{model}
				{undo}
				{id}
				{view}
				{readonly}
				caption={showCaption ? text : undefined}
				onCaption={readonly ? undefined : () => openCaption(nav, id)}
			/>
		</div>
	{:else if view.type === 'bookmark'}
		<div class="body">
			<BookmarkBlock
				{model}
				{undo}
				{id}
				{view}
				{readonly}
				caption={showCaption ? text : undefined}
				onCaption={readonly ? undefined : () => openCaption(nav, id)}
			/>
		</div>
	{:else if view.type === 'embed'}
		<div class="body">
			<EmbedBlock
				{model}
				{undo}
				{id}
				{view}
				{readonly}
				caption={showCaption ? text : undefined}
				onCaption={readonly ? undefined : () => openCaption(nav, id)}
			/>
		</div>
	{:else if view.type === 'table' && view.table !== undefined}
		<div class="body"><TableBlock {model} {undo} {id} table={view.table} {readonly} diff={tableDiff} cell={cellText} /></div>
	{:else if view.type === 'page'}
		<div class="body"><PageLinkBlock pageId={view.page} page={linked} /></div>
	{:else if view.type === 'database'}
		<div class="body"><DatabaseBlock page={view.page} set={view.set} /></div>
	{:else if view.type === 'toc'}
		<div class="body"><TocBlock {model} {undo} {readonly} /></div>
	{:else if view.type === 'breadcrumb'}
		<div class="body"><BreadcrumbBlock {model} pageId={nav.pageId} {trail} /></div>
	{:else if view.type === 'equation'}
		<div class="body"><EquationBlock {model} {undo} {id} tex={view.text ?? ''} {readonly} {before} /></div>
	{:else}
		{@render text()}
	{/if}
	{#if (commentCount ?? 0) > 0 || (refs !== undefined && refs.length > 0)}
		<div class="marks" contenteditable="false">
			{#if commentCount}<CommentBadge blockId={id} count={commentCount} />{/if}
			{#if refs !== undefined && refs.length > 0}<BlockRefs {refs} />{/if}
		</div>
	{/if}
</div>

<style>
	/* ---- offidia's blocks.css and gutter-select.css, the rules these types need ---- */
	.blk {
		position: relative;
		display: flex;
		align-items: flex-start;
		padding-left: calc(var(--indent, 0) * 26px);
		margin: 2px 0;
		isolation: isolate;
	}

	/* offidia's blocks.css:4-7: a block's colour — its text, or a rounded ground behind the row from its
	   indent; a callout carries its ground on its own box. */
	.blk[data-fg] {
		color: var(--tc);
	}

	.blk[data-bg]::before {
		content: '';
		position: absolute;
		z-index: -1;
		top: 0;
		bottom: 0;
		left: calc(var(--indent, 0) * 26px);
		right: 0;
		background: var(--bgc);
		border-radius: 4px;
	}

	.blk[data-type='callout'][data-bg]::before {
		display: none;
	}

	.blk[data-type='callout'][data-bg] .body {
		background: var(--bgc);
	}

	.blk .marker {
		flex: none;
		min-width: 26px;
		padding-top: 3px;
		text-align: center;
		user-select: none;
		color: var(--fg);
		font: inherit;
		line-height: 1;
		border: 0;
		background: none;
	}

	.blk[data-type='number'] .marker {
		text-align: right;
		padding-right: 6px;
		min-width: 28px;
		font-variant-numeric: tabular-nums;
	}

	.txt {
		flex: 1;
		min-width: 0;
		outline: none;
		white-space: pre-wrap;
		word-break: break-word;
		line-height: 1.6;
		padding: 3px 2px;
		min-height: 1.6em;
	}

	/* Placeholders (offidia's gutter-select.css:19): an empty focused text, an always-empty heading. */
	.txt:empty:focus::before,
	.blk[data-type^='h'] .txt:empty::before {
		content: attr(data-ph);
		color: var(--faint);
		pointer-events: none;
	}

	/* Inline formatting the browser and the sanitiser can leave inside an editable. `:global` because
	   these elements arrive with typed and pasted content, never with this component's scope marker. */
	.txt :global(a) {
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--faint);
		text-underline-offset: 2px;
	}

	/* offidia's `.editing .txt a` (gutter-select.css:22): in an editable block the caret answers a link as
	   text (a click stands the card, D-027); in the read-only preview a click opens it, so no text cursor. */
	.txt[contenteditable='true'] :global(a) {
		cursor: text;
	}

	/* offidia's `.txt a:hover` (gutter-select.css:21): the underline takes the text's own colour — a painted
	   row's too, where offidia's `--fg` would not. */
	.txt :global(a:hover) {
		text-decoration-color: currentColor;
	}

	/* The page mention chip (`mention-chip.ts`): a plain unit the click opens (D-027), its text the
	   page's current title, its icon the `data-icon` the decoration wrote — a page without one keeps
	   offidia's marker. `:global` because the element arrives from stored HTML, never from this file. */
	.txt :global(a.mention) {
		text-decoration: none;
		color: var(--fg);
		background: var(--hover);
		border-radius: 4px;
		padding: 0 3px;
		cursor: pointer;
	}

	.txt :global(a.mention::before) {
		content: '↗ ';
		color: var(--faint);
	}

	.txt :global(a.mention[data-icon]:not([data-icon=''])::before) {
		content: attr(data-icon) ' ';
		color: inherit;
	}

	/* A named Lucide icon on the chip: `mention-chip.ts` draws it with `iconSvg` and rides the SVG on
	   the chip's inline `--mention-icon`, so the CSS paints the mark — offidia's `.pgi-icon::before`
	   (page-look.css:35): a 1em square taken out of the colour with the icon as a mask. The colour is
	   `--mention-icon-color`, the same `--t-*` variable `IconMark` paints with, `currentColor` when
	   the icon names none. */
	.txt :global(a.mention[style*='--mention-icon']::before) {
		content: '';
		display: inline-block;
		width: 1em;
		height: 1em;
		background: var(--mention-icon-color, currentColor);
		mask: var(--mention-icon) center / contain no-repeat;
		vertical-align: -0.125em;
		margin-right: 3px;
	}

	/* A named icon not drawn yet (`mention-chip.ts`'s `drawing`, offidia's `pgi-pending`): the same box, empty, so the
	   chip shows no `↗` meanwhile and keeps its width when the icon arrives. */
	.txt :global(a.mention.drawing::before) {
		content: '';
		display: inline-block;
		width: 1em;
		height: 1em;
		vertical-align: -0.125em;
		margin-right: 3px;
	}

	/* The block mention chip (`mention-chip.ts`, D-034): offidia's `↗`, never a page's icon. */
	.txt :global(a.mention.blockref::before) {
		content: '↗ ';
		color: var(--faint);
	}

	/* A person's chip (`mention-chip.ts`): the page chip's ground, no mark before it, and the plain arrow — it opens
	   nothing. */
	.txt :global(span.mention.person) {
		color: var(--fg);
		background: var(--hover);
		border-radius: 4px;
		padding: 0 3px;
		cursor: default;
	}

	/* An equation (`math-chip.ts`, D-040): its formula drawn in its own shadow root; in a text that can change, a press
	   opens its editor. */
	.txt :global(span[data-tex]) {
		border-radius: 3px;
	}

	.txt :global(span[data-tex][contenteditable='false']) {
		cursor: pointer;
	}

	.txt :global(span[data-tex][contenteditable='false']:hover) {
		background: var(--hover);
	}

	/* A date (`date-chip.ts`, D-044): its words drawn in its own shadow root; in a text that can change, a press opens
	   its popover. One gone by takes `--date-past`, which an open to-do sets to the danger colour. */
	.txt :global(span[data-date]) {
		border-radius: 3px;
	}

	.txt :global(span[data-date][contenteditable='false']) {
		cursor: pointer;
	}

	.txt :global(span[data-date][contenteditable='false']:hover) {
		background: var(--hover);
	}

	.blk[data-type='todo']:not(.done) .txt {
		--date-past: var(--danger);
	}

	/* A page the tree no longer holds (trashed or deleted): its stored text stays, faded and struck. */
	.txt :global(a.mention.missing) {
		text-decoration: line-through;
		color: var(--faint);
	}

	.txt :global(code) {
		font-family: var(--mono);
		font-size: 0.85em;
		background: var(--code-bg);
		color: #eb5757;
		padding: 0.15em 0.35em;
		border-radius: 4px;
	}

	.txt :global(mark) {
		background: var(--mark);
		color: inherit;
		border-radius: 2px;
		padding: 0 1px;
	}

	/* The inline colours the format bar's *Colour* writes (`inline-color.ts`): a name paints the text,
	   a `name_bg` a rounded ground behind the words — the same variables the block colours wear.
	   `:global` because the spans arrive with typed and pasted content, never with this component's
	   scope marker. */
	.txt :global(span[data-color='gray']) {
		color: var(--t-gray);
	}

	.txt :global(span[data-color='brown']) {
		color: var(--t-brown);
	}

	.txt :global(span[data-color='orange']) {
		color: var(--t-orange);
	}

	.txt :global(span[data-color='yellow']) {
		color: var(--t-yellow);
	}

	.txt :global(span[data-color='green']) {
		color: var(--t-green);
	}

	.txt :global(span[data-color='blue']) {
		color: var(--t-blue);
	}

	.txt :global(span[data-color='purple']) {
		color: var(--t-purple);
	}

	.txt :global(span[data-color='pink']) {
		color: var(--t-pink);
	}

	.txt :global(span[data-color='red']) {
		color: var(--t-red);
	}

	.txt :global(span[data-color='gray_bg']) {
		background: var(--b-gray);
		border-radius: 3px;
	}

	.txt :global(span[data-color='brown_bg']) {
		background: var(--b-brown);
		border-radius: 3px;
	}

	.txt :global(span[data-color='orange_bg']) {
		background: var(--b-orange);
		border-radius: 3px;
	}

	.txt :global(span[data-color='yellow_bg']) {
		background: var(--b-yellow);
		border-radius: 3px;
	}

	.txt :global(span[data-color='green_bg']) {
		background: var(--b-green);
		border-radius: 3px;
	}

	.txt :global(span[data-color='blue_bg']) {
		background: var(--b-blue);
		border-radius: 3px;
	}

	.txt :global(span[data-color='purple_bg']) {
		background: var(--b-purple);
		border-radius: 3px;
	}

	.txt :global(span[data-color='pink_bg']) {
		background: var(--b-pink);
		border-radius: 3px;
	}

	.txt :global(span[data-color='red_bg']) {
		background: var(--b-red);
		border-radius: 3px;
	}

	.blk[data-type='h1'] {
		margin-top: 1.6em;
	}

	.blk[data-type='h2'] {
		margin-top: 1.3em;
	}

	.blk[data-type='h3'] {
		margin-top: 1em;
	}

	.blk[data-type='h1'] .txt {
		font-size: 1.875em;
		font-weight: 700;
		line-height: 1.3;
	}

	.blk[data-type='h2'] .txt {
		font-size: 1.5em;
		font-weight: 650;
		line-height: 1.3;
	}

	.blk[data-type='h3'] .txt {
		font-size: 1.25em;
		font-weight: 600;
		line-height: 1.3;
	}

	.blk[data-type='quote'] .txt {
		border-left: 3px solid currentColor;
		padding-left: 14px;
		font-size: 1.05em;
	}

	.blk[data-type='callout'] .body {
		flex: 1;
		display: flex;
		gap: 10px;
		background: var(--callout);
		border-radius: 6px;
		padding: 12px 16px 12px 12px;
		min-width: 0;
	}

	.blk[data-type='callout'] .c-icon {
		font-size: 20px;
		line-height: 1.4;
		user-select: none;
		border-radius: 4px;
		height: fit-content;
	}

	.blk[data-type='callout'] button.c-icon {
		border: 0;
		background: none;
		padding: 2px;
		cursor: pointer;
	}

	.blk[data-type='callout'] button.c-icon:hover {
		background: var(--hover);
	}

	.blk[data-type='todo'] .marker input {
		width: 16px;
		height: 16px;
		margin: 4px 0 0;
		cursor: pointer;
		accent-color: var(--accent);
	}

	.blk[data-type='todo'].done .txt {
		text-decoration: line-through;
		color: var(--faint);
	}

	.blk[data-type='toggle'] .marker {
		cursor: pointer;
		border-radius: 4px;
		font-size: 12px;
		padding-top: 6px;
		color: var(--fg);
	}

	.blk[data-type='toggle'] .marker:hover {
		background: var(--hover);
	}

	.blk[data-type='toggle'].open .marker {
		transform: rotate(90deg);
	}

	/* A disabled marker looks as offidia's read-only one, not greyed. */
	.blk .marker:disabled {
		cursor: default;
		opacity: 1;
	}

	/* Toggle headings rotate their marker too (offidia's block-toggle-heading.css, in short). */
	.blk[data-type^='h'][data-toggle].open .marker {
		transform: rotate(90deg);
	}

	/* offidia's marker turn (block-toggle-heading.css:7-9): the triangle walks 0 ↔ 90° over .12s;
	   with reduced motion the fold simply opens, as offidia's motion.css:124-129 leaves it. */
	@media (prefers-reduced-motion: no-preference) {
		.blk[data-type='toggle'] .marker,
		.blk[data-type^='h'][data-toggle] .marker {
			transition: transform 0.12s;
		}
	}

	.blk[data-type='code'] {
		flex-wrap: wrap;
	}

	.blk[data-type='code'] > .body {
		flex-basis: 100%;
		flex: 1;
		min-width: 0;
		position: relative;
		background: var(--code-bg);
		border-radius: 6px;
		margin: 4px 0;
	}

	.blk[data-type='code'] .txt {
		font-family: var(--mono);
		font-size: 14px;
		line-height: 1.55;
		white-space: pre;
		overflow-x: auto;
		padding: 30px 18px 16px;
		tab-size: 2;
	}

	/* Highlight spans are generated at runtime and carry no Svelte scope marker. */
	.blk[data-type='code'] .txt :global(.tk-comment) { color: #708090; }
	.blk[data-type='code'] .txt :global(.tk-keyword) { color: #0077aa; }
	.blk[data-type='code'] .txt :global(.tk-string) { color: #669900; }
	.blk[data-type='code'] .txt :global(.tk-number),
	.blk[data-type='code'] .txt :global(.tk-literal) { color: #990055; }
	.blk[data-type='code'] .txt :global(.tk-function),
	.blk[data-type='code'] .txt :global(.tk-type) { color: #dd4a68; }
	.blk[data-type='code'] .txt :global(.tk-property),
	.blk[data-type='code'] .txt :global(.tk-tag) { color: #990055; }
	.blk[data-type='code'] .txt :global(.tk-attr),
	.blk[data-type='code'] .txt :global(.tk-builtin) { color: #669900; }
	.blk[data-type='code'] .txt :global(.tk-variable) { color: #ee9900; }
	.blk[data-type='code'] .txt :global(.tk-meta) { color: #0077aa; }

	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-comment) { color: #7f848e; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-keyword) { color: #c678dd; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-string) { color: #98c379; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-number),
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-literal) { color: #d19a66; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-function) { color: #61afef; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-type) { color: #e5c07b; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-property),
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-tag) { color: #e06c75; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-attr) { color: #d19a66; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-builtin) { color: #56b6c2; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-variable) { color: #e06c75; }
	:global(:root[data-theme='dark']) .blk[data-type='code'] .txt :global(.tk-meta) { color: #c678dd; }

	.blk[data-type='code'] .lang {
		position: absolute;
		top: 6px;
		left: 12px;
		font-size: 12px;
		color: var(--faint);
		border: 0;
		background: none;
		padding: 2px 4px;
		border-radius: 4px;
	}

	.blk[data-type='code'] button.lang {
		cursor: pointer;
	}

	.blk[data-type='code'] button.lang:hover {
		background: var(--hover);
	}

	/* offidia's tools at the code block's top right (`gutter-select.css:49-56`): hidden until the row is
	   hovered or a tool holds focus, the button ringed rather than bordered. */
	.code-tools {
		position: absolute;
		top: 5px;
		right: 8px;
		z-index: 1;
		display: flex;
		gap: 3px;
		opacity: 0;
		transition: opacity 0.12s;
	}

	.blk[data-type='code']:hover .code-tools,
	.code-tools:focus-within {
		opacity: 1;
	}

	.code-tools button {
		border: 0;
		background: var(--bg);
		color: var(--muted);
		box-shadow: 0 0 0 1px var(--line);
		padding: 2px 7px;
		border-radius: 4px;
		cursor: pointer;
		font-size: 12px;
		line-height: 1.5;
	}

	.code-tools button:hover {
		color: var(--fg);
	}

	.code-tools button.on {
		color: var(--accent);
	}

	.code-tools button.done {
		color: var(--ok);
	}

	/* offidia's `.mmd-modes` (block-button-synced-mermaid.css:60-63): the three views as one ringed group. */
	.mmd-modes {
		display: flex;
		gap: 1px;
		margin-right: 4px;
	}

	@media print {
		.code-tools {
			display: none;
		}
	}

	.blk[data-type='code'].wrap .body > .txt {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		word-break: break-all;
		overflow-x: visible;
	}

	.blk[data-type='divider'] .body {
		flex: 1;
		padding: 12px 0;
		cursor: default;
	}

	/* A database shown in the page stands as wide as the text and scrolls its table inside (D-056). */
	.blk[data-type='database'] > .body {
		flex: 1;
		min-width: 0;
	}

	.blk[data-type='divider'] hr {
		border: 0;
		border-top: 1px solid var(--line);
		margin: 0;
	}

	.blk[data-type='image'] .body,
	.blk[data-type='file'] .body,
	.blk[data-type='video'] .body,
	.blk[data-type='audio'] .body,
	.blk[data-type='pdf'] .body,
	.blk[data-type='page'] .body,
	.blk[data-type='table'] .body,
	.blk[data-type='toc'] .body,
	.blk[data-type='equation'] .body {
		flex: 1;
		min-width: 0;
	}

	/* The row's marks in its right margin at its first line, where offidia stands its comment badge: 💬 N, then
	   ↩ N, side by side; narrow, closer in. Not on paper. */
	.marks {
		position: absolute;
		left: calc(100% + 6px);
		top: 3px;
		display: flex;
		align-items: center;
	}

	@media (max-width: 760px) {
		.marks {
			left: calc(100% + 2px);
		}
	}

	@media print {
		.marks {
			display: none;
		}
	}
</style>
