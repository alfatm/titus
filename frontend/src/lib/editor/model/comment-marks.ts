// A comment on selected text hangs on a mark in the text itself: `<span data-comment="<thread id>">` around the
// words, written by the server (D-035). The mark lives in the page as a colour does, and is read past wherever no
// comment belongs: a duplicate, an export, a paste into another page, a version's changes. Plain string work, no
// DOM: a stored string is read here as `htmlToText` reads it, tags by `tagEnd`.

import { tagEnd } from './caret-map';

/** An id as the server writes it: a thread's, a member's. */
const SERVER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `value` as such an id: a lower-case uuid; undefined for anything else. */
export function serverId(value: string | null | undefined): string | undefined {
	return typeof value === 'string' && SERVER_ID.test(value) ? value : undefined;
}

/** Which marks stay, by their thread. */
export type MarkFilter = (thread: string) => boolean;

/** Refuses every mark: the default of the readers. */
const NONE: MarkFilter = () => false;

const SPAN_OPEN = /^<span[\s/>]/i;
const SPAN_CLOSE = /^<\/span[\s/>]/i;

/** The value of attribute `name` in the start tag `tag` (`<span …>`), read attribute by attribute so that the
 * same words inside another attribute's value are not taken for it; undefined when the tag has none. */
function attrOf(tag: string, name: string): string | undefined {
	let i = 1;
	while (i < tag.length && !/[\s/>]/.test(tag[i])) i++; // the tag's name
	while (i < tag.length) {
		while (i < tag.length && /[\s/]/.test(tag[i])) i++;
		if (i >= tag.length || tag[i] === '>') return undefined;
		const from = i;
		while (i < tag.length && !/[\s/>=]/.test(tag[i])) i++;
		const key = tag.slice(from, i).toLowerCase();
		while (i < tag.length && /\s/.test(tag[i])) i++;
		let value = '';
		if (tag[i] === '=') {
			i++;
			while (i < tag.length && /\s/.test(tag[i])) i++;
			const q = tag[i];
			if (q === '"' || q === "'") {
				const close = tag.indexOf(q, i + 1);
				const end = close < 0 ? tag.length : close;
				value = tag.slice(i + 1, end);
				i = end + 1;
			} else {
				const start = i;
				while (i < tag.length && !/[\s>]/.test(tag[i])) i++;
				value = tag.slice(start, i);
			}
		}
		if (key === name) return value;
	}
	return undefined;
}

/** The thread a `span` start tag marks, or undefined when it is no mark. */
function markOf(tag: string): string | undefined {
	return SPAN_OPEN.test(tag) ? serverId(attrOf(tag, 'data-comment')) : undefined;
}

/** `html` without the marks `keep` refuses (all of them by default), their text and everything inside kept: what the
 * text would read had nobody commented on it. The very same string when it holds no mark. */
export function filterMarks(html: string, keep: MarkFilter = NONE): string {
	if (!html.includes('data-comment')) return html;
	let out = '';
	let changed = false;
	// one entry per open `span`: whether its tags are left out, so that each `</span>` closes its own
	const open: boolean[] = [];
	let i = 0;
	while (i < html.length) {
		if (html[i] !== '<') {
			let run = i;
			while (run < html.length && html[run] !== '<') run++;
			out += html.slice(i, run);
			i = run;
			continue;
		}
		const end = tagEnd(html, i);
		const tag = html.slice(i, end);
		i = end;
		if (SPAN_OPEN.test(tag)) {
			const thread = markOf(tag);
			const drop = thread !== undefined && !keep(thread);
			open.push(drop);
			if (drop) {
				changed = true;
				continue;
			}
		} else if (SPAN_CLOSE.test(tag) && open.length > 0) {
			const drop = open.pop();
			if (drop === true) continue;
		}
		out += tag;
	}
	return changed ? out : html;
}

/** The threads whose marks stand in `html`, each once, in reading order. */
export function marksOf(html: string): string[] {
	const out: string[] = [];
	if (!html.includes('data-comment')) return out;
	let i = 0;
	while (i < html.length) {
		const at = html.indexOf('<', i);
		if (at < 0) break;
		const end = tagEnd(html, at);
		const thread = markOf(html.slice(at, end));
		if (thread !== undefined && !out.includes(thread)) out.push(thread);
		i = end;
	}
	return out;
}

/** `block` with `filterMarks` over its `html` and over every cell of its table; the same object when nothing changes,
 * and never a write into `block`. */
export function filterBlock<
	T extends { html?: string; table?: { rows: readonly { cells: readonly { html: string }[] }[] } }
>(block: T, keep?: MarkFilter): T {
	let next = block;
	if (block.html !== undefined) {
		const html = filterMarks(block.html, keep);
		if (html !== block.html) next = { ...next, html };
	}
	const table = block.table;
	if (table !== undefined) {
		let touched = false;
		const rows = table.rows.map((row) => {
			let rowTouched = false;
			const cells = row.cells.map((cell) => {
				const html = filterMarks(cell.html, keep);
				if (html === cell.html) return cell;
				rowTouched = true;
				return { ...cell, html };
			});
			if (!rowTouched) return row;
			touched = true;
			return { ...row, cells };
		});
		if (touched) next = { ...next, table: { ...table, rows } };
	}
	return next;
}
