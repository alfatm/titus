// The format bar over a selection (offidia's ui-format-toolbar.js): when it shows and where it
// stands (`update` and `place`, offidia's `updateFmt` :43-51 and :84-88), and the actions its
// buttons run. `FormatBar.svelte` is the bar itself, mounted once by `PageEditor` unless the editor
// is readonly. `linkOpen` is the field the LK1 lane's link input keeps — while it stands the bar
// hides (offidia's `fmtLink` check, :44) — and this lane never sets it.

import { planTurn, runPlan } from './block-actions';
import type { ActionCtx } from './block-actions';
import { turnRows } from './block-menu';
import { caretOffset } from './caret';
import { colorEntries } from './color';
import { applyInlineColor } from './inline-color';
import { kindOf } from './kinds';
import type { SlashKind } from './kinds';
import type { PageModel } from './model/page';
import type { PageUndo, Restore } from './model/undo';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { EditorNav } from './nav';
import { openMenu } from '#lib/ui/menu-state.svelte';
import { insideTag, toggleInline } from './assist';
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
	/** The block the selection stands in: its id (the row's `data-id`) and the `.txt` to act on. */
	id = $state('');
	el = $state.raw<HTMLElement | null>(null);
	/** The current kind, and whether the block turns into another kind: rich text only, never a
	 * captioned one (offidia's `turnable`, :66). */
	kind = $state<SlashKind | undefined>(undefined);
	turnable = $state(false);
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
	/** Where the bar stands, once `place` has measured it. */
	left = $state(0);
	top = $state(0);
	/** The selection's box at the last recompute, in viewport coordinates; `place` centres over it. */
	anchor = $state.raw<DOMRect | null>(null);
	/** Whether the link input stands (offidia's `fmtLink`): LK1's field, always false in this lane. */
	linkOpen = false;

	/** offidia's `updateFmt` (:43-51): show only over a real selection whose both ends sit inside one
	 * rich-text or captioned block's editable of this editor, with a box to stand over; hide
	 * otherwise. The title has no `.txt` and a code block is no text type, so neither ever qualifies. */
	update(host: BarHost): void {
		const sel = document.getSelection();
		if (this.linkOpen || sel === null || sel.rangeCount === 0 || sel.isCollapsed) return this.hide();
		const r = sel.getRangeAt(0);
		const n = r.commonAncestorContainer;
		const txt = (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest<HTMLDivElement>('.txt') ?? null;
		if (txt === null || host.blocks === null || !host.blocks.contains(txt)) return this.hide();
		const id = txt.closest('.blk')?.getAttribute('data-id') ?? '';
		const view = host.model.block(id);
		if (view === undefined || view.type === 'code' || (!TEXT_TYPES.has(view.type) && !CAPTIONED.has(view.type)))
			return this.hide();
		const rect = r.getBoundingClientRect();
		if (!rect.width && !rect.height) return this.hide();
		this.id = id;
		this.el = txt;
		this.anchor = rect;
		this.turnable = TEXT_TYPES.has(view.type);
		this.kind = this.turnable ? kindOf(view) : undefined;
		this.bold = document.queryCommandState('bold');
		this.italic = document.queryCommandState('italic');
		this.underline = document.queryCommandState('underline');
		this.strike = insideTag(txt, 's') !== null;
		this.code = insideTag(txt, 'code') !== null;
		this.mark = insideTag(txt, 'mark') !== null;
		this.colored = insideTag(txt, 'span[data-color]') !== null;
		this.visible = true;
	}

	/** Hide: a selection meeting no condition (offidia's `hideFmt`). */
	private hide(): void {
		this.visible = false;
		this.el = null;
		this.anchor = null;
	}

	/** Forget the last selection: the state is module-wide, so a fresh editor starts with no bar. */
	clear(): void {
		this.hide();
		this.id = '';
		this.kind = undefined;
		this.turnable = false;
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
	}
}

export const bar = new FormatBar();

/** The `AssistCtx` over the bar's target block, null when no block stands under it. */
export function barCtx(host: BarHost): AssistCtx | null {
	const el = bar.el;
	if (el === null) return null;
	return { model: host.model, undo: host.undo, nav: host.nav, id: bar.id, el };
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
