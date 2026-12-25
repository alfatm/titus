// The typing assists, ported from offidia: the markdown line starts (`markdownShortcut`,
// edit-input.js:76-99), the auto-replace of what was just typed and the `:name:` that becomes its
// emoji as the closing colon lands (`autoText`/`replaceTyped`/`emojiColon`,
// edit-autoreplace-emoji.js:1-40 and :100-110), the Backspace that takes a replacement straight back
// (`undoAutoText` :42-49), and the inline format toggle (`insideTag`/`toggleInline`,
// ui-format-toolbar.js:19-42).
//
// The inline rules, the auto-replace and its Backspace run in a rich text block and in a table cell (D-031); the
// markdown line starts in a block only, since a cell holds no block to convert.
//
// The rules run one way: the characters are the typing run's own undo step, and every conversion or
// replacement they trigger is one `structural` step of its own, anchored at the caret as the input
// arrived — so one Ctrl+Z takes back only the conversion and leaves the typed text, exactly where it
// was. Nothing is lost: the conversion deletes only the matched prefix, keeping the rest of the
// block's text, formatting included. The inline rules turn a typed closing mark into its element, as
// one step, the caret placed right after the element; the second `$$` of `$$TeX$$` turns it into an equation (D-040).
//
// The DOM edits happen before the step stores the editable's `innerHTML` through `textStep` (the block's
// text or the cell's), and the block's observer then
// re-syncs its DOM from the stored (sanitised) string — a selection the step restored is re-set
// after that, over the plain-text range it spanned, since the re-sync builds fresh nodes.

import * as Y from 'yjs';

import { caretOffset, pointAt, setCaret } from './caret';
import { lastCodeLang } from './code-lang';
import { emojiByName } from '#lib/ui/emoji';
import type { PageModel } from './model/page';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { BlockType } from './model/schema';
import type { EditorNav } from './nav';
import type { PageUndo, Restore } from './model/undo';
import { caretAfter, chipAt } from './math-chip';
import { cellKey } from './table-cell';

export interface AssistCtx {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
	id: string;
	el: HTMLElement;
	/** The table cell this editable is (D-031): `[row, col]` of the table `id`. Absent: the block `id`'s own text. */
	cell?: readonly [row: string, col: string];
	/** The block's own-edit flag (`Block.svelte`): up while a step writes this block's text, so its
	 * observer leaves the DOM to the caller's own caret placement. Optional: contexts built without a
	 * block component (the key tests') simply carry no observer to silence. */
	selfEdit?: (on: boolean) => void;
}

/** The edit key of the context's editable, as `nav.focus` and `nav.el` take it: the block id, or
 * `cellKey(id, row, col)` for a cell. */
export function editKey(ctx: AssistCtx): string {
	return ctx.cell === undefined ? ctx.id : cellKey(ctx.id, ctx.cell[0], ctx.cell[1]);
}

/** A caret at `offset` in the context's editable as a `Restore`: `{ caret: { id, offset } }`, with `cell` for a
 * cell. */
export function caretAt(ctx: AssistCtx, offset: number): Restore {
	const { id, cell } = ctx;
	return cell === undefined ? { caret: { id, offset } } : { caret: { id, offset, cell: [cell[0], cell[1]] } };
}

/** Whether the context's text still stands: for a cell `model.cell(id, row, col) !== undefined`, else
 * `model.block(id) !== undefined`. */
export function textLive(ctx: AssistCtx): boolean {
	const { model, id, cell } = ctx;
	return cell === undefined ? model.block(id) !== undefined : model.cell(id, cell[0], cell[1]) !== undefined;
}

/** Whether the context's editable takes the rich typing assists (the inline rules, the auto-replace): a cell
 * (D-031) while `textLive(ctx)`; a block while it stands and is of `TEXT_TYPES`. */
export function richText(ctx: AssistCtx): boolean {
	if (ctx.cell !== undefined) return textLive(ctx);
	const v = ctx.model.block(ctx.id);
	return v !== undefined && TEXT_TYPES.has(v.type);
}

/**
 * One `structural` step over the context's own text, anchored at `caretAt(ctx, offset)`: `edit` changes `ctx.el`'s
 * DOM, then the editable's `innerHTML` is stored — `model.setText(id, …)` for a block, `model.setCell(id, row, col,
 * …)` for a cell. For a cell, `model.makeCell(id, row, col)` runs first, outside the step, so a crossing cell's
 * making stays `CROSSING` and no Ctrl+Z takes the cell away; when it answers false (the row or column is gone)
 * nothing runs and the answer is false. True when the step ran.
 */
