// Blocks pasted at the caret, offidia's `pasteBlocks` (import-html-blocks.js:374-420): the first
// pasted block joins the one the caret sits in (or stands above it, at its start), the text after the
// caret follows the last pasted one, and the caret lands at the join. The whole paste is one
// `structural` undo step anchored at the caret as it stood; a non-collapsed selection inside the
// block is deleted in the same step. The caller has already read the clipboard — here every kind of
// block arrives already parsed (`markdownToBlocks`, or lane CP1's clipboard).

import { caretOffset } from './caret';
import { pasteFields, plainLen, richTail, withBaseIndent } from './paste-markdown';
import { sanitizeInline } from './model/sanitize';
import { TEXT_TYPES } from './model/schema';
import type { NewBlock } from './model/schema';
import type { AssistCtx } from './assist';

/** Where the paste puts the caret when it is done. */
interface Placed {
	id: string;
	offset: number | 'end';
}

/** The block's text `next`, written without its own undo step — the caller's `structural` holds it —
 * and with `selfEdit` up so the block's observer leaves its DOM to the paste's own placement. */
function write(ctx: AssistCtx, next: string): void {
	ctx.selfEdit?.(true);
	try {
		ctx.model.setText(ctx.id, next);
	} finally {
		ctx.selfEdit?.(false);
	}
}

/**
 * Paste `blocks` at the caret of `ctx`'s block. The block's text is read from its DOM, so the
 * selection must sit inside it; anything else changes nothing.
 */
export function pasteBlocksAt(ctx: AssistCtx, blocks: readonly NewBlock[]): void {
	const { model, undo, nav, id, el } = ctx;
	const view = model.block(id);
	if (view === undefined || blocks.length === 0) return;
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return;
	const cur = sel.getRangeAt(0);
	if (!el.contains(cur.startContainer) || !el.contains(cur.endContainer)) return;
	const start = caretOffset(el); // the caret (a selection's start) before anything moves
	const list = withBaseIndent(blocks, view.indent);
	const first = list[0] as NewBlock;
	const rest = list.slice(1);
	const caret: { to: Placed | null } = { to: null }; // a box: the step's writes survive the closure read
	undo.structural({ caret: { id, offset: start } }, () => {
		// offidia :375-382 (`sanitizeInline` on both, which collapses the lone `<br>` and drops the
		// caret-holder U+200B): a standing selection goes first; then the text behind the caret
		// comes out — what the block keeps in front is `before`, what follows the paste is `after`.
		if (!cur.collapsed) cur.deleteContents();
		const tail = document.createRange();
		tail.setStart(cur.startContainer, cur.startOffset);
		tail.setEnd(el, el.childNodes.length);
		const box = document.createElement('div');
		box.append(tail.extractContents());
		const after = sanitizeInline(box.innerHTML.replace(/\r\n?|\n/g, '<br>'));
		const before = sanitizeInline(el.innerHTML.replace(/\r\n?|\n/g, '<br>'));
		const shows = (one: NewBlock): boolean => TEXT_TYPES.has(one.type) || one.type === 'code';
		if (before === '' && after === '') {
			// the empty block becomes the first pasted block; the rest follow it in its very place
			// (offidia :389-397)
			if (first.type === 'table') {
				// the model turns nothing into a table (D-031): the pasted blocks stand after the empty block, which goes
				const ids = model.insert({ after: id }, list);
				if (ids.length === 0) return; // refused whole (past the limits): the empty block stays
				model.remove([id]);
				const lastBlock = list[list.length - 1] as NewBlock;
				caret.to = shows(lastBlock) ? { id: ids[ids.length - 1] as string, offset: 'end' } : null;
				return;
			}
			if (first.type !== view.type) model.convert(id, first.type);
			write(ctx, first.text ?? first.html ?? '');
			const fields = pasteFields(first);
			if (Object.keys(fields).length > 0) model.set(id, fields);
			const ids = rest.length > 0 ? model.insert({ after: id }, rest) : [];
			const lastBlock = (rest.length > 0 ? rest[rest.length - 1] : first) as NewBlock;
			caret.to = shows(lastBlock)
				? { id: ids.length > 0 ? (ids[ids.length - 1] as string) : id, offset: 'end' }
				: null;
			return;
		}
		if (before === '') {
			// the block's very start: the pasted blocks all go above it, it keeps what followed the
			// caret, and the caret stays at its start (offidia :398-404)
			write(ctx, after);
			model.insert({ before: id }, list);
			caret.to = { id, offset: 0 };
			return;
		}
		// mid-text or at its end (offidia :405-416): a rich first block joins this one, which keeps
		// its own type; a non-rich first block stands after it whole; `after` follows the last rich
		// pasted block, or a fresh paragraph after a non-rich tail.
		let joinRest: NewBlock[];
		if (richTail(first) && rest.length === 0) {
			// one rich block: it is also the last, so `after` joins this block too (offidia :408, the
			// tail block falls back to the block itself)
			const joined = before + (first.html ?? '');
			write(ctx, joined + after);
			caret.to = { id, offset: plainLen(joined) };
			return;
		}
		if (richTail(first)) {
			write(ctx, before + (first.html ?? ''));
			joinRest = rest;
		} else {
			write(ctx, before);
			joinRest = list;
		}
		const tailBlock: NewBlock | undefined =
			joinRest.length > 0 ? (joinRest[joinRest.length - 1] as NewBlock) : undefined;
		if (tailBlock !== undefined && richTail(tailBlock)) {
			// `after` joins the last pasted rich block; the caret sits at the join (offidia :414-415)
			const at = plainLen(tailBlock.html);
			tailBlock.html = (tailBlock.html ?? '') + after;
			const ids = model.insert({ after: id }, joinRest);
			caret.to = { id: ids[ids.length - 1] as string, offset: at };
		} else if (after !== '') {
			// a non-rich tail: `after` goes into a new paragraph after it, the caret at its start
			joinRest = [...joinRest, { type: 'p', indent: view.indent, html: after }];
			const ids = model.insert({ after: id }, joinRest);
			caret.to = { id: ids[ids.length - 1] as string, offset: 0 };
		} else {
			// offidia :411: a non-rich tail and nothing after the caret — the paste stands, no caret ask
			if (joinRest.length > 0) model.insert({ after: id }, joinRest);
			caret.to = null;
		}
	});
	if (caret.to !== null) nav.focus(caret.to.id, caret.to.offset);
}
