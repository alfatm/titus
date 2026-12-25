// The keys that shape a block: Enter, Backspace, Delete and Tab splitting, merging and indenting, the
// arrows across blocks, the chords Ctrl+Enter, Ctrl+D, Ctrl+Shift+M, Ctrl+Shift+↑↓, Ctrl+Alt+digit,
// Ctrl+Shift+digit and Ctrl+Alt+T, the inline format keys Ctrl+E, Ctrl+Shift+S/X, Ctrl+Shift+H, the Backspace that
// takes back an auto-replace, and, ahead of them all, the keys of an open slash menu — ported from offidia's `edit-keys.js`
// (`onEnter` :113-174, `onBackspace` :190-223, `onDelete` :224-237, `onTab` :238-243, the chord dispatcher :46-84,
// the inline keys :74-80, the Backspace hook :85, `arrowNav`/`arrowLR` :244-262).
//
// The project's first rule runs through every branch: a split or merge keeps every character — the head
// and tail are read out of the DOM the `verifyShown` check keeps equal to the model — and every
// structural change goes through `PageUndo.structural` anchored at the caret as the keystroke arrived,
// so one key press is one undo step that restores the blocks exactly, caret included. A chord that
// changes nothing (a move at the page's edge, a type the block already has) records no step.
//
// offidia's Shift+Enter zero-width-space trick for an empty last line (:120-137) is not ported: the
// model would store the ZWSP. A Shift+Enter in a rich block stays the browser's line break.

import * as m from '#lib/paraglide/messages.js';
import { menuKeydown } from '#lib/ui/menu-state.svelte';
import { toast } from '#lib/ui/toast.svelte';
import { arrowHorizontal, arrowVertical, caretRect, targetEditable } from './arrows';
import { forgetAutoReplace, toggleInline, undoAutoReplace } from './assist';
import { openChip, openTexBlock, selectedChip, texCommand } from './math-chip';
import { DATE_SEL, openDateChip } from './date-chip';
import { afterSubtree, planDuplicate, planMove, restoreAt, runPlan } from './block-actions';
import type { ActionCtx } from './block-actions';
import { isCommandKey, openBlockCommand } from './block-command';
import { selectedText } from './comment-range';
import { isCommentKey } from './comments';
import { startLink } from './format-bar.svelte';
import { closeSlashIn } from './slash';
import { turnIntoPage } from './turn-page';
import {
	caretAtEnd,
	caretAtStart,
	caretOffset,
	codeCaretOffset,
	codeOffsetAt,
	readCodeText,
	setCaret
} from './caret';
import { lastCodeLang } from './code-lang';
import { diagramOnly } from './mermaid';
import { placesOf } from './model/columns';
import { htmlToText } from './model/sanitize';
import type { PageModel } from './model/page';
import { CAPTIONED, MAX_INDENT, SELECTED_FIRST, TEXT_TYPES } from './model/schema';
import type { BlockType, BlockView, NewBlock } from './model/schema';
import type { EditorNav } from './nav';
import type { PageUndo, Restore } from './model/undo';
import { folds, toggleAllPlan } from './toggle-all';
import { findScroller } from './rubber';

export interface KeyCtx {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
	id: string;
	el: HTMLElement;
}

/** The list kinds whose empty row an Enter outdents or drops to `p` (offidia's `LIST_TYPES`,
 * core-model.js:6). */
const LIST_TYPES: ReadonlySet<string> = new Set(['bullet', 'number', 'todo', 'toggle']);

/** The caret-only keys — the arrows sideways, Home/End, PageUp/PageDown, with or without modifiers — that
 * close an open slash menu in the block: a pick cuts exactly its query, so the menu may not outlive the
 * caret that left it. ArrowUp/Down are the menu's own. */
const CARET_MOVE_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];

/** Ctrl/Cmd+Alt+digit turns a block into this type (offidia's `TURN_KEYS`, edit-keys.js:3). The global
 * Ctrl+Shift+digit chord answers the same table (offidia's `TURN_KEYS_SHIFT`, shortcuts.js:3), and its
 * extra Digit 9 — *Turn into page* — is no block type, so it stands outside this map. Exported for
 * `PageEditor`'s selection keys, which turn every head of a standing selection. */
export const TURN_KEYS: Readonly<Record<string, BlockType>> = {
	'0': 'p',
	'1': 'h1',
	'2': 'h2',
	'3': 'h3',
	'4': 'todo',
	'5': 'bullet',
	'6': 'number',
	'7': 'toggle',
	'8': 'code'
};

/** offidia's `KEYS_MAC` (edit-keys.js:4), read the same way from the platform. */
const KEYS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform);