export function textStep(ctx: AssistCtx, offset: number, edit: () => void): boolean {
	const { model, undo, id, el, cell } = ctx;
	const before = caretAt(ctx, offset);
	if (cell === undefined) {
		undo.structural(before, () => {
			edit();
			model.setText(id, el.innerHTML);
		});
		return true;
	}
	const [row, col] = cell;
	const exists = model.makeCell(id, row, col);
	if (!exists) return false;
	undo.structural(before, () => {
		edit();
		model.setCell(id, row, col, el.innerHTML);
	});
	return true;
}

/** The `AssistCtx` of the text editable `el` under `base`'s editor: a cell's editable (`data-table`, `data-row` and
 * `data-col` all set) gives `{ id: data-table, cell: [data-row, data-col] }`; any other gives the id of the
 * `.blk` around it. Null when `el` sits in no block. */
export function editableCtx(
	base: { model: PageModel; undo: PageUndo; nav: EditorNav },
	el: HTMLElement
): AssistCtx | null {
	const { model, undo, nav } = base;
	const { table, row, col } = el.dataset;
	if (table !== undefined && row !== undefined && col !== undefined) {
		return { model, undo, nav, id: table, el, cell: [row, col] };
	}
	const id = el.closest('.blk')?.getAttribute('data-id') ?? null;
	return id === null ? null : { model, undo, nav, id, el };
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

/** offidia's `INLINE_RULES` (edit-input.js:113-115) without math, which `inlineTex` turns: the closing mark typed
 * turns the run before the caret into the element. `*x*` needs a non-space first character and no `*` before the
 * opening one, so `**` and `* ` are left alone. */
const INLINE_RULES: ReadonlyArray<{ re: RegExp; tag: 'code' | 'b' | 's' | 'i' }> = [
	{ re: /`([^`]+)`$/, tag: 'code' },
	{ re: /\*\*([^*]+)\*\*$/, tag: 'b' },
	{ re: /~~([^~]+)~~$/, tag: 's' },
	{ re: /(?:^|[^*])\*([^*\s][^*]*)\*$/, tag: 'i' }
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
 * would take back whatever step came later (a type change, a move, typing in the title). `id` is the edit key of
 * the editable it replaced in (`editKey`): a cell's own key, so a Backspace in another cell of the table never
 * takes it back. */
let lastAuto: { id: string; offset: number; after: Y.Snapshot } | null = null;

/** The text node and offset the plain-text `offset` points at inside `el`: the caret's own (`caret.ts`), which
 * never lands between the two halves of a surrogate pair. */
export { pointAt };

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
 * else the inline markdown turns what was just typed into an element, else an auto-replace rewrites
 * what was just typed (item 2). True when any of them changed the page.
 */
export function afterTextInput(ctx: AssistCtx, typed: string): boolean {
	return markdownLineStart(ctx) || inlineMarkdown(ctx, typed) || autoReplace(ctx);
}

/** offidia's `markdownShortcut` (edit-input.js:81-99): the line-start rules, `p` only, one step. A cell answers
 * false: it holds no block to convert, and the table block's own hidden text must not be written. */
function markdownLineStart(ctx: AssistCtx): boolean {
	if (ctx.cell !== undefined) return false;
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
			// flag, and for a divider the fresh `p` the caret moves into. A ` ``` ` code block takes
			// the remembered language, as `convertTo` gives the slash row and the turn menu (offidia
			// does it in the same place, edit-block-ops.js:19).
			rangeOf(el, 0, m[0].length).deleteContents();
			model.setText(id, el.innerHTML);
			model.convert(id, rule.type);
			if (rule.checked === true) model.set(id, { checked: true });
			if (rule.type === 'code') {
				const lang = lastCodeLang();
				if (lang !== '') model.set(id, { lang });
			}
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

/** offidia's `inlineShortcut` (edit-input.js:116-147), as one step anchored at the caret: only the
 * three closing marks can fire it, in a text block that is not `code`, with a collapsed caret in a
 * text node outside an inline `<code>`. The first rule whose `re` matches the text before the caret
 * wins; the matched characters of that node become the tag's element holding `m[1]`. After the step
 * (its re-sync built fresh DOM) the caret goes right after the element, outside it: after a DOM-only
 * U+200B (Chromium pulls any caret at the element's edge inside it), which the next keystroke drops
 * (`dropZwsp`) — the model never stores it, `sanitizeInline` strips it. */
function inlineMarkdown(ctx: AssistCtx, typed: string): boolean {
	if (typed === '$') return inlineTex(ctx);
	if (typed !== '`' && typed !== '*' && typed !== '~') return false;
	const { el } = ctx;
	if (!richText(ctx)) return false; // `code` is no `TEXT_TYPES` member
	const r = collapsedRange(el);
	if (r === undefined) return false;
	const node = r.startContainer;
	if (!(node instanceof Text) || node.parentElement?.closest('code')) return false;
	const off = r.startOffset;
	const before = node.data.slice(0, off);
	for (const rule of INLINE_RULES) {
		const m = before.match(rule.re);
		if (m === null) continue;
		const inner = m[1] ?? '';
		// offidia's `len`: the `i` rule's match may have taken the character before the opening `*`
		// (its `(?:^|[^*])` prefix); that one is not part of the run being wrapped.
		const len = rule.tag === 'i' && m[0].length > inner.length + 2 ? m[0].length - 1 : m[0].length;
		const caret = caretOffset(el);
		const start = caret - len; // the plain-text offset where the match began
		const stepped = textStep(ctx, caret, () => {
			const w = document.createElement(rule.tag);
			w.textContent = inner;
			const cut = document.createRange();
			cut.setStart(node, off - len);
			cut.setEnd(node, off);
			cut.deleteContents();
			cut.insertNode(w);
		});
		// A cell whose row or column is gone: no step ran, and no caret is placed.
		if (!stepped) return false;
		// The step's observer re-synced the editable from the stored string, so the element is found
		// again by one of the characters it now holds.
		const w = tagAround(el, start + 1, rule.tag);
		if (w === null) return true;
		const sel = document.getSelection();
		if (sel === null) return true;
		// Chrome normalises a caret at the element's own edge — including offset 0 of a text node
		// standing right after it — into the element, so the caret rests after a width-less space
		// instead (offidia's, edit-input.js:135-143). The next keystroke drops it (`dropZwsp`).
		const nr = document.createRange();
		const zwsp = document.createTextNode('\u200b');
		w.after(zwsp);
		nr.setStart(zwsp, 1);
		nr.collapse(true);
		sel.removeAllRanges();
		sel.addRange(nr);
		return true;
	}
	return false;
}

/** offidia's `$$식$$` rule (edit-input.js:115, D-040): the second `$$` typed turns the TeX between into an equation, as
 * one step anchored at the caret, the caret right after it (`caretAfter`). The TeX holds no `$`, no line break and
 * more than blanks, inside one text node outside an inline `<code>` or an equation; otherwise it stays text. */
function inlineTex(ctx: AssistCtx): boolean {
	const { el } = ctx;
	if (!richText(ctx)) return false;
	const r = collapsedRange(el);
	if (r === undefined) return false;
	const node = r.startContainer;
	if (!(node instanceof Text) || node.parentElement?.closest('code, [data-tex]')) return false;
	const off = r.startOffset;
	const m = node.data.slice(0, off).match(/\$\$([^$\n]*[^$\s][^$\n]*)\$\$$/);
	if (m === null) return false;
	const len = m[0].length;
	const caret = caretOffset(el);
	const start = caret - len;
	const stepped = textStep(ctx, caret, () => {
		const span = document.createElement('span');
		span.setAttribute('data-tex', '');
		span.textContent = m[1] ?? '';
		const cut = document.createRange();
		cut.setStart(node, off - len);
		cut.setEnd(node, off);
		cut.deleteContents();
		cut.insertNode(span);
	});
	if (!stepped) return false;
	const chip = chipAt(el, start);
	if (chip !== null) caretAfter(el, chip);
	return true;
}

/** offidia's `dropZwsp` (edit-input.js:101-112): when the collapsed caret sits in a text node holding
 * the DOM-only U+200B along with a real character, the U+200B goes out and the caret stays on the
 * same character — one less when the U+200B stood before it. Nothing otherwise. */
export function dropZwsp(): void {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0 || !sel.isCollapsed) return;
	const n = sel.focusNode;
	if (!(n instanceof Text)) return;
	const data = n.data;
	if (!data.includes('\u200b') || data === '\u200b') return;
	const off = sel.focusOffset;
	const i = data.indexOf('\u200b');
	n.deleteData(i, 1);
	const r = document.createRange();
	r.setStart(n, Math.min(n.length, off - (i < off ? 1 : 0)));
	r.collapse(true);
	sel.removeAllRanges();
	sel.addRange(r);
}

