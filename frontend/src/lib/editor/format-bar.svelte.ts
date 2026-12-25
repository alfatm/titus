// The format bar over a selection (offidia's ui-format-toolbar.js): when it shows and where it
// stands (`update` and `place`, offidia's `updateFmt` :43-51 and :84-88), and the actions its
// buttons run. It stands over a selection in a rich-text block, a caption, or a table cell (D-031);
// over a cell it has no *Turn into*. `FormatBar.svelte` is the bar itself, mounted once by
// `PageEditor` unless the editor is readonly. `linkOpen` is the field the link input stands under (offidia's `fmtLink` check, :44):
// while it does the bar keeps its place over the selection and shows the address field instead of
// its buttons; `startLink` raises it and `finishLink` / `cancelLink` put it down. Over a rich-text block or a cell,
// never a caption, it offers a comment on the selected words (`commentable`, `startTextComment`; D-035).

import { planTurn, runPlan } from './block-actions';
import type { ActionCtx } from './block-actions';
import { turnRows } from './block-menu';
import { caretOffset } from './caret';
import { colorEntries } from './color';
import { applyInlineColor } from './inline-color';
import { kindOf } from './kinds';
import type { SlashKind } from './kinds';
import { applyLink, linkAt, removeLink } from './link';
import { texCommand } from './math-chip';
import type { PageModel } from './model/page';
import type { PageUndo, Restore } from './model/undo';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import { selectedText } from './comment-range';
import { safeHref } from './model/sanitize';
import type { EditorNav } from './nav';
import { findScroller } from './rubber';
import * as m from '#lib/paraglide/messages.js';
import { openMenu } from '#lib/ui/menu-state.svelte';
import { toast } from '#lib/ui/toast.svelte';
import { editableCtx, insideTag, rangeOf, textLive, toggleInline } from './assist';
import type { AssistCtx } from './assist';

/** What the bar needs from its editor: the page, its undo, the nav, and the column the blocks stand
 * in (the target editable must sit inside it — offidia's `ui.page.contains`, :17). */
export interface BarHost {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
	blocks: HTMLElement | null;
}

class FormatBar {
	/** Whether the bar shows over the current selection. */
	visible = $state(false);
	/** The block the selection stands in — for a cell, its table: its id (the row's `data-id`) and the
	 * `.txt` to act on. */
	id = $state('');
	el = $state.raw<HTMLElement | null>(null);
	/** The current kind, and whether the block turns into another kind: rich text only, never a
	 * captioned one (offidia's `turnable`, :66). */
	kind = $state<SlashKind | undefined>(undefined);
	turnable = $state(false);
	/** Whether the bar stands over text a comment on selected words can be about: a rich text block or a cell, never a
	 * caption (D-035). */
	commentable = $state(false);
	/** The buttons' active states from the last recompute: B, I and U ask the document (offidia's
	 * `queryCommandState`, :71-73), the rest the tags around the selection (offidia's `insideTag`,
	 * :74-81 — S with `strikeThrough` here being Titus's `s`, as Ctrl+Shift+S is). */
	bold = $state(false);
	italic = $state(false);
	underline = $state(false);
	strike = $state(false);
	code = $state(false);
	mark = $state(false);
	colored = $state(false);
	link = $state(false);
	/** Where the bar stands, once `place` has measured it. */
	left = $state(0);
	top = $state(0);
	/** The selection's box at the last recompute, in viewport coordinates; `place` centres over it. */
	anchor = $state.raw<DOMRect | null>(null);
	/** The box `place` last stood the bar over: until it is the current `anchor` the bar is laid out but not seen,
	 * so a fresh selection never shows it one frame at its old place. */
	placed = $state.raw<DOMRect | null>(null);
	/** Escape put the bar away: nothing but the next selection change (`update`) brings it back. */
	private dismissed = false;
	/** Whether the link input stands (offidia's `fmtLink`, :44): while it does, the bar keeps its
	 * place over the selection and shows the address field instead of its buttons. */
	linkOpen = $state(false);
	/** What the standing field works on — plain fields, read only while `linkOpen` stands: the
	 * block's plain-text range, the link around its start, and the href the field starts with. */
	linkFrom = 0;
	linkTo = 0;
	linkTag: HTMLAnchorElement | null = null;
	linkHref = '';

