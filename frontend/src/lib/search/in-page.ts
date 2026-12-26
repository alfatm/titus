/**
 * The search dialog's third scope, *In current page*: the open page's own blocks searched in the
 * browser, as offidia does it (`js/search.js:174-178` for the hits, `163-168` for the snippet) —
 * no server asked, the browser already holds the open document. The words and the text are the
 * server's (D-018), and the fold and the window keep offidia's, over code points: a position in
 * the folded text is the same position in the original. Its comments are searched too, as offidia's `commentsOf`
 * does: those the page's view has loaded, each comment as its text shows, a mention by the member's name.
 */
import type { CommentThread, SnippetPart } from '#lib/api/generated';
import { bodyParts } from '#lib/editor/comment-mentions';
import { htmlToText } from '#lib/editor/model/sanitize';
import { PLAIN_TYPES } from '#lib/editor/model/schema';
import type { BlockView } from '#lib/editor/model/schema';

/** The code points a snippet shows before the first hit (offidia's `at - 24`). */
const BEFORE = 24;
/** The code points a snippet shows from the first hit on (offidia's `at + 90`). */
const AFTER = 90;

/** The types whose kept text is out of sight: nothing to search. */
const NO_TEXT: ReadonlySet<string> = new Set(['divider', 'page', 'database', 'toc', 'breadcrumb']);

/** The fields a card shows before its caption, in the order a reader meets them: a file and the media a file is
 * read their name, a bookmark its title, description and address, an embed its address. */
const CARD_FIELDS: Partial<Record<string, ReadonlyArray<'name' | 'desc' | 'src'>>> = {
	file: ['name'],
	video: ['name'],
	audio: ['name'],
	pdf: ['name'],
	bookmark: ['name', 'desc', 'src'],
	embed: ['src']
};

/** A block's searchable text (D-018's "What text"), as the server's index reads it: an image's caption is its
 * `html`; a card reads its own fields (`CARD_FIELDS`), then its caption, the parts that are not empty joined by one
 * space; a code block's and an equation's plain text is their `text`. */
export function blockText(view: BlockView): string {
	if (NO_TEXT.has(view.type)) return '';
	const fields = CARD_FIELDS[view.type];
	if (fields !== undefined) {
		const parts = [...fields.map((key) => view[key] ?? ''), htmlToText(view.html ?? '')];
		return parts.filter((part) => part !== '').join(' ');
	}
	// A code block's and an equation's text is their html's plain text, the one the model carries under `text`.
	if (PLAIN_TYPES.has(view.type)) return view.text ?? '';
	return htmlToText(view.html ?? '');
}

/** The server's fold, per code point: lower case, `ё` as `е`; a code point whose lower case is longer stays. */
export function fold(text: string): string {
	let out = '';
	for (const ch of text) {
		const lower = ch.toLowerCase();
		// A longer lower case (`İ` lowers to an `i` and a combining dot) would shift every position
		// after it: the code point stands as it is.
		if (Array.from(lower).length > 1) out += ch;
		else out += lower === 'ё' ? 'е' : lower;
	}
	return out;
}

/** One block that holds every word, with its snippet. */
export interface InPageHit {
	blockId: string;
	snippet: SnippetPart[];
}

/** The words of `query`, folded; none for a blank one. */
function foldedWords(query: string): string[] {
	return fold(query).split(/\s+/).filter((one) => one !== '');
}

/** The blocks of `blocks` (page order) holding every word of `query`. No word → []. */
export function inPageHits(blocks: readonly BlockView[], query: string): InPageHit[] {
	const words = foldedWords(query);
	if (words.length === 0) return [];
	const hits: InPageHit[] = [];
	for (const block of blocks) {
		const text = blockText(block);
		const low = fold(text);
		if (words.every((word) => low.includes(word))) {
			hits.push({ blockId: block.id, snippet: inPageSnippet(text, words) });
		}
	}
	return hits;
}

/** One comment of the open page that holds every word, with its snippet. */
export interface InPageCommentHit {
	commentId: string;
	threadId: string;
	snippet: SnippetPart[];
}

/** The comments of `threads` (the order the page's comments list them) holding every word of `query`, each read as it
 * shows: a mention as `@` and the member's name. No word → []. */
export function inPageCommentHits(threads: readonly CommentThread[], query: string): InPageCommentHit[] {
	const words = foldedWords(query);
	if (words.length === 0) return [];
	const hits: InPageCommentHit[] = [];
	for (const thread of threads) {
		for (const comment of thread.comments) {
			const text = bodyParts(comment.body, comment.mentions).map((part) => part.text).join('');
			const low = fold(text);
			if (words.every((word) => low.includes(word))) {
				hits.push({ commentId: comment.id, threadId: thread.id, snippet: inPageSnippet(text, words) });
			}
		}
	}
	return hits;
}

/** offidia's snippet of `text` around the first of `words` (already folded), every occurrence marked. */
export function inPageSnippet(text: string, words: readonly string[]): SnippetPart[] {
	const chars = Array.from(text);
	if (chars.length === 0 || words.length === 0) return [];
	// The fold keeps one code point per code point, so a position in `low` is the same one in `chars`.
	const low = Array.from(fold(text));
	const ranges = markRanges(low, words);
	// The window opens at the first hit (or at the start when nothing hit), 24 before and 90 on.
	const at = ranges.length > 0 ? ranges[0][0] : 0;
	const from = Math.max(0, at - BEFORE);
	const to = Math.min(chars.length, at + AFTER);
	const parts: SnippetPart[] = [];
	for (let i = from; i < to; i++) {
		const hit = ranges.some(([first, last]) => i >= first && i < last);
		// A run of whitespace stands as the one space it shows for.
		const ch = /\s/.test(chars[i]) ? ' ' : chars[i];
		const part = parts.at(-1);
		if (part !== undefined && part.hit === hit) {
			if (!(ch === ' ' && part.text.endsWith(' '))) part.text += ch;
		} else {
			parts.push({ text: ch, hit });
		}
	}
	// A cut reads as an ellipsis: joined to the text beside it, unless that text is a hit.
	if (from > 0) {
		const first = parts.at(0);
		if (first !== undefined && !first.hit) first.text = '…' + first.text;
		else parts.unshift({ text: '…', hit: false });
	}
	if (to < chars.length) {
		const last = parts.at(-1);
		if (last !== undefined && !last.hit) last.text += '…';
		else parts.push({ text: '…', hit: false });
	}
	return parts;
}

/** The code-point ranges `[first, last)` `words` hit in the folded `low`, sorted, overlapping or touching ones merged. */
function markRanges(low: readonly string[], words: readonly string[]): Array<[number, number]> {
	const found: Array<[number, number]> = [];
	for (const word of words) {
		const cps = Array.from(word);
		if (cps.length === 0) continue;
		for (let i = 0; i + cps.length <= low.length; i++) {
			let inside = true;
			for (let k = 0; k < cps.length; k++) {
				if (low[i + k] !== cps[k]) {
					inside = false;
					break;
				}
			}
			if (inside) found.push([i, i + cps.length]);
		}
	}
	found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const merged: Array<[number, number]> = [];
	for (const range of found) {
		const last = merged.at(-1);
		if (last !== undefined && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
		else merged.push(range);
	}
	return merged;
}
