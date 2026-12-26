// A paste of multi-line text read as Markdown: offidia's `mdToBlocks` and `mdInline`
// (edit-paste.js:5-139) cut to the block types Titus has, one block per line.
// Rich HTML from other apps is a later lane (CP3); this reads plain text only — and reads back what
// `model/markdown.ts` writes, so an exported page pastes home with the same types and the same text.
// A formula is an equation (D-040): `$…$` by pandoc's rule and `$$…$$` within a line, inside the text; a `$$` line
// down to the line closing it, or a `\[` line down to its `\]`, an equation block. A GFM pipe table is a table block
// (D-031), one past the limits lands as its lines.

import { htmlToText, safeHref, textToHtml } from './model/sanitize';
import { TEXT_TYPES } from './model/schema';
import type { NewBlock, TableData } from './model/schema';
import { tableFits } from './model/table';
import { CODE_LANGS } from './code-lang';
import { texSpanHtml } from './math-chip';
import { MATH_RUN } from './model/markdown';

/** What a line's start turns into: the block and the rest of the line, inline-marked. */
interface LineBlock {
	type: NewBlock['type'];
	/** The text after the marker, in its inline-Markdown form. */
	html?: string;
	checked?: boolean;
	src?: string;
}

/** What a whole line whose start matched a rule became: the block, or null for a line no rule holds. */
interface Matched {
	line: number;
	block: NewBlock | null;
}

/** The `& < >` of plain text, in the form `sanitizeInline` keeps them. */
function esc(s: string): string {
	return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c);
}