/**
 * Whether a Ctrl+Alt keystroke is text rather than a chord — offidia's `altGrText` (edit-keys.js:7-15)
 * as it stands: Windows and Linux report AltGr as Ctrl+Alt (the Polish ń ł ś, the German { [ ] } @ €,
 * the French # ~ …), and the key that types a character must keep typing it. Mac's ⌘⌥ and ⌃⌥ type
 * nothing, so every chord there stands.
 */
export function altGrText(event: KeyboardEvent): boolean {
	if (KEYS_MAC || !event.ctrlKey || !event.altKey || event.metaKey) return false;
	const k = event.key || '';
	if ([...k].length !== 1 || /^[a-z0-9]$/i.test(k)) return false; // not a character (Dead · Process) or the very character printed on the key
	if (event.getModifierState && event.getModifierState('AltGraph')) return true;
	// A browser that never reports AltGraph: a Latin letter or a symbol still arrived as AltGr text.
	// A Cyrillic · Hangul · kana character could not — Ctrl+Alt cannot type it, so its printed key
	// came back and this is a chord.
	return !(/\p{L}/u.test(k) && !/\p{Script=Latin}/u.test(k));
}

/**
 * Whether a keystroke is the Ctrl/Cmd+Alt+T chord (offidia's ui-block-command.js:65-77). The physical
 * key is read as the digit chord reads its digit, so a Russian layout cannot miss it, and an AltGr
 * that types a character is no chord. Exported so the page's window listener answers it too.
 */
export function isToggleAllKey(event: KeyboardEvent): boolean {
	const mod = event.ctrlKey || event.metaKey;
	return mod && event.altKey && !event.shiftKey && event.code === 'KeyT' && !altGrText(event);
}

/** The kinds a split keeps for its new row (offidia's `nextType` map, edit-keys.js:164 — the toggle's
 * own case never reaches here, the split table answers it). */
const KEEP_TYPE: ReadonlySet<BlockType> = new Set(['bullet', 'number', 'todo']);

/** Whether the block shows a toggle marker (offidia's `isToggle`, block-registry.js:30): the folds' own rule. */
function isToggle(v: BlockView): boolean {
	return folds(v.type, v.toggle);
}

/** The caret offset an undo anchor records: a code block is measured by `codeCaretOffset`, as
 * `Block.svelte` measures its typing — a code caret after a newline counts that newline, so an anchor
 * taken with the plain-text measure would come back one short of where the key arrived. */
function anchorOffset(ctx: KeyCtx): number {
	const v = ctx.model.block(ctx.id);
	return v !== undefined && v.type === 'code' ? codeCaretOffset(ctx.el) : caretOffset(ctx.el);
}

/** Whether blocks `a` and `b` stand in different places: one in a column and the other at full width or in another
 * column (D-049). */
function apart(model: PageModel, a: string, b: string): boolean {
	const places = placesOf(model.blocks());
	const pa = places.get(a) ?? null;
	const pb = places.get(b) ?? null;
	return pa === null || pb === null ? pa !== pb : pa.row !== pb.row || pa.key !== pb.key;
}

/** Whether block `id` stands in a column, holds no text and has no block under it: Backspace or Delete at a column's
 * border takes it away, and its column with it when it was the last (D-049). */
function emptyInColumn(model: PageModel, id: string): boolean {
	const v = model.block(id);
	if (v === undefined || !TEXT_TYPES.has(v.type) || htmlToText(v.html ?? '') !== '') return false;
	if (model.subtreeEnd(id) !== model.index(id) + 1) return false;
	return (placesOf(model.blocks()).get(id) ?? null) !== null;
}

/** One undo step from the caret as it sits now, then the caret to `key` at `at`. The split is the one
 * change that cannot use it: it measures the caret before its extraction sweeps that away. */
function structural(ctx: KeyCtx, change: () => void, key: string, at: number | 'end'): void {
	ctx.undo.structural({ caret: { id: ctx.id, offset: anchorOffset(ctx) } }, change);
	ctx.nav.focus(key, at);
}

/** Insert one block as one undo step and focus it at 0 (offidia's `commit(..., {focus: [nb.id, 0]})`). */
function insertStep(ctx: KeyCtx, anchor: { before?: string; after?: string }, block: NewBlock): void {
	const before = { caret: { id: ctx.id, offset: anchorOffset(ctx) } } as const;
	let newId = '';
	ctx.undo.structural(before, () => {
		const ids = ctx.model.insert(anchor, [block]);
		newId = ids[0] ?? '';
	});
	if (newId !== '') ctx.nav.focus(newId, 0);
}

/** Whether the document's selection takes all of `el`'s text: not collapsed, both ends inside `el`,
 * and spanning from its first character to its last (offidia's Ctrl+A check, edit-keys.js:62-67, read
 * with plain-text ranges as `caret.ts` counts them). */
