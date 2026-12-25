// The typing path of one text editable, moved out of `Block.svelte` so a block and a table cell store typing the
// same way: the caret taken on `beforeinput`, the editable read and written on every `input`, the sanitiser's
// strips re-synced out of the DOM, a change from elsewhere shown with the caret after the same character, and the
// editable's own write never rewriting its DOM. Which text it reads and writes is a `TextTarget`.

import { caretInside, caretOffset, codeCaretOffset, mapCaretOffset, readCodeText, setCaret } from './caret';
import { highlightCode } from './code-highlight';
import { paintMarks, paintedMarksHtml } from './comment-paint';
import { decorateMentions, decoratedMentionsHtml } from './mention-chip';
import type { BlockLookup } from './mention-chip';
import type { PageModel } from './model/page';
import { sanitizeInline } from './model/sanitize';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { PageUndo, Restore } from './model/undo';
import type { MentionPage, MentionPerson } from './page-ops';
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
		}
	};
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
	private pendingBefore: Restore | null = null;

	constructor(
		private readonly target: TextTarget,
		private readonly opts: {
			readonly: boolean;
			pages: () => MentionPage[] | undefined;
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
		this.pendingBefore = this.target.caretAt(this.caretOffset(node));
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
		const next = this.target.shown()?.kind === 'code' ? readCodeText(node) : node.innerHTML;
		const before: Restore = this.pendingBefore ?? this.target.caretAt(this.caretOffset(node));
		this.pendingBefore = null;
		this.selfEdit = true;
		try {
			const own = inputType.startsWith('format') || inputType === 'insertFromPaste' || this.pasting;
			this.target.write(next, before, own);
		} finally {
			this.selfEdit = false;
		}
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
		// A Shift+Enter in a `pre-wrap` editable is a `\n` text node, which the model stores as the `<br>` it
		// renders as; compared raw, every line break would re-render and strand the caret before it.
		// A DOM-only U+200B (the caret holder `assist.ts` leaves after an inline element) is never stored,
		// so it must not count here: compared with it in, every inline markdown keystroke would re-sync.
		if (v.kind === 'code') {
			// Compare the browser's serialisation, not the raw generated HTML (entities can normalise).
			if (this.inert === undefined) this.inert = document.implementation.createHTMLDocument('');
			const box = this.inert.createElement('div');
			box.innerHTML = highlightCode(v.text ?? '', v.lang);
			if (node.innerHTML === box.innerHTML) return false;
			this.sync(node);
			return true;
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
				this.opts.people?.()
			),
			this.opts.openTexts?.()
		);
		if (shown === stored) return false;
		this.sync(node);
		return true;
	}

	/** Replace the editable's content from the model. When the caret sits inside, it is restored after the same
	 * character it was after (clamped to the new text). */
	sync(node: HTMLElement): void {
		const v = this.target.shown();
		if (v === undefined) return; // removed: the list takes the row away
		const keep = caretInside(node);
		// A code block is measured in its own text, where a `<br>` the browser left is the `\n` it reads as.
		const asCode = v.kind === 'code';
		const offset = !keep ? 0 : asCode ? codeCaretOffset(node) : caretOffset(node);
		const before = asCode ? readCodeText(node) : (node.textContent ?? '');
		if (v.kind === 'code') node.innerHTML = highlightCode(v.text ?? '', v.lang);
		else if (v.kind === 'rich') {
			node.innerHTML = sanitizeInline(v.html ?? '');
			this.paint(node);
		}
		else return; // a type that shows no text
		if (keep) setCaret(node, mapCaretOffset(before, node.textContent ?? '', offset));
	}

	/** The first content of a fresh editable; with `before`, the characters changed since are marked (the history's
	 * read-only preview). */
	fill(node: HTMLElement, before?: string): void {
		this.compared = before !== undefined;
		const v = this.target.shown();
		if (v === undefined) return;
		if (v.kind === 'code') node.innerHTML = highlightCode(v.text ?? '', v.lang);
		else if (v.kind === 'rich') {
			node.innerHTML = sanitizeInline(v.html ?? '');
			this.paint(node);
		}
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
		else decorateMentions(node, this.opts.pages(), !this.opts.readonly, this.opts.blocks, this.opts.people?.());
		paintMarks(node, this.opts.openTexts?.());
	}
}
