// The keys that split, merge and indent a block: Enter, Backspace, Delete and Tab, ported from offidia's
// `edit-keys.js` (`onEnter` :113-174, `onBackspace` :190-223, `onDelete` :224-237, `onTab` :238-243).
//
// The project's first rule runs through every branch: a split or merge keeps every character — the head
// and tail are read out of the DOM the `verifyShown` check keeps equal to the model — and every
// structural change goes through `PageUndo.structural` anchored at the caret as the keystroke arrived,
// so one key press is one undo step that restores the blocks exactly, caret included.
//
// offidia's Shift+Enter zero-width-space trick for an empty last line (:120-137) is not ported: the
// model would store the ZWSP. A Shift+Enter in a rich block stays the browser's line break.

import { caretAtEnd, caretAtStart, caretOffset, codeOffsetAt, readCodeText, setCaret } from './caret';
import type { PageModel } from './model/page';
import { MAX_INDENT, TEXT_TYPES } from './model/schema';
import type { BlockType, BlockView, NewBlock } from './model/schema';
import type { EditorNav } from './nav';
import type { PageUndo } from './model/undo';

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

/** The kinds a split keeps for its new row (offidia's `nextType` map, edit-keys.js:164 — the toggle's
 * own case never reaches here, the split table answers it). */
const KEEP_TYPE: ReadonlySet<BlockType> = new Set(['bullet', 'number', 'todo']);

/** Whether the block shows a toggle marker: the type, or a heading carrying `toggle` (offidia's
 * `isToggle`, block-registry.js:30). */
function isToggle(v: BlockView): boolean {
	return (
		v.type === 'toggle' || (v.toggle === true && (v.type === 'h1' || v.type === 'h2' || v.type === 'h3'))
	);
}

/** The anchor for a block that leaves `id`'s whole subtree behind: the block at `subtreeEnd`, else the
 * page's end (offidia splices there for a closed toggle, edit-keys.js:169-171). */
function afterSubtreeAnchor(model: PageModel, id: string): { before?: string } {
	const order = model.blocks();
	const next = order[model.subtreeEnd(id)];
	return next === undefined ? {} : { before: next.id };
}

/** One undo step from the caret as it sits now, then the caret to `key` at `at`. The split is the one
 * change that cannot use it: it measures the caret before its extraction sweeps that away. */
function structural(ctx: KeyCtx, change: () => void, key: string, at: number | 'end'): void {
	ctx.undo.structural({ caret: { id: ctx.id, offset: caretOffset(ctx.el) } }, change);
	ctx.nav.focus(key, at);
}

/** Insert one block as one undo step and focus it at 0 (offidia's `commit(..., {focus: [nb.id, 0]})`). */
function insertStep(ctx: KeyCtx, anchor: { before?: string; after?: string }, block: NewBlock): void {
	const before = { caret: { id: ctx.id, offset: caretOffset(ctx.el) } } as const;
	let newId = '';
	ctx.undo.structural(before, () => {
		const ids = ctx.model.insert(anchor, [block]);
		newId = ids[0] ?? '';
	});
	if (newId !== '') ctx.nav.focus(newId, 0);
}

/** Handle a keydown in a block's editable; true when it was handled (and `preventDefault`ed). */
export function blockKeydown(ctx: KeyCtx, event: KeyboardEvent): boolean {
	// offidia :26. Safari sends the composition-commit Enter after `compositionend`, with
	// `isComposing` already false but the `keyCode` still 229: that Enter belongs to the IME, not
	// to a split.
	if (event.isComposing || event.keyCode === 229) return false;
	const v = ctx.model.block(ctx.id);
	if (v === undefined) return false;
	const mod = event.ctrlKey || event.metaKey;
	// offidia :80 — a code block swallows Ctrl/Cmd+B/I/U so the browser cannot bold code. The one
	// modifier case answered here.
	if (v.type === 'code' && mod && !event.altKey && ['b', 'i', 'u'].includes(event.key.toLowerCase())) {
		event.preventDefault();
		return true;
	}
	if (mod || event.altKey) return false; // every other Ctrl/Meta/Alt chord belongs to a later lane
	if (!TEXT_TYPES.has(v.type) && v.type !== 'code') return false;
	switch (event.key) {
		case 'Enter':
			return onEnter(ctx, event, v);
		case 'Backspace':
			return onBackspace(ctx, event, v);
		case 'Delete':
			return onDelete(ctx, event, v);
		case 'Tab':
			return onTab(ctx, event, v);
		default:
			return false;
	}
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
		return true;
	}
	if (event.shiftKey) return false; // the browser's line break stands; the ZWSP trick is not ported
	event.preventDefault();
	const text = el.textContent ?? '';
	// offidia :142-145 — Enter in an empty list item outdents it; at the left margin it becomes a `p`.
	if (LIST_TYPES.has(v.type) && text.trim() === '') {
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
		anchor = afterSubtreeAnchor(model, id);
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
	if (nv.type === 'code') return false; // offidia :235 — code is not pulled into a text row by Delete
	event.preventDefault();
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
