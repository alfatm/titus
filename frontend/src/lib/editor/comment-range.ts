// Which characters a comment on selected text is about (D-035), counted as the server counts them: the stored text,
// not the DOM, for a chip shows its page's current title or its person's current name while the server counts the
// label it stored. The DOM
// of an editable and its stored HTML are walked alike, unit by unit — a character outside a chip, or a whole chip —
// and a position is read off the walk only when both say the same; anything else (a word half typed through an IME,
// a re-sync not yet run) is no range at all.

import { mapCaretOffset } from './caret';
import { editableCtx, editKey, richText } from './assist';
import type { PageModel } from './model/page';
import { sanitizeInline } from './model/sanitize';
import type { PageUndo } from './model/undo';
import type { EditorNav } from './nav';

/** The characters `start..end` of a stored text, counted as the server counts them (`CommentRangeInput`): UTF-16 units;
 * a tag, a line break and U+200B count nothing, a chip its stored label. `text` is what stands there. */
export interface StoredRange {
	start: number;
	end: number;
	text: string;
}

/** One unit of a text: a character, with where it stands in the walked tree, or a whole chip. */
type Unit = { ch: string; node: Text; at: number } | { chip: Element; key: string; label: string };

/** What counts nothing: a line break, or the zero-width space the editor strips. */
const NOTHING = /[\r\n\u200b]/g;

/** Where a chip stands: a page or block mention, a person's chip, an equation (D-040), or a date (D-044). */
const CHIP = 'a[data-page], span[data-person], span[data-tex], span[data-date]';

/** A chip: a page or block mention, a person's chip, an equation or a date, one unit whatever it shows. */
function isChip(node: Node): node is Element {
	return node instanceof Element && node.matches(CHIP);
}

/** What tells two chips apart: the page and the block they name, the member, the TeX, or the date and its reminder; no
 * two kinds ever alike. */
function chipKey(chip: Element): string {
	if (chip.hasAttribute('data-tex')) return `tex\u0000${chip.textContent ?? ''}`;
	if (chip.hasAttribute('data-date')) {
		const keys = ['data-date', 'data-remind', 'data-at', 'data-for'].map((name) => chip.getAttribute(name) ?? '');
		return `date\u0000${keys.join('\u0000')}`;
	}
	if (chip.tagName === 'SPAN') return `person\u0000${chip.getAttribute('data-person') ?? ''}`;
	return `page\u0000${chip.getAttribute('data-page') ?? ''}\u0000${chip.getAttribute('data-block') ?? ''}`;
}

/** The units under `root`, in reading order. */
function unitsOf(root: Node): Unit[] {
	const out: Unit[] = [];
	const walk = (parent: Node): void => {
		for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
			if (child instanceof Text) {
				const data = child.data;
				for (let i = 0; i < data.length; i++) {
					const ch = data[i];
					if (ch === '\r' || ch === '\n' || ch === '\u200b') continue;
					out.push({ ch, node: child, at: i });
				}
			} else if (isChip(child)) {
				out.push({ chip: child, key: chipKey(child), label: (child.textContent ?? '').replace(NOTHING, '') });
			} else {
				walk(child);
			}
		}
	};
	walk(root);
	return out;
}

/** The inert document stored HTML is parsed into, made on first use (never the live page's). */
let inert: Document | undefined;

/** The units of the stored inline `html`, parsed inertly. */
function storedUnits(html: string): Unit[] {
	if (inert === undefined) inert = document.implementation.createHTMLDocument('');
	const box = inert.createElement('div');
	box.innerHTML = sanitizeInline(html);
	return unitsOf(box);
}

/** How many stored characters a unit is. */
function width(unit: Unit): number {
	return 'ch' in unit ? 1 : unit.label.length;
}

/** The stored inline HTML as that text. */
export function storedText(html: string): string {
	let out = '';
	for (const unit of storedUnits(html)) out += 'ch' in unit ? unit.ch : unit.label;
	return out;
}

/** The units of `el` when they are those of `stored`: the same characters, the same chips, in the same order; null
 * otherwise. */
function matched(el: HTMLElement, stored: readonly Unit[]): Unit[] | null {
	const shown = unitsOf(el);
	if (shown.length !== stored.length) return null;
	for (let i = 0; i < shown.length; i++) {
		const a = shown[i];
		const b = stored[i];
		if ('ch' in a) {
			if (!('ch' in b) || a.ch !== b.ch) return null;
		} else if ('ch' in b || a.key !== b.key) {
			return null;
		}
	}
	return shown;
}

/** How many units of `el` (`shown`) stand before the point (`node`, `offset`); a point inside a chip takes the whole
 * chip: before it as a start, after it as an end. */
function unitsBefore(el: HTMLElement, shown: readonly Unit[], node: Node, offset: number, end: boolean): number {
	const holder = node instanceof Element ? node : node.parentElement;
	const chip = holder?.closest(CHIP) ?? null;
	if (chip !== null && el.contains(chip) && chip !== el) {
		const i = shown.findIndex((unit) => 'chip' in unit && unit.chip === chip);
		if (i >= 0) return end ? i + 1 : i;
	}
	const pre = document.createRange();
	pre.setStart(el, 0);
	pre.setEnd(node, offset);
	let count = 0;
	for (const unit of shown) {
		if ('ch' in unit) {
			const before = unit.node === node ? unit.at < offset : pre.comparePoint(unit.node, unit.at + 1) === 0;
			if (!before) break;
		} else {
			const parent = unit.chip.parentNode;
			if (parent === null) break;
			const after = Array.prototype.indexOf.call(parent.childNodes, unit.chip) + 1;
			if (pre.comparePoint(parent, after) !== 0) break;
		}
		count += 1;
	}
	return count;
}