function coversWholeText(el: HTMLElement): boolean {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0 || sel.isCollapsed) return false;
	const cur = sel.getRangeAt(0);
	if (!el.contains(cur.startContainer) || !el.contains(cur.endContainer)) return false;
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(cur.startContainer, cur.startOffset);
	const from = pre.toString().length;
	pre.setEnd(cur.endContainer, cur.endOffset);
	return from === 0 && pre.toString().length === (el.textContent ?? '').length;
}

/** Handle a keydown in a block's editable; true when it was handled (and `preventDefault`ed). */
export function blockKeydown(ctx: KeyCtx, event: KeyboardEvent): boolean {
	// offidia :26. Safari sends the composition-commit Enter after `compositionend`, with
	// `isComposing` already false but the `keyCode` still 229: that Enter belongs to the IME, not
	// to a split.
	if (event.isComposing || event.keyCode === 229) return false;
	// Moving the caret closes a slash menu open in this block: text the caret moves over is not the query.
	// The key then does its usual work below.
	if (CARET_MOVE_KEYS.includes(event.key)) closeSlashIn(ctx.id);
	// offidia :31 — an open keyboard menu (the slash menu) takes its keys first: ↑↓ move, Enter and Tab pick,
	// Esc closes; Enter on an empty one falls through to the split below.
	const menuKey = menuKeydown(event);
	if (menuKey) return true;
	const v = ctx.model.block(ctx.id);
	if (v === undefined) return false;
	const mod = event.ctrlKey || event.metaKey;
	// offidia :46-50 — Ctrl/Cmd+Alt+Digit0..8 turns the block's type. An AltGr that types a character
	// (Windows and Linux report it as Ctrl+Alt) is no chord: the key must keep typing its character.
	if (mod && event.altKey && /^Digit[0-8]$/.test(event.code) && !altGrText(event)) {
		event.preventDefault(); // the turn itself, or the swallowed digit that would change nothing
		onTurn(ctx, event, v);
		return true;
	}
	// offidia's shortcuts.js:35-42 — the global Ctrl/Cmd+Shift+digit answers the same table on the
	// caret block, and Ctrl+Shift+9 turns it into a page. Alt held as well is neither chord. The digit
	// is read from `event.code`, never `event.key`: Shift turns it into a symbol there.
	if (mod && event.shiftKey && !event.altKey && /^Digit\d$/.test(event.code)) {
		event.preventDefault(); // the turn, the page, or the swallowed digit that would change nothing
		if (event.code === 'Digit9') onTurnPage(ctx);
		else onTurn(ctx, event, v);
		return true;
	}
	// offidia's ui-block-command.js:65-77 — Ctrl/Cmd+Alt+T opens every closed toggle of the page, or
	// closes every open one. `PageEditor.svelte`'s window listener answers the same chord wherever the
	// focus stands; here the caret is in a block, so this handler takes it first.
	if (isToggleAllKey(event)) {
		event.preventDefault(); // the fold flip itself, or the swallowed key of a page with no fold
		onToggleAll(ctx);
		return true;
	}
	if (mod && !event.altKey) {
		// offidia's shortcuts.js — Ctrl+/ opens the block command over this block.
		if (isCommandKey(event)) {
			event.preventDefault();
			openBlockCommand(ctx);
			return true;
		}
		// offidia :80 — a code block swallows Ctrl/Cmd+B/I/U/K so the browser cannot bold code or open
		// its own link dialog where no link can stand.
		if (v.type === 'code' && ['b', 'i', 'k', 'u'].includes(event.key.toLowerCase())) {
			event.preventDefault();
			return true;
		}
		// offidia :62-67 — Ctrl/Cmd+A: the first press takes the block's own text (the browser's); an
		// empty block, or one whose whole text is already taken, selects every row of the page.
		if (event.key.toLowerCase() === 'a') {
			const sel = ctx.nav.selection;
			if (sel === undefined) return false;
			const taken = (ctx.el.textContent ?? '').length === 0 || coversWholeText(ctx.el);
			if (taken) {
				event.preventDefault();
				sel.all();
			}
			return taken;
		}
		if (event.key === 'Enter') return onCtrlEnter(ctx, event, v);
		if (event.key.toLowerCase() === 'd' && !event.shiftKey) return onDuplicate(ctx, event);
		if (isCommentKey(event)) return onComment(ctx, event);
		if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))
			return onMoveBy(ctx, event);
		// offidia :74-80 — the inline format keys, every one of them prevented in a text block.
		// offidia ran `execCommand('strikeThrough')` for S/X; the one toggle serves all three here, so
		// the three keys wrap, unwrap and anchor their undo step the same way.
		if (v.type !== 'code') {
			const k = event.key.toLowerCase();
			if (k === 'e' && !event.shiftKey) {
				event.preventDefault();
				toggleInline(ctx, 'code');
				return true;
			}
			// offidia's edit-keys.js:75 — Ctrl/Cmd+Shift+E: the selected words become an equation, or its editor opens
			// (D-040).
			if (k === 'e' && event.shiftKey) {
				event.preventDefault();
				texCommand(ctx);
				return true;
			}
			if (event.shiftKey && (k === 's' || k === 'x')) {
				event.preventDefault();
				toggleInline(ctx, 's');
				return true;
			}
			if (event.shiftKey && k === 'h') {
				event.preventDefault();
				toggleInline(ctx, 'mark');
				return true;
			}
			// offidia's edit-keys.js:77 — Ctrl/Cmd+K asks for a link address: the bar's field, over
			// the selection (`startLink` answers a bare caret outside a link with nothing, and the
			// key stays prevented, as the other inline keys do).
			if (k === 'k' && !event.shiftKey) {
				event.preventDefault();
				startLink({ model: ctx.model, undo: ctx.undo, nav: ctx.nav, blocks: ctx.el.closest<HTMLElement>('.blocks') });
				return true;
			}
		}
		return false; // every other Ctrl/Meta chord belongs to a later lane
	}
	if (mod || event.altKey) return false; // every other Ctrl/Meta/Alt chord belongs to a later lane
	if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
		const selection = document.getSelection();
		const sink = ctx.nav.selection;
		if (selection !== null && selection.rangeCount > 0 && ctx.el.contains(selection.focusNode) && sink !== undefined) {
			const before = document.createRange();
			before.selectNodeContents(ctx.el);
			before.setEnd(selection.focusNode!, selection.focusOffset);
			const up = event.key === 'ArrowUp';
			if (before.toString().length === (up ? 0 : (ctx.el.textContent ?? '').length)) {
				event.preventDefault();
				sink.range(ctx.id, ctx.nav.neighbor(ctx.id, up ? -1 : 1) ?? ctx.id);
				return true;
			}
		}
	}
	// offidia :93 — Escape selects the block under the caret, as Notion does; the open menus took it
	// first (`menuKeydown` above), and the title answers its own Escape (a blur) in `Title.svelte`.
	if (event.key === 'Escape') {
		const sel = ctx.nav.selection;
		if (sel === undefined) return false;
		event.preventDefault();
		sel.select([ctx.id]);
		return true;
	}
	// A caption (D-026): the picture's or card's own text answers only the keys below; the Ctrl chords
	// above — the inline format, duplicate, move, block command — work here as they do in a paragraph.
	if (CAPTIONED.has(v.type)) return captionKey(ctx, event, v);
	if (!TEXT_TYPES.has(v.type) && v.type !== 'code') return false;
	// offidia :85 — a Backspace right after an auto-replace takes it back; any other key ends that
	// chance (and a fired Backspace forgets too, inside `undoAutoReplace`).
	if (event.key !== 'Backspace') {
		forgetAutoReplace();
	} else {
		const undone = undoAutoReplace(ctx);
		if (undone) {
			event.preventDefault();
			return true;
		}
	}
	// Enter over a selected equation opens its editor (D-040), splitting nothing.
	const chip = event.key === 'Enter' && !event.shiftKey ? selectedChip(ctx.el) : null;
	if (chip !== null) {
		event.preventDefault();
		openChip(ctx, chip);
		return true;
	}
	// Enter over a selected date opens its popover (D-044), splitting nothing.
	const date = event.key === 'Enter' && !event.shiftKey ? selectedChip(ctx.el, DATE_SEL) : null;
	if (date !== null && openDateChip(ctx, date)) {
		event.preventDefault();
		return true;
	}
	switch (event.key) {
		case 'Enter':
			return onEnter(ctx, event, v);
		case 'Backspace':
			return onBackspace(ctx, event, v);
		case 'Delete':
			return onDelete(ctx, event, v);
		case 'Tab':
			return onTab(ctx, event, v);
		case 'ArrowUp':
		case 'ArrowDown':
			return arrowVertical(ctx.nav, ctx.id, ctx.el, event);
		case 'ArrowLeft':
		case 'ArrowRight':
			return arrowHorizontal(ctx.nav, ctx.id, ctx.el, event);
		default:
			return false;
	}
}

