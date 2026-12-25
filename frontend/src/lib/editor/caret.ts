// The caret inside one editable, as offidia counts it (`core-caret.js:13-48`): offsets are plain-text characters
// within the element, so a `<br>` counts 0 and an entity counts its decoded text (`Range.toString()` concatenates
// text nodes only, and a text node holds entities already decoded). The editor writes and reads every caret
// through these functions, so the offsets it hands `PageUndo` and the ones it restores are the same kind.

import { findScroller } from './rubber';

/** The plain-text offset of the caret inside `el`: the characters before the selection's start. 0 when the
 * selection is not inside `el` at all (offidia's `caretOffset`, core-caret.js:13-24). */
export function caretOffset(el: HTMLElement): number {
	const sel = document.getSelection();
	if (!sel || sel.rangeCount === 0) return 0;
	const range = sel.getRangeAt(0);
	if (!el.contains(range.startContainer)) return 0;
	return offsetOf(el, range.startContainer, range.startOffset);
}

/** The plain-text offset of the point (`node`, `offset`) inside `el`. */
export function offsetOf(el: HTMLElement, node: Node, offset: number): number {
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(node, offset);
	return pre.toString().length;
}

/** Whether the caret (the selection's anchor) sits inside `el`. */
export function caretInside(el: HTMLElement): boolean {
	const sel = document.getSelection();
	return sel !== null && sel.rangeCount > 0 && el.contains(sel.anchorNode);
}

/** The chip `node` stands in inside the editable `el`: an element `contenteditable="false"` below it (an equation, a
 * person, a page or block mention, a date), whose light text counts in the offsets but takes no caret; null when
 * none. */
function chipOf(el: HTMLElement, node: Node): HTMLElement | null {
	const chip = node.parentElement?.closest<HTMLElement>('[contenteditable="false"]') ?? null;
	return chip !== null && chip !== el && el.contains(chip) ? chip : null;
}

/** Whether `node` is itself a chip of the editable `el` (`chipOf`). */
function isChip(el: HTMLElement, node: Node | undefined): node is HTMLElement {
	return node instanceof HTMLElement && node !== el && node.getAttribute('contenteditable') === 'false' && el.contains(node);
}

/** The text node and offset the plain-text `offset` points at (offidia's `pointAt`, core-caret.js:25-29):
 * walk the text nodes subtracting their lengths, and at a run boundary or past the end rest at the end of
 * the element itself. An offset between the two halves of a surrogate pair (an emoji counts two) goes after
 * the pair: the browser's own caret never rests inside one. A chip is one unit: an offset at its start, with no text
 * before it, points before it, and one inside it or at its end after it, both in its parent, never in its light
 * text, where a keystroke would write into the chip. */
export function pointAt(el: HTMLElement, offset: number): [Node, number] {
	let left = offset;
	let counted: HTMLElement | null = null;
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (counted !== null && counted.contains(node)) continue; // a chip's further text, counted with its first
		const chip = chipOf(el, node);
		if (chip !== null && chip.parentNode !== null) {
			const length = chip.textContent?.length ?? 0;
			const parent = chip.parentNode;
			const at = [...parent.childNodes].indexOf(chip);
			if (left === 0) return [parent, at];
			if (left <= length) return [parent, at + 1];
			left -= length;
			counted = chip;
			continue;
		}
		const text = node.textContent ?? '';
		if (left <= text.length) return [node, splitsPair(text, left) ? left + 1 : left];
		left -= text.length;
	}
	return [el, el.childNodes.length];
}

