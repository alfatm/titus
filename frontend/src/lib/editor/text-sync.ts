// The typing path of one text editable, moved out of `Block.svelte` so a block and a table cell store typing the
// same way: the caret taken on `beforeinput`, the editable read and written on every `input`, the sanitiser's
// strips re-synced out of the DOM, a change from elsewhere shown with the caret after the same character, and the
// editable's own write never rewriting its DOM. Which text it reads and writes is a `TextTarget`.

import { caretInside, caretOffset, codeCaretOffset, mapCaretOffset, readCodeText, setCaret } from './caret';
import { highlightCode } from './code-highlight';
import { decorateMentions, decoratedMentionsHtml } from './mention-chip';
import type { PageModel } from './model/page';
import { sanitizeInline } from './model/sanitize';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { PageUndo, Restore } from './model/undo';
import type { MentionPage } from './page-ops';
import { markText } from './text-marks';

/** What an editable shows of its stored text. */
export type Shown =
	| { kind: 'rich'; html: string }
	| { kind: 'code'; text: string; lang?: string }
	| { kind: 'none' };

/** The stored text one editable reads and writes. */
export interface TextTarget {
	shown(): Shown | undefined;
	caretAt(offset: number): Restore;
	write(next: string, before: Restore, format: boolean): void;
}

/** A block's own text, read from the model and written through its undo manager. */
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
	/** The observer leaves the DOM alone while this editable writes. */
	selfEdit = false;
	private inert: Document | undefined;
	private pendingBefore: Restore | null = null;

	constructor(
		private readonly target: TextTarget,
		private readonly opts: { readonly: boolean; pages: () => MentionPage[] | undefined }
	) {}

	/** The caret as a model offset: code counts each newline as the character it is stored as. */
	caretOffset(node: HTMLElement): number {
		return this.target.shown()?.kind === 'code' ? codeCaretOffset(node) : caretOffset(node);
	}

	beforeInput(node: HTMLElement, event: InputEvent): void {
		// `historyUndo` / `historyRedo` are the editor's undo keys, routed by PageEditor; no caret to keep.
		const inputType = event.inputType;
		if (inputType === 'historyUndo' || inputType === 'historyRedo') return;
		this.pendingBefore = this.target.caretAt(this.caretOffset(node));
	}

	/** Read the editable and store it, an open composition included. */
	write(node: HTMLElement, inputType: string): void {
		const next = this.target.shown()?.kind === 'code' ? readCodeText(node) : node.innerHTML;
		const before: Restore = this.pendingBefore ?? this.target.caretAt(this.caretOffset(node));
		this.pendingBefore = null;
		this.selfEdit = true;
		try {
			this.target.write(next, before, inputType.startsWith('format'));
		} finally {
			this.selfEdit = false;
		}
	}

	/** Re-sync if the DOM shows what the model did not store. */
	verify(node: HTMLElement): void {
		const v = this.target.shown();
		if (v === undefined) return;
		// A Shift+Enter in a `pre-wrap` editable is a `\n` text node, which the model stores as the `<br>` it
		// renders as; compared raw, every line break would re-render and strand the caret before it.
		// A DOM-only U+200B (the caret holder `assist.ts` leaves after an inline element) is never stored,
		// so it must not count here: compared with it in, every inline markdown keystroke would re-sync.
		if (v.kind === 'code') {
			// Compare the browser's serialisation, not the raw generated HTML (entities can normalise).
			if (this.inert === undefined) this.inert = document.implementation.createHTMLDocument('');
			const box = this.inert.createElement('div');
			box.innerHTML = highlightCode(v.text ?? '', v.lang);
			if (node.innerHTML !== box.innerHTML) this.sync(node);
			return;
		}
		const shown = node.innerHTML.replace(/\r\n?|\n/g, '<br>').replace(/\u200b/g, '');
		// The chip's decoration is display-only; compare against the stored string decorated the same way.
		const stored = decoratedMentionsHtml(
			sanitizeInline(v.kind === 'rich' ? v.html : ''),
			this.opts.pages(),
			!this.opts.readonly
		);
		if (shown !== stored) this.sync(node);
	}

	/** Replace content from the model, keeping a caret after the same character. */
	sync(node: HTMLElement): void {
		const v = this.target.shown();
		if (v === undefined) return;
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

	/** The first content of a fresh editable; `before` marks history changes. */
	fill(node: HTMLElement, before?: string): void {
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

	/** Paint the page mention chips. */
	paint(node: HTMLElement): void {
		decorateMentions(node, this.opts.pages(), !this.opts.readonly);
	}
}