/**
 * Ctrl+Enter (offidia :68-72): a to-do checks off and on — one step, the caret kept at its offset; a
 * toggle (or a heading carrying `toggle`) opens and closes — one step, the caret kept where it is too: it
 * stands in the toggle's own text, which the fold never hides (offidia's `toggleOpen`, view-page.js:281,
 * moves it to the text's end; a visible caret moved surprises). In code it leaves the code, the way
 * Shift+Enter does. Any other text block answers exactly what Enter answers, Shift included.
 */
function onCtrlEnter(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): boolean {
	// In a caption it answers exactly what Enter answers: the paragraph below (D-026).
	if (CAPTIONED.has(v.type)) return captionKey(ctx, event, v);
	const { model, id, el } = ctx;
	if (v.type === 'code') {
		event.preventDefault();
		insertStep(ctx, { after: id }, { type: 'p', indent: v.indent });
		return true;
	}
	if (!TEXT_TYPES.has(v.type)) return false;
	if (v.type === 'todo') {
		event.preventDefault();
		const offset = caretOffset(el);
		structural(ctx, () => model.set(id, { checked: v.checked !== true }), id, offset);
		return true;
	}
	if (isToggle(v)) {
		event.preventDefault();
		structural(ctx, () => model.set(id, { open: v.open !== true }), id, anchorOffset(ctx));
		return true;
	}
	return onEnter(ctx, event, v);
}

