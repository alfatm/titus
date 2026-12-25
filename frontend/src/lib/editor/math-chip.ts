// An equation inside text (D-040): stored as `<span data-tex="">TeX</span>`, the TeX the span's own text (a line
// break in it `<br>`), so every offset of the editor, search, comments and merging read it as text. It is drawn as a
// person's chip is: one unit, `contenteditable="false"` in an editable, the MathML in an open shadow root on the span,
// so the light text stays the TeX and `innerHTML` gives back the stored form. Before the library has loaded the
// source shows, muted; a formula that does not parse shows its source in the danger colour, the reason as its title.
//
// The editor of one equation is `TexPopover.svelte`, mounted once by the page; the commands here ask it to open
// (`openTex`): over a chip, over selected words that become one, or empty at the caret, where nothing is written until
// something is typed and saved. An equation block (its whole text the TeX) opens the same editor, over the block
// (`openTexBlock`).

import { tick } from 'svelte';

import { caretOffset, offsetOf } from './caret';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import { htmlIndexOfTextOffset } from './model/caret-map';
import { textToHtml } from './model/sanitize';
import { editKey, textLive, textStep } from './assist';
import type { AssistCtx } from './assist';
import type { PageModel } from './model/page';
import type { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import { loadTex, texLoaded, texMarkup, texOf, texSheet, whenTexLoaded } from './tex';

export { texOf } from './tex';

/** How an equation's span opens in the stored form: the sanitiser writes it so and only so. */
export const TEX_OPEN = '<span data-tex="">';

/** The stored form of an equation holding `tex`: its text escaped, each line break a `<br>`. */
export function texSpanHtml(tex: string): string {
	return TEX_OPEN + textToHtml(tex) + '</span>';
}


/** The equations of a stored text, in order: where each span opens, where it ends (after its `</span>`), and its
 * inner HTML. The stored form nests nothing in one, so its first `</span>` closes it. */
export function storedSpans(html: string): Array<{ start: number; end: number; inner: string }> {
	const out: Array<{ start: number; end: number; inner: string }> = [];
	let at = html.indexOf(TEX_OPEN);
	while (at >= 0) {
		const close = html.indexOf('</span>', at + TEX_OPEN.length);
		if (close < 0) break;
		out.push({ start: at, end: close + 7, inner: html.slice(at + TEX_OPEN.length, close) });
		at = html.indexOf(TEX_OPEN, close + 7);
	}
	return out;
}

/** `i`, or the end of the equation of `html` it stands inside: nothing is ever put inside one. */
export function outsideTex(html: string, i: number): number {
	for (const span of storedSpans(html)) {
		if (i > span.start && i < span.end) return span.end;
	}
	return i;
}

/** Where an equation stands in a text. */
export const TEX_SEL = 'span[data-tex]';

/** What a chip's shadow root shows now, so a repaint that changes nothing redraws nothing. */
const shown = new WeakMap<Element, string>();

/** The open shadow root of a chip `span` (an equation's, a date's) to draw `key` into: null when it shows `key`
 * already, or the span is not in the live document (an inert one draws nothing). */
export function chipShadow(span: HTMLElement, key: string): ShadowRoot | null {
	if (span.ownerDocument !== document || typeof span.attachShadow !== 'function') return null;
	if (shown.get(span) === key && span.shadowRoot !== null) return null;
	const root = span.shadowRoot ?? span.attachShadow({ mode: 'open' });
	shown.set(span, key);
	return root;
}

/** The look inside a chip's shadow root: the source in the editor's monospace, muted while the library loads, in the
 * danger colour when it does not parse. */
const LOOK =
	':host{border-radius:3px;padding:0 1px}' +
	'.src{font-family:var(--mono);font-size:.9em;white-space:pre-wrap}' +
	'.wait{color:var(--muted)}' +
	'.bad{color:var(--danger)}';

/** The chip `span` drawn from its TeX: the MathML in its shadow root once the library has loaded, its source before
 * (and the load asked for), or when it does not parse; `display`, as a displayed formula (an equation block's). Only in
 * the live document: an inert one draws nothing. */
export function drawMath(span: HTMLElement, display = false): void {
	const tex = texOf(span);
	const ready = texLoaded();
	const root = chipShadow(span, (ready ? 'm' : 'w') + (display ? 'd' : 'i') + tex);
	if (root === null) return;
	const sheet = texSheet();
	if (sheet !== undefined) root.adoptedStyleSheets = [sheet];
	const style = `<style>${LOOK}</style>`;
	if (!ready) {
		root.innerHTML = `${style}<span class="src wait"><slot></slot></span>`;
		whenTexLoaded(() => {
			if (span.isConnected) drawMath(span, display);
		});
		loadTex().catch(() => {
			// the source stays shown; the next equation drawn asks again
		});
		return;
	}
	const made = texMarkup(tex, display);
	if ('mathml' in made) {
		// Temml escapes the source it writes and draws no link or class with `trust` off: its markup is the formula's.
		// The zero-width space before it: Chromium's End stops dead on a line that starts with a bare `<math>`.
		root.innerHTML = `${style}\u200b${made.mathml}`;
		return;
	}
	root.innerHTML = `${style}<span class="src bad"><slot></slot></span>`;
	root.querySelector('.bad')?.setAttribute('title', made.error);
}

/** Every equation inside `root` drawn (`drawMath`), and `contenteditable="false"` on it when `edit`: one unit, as a
 * person's chip is. */
export function decorateMath(root: HTMLElement, edit: boolean): void {
	for (const span of root.querySelectorAll<HTMLElement>('span[data-tex]')) {
		if (edit) span.setAttribute('contenteditable', 'false');
		drawMath(span);
	}
}

/** The equation chip around `node` inside the editable `el` (a date's with `sel`); null when there is none. */
export function chipAround(el: HTMLElement, node: Node | null, sel = TEX_SEL): HTMLElement | null {
	const at = node instanceof Element ? node : (node?.parentElement ?? null);
	const chip = at?.closest<HTMLElement>(sel) ?? null;
	return chip !== null && chip !== el && el.contains(chip) ? chip : null;
}

/** The equation the selection is inside `el` (a date with `of`): a selection inside one chip, or one covering exactly
 * one chip and nothing else; null otherwise. */
export function selectedChip(el: HTMLElement, of = TEX_SEL): HTMLElement | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return null;
	const r = sel.getRangeAt(0);
	if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
	const inside = chipAround(el, r.startContainer, of);
	if (inside !== null && chipAround(el, r.endContainer, of) === inside) return inside;
	if (r.collapsed) return null;
	const chips = [...el.querySelectorAll<HTMLElement>(of)].filter((chip) => r.intersectsNode(chip));
	if (chips.length !== 1) return null;
	const chip = chips[0];
	const whole = document.createRange();
	whole.selectNode(chip);
	const text = r.toString().replace(/\u200b/g, '');
	return text === (chip.textContent ?? '') && r.compareBoundaryPoints(Range.START_TO_START, whole) >= 0 ? chip : null;
}

