// The typing assists, ported from offidia: the markdown line starts (`markdownShortcut`,
// edit-input.js:76-99), the auto-replace of what was just typed (`autoText`/`replaceTyped`,
// edit-autoreplace-emoji.js:1-40), the Backspace that takes a replacement straight back
// (`undoAutoText` :42-49), and the inline format toggle (`insideTag`/`toggleInline`,
// ui-format-toolbar.js:19-42).
//
// The rules run one way: the characters are the typing run's own undo step, and every conversion or
// replacement they trigger is one `structural` step of its own, anchored at the caret as the input
// arrived — so one Ctrl+Z takes back only the conversion and leaves the typed text, exactly where it
// was. Nothing is lost: the conversion deletes only the matched prefix, keeping the rest of the
// block's text, formatting included.
//
// The DOM edits happen before the step stores the block's `innerHTML`, and the block's observer then
// re-syncs its DOM from the stored (sanitised) string — a selection the step restored is re-set
// after that, over the plain-text range it spanned, since the re-sync builds fresh nodes.

import * as Y from 'yjs';

import { caretOffset, setCaret } from './caret';
import type { PageModel } from './model/page';
import { TEXT_TYPES } from './model/schema';
import type { BlockType } from './model/schema';
import type { EditorNav } from './nav';
import type { PageUndo, Restore } from './model/undo';

export interface AssistCtx {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
	id: string;
	el: HTMLElement;
}

/** offidia's `MD_RULES` (edit-input.js:76-80) as it stands. A rule fires only with the caret exactly
 * at the end of its match, and only in a `p`. */
