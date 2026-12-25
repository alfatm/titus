// offidia's block mention (ui-block-menu.js:85-127, D-034): a pasted address of a block of this workspace becomes
// `<a href="#p/P/b/B" data-page="P" data-block="B">label</a>` and one space, the caret after it — one step.
//
// The address is the clipboard's whole plain text: *Copy link to block*'s `<origin>/p/P#B` of this very origin, or
// the stored form `#p/P/b/B`; its page must stand in the tree. The label is the block's text when the block is on
// the open page, else its text as the server's index last answered (`PageOps.block`), else the fallback; the chip shows
// the live text as soon as an answer comes (`mention-chip.ts`).

import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { editKey, rangeOf, textStep } from './assist';
import type { AssistCtx } from './assist';
import { datesInWords } from './date-text';
import { unnestLink } from './link';
import { blockMentionHref, pastedBlockRef } from './model/block-ref';
import { htmlToText } from './model/sanitize';
import { PLAIN_TYPES } from './model/schema';
import type { BlockView } from './model/schema';
import type { MentionPage } from './page-ops';

/** The longest label, in characters, before it is cut (offidia's `blockLabel`). */
const LABEL_MAX = 60;

/** `text` cut as a label: whitespace folded, trimmed, 60 characters and `…`, empty → the fallback. */
export function labelOf(text: string): string {
	const folded = text.replace(/\s+/g, ' ').trim();
	if (folded === '') return m.block_mention_fallback();
	const chars = Array.from(folded); // by code point: a cut never splits an emoji's pair
	return chars.length > LABEL_MAX ? chars.slice(0, LABEL_MAX).join('') + '…' : folded;
}

/** A text the server's index answered, cut as a label (`labelOf`), each stored date in it said in the reader's words
 * (`datesInWords`): what a block chip shows of a block that stands. */
export function indexLabel(text: string): string {
	return labelOf(datesInWords(text, new Date(), getLocale()));
}

/** offidia's `blockLabel`: a page block's page title (`m.editor_ph_title()` while untitled, `pages` the tree's
 * answer), else the block's plain text (a code block's or an equation block's own text); whitespace runs folded to one
 * space, trimmed; past 60 characters its first 60 and `…`; empty → `m.block_mention_fallback()`. */
export function blockLabel(view: BlockView, pages: MentionPage[] | undefined): string {
	if (view.type === 'page') {
		const page = pages?.find((one) => one.id === view.page);
		if (page !== undefined) return labelOf(page.title === '' ? m.editor_ph_title() : page.title);
	}
	return labelOf(PLAIN_TYPES.has(view.type) ? (view.text ?? '') : htmlToText(view.html ?? ''));
}

/** The plain-text offset of the point (`node`, `offset`) inside `el`, measured as `link.ts`'s `startOffset` does:
 * a range from the editable's start. */
function offsetIn(el: HTMLElement, node: Node, offset: number): number {
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(node, offset);
	return pre.toString().length;
}

/** A paste into the rich editable of `ctx` whose plain text is a block address of this workspace
 * (`pastedBlockRef(text, location.origin)`) and whose page the tree holds (`ctx.nav.ops?.pages()`): prevents the
 * event, and one `textStep` anchored at the selection's start deletes the selection and puts the chip and one space
 * there, splitting a link they land in (`unnestLink`); the caret after the space (`nav.focus(editKey(ctx),
 * start + label.length + 1)`). The label: the open page's own block (`ref.pageId === ctx.nav.pageId` and `ctx.model.block(ref.blockId)` stands) → `blockLabel`; else
 * another page's block whose cached answer (`ctx.nav.ops?.block`) is `live` → `labelOf` its text; else
 * `m.block_mention_fallback()` — asking queues the answer, so the chip turns live soon after. True when it took the
 * paste; false leaves the event untouched. */
export function pasteBlockMention(ctx: AssistCtx, event: ClipboardEvent): boolean {
	const { model, nav, el } = ctx;
	const dt = event.clipboardData;
	if (dt === null) return false;
	const ref = pastedBlockRef(dt.getData('text/plain'), location.origin);
	if (ref === null) return false;
	const pages = nav.ops?.pages();
	if (pages === undefined || !pages.some((one) => one.id === ref.pageId)) return false;
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return false;
	const r = sel.getRangeAt(0);
	if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return false;
	const start = offsetIn(el, r.startContainer, r.startOffset);
	const end = offsetIn(el, r.endContainer, r.endOffset);
	const own = ref.pageId === nav.pageId ? model.block(ref.blockId) : undefined;
	const known = own === undefined ? nav.ops?.block?.(ref.pageId, ref.blockId) : undefined;
	const label =
		own !== undefined
			? blockLabel(own, pages)
			: known?.state === 'live'
				? labelOf(known.text)
				: m.block_mention_fallback();
	event.preventDefault();
	const stepped = textStep(ctx, start, () => {
		const cut = rangeOf(el, start, end);
		cut.deleteContents();
		const a = document.createElement('a');
		a.setAttribute('href', blockMentionHref(ref));
		a.setAttribute('data-page', ref.pageId);
		a.setAttribute('data-block', ref.blockId);
		a.textContent = label;
		const sp = document.createTextNode(' '); // the space the caret stands after (offidia)
		cut.insertNode(sp);
		cut.insertNode(a);
		unnestLink(el, a, sp); // a caret inside a link: the link splits around the chip
	});
	// A cell whose row or column is gone: no step ran, and no caret is placed.
	if (stepped) nav.focus(editKey(ctx), start + label.length + 1);
	return true;
}
