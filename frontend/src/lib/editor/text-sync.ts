// The typing path of one text editable, moved out of `Block.svelte` so a block and a table cell store typing the
// same way: the caret taken on `beforeinput`, the editable read and written on every `input`, the sanitiser's
// strips re-synced out of the DOM, a change from elsewhere shown with the caret after the same character (or the same
// words selected), and the editable's own write never rewriting its DOM. Which text it reads and writes is a `TextTarget`.
//
// While an IME composition is open the DOM is the IME's: a change from elsewhere is stored as ever but not drawn
// until the composition ends, since redrawing loses the composition's node and the IME may put its word in twice.
// The member's typing meanwhile is still written on every `input`, now against the older text the DOM shows: their
// own edit (the one span between that text and the DOM) is carried over the changes made elsewhere and applied to
// the text as it stands, so it never takes one of them back. A change is followed through its own Yjs delta; one
// that cannot be followed (no delta, or a delta that does not fit the text the DOM shows) is drawn at once, as
// before: nothing is lost then either, since every keystroke is stored already.

import {
	caretInside,
	caretOffset,
	codeCaretOffset,
	codeOffsetAt,
	holdSelection,
	mapCaretOffset,
	mapStartOffset,
	offsetOf,
	putSelection,
	readCodeText,
	setCaret
} from './caret';
import { highlightCode } from './code-highlight';
import { paintMarks, paintedMarksHtml } from './comment-paint';
import { decorateMentions, decoratedMentionsHtml } from './mention-chip';
import type { BlockLookup } from './mention-chip';
import type { PageModel } from './model/page';
import { applyDelta, htmlIndexOfTextOffset, mapIndex, pieceAround, repeated, textOffsetOfHtmlIndex } from './model/caret-map';
import type { TextDelta } from './model/caret-map';
import { htmlToText, sanitizeInline, textToHtml } from './model/sanitize';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { PageUndo, Restore } from './model/undo';
import type { MentionPage, MentionPerson, PageLookup } from './page-ops';
import { markText } from './text-marks';

/** What an editable shows of its stored text: inline HTML, a code block's text and language, or nothing (a type
 * that keeps its text out of sight). */
export type Shown =
	| { kind: 'rich'; html: string }
	| { kind: 'code'; text: string; lang?: string }
	| { kind: 'none' };

/** The stored text one editable reads and writes. */
export interface TextTarget {
	/** What the editable shows now; undefined when the target is gone (a removed block: the list takes the row away). */
	shown(): Shown | undefined;
	/** The `Restore` of a caret at `offset` in this editable. */
	caretAt(offset: number): Restore;
	/** Store `next` — the editable's `innerHTML`, or a code block's text — anchored at `before`; `format`: a format
	 * input or a paste, a step of its own. */
	write(next: string, before: Restore, format: boolean): void;
	/** Inside the observer of a change: that change's edit of this text (`PageModel.textDelta`); undefined when the
	 * change left the text alone, and outside an observer. */
	delta?(): TextDelta | undefined;
}

/** A block's own text: `model.block(id)` read as `rich` for `TEXT_TYPES` and `CAPTIONED` (its `html`), `code` for
 * `code` (its `text` and `lang`), `none` otherwise; written through `undo.typing(id, next, before)`, or
 * `undo.structural(before, () => model.setText(id, next))` for a format input or a paste; the caret `{ caret: { id, offset } }`. */
export function blockTarget(model: PageModel, undo: PageUndo, id: string): TextTarget {
	return {
		shown: () => {
			const v = model.block(id);
			if (v === undefined) return undefined;
			if (v.type === 'code') return { kind: 'code', text: v.text ?? '', lang: v.lang };
			if (TEXT_TYPES.has(v.type) || CAPTIONED.has(v.type)) return { kind: 'rich', html: v.html ?? '' };
			return { kind: 'none' };
		},
		caretAt: (offset) => ({ caret: { id, offset } }),
		write: (next, before, format) => {
			if (format) undo.structural(before, () => model.setText(id, next));
			else undo.typing(id, next, before);
		},
		delta: () => model.textDelta(id)
	};
}

/** What an editable shows as the shared text stores it: a code block's text written as it is stored
 * (`textToHtml`); undefined for a type that shows no text. */
