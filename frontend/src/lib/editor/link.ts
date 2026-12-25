// Links over one block's editable, from offidia's `startLink` apply (ui-format-toolbar.js:90-119)
// and its link click (import-html-blocks.js:432-441): find the link holding the selection's start
// (`linkAt`), wrap a plain-text range in an `<a href>` (`applyLink`), unwrap it again
// (`removeLink`), and open a href (`openHref`). Both edits are one `undo.structural` step anchored
// at the range's start as a caret, stored through `textStep` (the block's text or the cell's) — so only
// what `safeHref` and the sanitiser keep can ever stand, a removal keeps every character, and one Ctrl+Z
// takes each back.

import { goto } from '$app/navigation';

import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

import type { AssistCtx } from './assist';
import { rangeOf, textStep } from './assist';
import { requestBlockJump } from './block-jump.svelte';
import { blockMentionRef, pastedBlockRef } from './model/block-ref';
import { safeHref } from './model/sanitize';

/** The `<a href>` inside `el` that holds the selection's start (or the caret), or null. */
export function linkAt(el: HTMLElement): HTMLAnchorElement | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return null;
	const n = sel.getRangeAt(0).startContainer;
	const e = n.nodeType === 1 ? (n as Element) : n.parentElement;
	const hit = e?.closest<HTMLAnchorElement>('a[href]') ?? null;
	return hit !== null && hit !== el && el.contains(hit) ? hit : null;
}

/** The plain-text offset of an element's own start inside `el`. */
function startOffset(el: HTMLElement, node: Element): number {
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(node, 0);
	return pre.toString().length;
}

/**
 * Lift the run of siblings `first`..`last` out of the link they stand in, inside `el`: the link splits
 * around them, the words before and after keeping its address (formatting between the link and the run
 * goes with each piece), and a piece left with no characters goes, as does formatting a piece kept with no
 * characters in it (`<b></b>`, as the sanitiser drops it on store). No link around them: nothing. A link never
 * stands inside a link, and a chip put in a link must not carry its address.
 */
export function unnestLink(el: HTMLElement, first: Node, last: Node = first): void {
	const outer = first.parentElement?.closest<HTMLAnchorElement>('a') ?? null;
	if (outer === null || outer === el || !el.contains(outer)) return;
	const tail = document.createRange();
	tail.setStartAfter(last);
	tail.setEnd(outer, outer.childNodes.length);
	const after = tail.extractContents();
	const mid = document.createRange();
	mid.setStartBefore(first);
	mid.setEnd(outer, outer.childNodes.length);
	const middle = mid.extractContents();
	const rest = outer.cloneNode(false) as HTMLAnchorElement;
	rest.append(after);
	outer.after(middle, rest);
	for (const piece of [outer, rest]) {
		// innermost first, so a shell holding only emptied shells goes too; a `<br>` is no shell
		for (const one of Array.from(piece.querySelectorAll('*')).reverse()) {
			if (one.localName !== 'br' && one.textContent === '' && one.querySelector('br') === null) one.remove();
		}
	}
	if (rest.textContent === '') rest.remove();
	if (outer.textContent === '') outer.remove();
}

/**
 * Link the characters `from`..`to` (plain-text offsets in `el`) to `href` as one `undo.structural`
 * step anchored at `from` as a caret. `safeHref` speaks first: an address it refuses changes nothing
 * and answers false. An `<a>` already covering exactly that range takes the new href; anything else
 * — a new address, or a range under no such link — the range's contents go into a fresh `<a>` with
 * any `<a>` inside them unwrapped first, and a link the range stands wholly inside splits around it
 * (`unnestLink`). Answers true when the page changed.
 */