/** Whether `at` falls between a high and a low surrogate of `text`. */
function splitsPair(text: string, at: number): boolean {
	if (at <= 0 || at >= text.length) return false;
	const high = text.charCodeAt(at - 1);
	const low = text.charCodeAt(at);
	return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/**
 * Put the caret at the plain-text `offset` in `el`, focusing it (offidia's `setCaret`, core-caret.js:37-48,
 * including its scroller edge-scroll). An offset past the text lands at the
 * end — this is where every restored caret is clamped to the new content's length.
 */
export function setCaret(el: HTMLElement, offset: number): void {
	el.focus({ preventScroll: true });
	const sel = document.getSelection();
	if (sel === null) return;
	const [node, point] = besideChip(el, ...pointAt(el, offset));
	const range = document.createRange();
	range.setStart(node, point);
	range.collapse(true);
	sel.removeAllRanges();
	sel.addRange(range);
	const scroller = findScroller(el);
	const box = scroller === document.documentElement
		? { top: 0, bottom: window.innerHeight }
		: scroller.getBoundingClientRect();
	const rect = el.getBoundingClientRect();
	if (rect.top < box.top + 40 || rect.bottom > box.bottom - 40) el.scrollIntoView({ block: 'nearest' });
}

/** A caret at a chip's edge (`node`, `point`, in the chip's parent) put in the text beside it when there is one: the
 * end of the text before it, the start of the text after it. Any other point is kept. */
function besideChip(el: HTMLElement, node: Node, point: number): [Node, number] {
	if (node instanceof Text) return [node, point];
	const before = node.childNodes[point - 1];
	const after = node.childNodes[point];
	if (isChip(el, before) && after instanceof Text) return [after, 0];
	if (isChip(el, after) && before instanceof Text) return [before, before.length];
	return [node, point];
}

/** An end of a selection: an offset inside the editable that is about to be redrawn, or a point outside it. */
type HeldEnd = number | [Node, number];

/** The selection as it stood before an editable was redrawn: its two ends, and which of them comes first. */
export interface HeldSelection {
	anchor: HeldEnd;
	focus: HeldEnd;
	collapsed: boolean;
	backward: boolean;
}

/** The selection with its ends inside `el` as offsets counted by `count`, taken before `el` is redrawn; null when
 * neither end stands inside `el`. */
export function holdSelection(el: HTMLElement, count: (node: Node, offset: number) => number): HeldSelection | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0 || sel.anchorNode === null || sel.focusNode === null) return null;
	if (!el.contains(sel.anchorNode) && !el.contains(sel.focusNode)) return null;
	const end = (node: Node, offset: number): HeldEnd => (el.contains(node) ? count(node, offset) : [node, offset]);
	const range = sel.getRangeAt(0);
	return {
		anchor: end(sel.anchorNode, sel.anchorOffset),
		focus: end(sel.focusNode, sel.focusOffset),
		collapsed: sel.isCollapsed,
		backward: range.startContainer !== sel.anchorNode || range.startOffset !== sel.anchorOffset
	};
}

/** Put `held` back into the redrawn `el`, each offset moved by `map` (`start`: the end the selected words begin at).
 * The words stay selected, in the direction they were; a caret, or a selection whose words all went, stands as a
 * caret. */
export function putSelection(el: HTMLElement, held: HeldSelection, map: (offset: number, start: boolean) => number): void {
	const moved = (end: HeldEnd, start: boolean): HeldEnd => (typeof end === 'number' ? map(end, start) : end);
	const anchor = moved(held.anchor, !held.collapsed && !held.backward);
	const focus = moved(held.focus, !held.collapsed && held.backward);
	if (typeof anchor === 'number' && typeof focus === 'number') {
		const empty = held.collapsed || (held.backward ? focus >= anchor : anchor >= focus);
		if (empty) {
			setCaret(el, Math.min(anchor, focus));
			return;
		}
	}
	const point = (end: HeldEnd): [Node, number] => (typeof end === 'number' ? pointAt(el, end) : end);
	document.getSelection()?.setBaseAndExtent(...point(anchor), ...point(focus));
}

/** The collapsed caret inside `el` as a point, undefined for a non-collapsed selection or one whose
 * start sits outside `el`. */
function caretPoint(el: HTMLElement): [Node, number] | undefined {
	const sel = document.getSelection();
	if (sel === null || !sel.isCollapsed || sel.rangeCount === 0) return undefined;
	const range = sel.getRangeAt(0);
	if (!el.contains(range.startContainer)) return undefined;
	return [range.startContainer, range.startOffset];
}

/**
 * Whether a `<br>` sits at the edge between `el`'s content and the caret (offidia's `edgeLineBreak`,
 * edit-keys.js:175-189): `end` false, a break the caret rests right after — the point behind it still
 * within the run from the element's start to the caret; `end` true, a break right before the caret.
 */
function edgeLineBreak(el: HTMLElement, end: boolean, caret: [Node, number]): boolean {
	if (!el.querySelector('br')) return false;
	const rest = document.createRange();
	rest.selectNodeContents(el);
	if (end) rest.setStart(caret[0], caret[1]);
	else rest.setEnd(caret[0], caret[1]);
	for (const br of el.querySelectorAll('br')) {
		const parent = br.parentNode;
		if (parent === null) continue;
		const siblings = Array.from(parent.childNodes);
		if (rest.comparePoint(parent, siblings.indexOf(br) + (end ? 0 : 1)) === 0) return true;
	}
	return false;
}