/**
 * The plain keys of a captioned block's caption (D-026; offidia's `part === 'caption'` branch,
 * edit-keys.js:38-43): Enter leaves it for a fresh paragraph below at the block's indent, Shift+Enter
 * stays the browser's line break, Tab indents the block, the arrows cross into and out of the caption as
 * between paragraphs. Backspace, Delete and typing are the browser's — a caption is no paragraph to
 * merge with a picture. Escape is answered before this branch: it selects the block, as in a paragraph.
 */
function captionKey(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): boolean {
	switch (event.key) {
		case 'Enter':
			if (event.shiftKey) return false;
			event.preventDefault();
			insertStep(ctx, { after: ctx.id }, { type: 'p', indent: v.indent });
			return true;
		case 'Tab':
			return onTab(ctx, event, v);
		case 'ArrowUp':
		case 'ArrowDown':
			return arrowVertical(ctx.nav, ctx.id, ctx.el, event);
		case 'ArrowLeft':
		case 'ArrowRight':
			return arrowHorizontal(ctx.nav, ctx.id, ctx.el, event);
		default:
			return false;
	}
}

/** Ctrl+D duplicates the block with its subtree as one step (offidia :81's `duplicateBlock`); the caret
 * goes to the end of the copy, and `preventDefault` keeps the browser from opening a bookmark dialog. */
function onDuplicate(ctx: KeyCtx, event: KeyboardEvent): boolean {
	event.preventDefault();
	const plan = planDuplicate(ctx, [ctx.id]);
	if (plan !== null) runPlan(ctx, { caret: { id: ctx.id, offset: anchorOffset(ctx) } }, plan);
	return true;
}

/** Ctrl+Shift+M (D-035): over words selected in a rich text block, a comment on those words; else the block's
 * comments, in every kind of block and in a caption. Where no comment can be written the key is the browser's.
 * Escape gives the caret, or the words, back. */
function onComment(ctx: KeyCtx, event: KeyboardEvent): boolean {
	const comments = ctx.nav.comments;
	if (comments?.writable() !== true) return false;
	event.preventDefault();
	const picked = selectedText(ctx);
	if (picked !== null) comments.openText(picked);
	else comments.open(ctx.id, restoreAt(ctx, ctx.id));
	return true;
}

/**
 * Ctrl+Shift+↑/↓ moves the block with its subtree one row (offidia :83's `moveBlockBy`), the caret
 * following at its offset. At the page's edge nothing moves — and no undo step is recorded: the edge
 * logic lives in `canMoveBy`, which `planMove` asks first. `preventDefault` either way.
 */
function onMoveBy(ctx: KeyCtx, event: KeyboardEvent): boolean {
	event.preventDefault();
	const dir: 1 | -1 = event.key === 'ArrowUp' ? -1 : 1;
	const offset = anchorOffset(ctx);
	const plan = planMove(ctx, ctx.id, dir, offset);
	if (plan !== null) runPlan(ctx, { caret: { id: ctx.id, offset } }, plan);
	return true;
}

/**
 * Ctrl/Cmd+Alt+digit and Ctrl/Cmd+Shift+digit turn the block into its `TURN_KEYS` type (offidia :46-50's
 * `turnInto`): the type it already has changes nothing and records no step, otherwise one step converts
 * and the caret goes to the block's end (offidia's `focusText`). A fresh code block takes the remembered
 * language (offidia's `lastCodeLang`, edit-block-ops.js:19).
 */
function onTurn(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): void {
	// A picture or a card never turns (D-026): `# ` would make a heading of it, and the caller has
	// already prevented the key, so the digit types nothing either.
	if (CAPTIONED.has(v.type)) return;
	const type = TURN_KEYS[event.code.slice(5)];
	if (type === undefined || v.type === type) return;
	structural(ctx, () => {
		ctx.model.convert(ctx.id, type);
		if (type === 'code') {
			const lang = lastCodeLang();
			if (lang !== '') ctx.model.set(ctx.id, { lang });
		}
	}, ctx.id, 'end');
}