	/** offidia's `updateFmt` (:43-51): show only over a real selection whose both ends sit inside one
	 * editable of this editor — a rich-text or captioned block's, or a table cell's (D-031) — with a box
	 * to stand over; hide otherwise. The title has no `.txt` and a code block is no text type, so neither
	 * ever qualifies. Over a cell the bar has no *Turn into* (offidia's `turnable`, :66-78: a cell is no
	 * block). */
	update(host: BarHost): void {
		this.dismissed = false;
		const sel = document.getSelection();
		// A standing input keeps the bar exactly where it stands (offidia's `fmtLink` check, :44):
		// the caret sits in the field now, so there is nothing to recompute and nothing to hide.
		if (this.linkOpen) return;
		if (sel === null || sel.rangeCount === 0 || sel.isCollapsed) return this.hide();
		const r = sel.getRangeAt(0);
		const n = r.commonAncestorContainer;
		const txt = (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest<HTMLDivElement>('.txt') ?? null;
		if (txt === null || host.blocks === null || !host.blocks.contains(txt)) return this.hide();
		const ctx = editableCtx(host, txt);
		if (ctx === null || !barStands(host.model, ctx)) return this.hide();
		const rect = r.getBoundingClientRect();
		if (!rect.width && !rect.height) return this.hide();
		if (!inView(host.blocks, rect)) return this.hide(); // scrolled out of the editor's view
		// a cell has no block view of its own: no kind, and nothing to turn
		const view = ctx.cell === undefined ? host.model.block(ctx.id) : undefined;
		this.id = ctx.id;
		this.el = txt;
		this.anchor = rect;
		this.turnable = view !== undefined && TEXT_TYPES.has(view.type);
		this.kind = view !== undefined && this.turnable ? kindOf(view) : undefined;
		this.commentable = ctx.cell !== undefined || this.turnable;
		this.bold = document.queryCommandState('bold');
		this.italic = document.queryCommandState('italic');
		this.underline = document.queryCommandState('underline');
		this.strike = insideTag(txt, 's') !== null;
		this.code = insideTag(txt, 'code') !== null;
		this.mark = insideTag(txt, 'mark') !== null;
		this.colored = insideTag(txt, 'span[data-color]') !== null;
		this.link = insideTag(txt, 'a') !== null;
		this.visible = true;
	}

	/** The page scrolled, the window changed size, or the text under the bar changed (a peer's edit, a menu's pick
	 * that left the selection alone): the bar recomputes over the same selection — its place, its buttons, hidden
	 * while the words stand out of view. A standing link field only follows its words and is never hidden: the address
	 * typed in it stays. A bar Escape put away stays away. */
	refresh(host: BarHost): void {
		if (this.dismissed) return;
		if (!this.linkOpen) return this.update(host);
		const el = this.el;
		if (el === null || !el.isConnected) return;
		const rect = rangeOf(el, this.linkFrom, this.linkTo).getBoundingClientRect();
		if (rect.width || rect.height) this.anchor = rect;
	}

	/** Escape, wherever the focus is (offidia's events.js:67): the bar goes until the selection changes. */
	dismiss(): void {
		this.hide();
		this.dismissed = true;
	}

	/** Hide: a selection meeting no condition (offidia's `hideFmt`). */
	private hide(): void {
		this.visible = false;
		this.el = null;
		this.anchor = null;
	}

	/** Forget the last selection: the state is module-wide, so a fresh editor starts with no bar —
	 * and no link input standing over the old one. */
	clear(): void {
		this.hide();
		this.id = '';
		this.kind = undefined;
		this.turnable = false;
		this.commentable = false;
		this.linkOpen = false;
		this.linkTag = null;
	}

	/** offidia's placement (:84-88): centred over the selection's box, 8 px above it, below it when
	 * that would sit under 8 px from the top; `left` clamped to the window's edges. */
	place(width: number, height: number): void {
		const rect = this.anchor;
		if (rect === null) return;
		let y = rect.top - height - 8;
		if (y < 8) y = rect.bottom + 8;
		this.left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
		this.top = y;
		this.placed = rect;
	}
}

export const bar = new FormatBar();

/** Whether `rect` (viewport coordinates) stands at least partly inside the visible box of the scroller the editor's
 * column `blocks` scrolls in — the viewport when the document itself scrolls. */
function inView(blocks: HTMLElement | null, rect: DOMRect): boolean {
	if (blocks === null) return true;
	const sc = findScroller(blocks);
	const own = sc !== document.scrollingElement && sc !== document.documentElement;
	const box = own ? sc.getBoundingClientRect() : null;
	const top = Math.max(0, box?.top ?? 0);
	const bottom = Math.min(window.innerHeight, box?.bottom ?? window.innerHeight);
	return rect.bottom > top && rect.top < bottom;
}

/** Whether the bar may stand over the editable of `ctx`: a cell whose table, row and column still stand
 * (`textLive`), or a rich-text or captioned block that is not code. */
function barStands(model: PageModel, ctx: AssistCtx): boolean {
	if (ctx.cell !== undefined) return textLive(ctx);
	const view = model.block(ctx.id);
	return view !== undefined && view.type !== 'code' && (TEXT_TYPES.has(view.type) || CAPTIONED.has(view.type));
}

/** The `AssistCtx` over the bar's target editable (a block's, or a table cell's), null when none stands
 * under it. */
export function barCtx(host: BarHost): AssistCtx | null {
	return bar.el === null ? null : editableCtx(host, bar.el);
}

/** offidia's `exec` (:64): the native command — the same input Ctrl+B and friends give the block —
 * then the recompute (the active states follow the new text). */
export function runWordCommand(host: BarHost, command: 'bold' | 'italic' | 'underline'): void {
	document.execCommand(command);
	bar.update(host);
}

/** S, Code and Highlight (offidia's `toggleInline` calls, :75-76): Titus's own toggle —
 * Ctrl+Shift+S's, Ctrl+E's and Ctrl+Shift+H's path — then the recompute. */
export function runInlineToggle(host: BarHost, tag: 's' | 'code' | 'mark'): void {
	const ctx = barCtx(host);
	if (ctx === null) return;
	toggleInline(ctx, tag);
	bar.update(host);
}

/** √x (offidia's `inlineMathCommand` button, D-040): Ctrl+Shift+E's path over the bar's editable — the selected words
 * become an equation and its editor opens, or the equation selected opens — then the bar goes, as the editor stands
 * where it stood. */
export function runTex(host: BarHost): void {
	const ctx = barCtx(host);
	if (ctx === null) return;
	texCommand(ctx);
	bar.update(host);
}

/** The *Turn into* menu under `anchor` (offidia's `openTurnMenu` call, :69): `turnRows` over the
 * block's own kind, each running `planTurn` for that one block as one step with the selection's
 * start as a caret — exactly as `blockMenuEntries` runs a turn. */
export function openTurnMenu(host: BarHost, anchor: HTMLElement): void {
	const ctx = barCtx(host);
	if (ctx === null) return;
	const actx: ActionCtx = { model: host.model, undo: host.undo, nav: host.nav };
	const before: Restore = { caret: { id: bar.id, offset: caretOffset(ctx.el) } };
	openMenu(
		anchor,
		turnRows(bar.kind, (kind) => {
			const plan = planTurn(actx, [bar.id], kind);
			if (plan !== null) runPlan(actx, before, plan);
		}).map((row) => row.item),
		{ keyboard: true }
	);
}

/** The *Colour* menu under `anchor` (offidia's colour button, :81-82): `colorEntries` over the
 * selection, each pick one `applyInlineColor`. */
export function openColorMenu(host: BarHost, anchor: HTMLElement): void {
	const ctx = barCtx(host);
	if (ctx === null) return;
	openMenu(anchor, colorEntries((color) => applyInlineColor(ctx, color)), { keyboard: true });
}

/** Put the selection back over the plain-text characters `from..to` of the bar's editable (offidia's
 * `back`, :100). */
function putBack(el: HTMLElement, from: number, to: number): void {
	const sel = document.getSelection();
	if (sel === null) return;
	sel.removeAllRanges();
	sel.addRange(rangeOf(el, from, to));
}

/**
 * offidia's `startLink` (:90-119): stand the bar's address field over the selection. With a
 * non-collapsed selection in a rich-text or captioned block, or a table cell, of this editor,
 * remember the block (for a cell, its table), the selection's plain-text range and the link around
 * its start (if any); with a collapsed caret inside a link, the link's characters are selected first and the same happens. Nothing otherwise. The bar
 * stands over the selection as it already stood; `linkOpen` keeps it there (offidia's `fmtLink`).
 */
export function startLink(host: BarHost): boolean {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0 || host.blocks === null) return false;
	let r = sel.getRangeAt(0);
	const n = r.startContainer;
	const e = n.nodeType === 1 ? (n as Element) : n.parentElement;
	const txt = e?.closest<HTMLDivElement>('.txt') ?? null;
	if (txt === null || !host.blocks.contains(txt)) return false;
	const ctx = editableCtx(host, txt);
	if (ctx === null || !barStands(host.model, ctx)) return false;
	const link = linkAt(txt);
	if (r.collapsed) {
		if (link === null) return false; // a bare caret outside a link: nothing to ask an address for
		const over = document.createRange();
		over.selectNodeContents(link);
		if (over.toString() === '') return false; // a link with no characters of its own
		sel.removeAllRanges();
		sel.addRange(over);
		r = sel.getRangeAt(0);
	}
	const pre = document.createRange();
	pre.selectNodeContents(txt);
	pre.setEnd(r.startContainer, r.startOffset);
	const from = pre.toString().length;
	pre.setEnd(r.endContainer, r.endOffset);
	const to = pre.toString().length;
	if (to <= from) return false;
	bar.id = ctx.id;
	bar.el = txt;
	bar.linkFrom = from;
	bar.linkTo = to;
	bar.linkTag = link;
	bar.linkHref = link?.getAttribute('href') ?? '';
	bar.link = link !== null;
	bar.anchor = r.getBoundingClientRect();
	bar.visible = true;
	bar.linkOpen = true;
	return true;
}

