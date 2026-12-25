// Blocks pasted at the caret, offidia's `pasteBlocks` (import-html-blocks.js:374-420): the first
// pasted block joins the one the caret sits in (or stands above it, at its start), the text after the
// caret follows the last pasted one, and the caret lands at the join. The whole paste is one
// `structural` undo step anchored at the caret as it stood; a non-collapsed selection inside the
// block is deleted in the same step. The caller has already read the clipboard — here every kind of
// block arrives already parsed (`markdownToBlocks`, or lane CP1's clipboard).
//
// One paste is one edit, and one edit is at most 1 MiB on the wire (D-022's `MAX_UPDATE_BYTES`): the
// provider cannot send an update past it, and the page stops saving until reload. So the size is
// measured before the step — the clipboard's plain text in UTF-8 bytes, and blocks by the update their
// insertion makes in a throwaway page, plus the text of the block pasted into, which the same step writes
// again (the text after the caret moves behind the paste) — and a paste past it is refused whole with a
// toast: a refusal changes nothing, a paste cut short would lose the rest.

import * as Y from 'yjs';
import * as m from '#lib/paraglide/messages.js';
import { MAX_UPDATE_BYTES } from '#lib/collab/wire';
import { toast } from '#lib/ui/toast.svelte';
import { caretOffset } from './caret';
import { pasteFields, plainLen, richTail, withBaseIndent } from './paste-markdown';
import { PageModel } from './model/page';
import { sanitizeInline } from './model/sanitize';
import { TEXT_TYPES } from './model/schema';
import type { NewBlock } from './model/schema';
import type { AssistCtx } from './assist';
import { cellKey } from './table-cell';

/** What a paste may carry: the one-edit limit (`MAX_UPDATE_BYTES`) less a slack for what the size checks do not
 * see — positions, the step's deletions. */
export const PASTE_MAX_BYTES = MAX_UPDATE_BYTES - 16_384;

/** Whether the clipboard's plain text is over `PASTE_MAX_BYTES` in UTF-8 bytes (`TextEncoder`); false for null. */
export function clipTooLarge(dt: DataTransfer | null): boolean {
	if (dt === null) return false;
	return new TextEncoder().encode(dt.getData('text/plain')).length > PASTE_MAX_BYTES;
}

/** Whether inserting `blocks`, with `extra` bytes the same step writes beside them, would be one edit over
 * `PASTE_MAX_BYTES`: they are inserted into a throwaway page (`new PageModel(new Y.Doc())`, `insert({}, [...blocks])`)
 * and `Y.encodeStateAsUpdate(doc).length + extra` measured; the doc destroyed after. Blocks the model refuses (a
 * table past its limits) measure as nothing: false unless `extra` alone is over. */
export function pasteTooLarge(blocks: readonly NewBlock[], extra = 0): boolean {
	const doc = new Y.Doc();
	try {
		new PageModel(doc).insert({}, [...blocks]);
		return Y.encodeStateAsUpdate(doc).length + extra > PASTE_MAX_BYTES;
	} finally {
		doc.destroy();
	}
}

/** Refuse a paste: prevented, and `toast(m.toast_paste_too_large())`. */
export function refusePaste(event: ClipboardEvent): void {
	event.preventDefault();
	toast(m.toast_paste_too_large());
}

/** Where a paste's caret goes in the placed block `id`: a text block (`TEXT_TYPES`) or a code block → its end; a
 * table → its first live row's first live column's cell (`cellKey`) at 0; anything else, or not live → null. */
export function pasteCaret(model: PageModel, id: string): { key: string; at: number | 'end' } | null {
	const view = model.block(id);
	if (view === undefined) return null;
	if (TEXT_TYPES.has(view.type) || view.type === 'code') return { key: id, at: 'end' };
	if (view.type !== 'table') return null;
	const row = view.table?.rows[0];
	const col = view.table?.cols[0];
	return row === undefined || col === undefined ? null : { key: cellKey(id, row.id, col.id), at: 0 };
}

/** Where the paste puts the caret when it is done. */
interface Placed {
	key: string;
	at: number | 'end';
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
 * selection must sit inside it; anything else changes nothing. Blocks whose insertion would be one
 * edit past `PASTE_MAX_BYTES` — measured with the UTF-8 bytes of the block's stored text, an upper bound of
 * what the step writes into it again and moves behind the paste — change nothing either: the answer is false
 * then (refused, the caller tells the reader), true otherwise (the step ran, or the caret was not in the block). The caret
 * lands where `pasteCaret` puts it in the last placed block — a table's first cell among them —
 * except at a join, at the block's start, or in the paragraph `after` makes.
 */
export function pasteBlocksAt(ctx: AssistCtx, blocks: readonly NewBlock[]): boolean {
	const { model, undo, nav, id, el } = ctx;
	const view = model.block(id);
	const own = new TextEncoder().encode(view?.html ?? '').length;
	if (pasteTooLarge(blocks, own)) return false;
	if (view === undefined || blocks.length === 0) return true;
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return true;
	const cur = sel.getRangeAt(0);
	if (!el.contains(cur.startContainer) || !el.contains(cur.endContainer)) return true;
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
		if (before === '' && after === '') {
			// the empty block becomes the first pasted block; the rest follow it in its very place
			// (offidia :389-397)
			if (first.type === 'table') {
				// the model turns nothing into a table (D-031): the pasted blocks stand after the empty block, which goes
				const ids = model.insert({ after: id }, list);
				if (ids.length === 0) return; // refused whole (past the limits): the empty block stays
				model.remove([id]);
				caret.to = pasteCaret(model, ids[ids.length - 1] as string);
				return;
			}
			if (first.type !== view.type) model.convert(id, first.type);
			write(ctx, first.text ?? first.html ?? '');
			const fields = pasteFields(first);
			if (Object.keys(fields).length > 0) model.set(id, fields);
			const ids = rest.length > 0 ? model.insert({ after: id }, rest) : [];
			caret.to = pasteCaret(model, ids.length > 0 ? (ids[ids.length - 1] as string) : id);
			return;
		}
		if (before === '') {
			// the block's very start: the pasted blocks all go above it, it keeps what followed the
			// caret, and the caret stays at its start (offidia :398-404)
			write(ctx, after);
			model.insert({ before: id }, list);
			caret.to = { key: id, at: 0 };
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
			caret.to = { key: id, at: plainLen(joined) };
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
			caret.to = { key: ids[ids.length - 1] as string, at };
		} else if (after !== '') {
			// a non-rich tail: `after` goes into a new paragraph after it, the caret at its start
			joinRest = [...joinRest, { type: 'p', indent: view.indent, html: after }];
			const ids = model.insert({ after: id }, joinRest);
			caret.to = { key: ids[ids.length - 1] as string, at: 0 };
		} else {
			// offidia :411: a non-rich tail and nothing after the caret — the paste stands, no caret ask;
			// but a table tail takes the caret into its first cell (as Notion does): nothing else
			// lets the reader type on from the paste
			const ids = joinRest.length > 0 ? model.insert({ after: id }, joinRest) : [];
			const lastId = ids[ids.length - 1];
			caret.to = tailBlock?.type === 'table' && lastId !== undefined ? pasteCaret(model, lastId) : null;
		}
	});
	if (caret.to !== null) nav.focus(caret.to.key, caret.to.at);
	return true;
}