/**
 * Ctrl/Cmd+Shift+9 (offidia's `TURN_KEYS_SHIFT`, shortcuts.js:3,39): *Turn into page* over this block —
 * the block menu's own row, anchored where the caret stands (`restoreAt`). It answers asynchronously
 * through `nav.ops`; the local step and its undo anchor are the turn's own (D-022).
 */
function onTurnPage(ctx: KeyCtx): void {
	const actx: ActionCtx = { model: ctx.model, undo: ctx.undo, nav: ctx.nav };
	void turnIntoPage(actx, ctx.id, restoreAt(actx, ctx.id));
}

/**
 * Ctrl/Cmd+Alt+T (offidia's `toggleAllToggles`, ui-block-command.js:65-77): `toggleAllPlan` answers
 * which folds to flip — all of them are written in ONE `structural` step anchored at `restore`, and a
 * toast names which way the page moved. A page with no fold changes nothing and records no step. The
 * caller prevents the key; the one with a caret in hand (`blockKeydown`) puts it back, the window
 * listener of `PageEditor.svelte` passes `null` and leaves focus where it stands.
 */
export function toggleAll(model: PageModel, undo: PageUndo, restore: Restore): void {
	const plan = toggleAllPlan(model.blocks());
	if (plan === null) return;
	undo.structural(restore, () => {
		for (const foldId of plan.ids) model.set(foldId, { open: plan.open });
	});
	toast(plan.open ? m.toggles_expanded_all() : m.toggles_collapsed_all());
}

/** The chord from a block: one step anchored at the caret as it stands, which then stays in its block
 * at its offset. */
function onToggleAll(ctx: KeyCtx): void {
	const offset = anchorOffset(ctx);
	const restore: Restore = { caret: { id: ctx.id, offset } };
	toggleAll(ctx.model, ctx.undo, restore);
	ctx.nav.focus(ctx.id, offset);
}

function onEnter(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): boolean {
	const { model, id, el } = ctx;
	if (v.type === 'code') {
		if (event.shiftKey) {
			// offidia :116 with `insertAfter` (edit-block-ops.js:32-38) — leave the code: a fresh `p`
			// right after the block, at its indent, caret at 0.
			event.preventDefault();
			insertStep(ctx, { after: id }, { type: 'p', indent: v.indent });
			return true;
		}
		// offidia :117 with `codeInsert` (code-highlight.js:145-153) — Enter in code is a newline plus
		// the current line's own indentation, from the line's start to the caret, spaces and tabs only.
		event.preventDefault();
		codeInsert(ctx, '\n', true);
		const caret = caretRect();
		const scroller = findScroller(el);
		const bottom = scroller === document.documentElement ? window.innerHeight : scroller.getBoundingClientRect().bottom;
		if (caret !== null && caret.bottom > bottom - 24) scroller.scrollTop += caret.bottom - bottom + 48;
		return true;
	}
	if (event.shiftKey) return false; // the browser's line break stands; the ZWSP trick is not ported
	event.preventDefault();
	const text = el.textContent ?? '';
	// offidia's `$$` line: a paragraph holding `$$` alone becomes an empty equation block, one step, and its editor
	// opens (D-040).
	if (v.type === 'p' && text.trim() === '$$') {
		ctx.undo.structural({ caret: { id, offset: caretOffset(el) } }, () => {
			model.setText(id, '');
			model.convert(id, 'equation');
		});
		void openTexBlock(id);
		return true;
	}
	// offidia :142-145 — Enter in an empty list item outdents it; at the left margin it becomes a `p`. A row
	// holding a line break is not empty (offidia's "no `<br>`" guard): it splits as a row with text does. The
	// break stands as a `\n` (Chrome under `pre-wrap`) or as a `<br>` beside the lone one an emptied row keeps.
	const broken = text.includes('\n') || el.querySelectorAll('br').length > 1;
	if (LIST_TYPES.has(v.type) && text.trim() === '' && !broken) {
		if (model.canShift(id, -1)) structural(ctx, () => model.shiftIndent(id, -1), id, 0);
		else structural(ctx, () => model.convert(id, 'p'), id, 0);
		return true;
	}
	const sel = document.getSelection();
	const cur = sel !== null && sel.rangeCount > 0 ? sel.getRangeAt(0) : undefined;
	// A selection reaching outside this block (into another component's DOM) is not ours to cut:
	// deleting or extracting from it would leave the screen showing what the model never wrote.
	if (
		cur === undefined ||
		!el.contains(cur.startContainer) ||
		!el.contains(cur.endContainer)
	) {
		return true;
	}
	// offidia :150-155 — Enter at offset 0 in a block with text opens an empty row above and leaves
	// the caret here; a list row comes back as its own kind, the rest as `p`.
	if (cur.collapsed && caretOffset(el) === 0 && text !== '') {
		const type: BlockType = KEEP_TYPE.has(v.type) ? v.type : 'p';
		structural(ctx, () => model.insert({ before: id }, [{ type, indent: v.indent }]), id, 0);
		return true;
	}
	// offidia :156-173 — the split: the tail is extracted into its own row, the head stays here, and
	// one structural step writes both. The offset comes from before the extraction, which can take the
	// caret's node with the tail.
	const offset = caretOffset(el);
	if (!cur.collapsed) cur.deleteContents();
	const tail = document.createRange();
	tail.setStart(cur.startContainer, cur.startOffset);
	tail.setEnd(el, el.childNodes.length);
	const box = document.createElement('div');
	box.append(tail.extractContents());
	const head = el.innerHTML;
	const piece = box.innerHTML;
	let anchor: { before?: string; after?: string };
	let type: BlockType;
	let indent: number;
	if (isToggle(v) && v.open === true) {
		// offidia :172 — an open toggle sends the tail in as its first child.
		anchor = { after: id };
		type = 'p';
		indent = Math.min(v.indent + 1, MAX_INDENT);
	} else if (isToggle(v)) {
		// offidia :168-171 — a closed toggle keeps its hidden subtree together: the new row lands after
		// it, at the toggle's indent; a plain toggle splits into a twin toggle, a toggle-heading's tail
		// into a `p`.
		anchor = afterSubtree(model, id);
		type = v.type === 'toggle' ? 'toggle' : 'p';
		indent = v.indent;
	} else {
		anchor = { after: id };
		type = KEEP_TYPE.has(v.type) ? v.type : 'p';
		indent = v.indent;
	}
	let newId = '';
	ctx.undo.structural({ caret: { id, offset } }, () => {
		// `setText` sanitises both halves; the block's observer then re-syncs its DOM from the stored
		// head, so the screen never shows more than the model holds.
		model.setText(id, head);
		const ids = model.insert(anchor, [{ type, html: piece, indent }]);
		newId = ids[0] ?? '';
	});
	if (newId !== '') ctx.nav.focus(newId, 0);
	return true;
}