/**
 * Enter or *Apply* on the standing field (offidia's `apply`, :101-110): an empty address removes the
 * remembered link; anything else `applyLink`s the range. An address `safeHref` refuses is answered
 * with the word *That address cannot be a link* and the field stays as it stood. The selection goes
 * back over the same characters and the bar recomputes.
 */
export function finishLink(host: BarHost, raw: string): void {
	const el = bar.el;
	const ctx = barCtx(host);
	if (el === null || ctx === null) {
		bar.linkOpen = false;
		return;
	}
	const value = raw.trim();
	if (value === '') {
		const a = bar.linkTag;
		if (a !== null && el.contains(a)) removeLink(ctx, a);
	} else if (!applyLink(ctx, bar.linkFrom, bar.linkTo, value) && safeHref(value) === undefined) {
		toast(m.link_unsafe());
		return; // the field keeps its place and its text
	}
	bar.linkOpen = false;
	bar.linkTag = null;
	putBack(el, bar.linkFrom, bar.linkTo);
	bar.update(host);
}

/** Escape on the standing field (offidia's `Escape`, :112): the field goes, the selection goes back,
 * nothing changed. */
export function cancelLink(host: BarHost): void {
	const el = bar.el;
	bar.linkOpen = false;
	bar.linkTag = null;
	if (el !== null) putBack(el, bar.linkFrom, bar.linkTo);
	bar.update(host);
}

/** The bar's 💬 (D-035): a comment on the selected words, the bar gone while it is written (`nav.comments.openText`);
 * nothing when the selection is no such text. */
export function startTextComment(host: BarHost): void {
	const picked = selectedText(host);
	if (picked === null) return;
	host.nav.comments?.openText(picked);
}