/**
 * Whether the collapsed caret sits at the very start of `el`: no text before it, and no line break
 * (`<br>` or a `\n` in a text node) before it — offidia's `caretOffset(el) === 0 && !edgeLineBreak(el,
 * false)` (edit-keys.js:192). The `\n` case needs no extra look: a text node's characters, breaks
 * included, are what `Range.toString` counts, so one before the caret lifts the offset off 0 by itself.
 * False for a non-collapsed selection, or one outside `el`.
 */
export function caretAtStart(el: HTMLElement): boolean {
	const caret = caretPoint(el);
	if (caret === undefined) return false;
	const before = document.createRange();
	before.selectNodeContents(el);
	before.setEnd(caret[0], caret[1]);
	if (before.toString().length > 0) return false;
	return !edgeLineBreak(el, false, caret);
}

/**
 * Whether the collapsed caret sits at the very end of `el`: no text and no line break after it. False
 * for a non-collapsed selection, or one outside `el`.
 */
export function caretAtEnd(el: HTMLElement): boolean {
	const caret = caretPoint(el);
	if (caret === undefined) return false;
	const after = document.createRange();
	after.selectNodeContents(el);
	after.setStart(caret[0], caret[1]);
	if (after.toString().length > 0) return false;
	return !edgeLineBreak(el, true, caret);
}

/**
 * The old mapping, kept as the fallback for changes too far apart for the diff below: the change is split
 * into its common prefix and suffix, and a caret inside the replaced run falls back to the end of the
 * common prefix.
 */
function mapByEnds(before: string, after: string, offset: number): number {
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

/** The most edit steps `mapCaretOffset` spends its walk on. Beyond it the strings differ more than a remote
 * text update ever should (a peer pasted a different page), the diff is abandoned for `mapByEnds`, and the
 * work stays linear in practice: the greedy search is O((N+M)·D) and D stops here at 2000. */
const MAX_EDIT_DISTANCE = 2000;

/**
 * The Myers greedy edit script (O((N+M)·D) over UTF-16 code units) as the edit distance and the trace of
 * the furthest-reaching frontiers, one vector per distance level; null when D would pass
 * `MAX_EDIT_DISTANCE` and the caller should use `mapByEnds`. A frontier vector is indexed by
 * `k + MAX_EDIT_DISTANCE`, and `trace[d]` holds the state with which level `d` started, i.e. the
 * frontiers of level `d - 1` — what the backtrack reads to find where level `d` came from.
 */
function editTrace(
	before: string,
	after: string
): { distance: number; trace: Int32Array[] } | null {
	const n = before.length;
	const m = after.length;
	const v = new Int32Array(2 * MAX_EDIT_DISTANCE + 1);
	v[off(1)] = 0; // the empty path: level 0 reaches (0, 0) by an insertion from k = 1
	const trace: Int32Array[] = [];
	for (let d = 0; d <= MAX_EDIT_DISTANCE; d++) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			let x: number;
			if (k === -d || (k !== d && v[off(k) - 1] < v[off(k) + 1])) x = v[off(k) + 1];
			else x = v[off(k) - 1] + 1;
			let y = x - k;
			while (x < n && y < m && before.charCodeAt(x) === after.charCodeAt(y)) {
				x++;
				y++;
			}
			v[off(k)] = x;
			if (x >= n && y >= m) return { distance: d, trace };
		}
	}
	return null; // D above the bound: the caller falls back to the ends
}

/**
 * Where the caret at plain-text `offset` before a content change sits after it: after the same character it
 * was after. The change is a Myers edit script; walking it in order, an insertion strictly before the caret
 * shifts it right, an insertion exactly at the caret leaves the caret before the inserted text, a deletion
 * before the caret shifts it left, and a deletion run containing the character just before the caret leaves
 * the caret where the run started — the cases a prefix/suffix split strands on the wrong side, e.g. a peer
 * editing both ends of the text in one update. The result is clamped to the new text's length; changes
 * beyond `MAX_EDIT_DISTANCE` fall back to `mapByEnds`.
 *
 * A string diff cannot tell which of several equal characters changed, and this one attributes the edit
 * to the earliest place: `hello|` plus a peer's `o` at the end puts the caret after the new `o`, and
 * `aa|a` minus the last `a` puts it at 1. A change seen with its own Yjs delta is mapped through that delta
 * first (`TextSync`); this comparison answers what comes without one.
 */