function onBackspace(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): boolean {
	const { model, id, el } = ctx;
	if (!caretAtStart(el)) return false; // offidia :192 — the browser shortens the line or the selection
	const empty = (el.textContent ?? '') === '';
	if (v.type === 'code') {
		if (!empty) return false; // offidia :194 — code with text keeps its own Backspace
		event.preventDefault();
		structural(ctx, () => model.convert(id, 'p'), id, 0);
		return true;
	}
	event.preventDefault();
	// offidia :200-201 — a rich row gives up its type first, then its indent.
	if (v.type !== 'p') {
		structural(ctx, () => model.convert(id, 'p'), id, 0);
		return true;
	}
	if (model.canShift(id, -1)) {
		structural(ctx, () => model.shiftIndent(id, -1), id, 0);
		return true;
	}
	const prev = ctx.nav.neighbor(id, -1);
	if (prev === undefined) {
		// offidia :203-207 — the first row: an empty one leaves the page, and the caret goes to the
		// title's end either way.
		if (empty && model.blocks().length > 1) structural(ctx, () => model.remove([id]), 'title', 'end');
		else ctx.nav.focus('title', 'end');
		return true;
	}
	const pv = model.block(prev);
	if (pv === undefined) return true;
	if (apart(model, id, prev)) {
		// a column's border (D-049): nothing joins across it; the caret goes to the end of the block before, and an
		// empty block of a column goes on the way, its column with it when it was the last
		const key = targetEditable(ctx.nav, id, -1)?.dataset.edit ?? 'title';
		if (empty && emptyInColumn(model, id)) structural(ctx, () => model.remove([id]), key, 'end');
		else ctx.nav.focus(key, 'end');
		return true;
	}
	if (SELECTED_FIRST.has(pv.type) || diagramOnly(pv)) {
		// offidia edit-keys.js:209-213 — one of offidia's registered kinds above (a table, a table of contents) is
		// selected, not deleted: a second Backspace deletes it. An empty row with no children goes first, in its
		// own step — unless it is the page's last row: that one stays, so a line to write on stays under the block.
		const end = model.subtreeEnd(id);
		if (empty && end === model.index(id) + 1 && end < model.blocks().length) {
			ctx.undo.structural({ caret: { id, offset: 0 } }, () => model.remove([id]));
		}
		ctx.nav.selection?.select([prev]);
		return true;
	}
	if (!TEXT_TYPES.has(pv.type) && pv.type !== 'code') {
		// offidia :214 — a divider or a card above is what Backspace removes; the row and caret stay.
		structural(ctx, () => model.remove([prev]), id, 0);
		return true;
	}
	if (pv.type === 'code') {
		// offidia :216-220 — an empty row over code joins its end by disappearing; a written one only
		// moves there, nothing merges (code takes no rich tail).
		if (empty) structural(ctx, () => model.remove([id]), prev, 'end');
		else ctx.nav.focus(prev, 'end');
		return true;
	}
	// offidia :221-222 — merge upward, and the caret sits where the two texts meet: the previous row's
	// old length, measured from its editable before the change (looked up under the editor's root,
	// the same door `EditorNav.focus` walks).
	const prevEl = ctx.nav.el(prev);
	const at = prevEl?.textContent?.length ?? 0;
	structural(ctx, () => {
		model.setText(prev, (pv.html ?? '') + (v.html ?? ''));
		model.remove([id]);
	}, prev, at);
	return true;
}

