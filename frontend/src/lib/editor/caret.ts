// The caret inside one editable, as offidia counts it (`core-caret.js:13-48`): offsets are plain-text characters
// within the element, so a `<br>` counts 0 and an entity counts its decoded text (`Range.toString()` concatenates
// text nodes only, and a text node holds entities already decoded). The editor writes and reads every caret
// through these four functions, so the offsets it hands `PageUndo` and the ones it restores are the same kind.

/** The plain-text offset of the caret inside `el`: the characters before the selection's start. 0 when the
 * selection is not inside `el` at all (offidia's `caretOffset`, core-caret.js:13-24). */
export function caretOffset(el: HTMLElement): number {
	const sel = document.getSelection();
	if (!sel || sel.rangeCount === 0) return 0;
	const range = sel.getRangeAt(0);
	if (!el.contains(range.startContainer)) return 0;
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(range.startContainer, range.startOffset);
	return pre.toString().length;
}

/** Whether the caret (the selection's anchor) sits inside `el`. */
export function caretInside(el: HTMLElement): boolean {
	const sel = document.getSelection();
	return sel !== null && sel.rangeCount > 0 && el.contains(sel.anchorNode);
}

/** The text node and offset the plain-text `offset` points at (offidia's `pointAt`, core-caret.js:25-29):
 * walk the text nodes subtracting their lengths, and at a run boundary or past the end rest at the end of
 * the element itself. */
function pointAt(el: HTMLElement, offset: number): [Node, number] {
	let left = offset;
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const len = node.textContent?.length ?? 0;
		if (left <= len) return [node, left];
		left -= len;
	}
	return [el, el.childNodes.length];
}

/**
 * Put the caret at the plain-text `offset` in `el`, focusing it (offidia's `setCaret`, core-caret.js:37-48,
 * minus its scroller edge-scroll, which needs the later shell wiring). An offset past the text lands at the
 * end — this is where every restored caret is clamped to the new content's length.
 */
export function setCaret(el: HTMLElement, offset: number): void {
	el.focus({ preventScroll: true });
	const sel = document.getSelection();
	if (sel === null) return;
	const [node, point] = pointAt(el, offset);
	const range = document.createRange();
	range.setStart(node, point);
	range.collapse(true);
	sel.removeAllRanges();
	sel.addRange(range);
}

/**
 * Where the caret at plain-text `offset` before a content change sits after it: after the same character it
 * was after. The change is split into its common prefix and suffix (everything between them is what was
 * replaced); a caret inside the replaced run falls back to the end of the common prefix, and the result is
 * clamped to the new text's length. The raw offset alone would strand the caret on the wrong side of text a
 * peer inserted before it — the very mutation the remote-edit tests pin.
 */
export function mapCaretOffset(before: string, after: string, offset: number): number {
	const shorter = Math.min(before.length, after.length);
	let prefix = 0;
	while (prefix < shorter && before[prefix] === after[prefix]) prefix++;
	let suffix = 0;
	while (suffix < shorter - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
		suffix++;
	}
	if (offset <= prefix) return Math.min(offset, after.length);
	if (offset >= before.length - suffix) {
		return Math.min(offset + (after.length - before.length), after.length);
	}
	return prefix;
}