/** Whether the editable of `ctx` takes equations, and dates (D-044): a live table cell, or a block of rich text or a
 * caption. A code block, the title and a comment never do. */
export function texEditable(ctx: AssistCtx): boolean {
	if (ctx.cell !== undefined) return textLive(ctx);
	const v = ctx.model.block(ctx.id);
	return v !== undefined && (TEXT_TYPES.has(v.type) || CAPTIONED.has(v.type));
}

/** The stored text of the editable of `ctx`; undefined when it is gone. */
export function storedOf(ctx: AssistCtx): string | undefined {
	if (ctx.cell !== undefined) return ctx.model.cell(ctx.id, ctx.cell[0], ctx.cell[1]);
	const v = ctx.model.block(ctx.id);
	return v === undefined ? undefined : (v.html ?? '');
}

/** What the editor of an equation is asked to open on. */
export interface TexRequest {
	ctx: AssistCtx;
	/** Where in the stored text: the index its span opens at, or for a `fresh` one where it will go. */
	at: number;
	/** No equation yet: one is written only once something is typed and saved. */
	fresh: boolean;
	/** The TeX it opens with. */
	tex: string;
	/** Where it stands on screen, for the popover to stand under. */
	anchor: DOMRect;
}

/** The page's editor of an equation (`TexPopover.svelte`), while one is mounted. */
let opener: ((req: TexRequest | TexBlockRequest) => void) | null = null;

/** The editor that answers `openTex`; null when it goes. */
export function setTexOpener(fn: ((req: TexRequest | TexBlockRequest) => void) | null): void {
	opener = fn;
}

/** Ask the page's editor of an equation to open; false when no editor is mounted. */
function openTex(req: TexRequest | TexBlockRequest): boolean {
	if (opener === null) return false;
	opener(req);
	return true;
}

/** What the editor is asked to open on for an equation block: the block's whole text is its TeX. */
export interface TexBlockRequest {
	block: { model: PageModel; undo: PageUndo; nav: EditorNav; id: string };
	/** The TeX it opens with. */
	tex: string;
	/** Where the block stands on screen, for the popover to stand under. */
	anchor: DOMRect;
	/** Told the field's TeX as it is typed, for the block to draw, and null once the editor closes: nothing is stored
	 * until the save. */
	draft?: (tex: string | null) => void;
}

/** Ask the page's editor to open over an equation block; false when no editor is mounted. */
export function openBlockTex(req: TexBlockRequest): boolean {
	return openTex(req);
}

/** The equation blocks drawn in a page that can change, by id: each opens the editor over itself. */
const blockOpeners = new Map<string, () => boolean>();

/** Equation block `id`'s own way to open the editor over itself, until the answer is called. */
export function setTexBlockOpener(id: string, fn: () => boolean): () => void {
	blockOpeners.set(id, fn);
	return () => {
		if (blockOpeners.get(id) === fn) blockOpeners.delete(id);
	};
}

