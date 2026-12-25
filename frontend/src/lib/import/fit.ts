// A read page held to what the server takes of one made with its content (`createFilled`): a title of at most 500
// characters, at most 50 tags as the page's header cleans them (D-047), and blocks none of which alone passes one
// update (`PASTE_MAX_BYTES`). What does not fit is kept in another form or named, never dropped unsaid.

import { pasteTooLarge, PASTE_MAX_BYTES } from '#lib/editor/paste-blocks';
import { htmlToText } from '#lib/editor/model/sanitize';
import type { NewBlock } from '#lib/editor/model/schema';
import { TEXT_TYPES } from '#lib/editor/model/schema';
import { tagClean, tagKey, TAGS_PER_PAGE } from '#lib/editor/model/tag';
import { escHtml } from './links';
import type { ImportSkip } from './types';

/** The most characters a page's title holds (the server's `title_too_long`). */
export const TITLE_MAX_CHARS = 500;

/** The title in at most `TITLE_MAX_CHARS` characters (code points, as the server counts them); one longer is cut, and
 * stays whole as the page's first paragraph. */
export function fitTitle(title: string, blocks: NewBlock[]): string {
	const chars = Array.from(title);
	if (chars.length <= TITLE_MAX_CHARS) return title;
	blocks.unshift({ type: 'p', indent: 0, html: escHtml(title) });
	return chars.slice(0, TITLE_MAX_CHARS).join('');
}

/** The tags as the page's header cleans them (`tagClean`): one that cleans to nothing goes, of two giving one key the
 * first stands; past `TAGS_PER_PAGE` each is in `skipped` as `too_large`, at the file's path and `#` its name. */
export function fitTags(tags: readonly string[], path: string, skipped: ImportSkip[]): string[] {
	const out: string[] = [];
	const keys = new Set<string>();
	for (const raw of tags) {
		const name = tagClean(raw);
		const key = tagKey(name);
		if (name === '' || keys.has(key)) continue;
		keys.add(key);
		if (out.length < TAGS_PER_PAGE) out.push(name);
		else skipped.push({ path: `${path}#${name}`, why: 'too_large' });
	}
	return out;
}

/** Whether one block alone passes one update: its stored form measured exactly (`pasteTooLarge`) once its text is large
 * enough that it might. */
function tooLarge(b: NewBlock): boolean {
	return new TextEncoder().encode(JSON.stringify(b)).length > PASTE_MAX_BYTES / 2 && pasteTooLarge([b]);
}

/** `s` in two halves by code points, the cut at a line break near the middle when one stands there. */
function halves(s: string): [string, string] {
	const chars = Array.from(s);
	const mid = Math.floor(chars.length / 2);
	const near = chars.lastIndexOf('\n', mid);
	const at = near > mid / 2 ? near + 1 : mid;
	return [chars.slice(0, at).join(''), chars.slice(at).join('')];
}

/** A block past one update as several that are not: a table's rows into several tables, a code block's or an
 * equation's text into several of its kind, a text block's or a caption's text into paragraphs. */
function cut(b: NewBlock): NewBlock[] {
	const table = b.table;
	if (table !== undefined && table.rows.length > 1) {
		const half = Math.ceil(table.rows.length / 2);
		const { hrow, ...rest } = table;
		const first: NewBlock = { ...b, table: { ...rest, ...(hrow === true ? { hrow } : {}), rows: table.rows.slice(0, half) } };
		return [first, { ...b, table: { ...rest, rows: table.rows.slice(half) } }];
	}
	if (b.text !== undefined && b.text.length > 1) {
		const [a, c] = halves(b.text);
		return [
			{ ...b, text: a },
			{ ...b, text: c }
		];
	}
	const text = htmlToText(b.html ?? '');
	if (text.length > 1 && TEXT_TYPES.has(b.type)) {
		const [a, c] = halves(text);
		return [
			{ type: 'p', indent: b.indent, html: escHtml(a).replace(/\n/g, '<br>') },
			{ type: 'p', indent: b.indent, html: escHtml(c).replace(/\n/g, '<br>') }
		];
	}
	if (text.length > 0 && !TEXT_TYPES.has(b.type)) {
		return [{ ...b, html: '' }, { type: 'p', indent: b.indent, html: escHtml(text).replace(/\n/g, '<br>') }];
	}
	return [b];
}

/** The blocks with each one past one update cut (`cut`) until no piece is, in their order. */
export function fitBlocks(blocks: readonly NewBlock[]): NewBlock[] {
	const out: NewBlock[] = [];
	const todo = [...blocks].reverse();
	while (todo.length > 0) {
		const b = todo.pop() as NewBlock;
		const pieces = tooLarge(b) ? cut(b) : [b];
		if (pieces.length === 1) out.push(b);
		else todo.push(...pieces.reverse());
	}
	return out;
}