/** The stored offset of the unit index `i`. */
function offsetOf(units: readonly Unit[], i: number): number {
	let at = 0;
	for (let k = 0; k < i; k++) at += width(units[k]);
	return at;
}

/** `range` of the editable `el`, whose stored text is `html`. Null: the range is empty or blank, reaches out of `el`,
 * or `el` shows something the page does not hold (a word half typed through an IME). */
export function storedRange(el: HTMLElement, range: Range, html: string): StoredRange | null {
	if (range.collapsed || !el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
	const stored = storedUnits(html);
	const shown = matched(el, stored);
	if (shown === null) return null;
	const from = unitsBefore(el, shown, range.startContainer, range.startOffset, false);
	const to = unitsBefore(el, shown, range.endContainer, range.endOffset, true);
	if (to <= from) return null;
	const start = offsetOf(stored, from);
	let text = '';
	for (let k = from; k < to; k++) {
		const unit = stored[k];
		text += 'ch' in unit ? unit.ch : unit.label;
	}
	if (text.trim() === '') return null;
	return { start, end: start + text.length, text };
}

/** The way back: where those characters stand in `el` now. Null when `el` does not show `html`. */
export function domRange(el: HTMLElement, html: string, at: StoredRange): Range | null {
	const stored = storedUnits(html);
	const shown = matched(el, stored);
	if (shown === null || at.end <= at.start) return null;
	// The units the stored offsets fall in: a start inside a chip's label takes the chip from its start, an end
	// inside it to its end.
	let from = -1;
	let to = -1;
	let pos = 0;
	for (let k = 0; k < stored.length; k++) {
		const next = pos + width(stored[k]);
		if (from < 0 && at.start < next) from = k;
		if (to < 0 && at.end <= next) to = k + 1;
		pos = next;
	}
	if (from < 0 || to < 0 || to <= from) return null;
	const range = document.createRange();
	const first = shown[from];
	if ('ch' in first) range.setStart(first.node, first.at);
	else range.setStartBefore(first.chip);
	const last = shown[to - 1];
	if ('ch' in last) range.setEnd(last.node, last.at + 1);
	else range.setEndAfter(last.chip);
	return range;
}

/** Where `at` stands once the text went from `before` to `after`: on the characters it stood on, as the change between
 * the two texts moves them, else the same words where they were, else at their only occurrence; null when they no
 * longer read so. The change is read as a string diff (`mapCaretOffset`), which tells two equal copies apart by
 * putting an insertion at the earliest place it can stand: words inserted at the range's start move it, so a peer who
 * types the same words in front of the commented ones does not take the comment. The same words typed right after the
 * commented ones make the same two texts, and are read the same way: nothing in the texts tells the two apart. */
export function followRange(before: string, after: string, at: StoredRange): StoredRange | null {
	const { text } = at;
	// where the first character stands after the change: the caret right after it, mapped, less one; a caret right
	// before it would stay put for an insertion at that very place, while the character itself moves past it
	const moved = mapCaretOffset(before, after, at.start + 1) - 1;
	if (moved >= 0 && after.slice(moved, moved + text.length) === text) return { start: moved, end: moved + text.length, text };
	if (after.slice(at.start, at.end) === text) return at;
	const first = after.indexOf(text);
	if (first < 0 || after.indexOf(text, first + 1) >= 0) return null;
	return { start: first, end: first + text.length, text };
}

/** A text picked to be commented on: `id` and `cell` as in `AssistCtx`. */
export interface SelectedText {
	id: string;
	cell?: readonly [row: string, col: string];
	at: StoredRange;
}

/** The document's selection as such a text: open, both ends in one rich text block or table cell of `nav`'s editor.
 * Null otherwise (code, a caption, the title). */
export function selectedText(base: { model: PageModel; undo: PageUndo; nav: EditorNav }): SelectedText | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0 || sel.isCollapsed) return null;
	const range = sel.getRangeAt(0);
	const common = range.commonAncestorContainer;
	const holder = common instanceof Element ? common : common.parentElement;
	const txt = holder?.closest<HTMLElement>('.txt') ?? null;
	if (txt === null) return null;
	const ctx = editableCtx(base, txt);
	if (ctx === null || base.nav.el(editKey(ctx)) !== txt || !richText(ctx)) return null;
	const html = ctx.cell === undefined ? base.model.block(ctx.id)?.html : base.model.cell(ctx.id, ctx.cell[0], ctx.cell[1]);
	const at = storedRange(txt, range, html ?? '');
	if (at === null) return null;
	return ctx.cell === undefined ? { id: ctx.id, at } : { id: ctx.id, cell: ctx.cell, at };
}

/** The highlight's name, as `app.css` paints it. */
const PENDING = 'comment-pending';

/** Lights `range` as the text being commented on (the `comment-pending` highlight), or nothing. The page's document is
 * untouched. Without the CSS Custom Highlight API it does nothing. */
export function lightPending(range: Range | null): void {
	if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return;
	if (range === null) CSS.highlights.delete(PENDING);
	else CSS.highlights.set(PENDING, new Highlight(range));
}