/** offidia's `autoText` and `replaceTyped` (edit-autoreplace-emoji.js:18-40): the characters right
 * before the caret, in their text node only, rewritten as one step; the caret right after. The
 * `AUTO_TEXT` pairs first; then, when they find nothing, a `:name:` whose closing colon has just
 * landed (offidia's `emojiColon`, edit-autoreplace-emoji.js:100-106), replaced by its emoji. A picture's or file's
 * caption gets it too (offidia's one input handler runs it there, edit-input.js), though no other assist. */
export function autoReplace(ctx: AssistCtx): boolean {
	const { model, id, el } = ctx;
	const type = ctx.cell === undefined ? model.block(id)?.type : undefined;
	if (!richText(ctx) && (type === undefined || !CAPTIONED.has(type))) return false;
	const r = collapsedRange(el);
	if (r === undefined) return false;
	const node = r.startContainer;
	if (!(node instanceof Text) || node.parentElement?.closest('code')) return false;
	const off = r.startOffset;
	const before = node.data.slice(0, off);
	// inside a `$$…` not yet closed the member is typing TeX: `->` stays itself (offidia's
	// edit-autoreplace-emoji.js:11)
	if ((before.match(/\$\$/g) ?? []).length % 2 === 1) return false;
	const rule = AUTO_TEXT.find(([from]) => before.endsWith(from));
	if (rule !== undefined) {
		// A block `p` whose whole text is `--` or `-->` keeps its dashes, so the next `-` can still make a
		// divider (offidia's escape, edit-autoreplace-emoji.js:35); a cell makes no divider.
		const whole = el.textContent ?? '';
		const para = ctx.cell === undefined && model.block(id)?.type === 'p';
		if (para && (whole === '--' || whole === '-->')) return false;
		const [from, to] = rule;
		return replaceTyped(ctx, node, off, from.length, to);
	}
	// `:name:` just closed, at the line's start or after a space (offidia's emojiColon): its emoji, when it has one.
	const colon = before.match(/(?:^|\s):([^\s:]{1,30}):$/);
	if (colon === null) return false;
	const name = colon[1] ?? '';
	const emoji = emojiByName(name);
	if (emoji === null) return false;
	return replaceTyped(ctx, node, off, name.length + 2, emoji);
}