/** Open the editor over equation block `id` once the page has drawn it (a block just made or turned is drawn on the
 * next tick); false when it is not drawn in a page that can change. */
export async function openTexBlock(id: string): Promise<boolean> {
	await tick();
	const open = blockOpeners.get(id);
	return open === undefined ? false : open();
}

/** The caret's box in the viewport, or `el`'s own when the caret has none (an empty line). */
function caretBox(el: HTMLElement): DOMRect {
	const sel = document.getSelection();
	const r = sel !== null && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
	const box = r?.getBoundingClientRect();
	return box !== undefined && (box.width > 0 || box.height > 0) ? box : el.getBoundingClientRect();
}

/** Open the editor of the equation `chip` in the editable of `ctx`: found in the stored text as the equation of the
 * same place in the order. False when the editable takes none, or the screen does not hold what is stored. */
export function openChip(ctx: AssistCtx, chip: HTMLElement): boolean {
	if (!texEditable(ctx) || !ctx.el.isContentEditable) return false;
	const html = storedOf(ctx);
	if (html === undefined) return false;
	const n = [...ctx.el.querySelectorAll('span[data-tex]')].indexOf(chip);
	const span = storedSpans(html)[n];
	if (n < 0 || span === undefined) return false;
	return openTex({ ctx, at: span.start, fresh: false, tex: texOf(chip), anchor: chip.getBoundingClientRect() });
}

/** Open an empty editor at the plain-text `offset` of the editable of `ctx`: nothing is written until something is
 * typed and saved. False when the editable takes no equation. */
export function openFresh(ctx: AssistCtx, offset: number): boolean {
	if (!texEditable(ctx) || !ctx.el.isContentEditable) return false;
	const html = storedOf(ctx);
	if (html === undefined) return false;
	const at = outsideTex(html, htmlIndexOfTextOffset(html, offset));
	return openTex({ ctx, at, fresh: true, tex: '', anchor: caretBox(ctx.el) });
}

/** The selection's words of `el` as TeX: their text, a `<br>` as a line break, trimmed. */
function selectedTex(r: Range): string {
	const box = document.createElement('div');
	box.append(r.cloneContents());
	return texOf(box).trim();
}

/**
 * Ctrl+Shift+E and the format bar's √x over the editable of `ctx` (offidia's `inlineMathCommand`): a selection inside
 * or exactly over one equation opens it; selected words inside the editable become the TeX of a new equation, one
 * undo step, and its editor opens; no selection (or only blanks) opens an empty editor at the caret. False when the
 * editable takes no equation or the selection is not inside it.
 */
export function texCommand(ctx: AssistCtx): boolean {
	const { el } = ctx;
	if (!texEditable(ctx)) return false;
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return false;
	const r = sel.getRangeAt(0);
	if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return false;
	const chip = selectedChip(el);
	if (chip !== null) return openChip(ctx, chip);
	const tex = r.collapsed ? '' : selectedTex(r);
	const start = caretOffset(el);
	if (tex === '') return openFresh(ctx, start);
	const span = document.createElement('span');
	span.setAttribute('data-tex', '');
	span.innerHTML = textToHtml(tex);
	const stepped = textStep(ctx, start, () => {
		r.deleteContents();
		r.insertNode(span);
	});
	if (!stepped) return false;
	const made = chipAt(el, start);
	if (made === null) return true;
	return openChip(ctx, made);
}

/** The equation chip of `el` (a date's with `sel`) that starts at the plain-text `offset`; null when none. */
export function chipAt(el: HTMLElement, offset: number, sel = TEX_SEL): HTMLElement | null {
	for (const chip of el.querySelectorAll<HTMLElement>(sel)) {
		if (offsetOf(el, chip, 0) === offset) return chip;
	}
	return null;
}

/** The caret right after `chip`, outside it, in its editable `el`, focused: after a DOM-only U+200B, which the next
 * keystroke drops, as the inline formats' caret does (Chromium pulls a caret at a non-editable's edge inside it). */
export function caretAfter(el: HTMLElement, chip: HTMLElement): void {
	el.focus({ preventScroll: true });
	const sel = document.getSelection();
	if (sel === null) return;
	const next = chip.nextSibling;
	const holder = next instanceof Text && next.data.startsWith('\u200b') ? next : document.createTextNode('\u200b');
	if (holder !== next) chip.after(holder);
	const r = document.createRange();
	r.setStart(holder, 1);
	r.collapse(true);
	sel.removeAllRanges();
	sel.addRange(r);
}

/** The `n`th equation chip of the editable of `ctx` (a date's with `sel`) once its text is drawn again, the caret put
 * after it; else the caret at the plain-text `offset`. */
export function caretAfterNth(ctx: AssistCtx, n: number, offset: number, sel = TEX_SEL): void {
	const chip = ctx.el.isConnected ? ctx.el.querySelectorAll<HTMLElement>(sel)[n] : undefined;
	if (chip !== undefined) caretAfter(ctx.el, chip);
	else ctx.nav.focus(editKey(ctx), offset);
}
