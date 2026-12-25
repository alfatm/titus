// Commented words on the clipboard (D-035). The browser's own copy leaves a comment's mark out when the selection
// stands inside the marked words, and writes their computed styles (the yellow, `white-space`) into what it keeps; its
// own paste would put a copied mark back into a page unasked. So a copy of commented words is written here, inside one
// editable or across several, and a paste or a dropped copy whose HTML holds a mark is inserted here, its marks
// through the page's filter.
//
// Words holding an equation (D-040) are written here too: the browser's own copy would write the drawn formula's
// look, never its stored span. The HTML gets the stored `<span data-tex="">TeX</span>` and the plain text the TeX, the
// equation whole or not at all (`wholeChips`), so a paste inside Titus gives the equation back. So are words holding a
// date (D-044): its stored span, its reminder too, in the HTML, and its stored text in the plain text.

import { filterMarks } from './model/comment-marks';
import type { MarkFilter } from './model/comment-marks';
import { htmlToText, sanitizeInline } from './model/sanitize';

/** The text editable around `node`: a block's text or a table cell; null outside one. */
function editableOf(node: Node): HTMLElement | null {
	const el = node instanceof Element ? node : node.parentElement;
	return el?.closest<HTMLElement>('.txt[data-edit]') ?? null;
}

/** What the copy writes itself: a comment's mark, an equation, or a date. */
const OWN = 'span[data-comment], span[data-tex], span[data-date]';

/** `range` grown to take whole each equation or date one of its ends stands inside: one is copied whole or not at
 * all. `range` itself when neither end does. */
export function wholeChips(range: Range): Range {
	const chipOf = (node: Node): Element | null =>
		(node instanceof Element ? node : node.parentElement)?.closest('span[data-tex], span[data-date]') ?? null;
	const first = chipOf(range.startContainer);
	const last = chipOf(range.endContainer);
	if (first === null && last === null) return range;
	const whole = range.cloneRange();
	if (first !== null) whole.setStartBefore(first);
	if (last !== null) whole.setEndAfter(last);
	return whole;
}

/** The editable `range` lies in when it concerns commented words or an equation: not collapsed, both ends inside one
 * block's text or one table cell, and the range touching a mark or an equation, or standing inside one. Null
 * otherwise: the copy is the browser's. */
export function markedEditable(range: Range): HTMLElement | null {
	if (range.collapsed) return null;
	const el = editableOf(range.startContainer);
	if (el === null || editableOf(range.endContainer) !== el) return null;
	for (const span of el.querySelectorAll(OWN)) {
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

/** `range` cut down to the part of it inside the editable `el`, which it crosses. */
export function partIn(el: HTMLElement, range: Range): Range {
	const part = range.cloneRange();
	if (!el.contains(range.startContainer)) part.setStart(el, 0);
	if (!el.contains(range.endContainer)) part.setEnd(el, el.childNodes.length);
	return part;
}

/** The editables of `root` that can change (blocks' texts, captions, table cells) holding a part of `range`, in page
 * order, when there are several; null otherwise. A read-only one is left out: its words are neither copied by the
 * page's own copy nor cut. */
export function editablesAcross(root: HTMLElement, range: Range): HTMLElement[] | null {
	if (range.collapsed) return null;
	const els = [...root.querySelectorAll<HTMLElement>('.txt[data-edit]')].filter(
		(el) => el.isContentEditable && range.intersectsNode(el) && !partIn(el, range).collapsed
	);
	return els.length < 2 ? null : els;
}

/** `editablesAcross`, when one of those parts touches a comment's mark or an equation. Null otherwise: the copy is
 * `markedEditable`'s, or the browser's. */
export function markedAcross(root: HTMLElement, range: Range): HTMLElement[] | null {
	const els = editablesAcross(root, range);
	if (els === null) return null;
	const touches = (el: HTMLElement): boolean =>
		[...el.querySelectorAll(OWN)].some((span) => range.intersectsNode(span));
	return els.some(touches) ? els : null;
}

/** What a copy of `range` across the editables `els` writes, as the browser's own copy holds it (each editable's text
 * and formatting, a line each) with the marks kept: each part as `rangeHtml` writes it, a paragraph each. */
export function acrossClip(els: readonly HTMLElement[], range: Range): { html: string; text: string } {
	const parts = els.map((el) => rangeHtml(el, partIn(el, range)));
	return { html: parts.map((part) => `<p>${part}</p>`).join(''), text: parts.map(htmlToText).join('\n') };
}

/** Where a drop at the viewport's (`x`, `y`) puts the caret, when that is inside the editable `el`; null otherwise. */
export function dropCaret(el: HTMLElement, x: number, y: number): Range | null {
	const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => CaretPosition | null };
	const pos = doc.caretPositionFromPoint?.(x, y) ?? null;
	let range: Range | null;
	if (pos !== null) {
		range = document.createRange();
		range.setStart(pos.offsetNode, pos.offset);
	} else {
		range = document.caretRangeFromPoint(x, y);
	}
	if (range === null || !el.contains(range.startContainer)) return null;
	range.collapse(true);
	return range;
}

/** The type a drag of the page's own words carries beside their HTML; what it holds names that one drag. */
const OWN_DRAG = 'application/x-titus-words';
/** The drag of words last begun in this tab. */
let ownDrag = '';

/** Name the drag `dt` as this tab's own words, being the selection. */
export function markOwnDrag(dt: DataTransfer): void {
	ownDrag = `${Date.now()}-${Math.random()}`;
	dt.setData(OWN_DRAG, ownDrag);
}

/** Whether `dt` drags the words this tab last began to drag: only then is the selection what a move takes away. A drag
 * from another window or tab, or of a link, leaves whatever is selected here alone. */
export function isOwnDrag(dt: DataTransfer): boolean {
	return ownDrag !== '' && dt.getData(OWN_DRAG) === ownDrag;
}

/** What a paste of the clipboard's `html` types at the caret, its marks through `keep` (none kept without it). */
export function markedPaste(html: string, keep: MarkFilter | undefined): string {
	return filterMarks(sanitizeInline(html), keep);
}