function onDelete(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): boolean {
	const { model, id, el } = ctx;
	// offidia :227 — only at the very end, and code never merges forward; a break after the caret is
	// `caretAtEnd`'s own "no" and the browser deletes it.
	if (v.type === 'code' || !caretAtEnd(el)) return false;
	const next = ctx.nav.neighbor(id, 1);
	if (next === undefined) return false;
	const nv = model.block(next);
	if (nv === undefined) return false;
	if (apart(model, id, next)) {
		// a column's border (D-049): nothing joins across it and the caret stays; an empty block of the column after
		// goes, its column with it when it was the last
		event.preventDefault();
		if (emptyInColumn(model, next)) structural(ctx, () => model.remove([next]), id, caretOffset(el));
		return true;
	}
	// a diagram shown alone is selected as one of offidia's registered kinds is (D-048)
	const selects = SELECTED_FIRST.has(nv.type) || diagramOnly(nv);
	if (nv.type === 'code' && !selects) return false; // offidia :235 — code is not pulled into a text row by Delete
	event.preventDefault();
	if (selects) {
		// offidia :234-235 — one of offidia's registered kinds below (a table, a table of contents) is selected,
		// not deleted; the text stays.
		ctx.nav.selection?.select([next]);
		return true;
	}
	const offset = caretOffset(el);
	if (!TEXT_TYPES.has(nv.type)) {
		// offidia :235 — the divider below is what goes; the caret stays.
		structural(ctx, () => model.remove([next]), id, offset);
		return true;
	}
	// offidia :236 — the next row's text moves into this one, the caret unmoved.
	structural(ctx, () => {
		model.setText(id, (v.html ?? '') + (nv.html ?? ''));
		model.remove([next]);
	}, id, offset);
	return true;
}

/**
 * Put `s` (plus, with `withIndent`, the current line's leading spaces and tabs up to the caret) in place of
 * the code selection, as offidia's `codeInsert` (code-highlight.js:145-165) does: the text and the caret
 * are written here, not left to the browser, which would break the lines into `<br>`s and `<div>`s — the
 * code DOM stays one text node, so every caret offset counts a newline as the character it is stored
 * as. The step is typing, anchored at the caret from before the insert.
 */
function codeInsert(ctx: KeyCtx, s: string, withIndent: boolean): void {
	const { undo, id, el } = ctx;
	const text = readCodeText(el);
	const sel = document.getSelection();
	const cur = sel !== null && sel.rangeCount > 0 ? sel.getRangeAt(0) : undefined;
	let x = text.length;
	let y = text.length;
	if (cur !== undefined && el.contains(cur.startContainer) && el.contains(cur.endContainer)) {
		x = Math.min(text.length, codeOffsetAt(el, cur.startContainer, cur.startOffset));
		y = Math.min(text.length, codeOffsetAt(el, cur.endContainer, cur.endOffset));
	}
	const lineStart = text.lastIndexOf('\n', x - 1) + 1;
	const indent = withIndent ? (/^[ \t]*/.exec(text.slice(lineStart, x))?.[0] ?? '') : '';
	const inserted = s + indent;
	const next = text.slice(0, x) + inserted + text.slice(y);
	el.textContent = next;
	setCaret(el, x + inserted.length);
	undo.typing(id, next, { caret: { id, offset: x } });
}

function onTab(ctx: KeyCtx, event: KeyboardEvent, v: BlockView): boolean {
	if (v.type === 'code') {
		// offidia :240 — Tab indents code by hand (two spaces); Shift+Tab does nothing, but the key is
		// swallowed all the same.
		event.preventDefault();
		if (!event.shiftKey) codeInsert(ctx, '  ', false);
		return true;
	}
	const { model, id, el } = ctx;
	event.preventDefault(); // offidia :239 — Tab never leaves the editor
	const offset = caretOffset(el);
	const dir: 1 | -1 = event.shiftKey ? -1 : 1;
	if (model.canShift(id, dir)) structural(ctx, () => model.shiftIndent(id, dir), id, offset);
	return true;
}
