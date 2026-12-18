// Links over one block's editable, from offidia's `startLink` apply (ui-format-toolbar.js:90-119)
// and its link click (import-html-blocks.js:432-441): find the link holding the selection's start
// (`linkAt`), wrap a plain-text range in an `<a href>` (`applyLink`), unwrap it again
// (`removeLink`), and open a href (`openHref`). Both edits are one `undo.structural` step anchored
// at the range's start as a caret, stored through `model.setText` — so only what `safeHref` and the
// sanitiser keep can ever stand, a removal keeps every character, and one Ctrl+Z takes each back.

import { goto } from '$app/navigation';

import type { AssistCtx } from './assist';
import { rangeOf } from './assist';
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
 * Link the characters `from`..`to` (plain-text offsets in `el`) to `href` as one `undo.structural`
 * step anchored at `from` as a caret. `safeHref` speaks first: an address it refuses changes nothing
 * and answers false. An `<a>` already covering exactly that range takes the new href; anything else
 * — a new address, or a range under no such link — the range's contents go into a fresh `<a>` with
 * any `<a>` inside them unwrapped first. Answers true when the page changed.
 */
export function applyLink(ctx: AssistCtx, from: number, to: number, href: string): boolean {
	const { model, undo, id, el } = ctx;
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
		undo.structural({ caret: { id, offset: from } }, () => {
			a.setAttribute('href', safe);
			model.setText(id, el.innerHTML);
		});
		return true;
	}
	undo.structural({ caret: { id, offset: from } }, () => {
		const r = rangeOf(el, from, to);
		const w = document.createElement('a');
		w.setAttribute('href', safe);
		w.append(r.extractContents());
		for (const x of Array.from(w.querySelectorAll('a'))) x.replaceWith(...x.childNodes);
		r.insertNode(w);
		model.setText(id, el.innerHTML);
	});
	return true;
}

/** Unwrap the link `a` (its children kept) as one step anchored at its start; `model.setText`. */
export function removeLink(ctx: AssistCtx, a: HTMLAnchorElement): void {
	const { model, undo, id, el } = ctx;
	if (!el.contains(a)) return;
	const start = startOffset(el, a);
	undo.structural({ caret: { id, offset: start } }, () => {
		a.replaceWith(...a.childNodes);
		model.setText(id, el.innerHTML);
	});
}

/** Open `href`: a page mention (`#p/<id>`) goes to `/p/<id>` in this tab, anything else opens in a
 * new tab, offidia's `location.hash` / `window.open` pair (import-html-blocks.js:438-440). */
export function openHref(href: string): void {
	if (href.startsWith('#p/')) {
		void goto('/p/' + href.slice(3));
		return;
	}
	window.open(href, '_blank', 'noopener,noreferrer');
}