function storedOf(v: Shown | undefined): string | undefined {
	if (v === undefined || v.kind === 'none') return undefined;
	return v.kind === 'rich' ? v.html : textToHtml(v.text);
}

/** The index in `stored` of the plain-text `offset` the editable counts (a code block counts a `<br>` as the
 * newline it stands for). */
function indexAt(stored: string, offset: number, code: boolean): number {
	return code ? textToHtml(htmlToText(stored).slice(0, offset)).length : htmlIndexOfTextOffset(stored, offset);
}

/** The plain-text offset the editable counts at index `index` of `stored`. */
function offsetAt(stored: string, index: number, code: boolean): number {
	return code ? htmlToText(stored.slice(0, index)).length : textOffsetOfHtmlIndex(stored, index);
}

/** The one span in which `a` and `b` differ: `a`'s `[from, to)` became `text`. Never splits a surrogate pair,
 * a tag or an entity. */
interface Span {
	from: number;
	to: number;
	text: string;
}

function changed(a: string, b: string): Span {
	if (a === b) return { from: a.length, to: a.length, text: '' };
	const shorter = Math.min(a.length, b.length);
	let from = 0;
	while (from < shorter && a[from] === b[from]) from++;
	from = Math.min(pieceAround(a, from)[0], pieceAround(b, from)[0]);
	if (from > 0 && isHigh(a.charCodeAt(from - 1))) from--;
	let tail = 0;
	while (tail < shorter - from && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	if (tail > 0 && isLow(a.charCodeAt(a.length - tail))) tail--;
	// a tail that starts inside a tag or an entity of either text gives that one up whole
	for (let was = -1; was !== tail; ) {
		was = tail;
		for (const html of [a, b]) tail = html.length - pieceAround(html, html.length - tail)[1];
	}
	return { from, to: a.length - tail, text: b.slice(from, b.length - tail) };
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

/** A text whose editable is held back while a composition is open: `picture` is the stored text the DOM shows,
 * `now` the stored text as it stands, and `from[i]` the index in `picture` of `now`'s character `i`, -1 for one
 * put in elsewhere since. */
interface Behind {
	picture: string;
	now: string;
	from: number[];
}

/** `b` moved on by a change made elsewhere; false when `delta` does not turn `b.now` into `now`. Characters deleted and
 * put in again at one place (a format, an undo: the words rewritten with their tags) are the same characters
 * (`repeated`), so a word being composed there stays where it is and is not taken for deleted. */
function follow(b: Behind, delta: TextDelta, now: string): boolean {
	if (applyDelta(b.now, delta) !== now) return false;
	const from: number[] = [];
	let at = 0;
	for (let i = 0; i < delta.length; ) {
		const kept = delta[i].retain;
		if (kept !== undefined) {
			for (let k = 0; k < kept; k++) from.push(b.from[at + k]);
			at += kept;
			i++;
			continue;
		}
		let gone = 0;
		let put = 0;
		for (; i < delta.length && delta[i].retain === undefined; i++) {
			const text = delta[i].insert;
			gone += delta[i].delete ?? 0;
			put += typeof text === 'string' ? text.length : 0;
		}
		const was = { html: b.now, from: at, to: at + gone };
		for (const old of repeated(was, { html: now, from: from.length, to: from.length + put })) {
			from.push(old < 0 ? -1 : b.from[old]);
		}
		at += gone;
	}
	for (; at < b.from.length; at++) from.push(b.from[at]);
	b.now = now;
	b.from = from;
	return true;
}

/** Where index `at` of `b.picture` stands in `b.now`: after the last character still there that stood before it,
 * so text put in elsewhere right there stands after it. */
function nowIndex(b: Behind, at: number): number {
	let out = 0;
	for (let i = 0; i < b.from.length; i++) if (b.from[i] >= 0 && b.from[i] < at) out = i + 1;
	return out;
}

/**
 * The member's own edit `own` of `b.picture` carried over the changes made elsewhere: the span's characters still
 * in `b.now` go, its new text goes where they stood (a bare insertion right after the character before it), and
 * every character put in elsewhere stays, inside the span too. Moves `b` on to the edited picture and answers the
 * texts the writes pass through, each one changed span from the one before, so no write types a character put in
 * elsewhere over again (one Ctrl+Z would then take it back).
 */
function carry(b: Behind, own: Span): string[] {
	const { from, to, text } = own;
	const shift = text.length - (to - from);
	const firstAfter = b.from.findIndex((f) => f >= from);
	const at = from === to ? nowIndex(b, from) : firstAfter < 0 ? b.now.length : firstAfter;
	// the runs of the span's characters still standing, as [start, end) of `b.now`
	const runs: Array<[number, number]> = [];
	const next: number[] = [];
	for (let i = 0; i < b.from.length; i++) {
		if (i === at) for (let k = 0; k < text.length; k++) next.push(from + k);
		const f = b.from[i];
		const gone = f >= from && f < to;
		if (gone && runs.length > 0 && runs[runs.length - 1][1] === i) runs[runs.length - 1][1] = i + 1;
		else if (gone) runs.push([i, i + 1]);
		else next.push(f < from ? f : f + shift);
	}
	if (at === b.from.length) for (let k = 0; k < text.length; k++) next.push(from + k);
	// right to left, so each edit's indexes still hold; the new text joins the run that starts where it goes
	const steps: string[] = [];
	let cur = b.now;
	const placed = runs.some(([start]) => start === at);
	const edits = runs.map(([start, end]): [number, number, string] => [start, end, start === at ? text : '']);
	if (!placed && text !== '') edits.push([at, at, text]);
	edits.sort((x, y) => y[0] - x[0]);
	for (const [start, end, put] of edits) {
		cur = cur.slice(0, start) + put + cur.slice(end);
		steps.push(cur);
	}
	b.picture = b.picture.slice(0, from) + text + b.picture.slice(to);
	b.now = cur;
	b.from = next;
	return steps;
}

/** The typing path of one editable over `target`. */
export class TextSync {
	/** Up while a write of this editable runs, and while the component runs a step of its own over it (a checkbox,
	 * the wrap button, a paste): the transaction now running started from this editable, whose DOM already shows it,
	 * so the observer leaves the DOM alone then. */
	selfEdit = false;
	/** Up while the component types a paste of its own (`insertHTML`): the `input` it runs is a paste, written as a
	 * step of its own like the browser's own (`insertFromPaste`). */
	pasting = false;
	/** Whether `fill` marked the characters changed since an earlier text. */
	private compared = false;
	/** The detached parser used to compare the browser's highlighted HTML serialisation. */
	private inert: Document | undefined;
	/** The caret of the input currently arriving, taken by its `beforeinput` (offidia's `preInput`). */
	private pendingBefore: number | null = null;
	/** Whether an IME composition is open in the editable (`compositionStart` to `compositionEnd`). */
	private composing = false;
	/** The stored text the DOM was last drawn from or written to; undefined before the first fill. */
	private drawn: string | undefined;
	/** While a composition holds the DOM back from a change made elsewhere: what it shows and what is stored. */
	private behind: Behind | null = null;
	/** The span of the drawn text the open composition typed, `[from, to)`; null before its first write. */
	private composed: [number, number] | null = null;

	constructor(
		private readonly target: TextTarget,
		private readonly opts: {
			readonly: boolean;
			pages: () => MentionPage[] | undefined;
			/** A page `pages` lacks, looked up (`PageOps.page`); absent: such a page reads as gone. */
			page?: PageLookup;
			/** Where a block chip's block lands (`PageOps.block`); absent: every block chip keeps its stored label. */
			blocks?: BlockLookup;
			/** The members a person's chip shows (`PageOps.people`); absent, or undefined: every chip its stored text. */
			people?: () => MentionPerson[] | undefined;
			/** The threads whose marks are lit (`comment-paint.ts`); absent, or undefined: none. */
			openTexts?: () => ReadonlySet<string> | undefined;
		}
	) {}

	/** The caret as a model offset: code counts each newline as the character it is stored as. */
	caretOffset(node: HTMLElement): number {
		return this.target.shown()?.kind === 'code' ? codeCaretOffset(node) : caretOffset(node);
	}

	/** `beforeinput`: keep this keystroke's caret; `historyUndo` / `historyRedo` keep none. */
	beforeInput(node: HTMLElement, event: InputEvent): void {
		// `historyUndo` / `historyRedo` are the editor's undo keys, routed by PageEditor; no caret to keep.
		const inputType = event.inputType;
		if (inputType === 'historyUndo' || inputType === 'historyRedo') return;
		this.pendingBefore = this.caretOffset(node);
	}

	/** `compositionstart`: from here to `compositionEnd` a change made elsewhere is stored but not drawn. */
	compositionStart(): void {
		this.composing = true;
		this.composed = null;
	}

	/**
	 * `compositionend`, and a blur that leaves a composition open: the composed text's last read, then
	 * the DOM drawn from the stored text with the caret after the composed word when a change was held back, else
	 * checked against it as after any input.
	 */
	compositionEnd(node: HTMLElement): void {
		this.composing = false;
		this.write(node, '');
		const b = this.behind;
		this.behind = null;
		if (b === null) {
			this.verify(node);
			return;
		}
		const v = this.target.shown();
		const code = v?.kind === 'code';
		const keep = caretInside(node);
		const at = keep ? offsetAt(b.now, nowIndex(b, indexAt(b.picture, this.caretOffset(node), code)), code) : 0;
		if (v !== undefined && this.draw(node, v) && keep) setCaret(node, at);
	}

	/** A focus leaving the editable with a composition still open ends it here: the browser may send no
	 * `compositionend` then. */
	blur(node: HTMLElement): void {
		if (this.composing) this.compositionEnd(node);
	}

	/**
	 * Read the editable and hand the whole text to the target, anchored at this keystroke's caret — always, an open
	 * composition included (offidia's `onInput` syncs the editable before it returns on `isComposing`):
	 * mid-composition the DOM holds text the model lacks, and a peer's change to this text would rewrite that DOM and
	 * lose the half-typed word. `compositionend` calls this once more as the final read. A format input (`formatBold`
	 * and friends) is its own undo step, not a continuation of the typing run (offidia ends the run around it,
	 * edit-input.js:33-38); so is a paste (`insertFromPaste`, or `pasting` up), which one Ctrl+Z takes back alone,
	 * the typing before it with the next. A cut and a drop stay in the run.
	 */
	write(node: HTMLElement, inputType: string): void {
		const code = this.target.shown()?.kind === 'code';
		const next = code ? readCodeText(node) : node.innerHTML;
		const offset = this.pendingBefore ?? this.caretOffset(node);
		this.pendingBefore = null;
		const was = this.drawn;
		let lost = false;
		this.selfEdit = true;
		try {
			const own = inputType.startsWith('format') || inputType === 'insertFromPaste' || this.pasting;
			if (this.behind !== null) lost = !this.writeBehind(this.behind, next, offset, code, own);
			else this.target.write(next, this.target.caretAt(offset), own);
		} finally {
			this.selfEdit = false;
		}
		if (lost) this.sync(node);
		if (lost || this.behind !== null) return;
		this.drawn = storedOf(this.target.shown());
		if (this.composing && was !== undefined && this.drawn !== undefined) this.compose(changed(was, this.drawn));
	}

	/** The open composition's span grown by `own`, an edit of the drawn text: the two joined when they touch, else
	 * `own`'s new text alone. */
	private compose(own: Span): void {
		const shift = own.text.length - (own.to - own.from);
		const c = this.composed;
		if (c !== null && own.from <= c[1] && own.to >= c[0]) {
			this.composed = [Math.min(c[0], own.from), Math.max(c[1], own.to) + shift];
		} else if (own.text !== '' || own.from !== own.to) {
			this.composed = [own.from, own.from + own.text.length];
		}
	}

	/** A write while the DOM is held back (`behind`): the member's own edit, picture to DOM, carried over what changed
	 * elsewhere (`carry`). Should a change elsewhere have deleted characters the composition typed, the edit takes
	 * the whole composed span, so the composed word stands whole where the deleted text was. A write the target did
	 * not store as carried (it was sanitised, or the text is gone) lets the DOM go: false, and the caller draws it. */
	private writeBehind(b: Behind, next: string, offset: number, code: boolean, format: boolean): boolean {
		const dom = code ? textToHtml(next) : sanitizeInline(next);
		let own = changed(b.picture, dom);
		const shift = own.text.length - (own.to - own.from);
		const c = this.composed;
		const kept = c === null ? 0 : b.from.filter((f) => f >= c[0] && f < c[1]).length;
		if (c !== null && kept < c[1] - c[0]) {
			const empty = own.from === own.to && own.text === '';
			const from = empty ? c[0] : Math.min(own.from, c[0]);
			const to = empty ? c[1] : Math.max(own.to, c[1]);
			own = { from, to, text: dom.slice(from, to + (empty ? 0 : shift)) };
		}
		const caret = this.target.caretAt(offsetAt(b.now, nowIndex(b, indexAt(b.picture, offset, code)), code));
		this.compose(own);
		for (const text of carry(b, own)) this.target.write(code ? htmlToText(text) : text, caret, format);
		if (storedOf(this.target.shown()) === b.now) return true;
		this.behind = null;
		this.drawn = undefined;
		return false;
	}

	/**
	 * After the write: the DOM may still show what the model did not store — an image or styling the sanitiser
	 * stripped, the lone `<br>` Chrome leaves when the text is emptied. Re-sync from the model, the caret mapped along,
	 * so the screen never claims text that is not in the model. True when it re-read the editable from the model
	 * (it called `sync`), false otherwise.
	 */
	verify(node: HTMLElement): boolean {
		const v = this.target.shown();
		if (v === undefined) return false;
		// Mid-composition the DOM is the IME's: only a change made elsewhere to this text reaches it, held back.
		if (this.composing) {
			if (this.target.delta?.() === undefined) return false;
			this.sync(node);
			return this.behind === null;
		}
		// A Shift+Enter in a `pre-wrap` editable is a `\n` text node, which the model stores as the `<br>` it
		// renders as; compared raw, every line break would re-render and strand the caret before it.
		// A DOM-only U+200B (the caret holder `assist.ts` leaves after an inline element) is never stored,
		// so it must not count here: compared with it in, every inline markdown keystroke would re-sync.
		if (v.kind === 'code') {
			// Compare the browser's serialisation, not the raw generated HTML (entities can normalise).
			if (this.inert === undefined) this.inert = document.implementation.createHTMLDocument('');
			const box = this.inert.createElement('div');
			box.innerHTML = highlightCode(v.text ?? '', v.lang);
			if (node.innerHTML !== box.innerHTML) return this.resync(node);
			this.drawn = storedOf(v);
			return false;
		}
		const shown = node.innerHTML.replace(/\r\n?|\n/g, '<br>').replace(/\u200b/g, '');
		// The chip's decoration and a mark's light are display-only; compare against the stored string decorated and
		// lit the same way.
		const stored = paintedMarksHtml(
			decoratedMentionsHtml(
				sanitizeInline(v.kind === 'rich' ? v.html : ''),
				this.opts.pages(),
				!this.opts.readonly,
				this.opts.blocks,
				this.opts.people?.(),
				this.opts.page
			),
			this.opts.openTexts?.()
		);
		if (shown !== stored) return this.resync(node);
		this.drawn = storedOf(v);
		return false;
	}

	/** `sync`, answering true for `verify`. */
	private resync(node: HTMLElement): true {
		this.sync(node);
		return true;
	}

	/** Replace the editable's content from the model. A caret inside is restored after the same character it was after
	 * (clamped to the new text), and a selection with an end inside over the same words, mapped as `mapCaret` says.
	 * Mid-composition a change it can follow is held back instead (`holdBack`). */
	sync(node: HTMLElement): void {
		const v = this.target.shown();
		if (v === undefined) return; // removed: the list takes the row away
		if (this.composing && this.holdBack(v)) return;
		this.behind = null;
		// A code block is measured in its own text, where a `<br>` the browser left is the `\n` it reads as.
		const asCode = v.kind === 'code';
		const before = asCode ? readCodeText(node) : (node.textContent ?? '');
		const held = holdSelection(node, (at, offset) =>
			asCode ? Math.min(before.length, codeOffsetAt(node, at, offset)) : offsetOf(node, at, offset)
		);
		const was = this.drawn;
		if (!this.draw(node, v)) return; // a type that shows no text
		if (held === null) return;
		const after = node.textContent ?? '';
		putSelection(node, held, (offset, start) =>
			this.mapCaret(was, before, offset, asCode, start) ?? (start ? mapStartOffset : mapCaretOffset)(before, after, offset)
		);
	}

	/** The editable's content drawn from `v`; false for a type that shows no text. */
	private draw(node: HTMLElement, v: Shown): boolean {
		if (v.kind === 'code') node.innerHTML = highlightCode(v.text ?? '', v.lang);
		else if (v.kind === 'rich') {
			node.innerHTML = sanitizeInline(v.html ?? '');
			this.paint(node);
		}
		else return false;
		this.drawn = storedOf(v);
		return true;
	}

	/**
	 * Where the caret at `offset` of the DOM's text `before` (drawn from `was`) stands after the change just drawn,
	 * through the change's own delta, so equal characters are told apart: `hello|` with a peer's `o` typed at the end
	 * keeps the caret before the new `o`. Undefined, and the two texts are compared instead (`mapCaretOffset`), when
	 * there is no delta (a change outside an observer, the sanitiser's strip), when the delta does not fit `was`, when
	 * the DOM did not show `was` letter for letter (a chip drawn with a newer name), and when the delta deleted a
	 * character next to the caret: a change that rewrites the markup around the caret (a format, an undo putting a
	 * whole text back) comes as a deletion and an insertion, which would drop the caret to the deletion's start,
	 * while the comparison keeps it after the same character. `start`: the offset selected words begin at (`mapIndex`).
	 */
	private mapCaret(was: string | undefined, before: string, offset: number, code: boolean, start: boolean): number | undefined {
		const delta = this.target.delta?.();
		const now = this.drawn;
		if (delta === undefined || was === undefined || now === undefined) return undefined;
		if (applyDelta(was, delta) !== now || offsetAt(was, was.length, code) !== before.length) return undefined;
		const at = mapIndex(delta, indexAt(was, offset, code), start);
		return at === undefined ? undefined : offsetAt(now, at, code);
	}

	/**
	 * Mid-composition, a change to this text: true when the DOM is left as it is — the stored text did not change,
	 * or the change is followed through its delta (`follow`) from the text the DOM shows; false when it cannot be
	 * followed and must be drawn at once.
	 */
	private holdBack(v: Shown): boolean {
		const now = storedOf(v);
		const delta = this.target.delta?.();
		const known = this.behind?.now ?? this.drawn;
		if (now === undefined || known === undefined) return false;
		if (delta === undefined) return now === known;
		const b = this.behind ?? { picture: known, now: known, from: Array.from({ length: known.length }, (_, i) => i) };
		if (!follow(b, delta, now)) return false;
		this.behind = b;
		return true;
	}

	/** The first content of a fresh editable; with `before`, the characters changed since are marked (the history's
	 * read-only preview). */
	fill(node: HTMLElement, before?: string): void {
		this.compared = before !== undefined;
		// a composition open in the editable this one replaces went with it, whether or not the browser said so
		this.composing = false;
		this.behind = null;
		this.composed = null;
		const v = this.target.shown();
		if (v === undefined) return;
		this.draw(node, v);
		if (before !== undefined) {
			// The extra BR displays a final empty code line; it is not a character for the history diff.
			const trailing = v.kind === 'code' && (v.text ?? '').endsWith('\n') ? node.lastChild : null;
			trailing?.remove();
			markText(node, before);
			if (trailing !== null) node.append(trailing);
		}
	}

	/** The mention chips in this editable, painted to their pages', blocks' and people's current look
	 * (`mention-chip.ts`), and the marks of the open threads lit (`comment-paint.ts`): display only — the sanitiser
	 * strips everything it writes on store. A compared text keeps its chips' stored words: today's name of a page renamed
	 * since would be marked as an edit of the text, and a later repaint would wipe the marks inside the chip. */
	paint(node: HTMLElement): void {
		if (this.compared) decorateMentions(node, undefined, !this.opts.readonly);
		else decorateMentions(node, this.opts.pages(), !this.opts.readonly, this.opts.blocks, this.opts.people?.(), this.opts.page);
		paintMarks(node, this.opts.openTexts?.());
	}
}