/** `& < > "` of a URL inside an attribute (`esc` plus the quote). */
function escAttr(s: string): string {
	return esc(s).replace(/"/g, '&quot;');
}

/** The length of the block's plain text (offidia's `plainLen`): tags and entities count as the characters they
 * show, a `<br>` as the `\n` it reads as. */
export function plainLen(html: string | undefined): number {
	return htmlToText(html ?? '').length;
}

/**
 * One line's text as inline HTML, offidia's `mdInline` (edit-paste.js:5-33) without the bare-`<url>` autolink: code
 * spans, then formulas (`$$TeX$$`, and `$TeX$` with no blank just inside, no digit right after and no backslash before
 * it, pandoc's rule: "from $5 to $10" stays text), then backslash escapes go aside first so their marks are never
 * read as emphasis, the rest is escaped, then the link and the emphasis turns run. A link's address
 * only stands what `safeHref` allows; refused, the markup stays as written. The result is not
 * sanitised — the model sanitises every block's `html` on store.
 */
function mdInline(s: string): string {
	const keep: string[] = [];
	// U+0001 `n` U+0001 stashes a finished fragment; the input is stripped of both control characters
	// first, so it can never name one (offidia's `stash`).
	const stash = (html: string): string => '\u0001' + (keep.push(html) - 1) + '\u0001';
	let out = s.replace(/[\u0000\u0001]/g, '');
	// `` `x` `` and ``` ``x`` ``` are one code span; `\`` and `\\` are the characters themselves.
	out = out.replace(
		/\\\\|\\`|``(.+?)``|`([^`]+)`/g,
		(m0, a: string | undefined, b: string | undefined) =>
			m0 === '\\\\'
				? m0
				: m0 === '\\`'
					? stash('`')
					: stash('<code>' + esc((a !== undefined ? a : b ?? '').trim()) + '</code>')
	);
	// A formula is an equation of its TeX, read before the escapes, which TeX is full of; `\\` and `\$` stay for them.
	out = out.replace(MATH_RUN, (m0, display: string | undefined, inline: string | undefined) => {
		const tex = display ?? inline ?? '';
		return tex.trim() === '' ? m0 : stash(texSpanHtml(tex));
	});
	// `\x` is a literal `x`, out of the emphasis rules' way (offidia :14).
	out = out.replace(/\\([\\`*_{}[\]()#+\-.!~|<>$])/g, (_m0, c: string) => stash(esc(c)));
	out = esc(out);
	// An image inside text keeps its alt text alone (offidia :18).
	out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
	// `[t](u)`: through `safeHref`, refused as written (offidia :19-25). The opening tag is stashed so
	// the address is not re-read for emphasis; the link's text still gets the turns below.
	out = out.replace(
		/\[((?:[^[\]]|\[[^[\]]*\])+)\]\(\s*(?:<([^<>]*)>|(https?:\/\/[^\s()]+|[^\s()]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g,
		(m0, t: string, angle: string | undefined, bare: string | undefined) => {
			const href = safeHref((angle !== undefined ? angle : bare ?? '').trim());
			return href === undefined ? m0 : stash('<a href="' + escAttr(href) + '">') + t + '</a>';
		}
	);
	out = out
		.replace(/\*\*\*([^*]+)\*\*\*/g, '<b><i>$1</i></b>')
		.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
		.replace(/(^|[^\w*])__([^_]+)__(?!\w)/g, '$1<b>$2</b>')
		.replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<i>$2</i>')
		.replace(/(^|[^\w_])_([^_\s][^_]*?)_(?!\w)/g, '$1<i>$2</i>')
		.replace(/~~([^~]+)~~/g, '<s>$1</s>');
	return out.replace(/\u0001(\d+)\u0001/g, (m0, n: string) => keep[Number(n)] ?? m0);
}

/** The marks a displayed formula opens and closes with: `$$` (offidia's), and LaTeX's `\[` and `\]`. */
const DISPLAY_MARKS: ReadonlyArray<readonly [string, string]> = [
	['$$', '$$'],
	['\\[', '\\]']
];

/** A displayed formula (offidia's block-table.js:409-416): a line that opens with `$$` and holds no other `$$` takes
 * every line down to the one ending in `$$` (a `$$…$$` within one line is an equation inside the text), and a line
 * opening with `\[` down to the one ending in `\]`, itself or a later one; an equation block of what stands between,
 * its lines kept. Null when no line closes it, or the TeX is blank. */
function displayMath(lines: string[], i: number): Matched | null {
	const line = (lines[i] ?? '').trim();
	for (const [open, close] of DISPLAY_MARKS) {
		if (!line.startsWith(open)) continue;
		const rest = line.slice(open.length);
		const shut = rest.indexOf(close);
		let body: string[];
		let j = i;
		if (shut >= 0) {
			// closed on its own line: `\[…\]` by the line's very end; `$$…$$` is the text's
			if (open === '$$' || shut !== rest.length - close.length) return null;
			body = [rest.slice(0, shut)];
		} else {
			body = [rest];
			j = i + 1;
			while (j < lines.length && !(lines[j] ?? '').trim().endsWith(close)) body.push(lines[j++] ?? '');
			if (j >= lines.length) return null;
			body.push((lines[j] ?? '').trim().slice(0, -close.length));
		}
		const tex = body.join('\n').trim();
		if (tex === '') return null;
		return { line: j, block: { type: 'equation', indent: 0, text: tex } };
	}
	return null;
}

/** The block a line's start names (offidia's `mdToBlocks` chain, edit-paste.js:104-123), by line
 * index; the fence consumes its whole run. A code language only stands as a `lang` of `CODE_LANGS`. */
function blockAt(lines: string[], i: number): Matched | null {
	const line = (lines[i] ?? '').trim();
	const math = displayMath(lines, i);
	if (math !== null) return math;
	const m = line.match(/^(`{3,}|~{3,})[ \t]*([^`\s]*)/);
	if (m !== null) {
		// the fence takes every line to its own closer; the opener's indentation strips off them all
		const ws = (lines[i] ?? '').match(/^[ \t]*/)?.[0] ?? '';
		const fence = m[1] ?? '';
		const body: string[] = [];
		const close = new RegExp('^[ \\t]*' + fence.charAt(0) + '{' + fence.length + ',}[ \\t]*$');
		const cut = new RegExp('^[ \\t]{0,' + ws.length + '}');
		let j = i;
		while (j + 1 < lines.length && !close.test(lines[j + 1])) body.push((lines[++j] ?? '').replace(cut, ''));
		const nb: NewBlock = { type: 'code', indent: 0, text: body.join('\n') };
		const lang = (m[2] ?? '').toLowerCase();
		if (lang !== '' && CODE_LANGS.includes(lang)) nb.lang = lang;
		// the run ends on the closer (offidia's `i` stands there), which is no line of its own
		return { line: j + 1, block: nb };
	}
	const grid = pipeTable(lines, i);
	if (grid !== null) return { line: grid.line, block: { type: 'table', indent: 0, table: grid.table } };
	const lb = lineBlock(line);
	if (lb === null) return null;
	const nb: NewBlock = { type: lb.type, indent: 0 };
	if (lb.html !== undefined) nb.html = lb.html;
	if (lb.checked === true) nb.checked = true;
	if (lb.src !== undefined) nb.src = lb.src;
	return { line: i, block: nb };
}

/** `s` split on every `|` no backslash escapes: a `\` takes the character after it along (`\|` is a pipe in the
 * cell, `\\|` a backslash and then a split), the pair kept as written. */
function splitPipes(s: string): string[] {
	const cells: string[] = [];
	let cur = '';
	for (let k = 0; k < s.length; k++) {
		const ch = s.charAt(k);
		if (ch === '\\' && k + 1 < s.length) {
			cur += ch + s.charAt(++k);
		} else if (ch === '|') {
			cells.push(cur);
			cur = '';
		} else {
			cur += ch;
		}
	}
	cells.push(cur);
	return cells;
}

/** A line's cells as a pipe-table row: one leading and one trailing unescaped `|` cut, split on every unescaped
 * `|` (`splitPipes`), each cell trimmed. Null when the line holds no unescaped `|`. */
function pipeCells(line: string): string[] | null {
	let s = line.trim();
	if (splitPipes(s).length < 2) return null;
	if (s.startsWith('|')) s = s.slice(1);
	// the trailing pipe is the row's own unless an odd run of backslashes escapes it
	if (/(^|[^\\])(\\\\)*\|$/.test(s)) s = s.slice(0, -1);
	return splitPipes(s).map((cell) => cell.trim());
}

/** A pipe table's separator line: `---` cells, `:` alignment marks allowed (and ignored). */
const PIPE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A pipe-table cell's text as inline HTML: `\|` read as `|`, a `<br>` outside a code span and not escaped as a
 * line break kept as `<br>` (inside a code span it is the span's text), the rest `mdInline`. */
function pipeCellHtml(text: string): string {
	const parts: string[] = [];
	let from = 0;
	// an escape pair and a code span (as `mdInline` reads them) are stepped over whole
	for (const hit of text.matchAll(/\\[\s\S]|``.+?``|`[^`]+`|<br\s*\/?>/gi)) {
		if (!/^<br/i.test(hit[0])) continue;
		parts.push(text.slice(from, hit.index));
		from = hit.index + hit[0].length;
	}
	parts.push(text.slice(from));
	return parts.map((part) => mdInline(part.replace(/\\([\s\S])/g, (m0, c: string) => (c === '|' ? '|' : m0)))).join('<br>');
}

/** The pipe table starting at line `i` (offidia's, edit-paste.js): its header line, a separator line
 * (`/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/`) of as many cells as the header (as GFM: another count makes no
 * table), and every following line `pipeCells` reads — and, as GFM,
 * a following line with no `|` that starts no other block, as a one-cell row; a blank line ends it. The grid is
 * as wide as its widest line, short rows padded with `''`; a header of empty cells is no row, any other is row 0
 * and `hrow`. A cell's HTML is `mdInline` of its text with `\|` read as `|` and `<br>` as a line break, the break
 * kept as `<br>`. Null when line `i + 1` is no separator, the grid holds no row, or it fails `tableFits`. */
function pipeTable(lines: string[], i: number): { line: number; table: TableData } | null {
	const head = pipeCells(lines[i] ?? '');
	if (head === null || !PIPE_SEPARATOR.test(lines[i + 1] ?? '')) return null;
	if (pipeCells(lines[i + 1] ?? '')?.length !== head.length) return null;
	const hrow = head.some((cell) => cell !== '');
	const texts: string[][] = hrow ? [head] : [];
	let j = i + 1;
	while (j + 1 < lines.length) {
		const next = (lines[j + 1] ?? '').trim();
		if (next === '') break;
		let cells = pipeCells(next);
		if (cells === null) {
			// GFM: a line with no pipe is a row of one cell, unless it starts another block
			const starts = /^(`{3,}|~{3,})/.test(next) ? 'code' : lineBlock(next)?.type;
			if (starts !== 'p') break;
			cells = [next];
		}
		texts.push(cells);
		j++;
	}
	const width = texts.reduce((w, cells) => Math.max(w, cells.length), head.length);
	const table: TableData = {
		cols: Array.from({ length: width }, () => ({})),
		rows: texts.map((cells) => ({
			cells: Array.from({ length: width }, (_, k) => ({ html: pipeCellHtml(cells[k] ?? '') }))
		}))
	};
	if (hrow) table.hrow = true;
	if (table.rows.length === 0 || !tableFits(table)) return null;
	return { line: j, table };
}

/** What one trimmed line's start says it is (offidia's `mdToBlocks` chain, edit-paste.js:104-123);
 * null is an ordinary paragraph. */
function lineBlock(line: string): LineBlock | null {
	let m: RegExpMatchArray | null;
	if ((m = line.match(/^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)$/)) !== null) {
		// an image only stands over an http(s) address (Titus pastes no local file); else the line is
		// a paragraph, and mdInline leaves an image's alt text alone
		const url = m[2] ?? '';
		return /^https?:\/\//i.test(url) ? { type: 'image', src: url } : { type: 'p', html: mdInline(line) };
	}
	if (/^(-{3,}|\*{3,}|_{3,}|(?:-\s+){2,}-|(?:\*\s+){2,}\*)$/.test(line)) return { type: 'divider' };
	if ((m = line.match(/^(#{1,6})\s+(.*?)(?:\s+#+)?$/)) !== null) {
		return { type: ('h' + Math.min(3, (m[1] ?? '').length)) as NewBlock['type'], html: mdInline(m[2] ?? '') };
	}
	if ((m = line.match(/^(?:[-*+]\s+)?\[([ xX]?)\]\s+(.*)$/)) !== null) {
		return { type: 'todo', html: mdInline(m[2] ?? ''), ...(m[1] !== undefined && m[1].trim() !== '' ? { checked: true } : {}) };
	}
	if ((m = line.match(/^[-*+•]\s+(.*)$/)) !== null) return { type: 'bullet', html: mdInline(m[1] ?? '') };
	if ((m = line.match(/^\d+[.)]\s+(.*)$/)) !== null) return { type: 'number', html: mdInline(m[1] ?? '') };
	if ((m = line.match(/^>\s?(.*)$/)) !== null) return { type: 'quote', html: mdInline(m[1] ?? '') };
	return { type: 'p', html: mdInline(line) };
}

/** The text as Markdown blocks, one per line (offidia's `mdToBlocks`, edit-paste.js:39-139, without
 * the import-only `join`/`breaks`/`special` modes): line endings normalised, blank lines dropped,
 * leading indent — two spaces or one tab to a level — turned offidia's width ladder into `indent`s,
 * each block at most one deeper than the one before. */
export function markdownToBlocks(text: string): NewBlock[] {
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	// offidia's `widths` ladder, a tab now worth one level (two spaces): the depths the leads seen so
	// far form, a shallower lead popping back out of them.
	const widths: number[] = [];
	const depth = (lead: number): number => {
		while (widths.length > 0 && lead < (widths[widths.length - 1] ?? 0)) widths.pop();
		if (widths.length === 0 || lead > (widths[widths.length - 1] ?? 0)) widths.push(lead);
		return widths.length - 1;
	};
	const out: NewBlock[] = [];
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i] ?? '';
		if (raw.trim() === '') continue; // blank lines separate and are dropped
		const ws = raw.match(/^[ \t]*/)?.[0] ?? '';
		const hit = blockAt(lines, i);
		if (hit === null) continue; // a fence's lines without its fence hold no block
		if (hit.block !== null) {
			hit.block.indent = depth(ws.replace(/\t/g, '  ').length);
			out.push(hit.block);
		}
		i = hit.line;
	}
	return out;
}

/** Whether the paste of `text` stands split across blocks: text carrying a newline (offidia's
 * onPaste:359 — a paste without one stays the editor's own single-run insert). */
export function mdSplits(text: string): boolean {
	return text.includes('\n');
}

/** The block of a one-line clipboard text (offidia's single paragraph): a `p` the model sanitises. */
export function mdLineBlock(text: string): NewBlock {
	return { type: 'p', indent: 0, html: mdInline(text) };
}

/** The fields a pasted block carries into the block it replaces (every stored field but the text and
 * the place; `convert` has just cleared the block's own). */
export function pasteFields(nb: NewBlock): Partial<NewBlock> {
	const out: Partial<NewBlock> = {};
	for (const key of [
		'checked',
		'open',
		'toggle',
		'lang',
		'wrap',
		'mview',
		'icon',
		'color',
		'src',
		'name',
		'page',
		'set',
		'size',
		'width',
		'align'
	] as const) {
		const v = nb[key];
		if (v !== undefined) (out as Record<string, unknown>)[key] = v;
	}
	return out;
}

/** `blocks` with `base` added to every indent (offidia's `pasteBlocks`:383-384). */
export function withBaseIndent(blocks: readonly NewBlock[], base: number): NewBlock[] {
	return blocks.map((nb) => ({ ...nb, indent: (nb.indent ?? 0) + base }));
}

/** Whether `after` joins the last pasted block: only a rich one holds it (offidia's `isRich` — a
 * code tail's newlines may not stand text, and a divider or image carries none). */
export function richTail(nb: NewBlock): boolean {
	return TEXT_TYPES.has(nb.type);
}

