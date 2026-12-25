// The arrows that leave a block, ported from offidia's `arrowNav` and `arrowLR` (`edit-keys.js:244-262`)
// with `onEdgeLine`, `caretRect` and `focusAtX` (`core-caret.js:61-100`): ↑/↓ step to the editable above
// or below when the caret sits on the block's first or last visual line, keeping its horizontal position — where
// columns stand side by side, within the column and past the row of columns (D-049);
// ←/→ leave a collapsed caret at the text's start or end to the editable before or after. The page's
// editables are walked through `EditorNav` — a divider, an image, a diagram shown alone (D-048) or a block hidden under
// a closed toggle shows no editable and is passed over, and up past the first block sits the title. Arrows move the caret
// only: they change nothing on the page and record no undo step.

import { caretOffset, codeCaretOffset, readCodeText, setCaret } from './caret';
import type { EditorNav } from './nav';

/** The caret (the selection's start, collapsed) as a rect, offidia's `caretRect`: null when there is
 * nothing to measure. */
export function caretRect(): DOMRect | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return null;
	const r = sel.getRangeAt(0).cloneRange();
	r.collapse(true);
	return r.getClientRects()[0] ?? null;
}

/** The line rects of `el`'s contents, offidia's measure behind `onEdgeLine` and `focusAtX`. */
function contentRects(el: HTMLElement): DOMRectList {
	const all = document.createRange();
	all.selectNodeContents(el);
	return all.getClientRects();
}

/**
 * Whether the caret sits on `el`'s first line (`dir` -1) or last line (`dir` 1) — offidia's `onEdgeLine`,
 * within half a line height of the edge. Unmeasurable (no caret rect, or no content rect) counts as on
 * the edge.
 */
export function onEdgeLine(el: HTMLElement, dir: -1 | 1): boolean {
	const c = caretRect();
	if (c === null) return true;
	const rects = contentRects(el);
	if (rects.length === 0) return true;
	const lh = parseFloat(getComputedStyle(el).lineHeight) || 22;
	return dir < 0 ? c.top - rects[0].top < lh / 2 : rects[rects.length - 1].bottom - c.bottom < lh / 2;
}

/** The editable to land in: walk `nav.neighbor` in `dir` — `up`/`down`: `nav.vertical` first, which crosses
 * columns as they stand (D-049) — until an editable is rendered there; a table's is the cell `nav.tableEntry` picks
 * under the caret's `x`; up past the first block reaches the title. Undefined at the page's end. */
export function targetEditable(
	nav: EditorNav,
	key: string,
	dir: -1 | 1,
	x: number | null = null,
	upDown = false
): HTMLElement | undefined {
	const step = (from: string): string | undefined => {
		const v = upDown ? nav.vertical?.(from, dir, x) : undefined;
		return v === undefined ? nav.neighbor(from, dir) : (v ?? undefined);
	};
	let next = step(key);
	while (next !== undefined) {
		const node = nav.el(next) ?? nav.tableEntry?.(next, dir, x);
		if (node !== undefined) return node;
		next = step(next);
	}
	if (dir === -1) return nav.el('title');
	return undefined;
}

/**
 * Focus `el` with the caret at the old `x` on its last line (`fromBelow`: the caret came up from below)
 * or first line — offidia's `focusAtX`, through `caretPositionFromPoint` (with `caretRangeFromPoint` as
 * the fallback the same call offers). Without an `x`, or when the point lands outside `el`, the caret
 * goes to the end (from below) or to 0.
 */
export function focusAtX(el: HTMLElement, x: number | null, fromBelow: boolean): void {
	el.focus({ preventScroll: true });
	const rects = contentRects(el);
	if (x !== null && rects.length > 0) {
		const line = fromBelow ? rects[rects.length - 1] : rects[0];
		const y = line.top + line.height / 2;
		const pos = caretPositionFromPoint(x, y);
		const rangeFallback = pos === null ? caretRangeFromPoint(x, y) : null;
		const node = pos?.offsetNode ?? rangeFallback?.startContainer;
		const off = pos?.offset ?? rangeFallback?.startOffset ?? 0;
		if (node !== undefined && el.contains(node)) {
			const r = document.createRange();
			r.setStart(node, off);
			r.collapse(true);
			const sel = document.getSelection();
			if (sel !== null) {
				sel.removeAllRanges();
				sel.addRange(r);
			}
			// The focus above keeps the page still; a target below the fold is brought into view here.
			el.scrollIntoView({ block: 'nearest' });
			return;
		}
	}
	setCaret(el, fromBelow ? (el.textContent ?? '').length : 0);
	el.scrollIntoView({ block: 'nearest' });
}

/** `document.caretPositionFromPoint`, where the engine has it (Chromium only from 128, Safari late): an
 * engine without it answers null, and the `caretRangeFromPoint` fallback takes over. */
function caretPositionFromPoint(x: number, y: number): CaretPosition | null {
	const doc = document as Document & {
		caretPositionFromPoint?: (x: number, y: number) => CaretPosition | null;
	};
	const fn = doc.caretPositionFromPoint;
	if (fn === undefined) return null;
	return fn.call(doc, x, y);
}

/** `document.caretRangeFromPoint`, the engine-served form of the point query (Chrome has both). */
function caretRangeFromPoint(x: number, y: number): Range | null {
	const doc = document as Document & {
		caretRangeFromPoint?: (x: number, y: number) => Range | null;
	};
	const fn = doc.caretRangeFromPoint;
	if (fn === undefined) return null;
	return fn.call(doc, x, y);
}

/**
 * ↑/↓ (offidia's `arrowNav`): on the first (↑) or last (↓) visual line of `el`, move the caret to the
 * editable above/below, keeping its horizontal position. True when handled (and preventDefault'ed).
 */
export function arrowVertical(
	nav: EditorNav,
	key: string,
	el: HTMLElement,
	event: KeyboardEvent
): boolean {
	if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
	const up = event.key === 'ArrowUp';
	if (!onEdgeLine(el, up ? -1 : 1)) return false;
	const c = caretRect();
	const target = targetEditable(nav, key, up ? -1 : 1, c !== null ? c.left : null, true);
	if (target === undefined) return false;
	event.preventDefault();
	focusAtX(target, c !== null ? c.left : null, up);
	return true;
}

/**
 * ←/→ (offidia's `arrowLR`): a collapsed caret at offset 0 (←) or at the text's end (→) moves to the
 * end of the editable before / the start of the editable after. True when handled. A code block is
 * measured by `readCodeText`, where every line break is the `\n` it is stored as, so a caret past the
 * last break still counts as at the end.
 */
export function arrowHorizontal(
	nav: EditorNav,
	key: string,
	el: HTMLElement,
	event: KeyboardEvent
): boolean {
	if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
	const sel = document.getSelection();
	if (sel === null || !sel.isCollapsed) return false;
	const left = event.key === 'ArrowLeft';
	const code = el.getAttribute('contenteditable') === 'plaintext-only';
	const off = code ? codeCaretOffset(el) : caretOffset(el);
	const end = code ? readCodeText(el).length : (el.textContent ?? '').length;
	if (off !== (left ? 0 : end)) return false;
	const target = targetEditable(nav, key, left ? -1 : 1);
	if (target === undefined) return false;
	event.preventDefault();
	setCaret(target, left ? (target.textContent ?? '').length : 0);
	return true;
}