const MD_RULES: ReadonlyArray<{ re: RegExp; type: BlockType; checked?: true }> = [
	{ re: /^#\s/, type: 'h1' },
	{ re: /^##\s/, type: 'h2' },
	{ re: /^###\s/, type: 'h3' },
	{ re: /^[-*+]\s/, type: 'bullet' },
	{ re: /^\d+[.)]\s/, type: 'number' },
	{ re: /^\[\s?\]\s/, type: 'todo' },
	{ re: /^\[[xX]\]\s/, type: 'todo', checked: true },
	{ re: /^>>\s/, type: 'toggle' },
	{ re: /^>\s/, type: 'quote' },
	{ re: /^"\s/, type: 'quote' },
	{ re: /^```$/, type: 'code' },
	{ re: /^(---|\*\*\*)$/, type: 'divider' }
];

/** offidia's `AUTO_TEXT` (edit-autoreplace-emoji.js:4), in its order: typed key by key, `<->` reaches `↔`
 * through `<-` → `←` and then `←>` → `↔`; a `<->` that stands whole in the text (`<-`, Backspace, `>`) needs
 * `<->` tried before `->`, or it would become `<→`. */
const AUTO_TEXT: ReadonlyArray<readonly [string, string]> = [
	['<->', '↔'],
	['←>', '↔'],
	['->', '→'],
	['<-', '←'],
	['=>', '⇒'],
	['--', '—']
];

/** The replacement Backspace may still take back (offidia's `lastAuto`), with the page as it stood right
 * after it — offidia's `rev`: a Backspace undoes only while nothing on the page has changed since, or the undo
 * would take back whatever step came later (a type change, a move, typing in the title). */
let lastAuto: { id: string; offset: number; after: Y.Snapshot } | null = null;

/** The text node and offset the plain-text `offset` points at inside `el` (offidia's `pointAt`,
 * core-caret.js:25-29), rest at the element's end past the last character. */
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

/** The range over `el`'s plain-text characters `from..to` (offidia's `rangeOf`). */
export function rangeOf(el: HTMLElement, from: number, to: number): Range {
	const r = document.createRange();
	r.selectNodeContents(el);
	const [sn, so] = pointAt(el, from);
	r.setStart(sn, so);
	const [en, eo] = pointAt(el, to);
	r.setEnd(en, eo);
	return r;
}

/** The collapsed selection inside `el`, or undefined for no selection, an open one, or one whose
 * start sits outside `el`. */
function collapsedRange(el: HTMLElement): Range | undefined {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0 || !sel.isCollapsed) return undefined;
	const r = sel.getRangeAt(0);
	return el.contains(r.startContainer) ? r : undefined;
}

/**
 * After an `insertText` input has been written to the model: a markdown line start converts the block,
 * else an auto-replace rewrites what was just typed (item 2). True when either changed the page.
 */
export function afterTextInput(ctx: AssistCtx): boolean {
	return markdownLineStart(ctx) || autoReplace(ctx);
}

/** offidia's `markdownShortcut` (edit-input.js:81-99): the line-start rules, `p` only, one step. */
function markdownLineStart(ctx: AssistCtx): boolean {
	const { model, undo, nav, id, el } = ctx;
	const v = model.block(id);
	if (v === undefined || v.type !== 'p') return false;
	// U+00A0 reads as a space (Chrome leaves these where lines of spaces wrap), as offidia's does.
	const text = (el.textContent ?? '').replace(/\u00a0/g, ' ');
	const off = caretOffset(el);
	for (const rule of MD_RULES) {
		const m = text.match(rule.re);
		if (m === null || off !== m[0].length) continue;
		const before: Restore = { caret: { id, offset: off } };
		let newId = '';
		undo.structural(before, () => {
			// The prefix goes out of the DOM first, so what comes after it — formatting included —
			// is exactly what `setText` stores (it sanitises); then the type change, the checked
			// flag, and for a divider the fresh `p` the caret moves into.
			rangeOf(el, 0, m[0].length).deleteContents();
			model.setText(id, el.innerHTML);
			model.convert(id, rule.type);
			if (rule.checked === true) model.set(id, { checked: true });
			if (rule.type === 'divider') newId = model.insert({ after: id }, [{ type: 'p', indent: 0 }])[0] ?? '';
		});
		if (rule.type === 'divider') {
			if (newId !== '') nav.focus(newId, 0);
		} else {
			nav.focus(id, 0);
		}
		return true;
	}
	return false;
}

/** offidia's `autoText` and `replaceTyped` (edit-autoreplace-emoji.js:18-40): the characters right
 * before the caret, in their text node only, rewritten as one step; the caret right after. */
function autoReplace(ctx: AssistCtx): boolean {
	const { model, undo, id, el } = ctx;
	const v = model.block(id);
	if (v === undefined || !TEXT_TYPES.has(v.type)) return false;
	const r = collapsedRange(el);
	if (r === undefined) return false;
	const node = r.startContainer;
	if (!(node instanceof Text) || node.parentElement?.closest('code')) return false;
	const off = r.startOffset;
	const before = node.data.slice(0, off);
	const rule = AUTO_TEXT.find(([from]) => before.endsWith(from));
	if (rule === undefined) return false;
	const [from, to] = rule;
	// A `p` whose whole text is `--` or `-->` keeps its dashes, so the next `-` can still make a
	// divider (offidia's escape, edit-autoreplace-emoji.js:35).
	const whole = el.textContent ?? '';
	if (v.type === 'p' && (whole === '--' || whole === '-->')) return false;
	const offset = caretOffset(el);
	undo.structural({ caret: { id, offset } }, () => {
		node.replaceData(off - from.length, from.length, to);
		model.setText(id, el.innerHTML);
	});
	// The step's observer re-syncs the block from the stored string, and the browser's own restore
	// maps the caret to the same place right after the replacement; this keeps the placement in the
	// assist's own hands, and `setCaret` is idempotent either way.
	const at = offset - from.length + to.length;
	lastAuto = { id, offset: at, after: Y.snapshot(model.doc) };
	setCaret(el, at);
	return true;
}

/**
 * Backspace right after an auto-replace in this block, the caret not moved since: one undo, which
 * brings back the typed characters. True when it did.
 */
export function undoAutoReplace(ctx: AssistCtx): boolean {
	const a = lastAuto;
	if (a === null) return false;
	lastAuto = null; // fired or not, its chance is over (offidia's `lastAuto = null` first)
	if (a.id !== ctx.id) return false;
	const r = collapsedRange(ctx.el);
	if (r === undefined || caretOffset(ctx.el) !== a.offset) return false;
	const now = Y.snapshot(ctx.model.doc);
	if (!Y.equalSnapshots(now, a.after)) return false;
	const restore = ctx.undo.undo();
	if (restore !== undefined && restore !== null && 'caret' in restore) {
		ctx.nav.focus(restore.caret.id, restore.caret.offset);
	}
	return true;
}

/** Forget the remembered replacement (any key but Backspace, and any other change, ends its chance). */
export function forgetAutoReplace(): void {
	lastAuto = null;
}

/** offidia's `insideTag` (ui-format-toolbar.js:19-26): the nearest `tag` element around the
 * selection, only while it sits inside this block's editable. */
function insideTag(el: HTMLElement, tag: string): Element | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return null;
	const n = sel.getRangeAt(0).commonAncestorContainer;
	const e = n.nodeType === 1 ? (n as Element) : n.parentElement;
	const hit = e?.closest(tag) ?? null;
	return hit !== null && el.contains(hit) ? hit : null;
}

/** The first `tag` element around the plain-text character at `offset` in `el`, walking from the text
 * node there up to the editable; null when none. This is how the wrapped element is found again
 * after the step's re-sync built fresh DOM. */
function tagAround(el: HTMLElement, offset: number, tag: string): Element | null {
	const [n] = pointAt(el, offset);
	let cur = n instanceof Text ? n.parentElement : null;
	while (cur !== null && cur !== el) {
		if (cur.tagName.toLowerCase() === tag) return cur;
		cur = cur.parentElement;
	}
	return null;
}

/**
 * offidia's `toggleInline` (ui-format-toolbar.js:27-42): selection inside the tag inside `el` —
 * unwrap that element; else a non-collapsed selection wraps its contents in the tag (a same-tag
 * nested inside is unwrapped first) and the new element's contents are selected. A collapsed
 * selection outside the tag changes nothing and records no step. The change is one `structural`
 * step anchored at the selection's start.
 */
export function toggleInline(ctx: AssistCtx, tag: 'code' | 's' | 'mark'): void {
	const { model, undo, id, el } = ctx;
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return;
	const hit = insideTag(el, tag);
	const r = sel.getRangeAt(0);
	if (hit === null && r.collapsed) return; // nothing to change, and no step for it
	// a selection reaching out of this block, at either end, is not ours
	if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return;
	const start = caretOffset(el);
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(r.endContainer, r.endOffset);
	const end = pre.toString().length;
	undo.structural({ caret: { id, offset: start } }, () => {
		if (hit !== null) {
			hit.replaceWith(...hit.childNodes);
		} else {
			const w = document.createElement(tag);
			w.append(r.extractContents());
			for (const x of Array.from(w.querySelectorAll(tag))) x.replaceWith(...x.childNodes);
			r.insertNode(w);
		}
		model.setText(id, el.innerHTML);
	});
	// The observer's re-sync stored the sanitised string and built fresh nodes, which drops any
	// range over the old ones. Wrapping: the new element's contents are selected (offidia's
	// `selectAllChildren`) — the wrapped tag found again by the character it now holds. Unwrapping:
	// the same plain-text characters are what the selection spanned, so it goes back over them.
	const nr = document.createRange();
	const w = hit === null ? tagAround(el, start + 1, tag) : null;
	if (w !== null) {
		nr.selectNodeContents(w);
	} else if (end > start) {
		const [sn, so] = pointAt(el, start);
		const [en, eo] = pointAt(el, end);
		nr.setStart(sn, so);
		nr.setEnd(en, eo);
	} else return;
	sel.removeAllRanges();
	sel.addRange(nr);
}
