// The characters a version changed, drawn into a read-only block: the text a block shows, and the marks of what
// was inserted and deleted since the version before (Google Docs' "show changes").

import { diffText } from './model/diff';
import { htmlToText, sanitizeInline } from './model/sanitize';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { BlockView } from './model/schema';

/** The text a block shows, as `markText` reads it from the DOM: a rich block's sanitised HTML read as text (a
 * `<br>` as `\n`), a picture's or a file's caption the same way, a code block's `text`, nothing for the other
 * kinds. Needs a DOM (`sanitizeInline`). */
export function plainText(view: BlockView): string {
	if (view.type === 'code') return view.text ?? '';
	if (TEXT_TYPES.has(view.type) || CAPTIONED.has(view.type)) return htmlToText(sanitizeInline(view.html ?? ''));
	return '';
}

/** Mark in `root` what changed since `before`, the text it held in the version before: each character `root`
 * holds that `before` lacked is wrapped in `<ins class="d-ins">`, and each run `before` held that `root` lacks
 * is put back, struck, as `<del class="d-del">` where it stood, inside the formatting found there. `root`'s text
 * is read as `htmlToText` reads HTML: its text nodes in order, a `<br>` as `\n`. Only for a read-only editable:
 * the elements added would otherwise be typed into the page. */
export function markText(root: HTMLElement, before: string): void {
	const doc = root.ownerDocument;
	const pieces: Node[] = [];
	const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR') pieces.push(node);
	}
	const textOf = (piece: Node): string => (piece.nodeType === Node.TEXT_NODE ? (piece.nodeValue ?? '') : '\n');
	const after = pieces.map(textOf).join('');
	if (after === before) return;
	const inserts: Array<{ from: number; to: number }> = [];
	const removals: Array<{ at: number; text: string }> = [];
	let at = 0;
	for (const run of diffText(before, after)) {
		if (run.kind === 'del') {
			removals.push({ at, text: run.text });
			continue;
		}
		if (run.kind === 'ins') inserts.push({ from: at, to: at + run.text.length });
		at += run.text.length;
	}
	const struck = (text: string): HTMLElement => {
		const del = doc.createElement('del');
		del.className = 'd-del';
		del.textContent = text;
		return del;
	};
	let start = 0;
	for (const piece of pieces) {
		const text = textOf(piece);
		const end = start + text.length;
		const cuts = new Set<number>([start, end]);
		for (const one of inserts) {
			if (one.from > start && one.from < end) cuts.add(one.from);
			if (one.to > start && one.to < end) cuts.add(one.to);
		}
		for (const one of removals) {
			if (one.at > start && one.at < end) cuts.add(one.at);
		}
		const points = [...cuts].sort((x, y) => x - y);
		const out = doc.createDocumentFragment();
		for (let i = 0; i + 1 < points.length; i += 1) {
			const from = points[i];
			for (const one of removals) {
				if (one.at === from) out.append(struck(one.text));
			}
			const part = piece.nodeType === Node.TEXT_NODE
				? doc.createTextNode(text.slice(from - start, points[i + 1] - start))
				: doc.createElement('br');
			const inserted = inserts.some((one) => one.from <= from && from < one.to);
			if (inserted) {
				const ins = doc.createElement('ins');
				ins.className = 'd-ins';
				ins.append(part);
				out.append(ins);
			} else {
				out.append(part);
			}
		}
		(piece as ChildNode).replaceWith(out);
		start = end;
	}
	const tail = removals.filter((one) => one.at === after.length).map((one) => struck(one.text));
	root.append(...tail);
}