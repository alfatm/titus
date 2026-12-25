// Commented words on the clipboard (D-035). The browser's own copy leaves a comment's mark out when the selection
// stands inside the marked words, and writes their computed styles (the yellow, `white-space`) into what it keeps; its
// own paste would put a copied mark back into a page unasked. So a copy of commented words is written here, and a
// paste whose HTML holds a mark is inserted here, its marks through the page's filter.

import { filterMarks } from './model/comment-marks';
import type { MarkFilter } from './model/comment-marks';
import { sanitizeInline } from './model/sanitize';

/** The text editable around `node`: a block's text or a table cell; null outside one. */
function editableOf(node: Node): HTMLElement | null {
	const el = node instanceof Element ? node : node.parentElement;
	return el?.closest<HTMLElement>('.txt[data-edit]') ?? null;
}

/** The editable `range` lies in when it concerns commented words: not collapsed, both ends inside one block's text or
 * one table cell, and the range touching a mark or standing inside one. Null otherwise: the copy is the browser's. */
export function markedEditable(range: Range): HTMLElement | null {
	if (range.collapsed) return null;
	const el = editableOf(range.startContainer);
	if (el === null || editableOf(range.endContainer) !== el) return null;
	for (const span of el.querySelectorAll('span[data-comment]')) {
		if (range.intersectsNode(span)) return el;
	}
	return null;
}

/** The HTML of `range` inside the editable `el`: its contents wrapped in shallow copies of their inline ancestors up
 * to `el` (the mark the words stand in, a bold, a link, a colour), sanitised, so no computed style, light or
 * decoration goes with it. */
export function rangeHtml(el: HTMLElement, range: Range): string {
	const box = document.createElement('div');
	box.append(range.cloneContents());
	const common = range.commonAncestorContainer;
	let at: Node | null = common instanceof Element ? common : common.parentNode;
	while (at !== null && at !== el && el.contains(at)) {
		const shell = at.cloneNode(false) as Element;
		shell.append(...box.childNodes);
		box.append(shell);
		at = at.parentNode;
	}
	return sanitizeInline(box.innerHTML);
}

/** What a paste of the clipboard's `html` types at the caret, its marks through `keep` (none kept without it). */
export function markedPaste(html: string, keep: MarkFilter | undefined): string {
	return filterMarks(sanitizeInline(html), keep);
}