export function mapCaretOffset(before: string, after: string, offset: number): number {
	const script = editTrace(before, after);
	if (script === null) return mapByEnds(before, after, offset);
	// Read the trace back from the end of both strings, recording the edit operations; then replay them in
	// order on the caret, which lives in the coordinates of the text as it is being rewritten.
	const ops: Array<'match' | 'insert' | 'delete'> = [];
	let x = before.length;
	let y = after.length;
	for (let d = script.distance; d >= 0 && (x > 0 || y > 0); ) {
		if (x > 0 && y > 0 && before.charCodeAt(x - 1) === after.charCodeAt(y - 1)) {
			ops.push('match');
			x--;
			y--;
			continue;
		}
		const k = x - y;
		const prev = script.trace[d]; // the level d - 1 frontiers
		if (k === -d || (k !== d && prev[off(k) - 1] < prev[off(k) + 1])) {
			ops.push('insert'); // after[y - 1] was inserted; before's coordinate does not move
			y--;
		} else {
			ops.push('delete'); // before[x - 1] was deleted; after's does not move
			x--;
		}
		d--;
	}
	let caret = Math.max(0, Math.min(offset, before.length));
	let pos = 0; // the position both texts share at this point of the replay
	for (let i = ops.length - 1; i >= 0; i--) {
		const op = ops[i];
		if (op === 'match') pos++;
		else if (op === 'insert') {
			if (pos < caret) caret++;
			pos++;
		} else if (pos < caret) caret--; // the deleted character sat before the caret
	}
	return Math.max(0, Math.min(caret, after.length));
}

/** `mapCaretOffset` for the offset a selection's words begin at: before the same character it was before, so text put in
 * right there stays outside the selection. Where that character went, the caret's own answer. */
export function mapStartOffset(before: string, after: string, offset: number): number {
	const next = mapCaretOffset(before, after, offset + 1) - 1;
	const same = offset < before.length && next >= 0 && after[next] === before[offset];
	return same ? next : mapCaretOffset(before, after, offset);
}

/** The index of the frontier for diagonal `k` in a trace vector. */
function off(k: number): number {
	return MAX_EDIT_DISTANCE + k;
}

/** The characters `readCodeText` counts within `node`: text as it stands, a `BR` as `\n`, a `DIV` or
 * `P` starting a new line when the output is non-empty and not already at one. */
function codeChars(node: Node): string {
	let out = '';
	const walk = (n: Node): void => {
		for (let child = n.firstChild; child !== null; child = child.nextSibling) {
			if (child instanceof Text) {
				out += child.data;
			} else if (child.nodeName === 'BR') {
				out += '\n';
			} else {
				if (/^(DIV|P)$/.test(child.nodeName) && out !== '' && !out.endsWith('\n')) out += '\n';
				walk(child);
			}
		}
	};
	walk(node);
	return out;
}

/**
 * The plain text of a code editable (offidia's `readCodeText`, edit-input.js:2-13): `codeChars` over
 * the element, with a lone trailing `BR` after a final `\n` dropped — the break Chrome appends to show
 * the last empty line, which is no character.
 */
export function readCodeText(el: HTMLElement): string {
	let out = codeChars(el);
	const last = el.lastChild;
	if (last !== null && last.nodeName === 'BR' && out.endsWith('\n')) out = out.slice(0, -1);
	return out;
}

/** The caret of a code editable as an offset into `readCodeText(el)` — a `<br>` or a `<div>` line counts as
 * the `\n` it reads as; 0 when the selection is not inside `el`. */
export function codeCaretOffset(el: HTMLElement): number {
	const sel = document.getSelection();
	if (!sel || sel.rangeCount === 0) return 0;
	const range = sel.getRangeAt(0);
	if (!el.contains(range.startContainer)) return 0;
	return Math.min(readCodeText(el).length, codeOffsetAt(el, range.startContainer, range.startOffset));
}

/**
 * The offset of the point (`node`, `offset`) inside a code editable, counted by `readCodeText`'s own
 * rules (offidia's `codeOffsetAt`, code-highlight.js:112-124): the range from the element's start to
 * that point, cloned into a detached `div` and counted as code text. `caretOffset` measures the same
 * range with `Range.toString`, which sees no character in a `<br>` or a `<div>` line break — the two
 * disagree as soon as the browser has broken the DOM into lines, so a code offset is measured here.
 * The caller clamps to `readCodeText(el).length`: a caret behind the dropped trailing `BR` would
 * otherwise count past the end of the text.
 */
export function codeOffsetAt(el: HTMLElement, node: Node, offset: number): number {
	const pre = document.createRange();
	pre.selectNodeContents(el);
	try {
		pre.setEnd(node, offset);
	} catch {
		return 0; // offidia reads a point it cannot put in the range as 0
	}
	const box = document.createElement('div');
	box.append(pre.cloneContents());
	return codeChars(box).length;
}