export function applyLink(ctx: AssistCtx, from: number, to: number, href: string): boolean {
	const { el } = ctx;
	const safe = safeHref(href);
	if (safe === undefined || to <= from) return false;
	// the exact-covering link keeps its identity (and its `data-page`, which the sanitiser re-checks
	// against the new href); only its address changes
	for (const a of el.querySelectorAll<HTMLAnchorElement>('a[href]')) {
		const start = startOffset(el, a);
		const inner = document.createRange();
		inner.selectNodeContents(a);
		if (start !== from || start + inner.toString().length !== to) continue;
		if (a.getAttribute('href') === safe) return false; // the address it already carries
		return textStep(ctx, from, () => {
			a.setAttribute('href', safe);
		});
	}
	return textStep(ctx, from, () => {
		const r = rangeOf(el, from, to);
		const w = document.createElement('a');
		w.setAttribute('href', safe);
		w.append(r.extractContents());
		for (const x of Array.from(w.querySelectorAll('a'))) x.replaceWith(...x.childNodes);
		r.insertNode(w);
		unnestLink(el, w);
	});
}

/** Unwrap the link `a` (its children kept) as one step anchored at its start, through `textStep`. */
export function removeLink(ctx: AssistCtx, a: HTMLAnchorElement): void {
	const { el } = ctx;
	if (!el.contains(a)) return;
	const start = startOffset(el, a);
	textStep(ctx, start, () => {
		a.replaceWith(...a.childNodes);
	});
}

/** Open `href`: a block mention (`#p/<page>/b/<block>`) asks the jump to its block first — so the same address
 * twice still jumps, the hash not changing — then goes to `/p/<page>#<block>` in this tab (D-034); a page mention
 * (`#p/<id>`) goes to `/p/<id>` in this tab; anything else opens in a new tab, offidia's `location.hash` /
 * `window.open` pair (import-html-blocks.js:438-440). An address in the mention's shape that names no page (`#p/`,
 * or a further `/` in it: a block that is no id) goes nowhere, and the toast says so in the chip's own words.
 *
 * A web address of a page or a block of this workspace — this tab's origin, then `/p/<page>`, or `/p/<page>#<block>`
 * with a block that is an id — goes there in this tab as the mention does (a pasted *Copy as Markdown* writes
 * mentions so). Any other path of this origin is any other link. With `newTab`, a Ctrl/⌘+click, whatever the link
 * leads to opens in a new tab. */
export function openHref(href: string, opts: { newTab?: boolean } = {}): void {
	const own = opts.newTab === true ? null : ownPagePath(href);
	if (own !== null) {
		if (own.blockId !== null) requestBlockJump(own.pageId, own.blockId);
		void goto(own.blockId === null ? `/p/${own.pageId}` : `/p/${own.pageId}#${own.blockId}`);
		return;
	}
	const block = blockMentionRef(href);
	if (block !== null) {
		const path = `/p/${block.pageId}#${block.blockId}`;
		if (opts.newTab === true) {
			window.open(path, '_blank', 'noopener');
			return;
		}
		// A block mention: the jump is asked first, so the same address twice still jumps (the hash would not change).
		requestBlockJump(block.pageId, block.blockId);
		void goto(path);
		return;
	}
	if (href.startsWith('#p/')) {
		const page = href.slice(3);
		if (page === '' || page.includes('/')) {
			toast(page.includes('/b/') ? m.block_mention_missing() : m.mention_missing());
			return;
		}
		if (opts.newTab === true) window.open('/p/' + page, '_blank', 'noopener');
		else void goto('/p/' + page);
		return;
	}
	window.open(href, '_blank', 'noopener,noreferrer');
}

/** The page, and the block, that a web address of this workspace names (`<origin>/p/<page>`, or `…#<block>` with
 * a block that is an id), or null for anything else. */
function ownPagePath(href: string): { pageId: string; blockId: string | null } | null {
	const prefix = location.origin + '/p/';
	if (!href.startsWith(prefix)) return null;
	const rest = href.slice(prefix.length);
	if (/^[^/?#]+$/.test(rest)) return { pageId: rest, blockId: null };
	const ref = pastedBlockRef(href, location.origin);
	return ref === null ? null : { pageId: ref.pageId, blockId: ref.blockId };
}