/** The `from` characters ending at `off` in `node` become `to`, as one `structural` step anchored at
 * the caret (offidia's `replaceTyped`): the replacement remembered, by the editable's key, for the Backspace
 * that takes it back, and the caret put right after it. False when no step ran (a cell whose row or column is
 * gone): nothing remembered, no caret placed. */
function replaceTyped(ctx: AssistCtx, node: Text, off: number, from: number, to: string): boolean {
	const { model, el } = ctx;
	const offset = caretOffset(el);
	const stepped = textStep(ctx, offset, () => {
		node.replaceData(off - from, from, to);
	});
	if (!stepped) return false;
	// The step's observer re-syncs the editable from the stored string, and the browser's own restore
	// maps the caret to the same place right after the replacement; this keeps the placement in the
	// assist's own hands, and `setCaret` is idempotent either way.
	const at = offset - from + to.length;
	lastAuto = { id: editKey(ctx), offset: at, after: Y.snapshot(model.doc) };
	setCaret(el, at);
	return true;
}

/**
 * Backspace right after an auto-replace in this editable (the block, or the very cell, it replaced in), the caret
 * not moved since: one undo, which brings back the typed characters. True when it did.
 */
export function undoAutoReplace(ctx: AssistCtx): boolean {
	const a = lastAuto;
	if (a === null) return false;
	lastAuto = null; // fired or not, its chance is over (offidia's `lastAuto = null` first)
	if (a.id !== editKey(ctx)) return false;
	const r = collapsedRange(ctx.el);
	if (r === undefined || caretOffset(ctx.el) !== a.offset) return false;
	const now = Y.snapshot(ctx.model.doc);
	if (!Y.equalSnapshots(now, a.after)) return false;
	const restore = ctx.undo.undo();
	if (restore !== undefined && restore !== null && 'caret' in restore) {
		const c = restore.caret;
		ctx.nav.focus(c.cell === undefined ? c.id : cellKey(c.id, c.cell[0], c.cell[1]), c.offset);
	}
	return true;
}

/** Forget the remembered replacement (any key but Backspace, and any other change, ends its chance). */
export function forgetAutoReplace(): void {
	lastAuto = null;
}

/** offidia's `insideTag` (ui-format-toolbar.js:19-26): the nearest `tag` element around the
 * selection, only while it sits inside this block's editable. */
export function insideTag(el: HTMLElement, tag: string): Element | null {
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
export function tagAround(el: HTMLElement, offset: number, tag: string): Element | null {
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
	const { el } = ctx;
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
	const stepped = textStep(ctx, start, () => {
		if (hit !== null) {
			hit.replaceWith(...hit.childNodes);
		} else {
			const w = document.createElement(tag);
			w.append(r.extractContents());
			for (const x of Array.from(w.querySelectorAll(tag))) x.replaceWith(...x.childNodes);
			r.insertNode(w);
		}
	});
	if (!stepped) return; // a cell whose row or column is gone: nothing changed, the selection left alone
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
