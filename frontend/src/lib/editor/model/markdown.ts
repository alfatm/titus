// The page as Markdown, ported from offidia's `ui-more-menu.js` (`mdEsc`, `mdLineEsc`, `inlineMd`,
// `pageToMarkdown`, `blocksToMarkdown`) for Titus's block types. Offidia's `mdEsc` first asks whether the
// text survives a Markdown reader and escapes only when it does not; Titus escapes plainly, and the
// `mdLineEsc` that follows is what keeps a line's start from reading as a heading, a list or a fence.
// A table is a GFM pipe table (D-031), as offidia's `md` writes it: no header column, colours or widths.
// An equation (D-040) is `$TeX$` by pandoc's rule, its line breaks spaces, or `$$TeX$$` where `$…$` would not read
// back; a `$` of the text takes a backslash only where a reader would take it for a formula's. An equation block is its
// TeX between two `$$` lines, which `paste-markdown.ts` reads back as one.
// A date (D-044) is its stored text, the date itself; read back it stays that text.
// An export hands in its `ExportLinks` (D-037): pages, blocks, pictures and files then lead where they say; without
// them the stored links are written as they stand, which only the clipboard wants.

import type { ExportLinks } from './export-links';
import { relinkHtml } from './export-links';
import type { MentionPage } from '../page-ops';
import { texOf } from '../tex';
import { tocEntries } from '../toc';
import { webSrc } from '../media/src';
import type { BlockView, TableView } from './schema';

/** What the page's links read: a sub-page block's title by page id, null when unknown. */
export type PageTitleOf = (id: string) => string | null;

/** offidia's `mdEsc`: every character that could start a Markdown run takes a backslash. */
export function mdEsc(t: string): string {
	return t.replace(/[\\`*_~[\]<]/g, '\\$&');
}

/** A `$` of the text while a line is written: whether it takes a backslash is told once the line is whole
 * (`settleDollars`). */
const DOLLAR = '\u0002';

/** The same, told to take one. */
const ESCAPED = '\u0003';

/** What a reader of the Markdown takes for a formula (`paste-markdown.ts` reads by the same rule, pandoc's): `\\` and
 * `\$` are characters; `$$…$$` within a line; `$…$` with no blank just inside, not followed by a digit. */
export const MATH_RUN = /\\\\|\\\$|\$\$([^\n]+?)\$\$|\$(?![\s$])((?:\\.|[^\\$\n])*?)(?<![\s\\])\$(?!\d)/g;

/** `line` with each text `$` (`DOLLAR`) written: bare, unless a reader would pair it with another into a formula, then
 * as `\$`; looked again after each change, since an escaped `$` pairs no more. */
function settleDollars(line: string): string {
	let work = line;
	for (let guard = 0; guard < 1000 && work.includes(DOLLAR); guard++) {
		// the line as the reader sees it, and where each of its characters came from in `work`
		let read = '';
		const from: number[] = [];
		for (let i = 0; i < work.length; i++) {
			const ch = work[i];
			const out = ch === DOLLAR ? '$' : ch === ESCAPED ? '\\$' : ch;
			for (let k = 0; k < out.length; k++) from.push(i);
			read += out;
		}
		let hit = -1;
		for (const m of read.matchAll(MATH_RUN)) {
			if (m[1] === undefined && m[2] === undefined) continue; // `\\` or `\$`: no formula
			const first = from[m.index] ?? -1;
			const last = from[m.index + m[0].length - 1] ?? -1;
			if (work[first] === DOLLAR) hit = first;
			else if (work[last] === DOLLAR) hit = last;
			if (hit >= 0) break;
		}
		if (hit < 0) break;
		work = work.slice(0, hit) + ESCAPED + work.slice(hit + 1);
	}
	return work.replaceAll(DOLLAR, '$').replaceAll(ESCAPED, '\\$');
}

/** An equation's Markdown: `$TeX$`, its line breaks spaces; `$$TeX$$` when the inline form would not read back (a blank
 * at either end of the TeX, a `$` in it, or a digit right after it, `next`). */
function texMarkdown(tex: string, next: string): string {
	const flat = tex.replace(/\r\n?|\n/g, ' ');
	const inline = '$' + flat + '$';
	const reads = [...inline.matchAll(MATH_RUN)];
	const whole = reads.length === 1 && reads[0]?.[0] === inline && !/^\d/.test(next);
	return whole ? inline : '$$' + flat + '$$';
}

/**
 * offidia's `mdLineEsc`: when the text starts as something a Markdown reader would take for structure, a backslash
 * goes before it (and before the number's digits, for `1\.` to read as `1.`). A list item's text needs none: offidia
 * guarded only its start against reading as a to-do's box, which `inlineMarkdown` never writes (`mdEsc` puts a
 * backslash before every `[` of the text, and a link's `]` is followed by its `(`).
 */
function mdLineEsc(t: string): string {
	const structure = /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\[[ xX]?\]\s|`{3,}|~{3,}|\$\$(?![\s\S]*\$\$)|!\[|(-{3,}|\*{3,}|_{3,})\s*$)/.test(t);
	return structure ? t.replace(/^(\d+)?/, '$1\\') : t;
}

/** The wrappers of inlineMd: the tag name and the characters it becomes. */
const WRAP: Readonly<Record<string, string>> = { B: '**', I: '*', S: '~~' };

/** A block's inline HTML as Markdown (offidia's `inlineMd`). */
export function inlineMarkdown(html: string): string {
	// A `<template>` parses inertly: nothing stored in the HTML loads or runs (offidia's `INERT`).
	const box = document.createElement('template');
	box.innerHTML = html;
	return settleDollars(walkInert(box.content));
}

/** The text that follows `node` in reading order, as far as its first character. */
function textAfter(node: Node): string {
	for (let at: Node | null = node; at !== null; at = at.parentNode) {
		for (let next = at.nextSibling; next !== null; next = next.nextSibling) {
			const text = next.textContent ?? '';
			if (text !== '') return text;
		}
		if (at.parentNode instanceof DocumentFragment) break;
	}
	return '';
}

/** The nodes under `node` as Markdown: text escaped, the inline tags turned, everything else its contents. */
function walkInert(node: Node): string {
	let out = '';
	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === 3) {
			out += mdEsc((child as Text).data.replace(/[\u0002\u0003]/g, '')).replace(/\$/g, DOLLAR);
		} else if (child.nodeName === 'SPAN' && (child as Element).hasAttribute('data-tex')) {
			out += texMarkdown(texOf(child), textAfter(child)); // its TeX is literal: escaped by no one
		} else if (child.nodeName === 'BR') {
			out += '  \n'; // a hard line break: two spaces and a newline
		} else if (child.nodeName === 'CODE') {
			out += '`' + (child.textContent ?? '') + '`'; // its text is literal: escaped by no one
		} else if (child.nodeName === 'A') {
			const href = (child as Element).getAttribute('href') ?? '';
			out += `[${walkInert(child)}](${href})`;
		} else {
			const wrap = WRAP[child.nodeName];
			out += wrap === undefined ? walkInert(child) : wrap + walkInert(child) + wrap;
		}
	}
	return out;
}

/** Whether a media block's `src` survives the export: an absolute web address or a site-absolute path. */
function exportable(src: string | undefined): boolean {
	return /^(https?:\/\/|\/)/.test(src ?? '');
}

/** A block's inline HTML as Markdown, its mentions leading where `links` says when given. */
function inlineOf(html: string, links: ExportLinks | undefined): string {
	return inlineMarkdown(links === undefined ? html : relinkHtml(html, links));
}

/** An `image` or `file` block's line, `pad` in front of a link: without `links`, its `src` as stored when `exportable`;
 * with them, at `links.file`, a picture that does not show written as a link reading its name or `links.picture`;
 * null writes nothing. */
function sourceMarkdown(b: BlockView, pad: string, links: ExportLinks | undefined): string | null {
	if (b.type === 'bookmark' || b.type === 'embed') return webMarkdown(b, pad, links);
	const src = b.src ?? '';
	const name = mdEsc(b.name ?? '');
	if (links === undefined) {
		if (!exportable(src)) return null;
		return b.type === 'image' ? `![${name}](${src})` : pad + `[${name}](${src})`;
	}
	const url = links.file(src);
	if (url === null) return null;
	if (b.type !== 'image') return pad + `[${name}](${url})`;
	return links.shows(src) ? `![${name}](${url})` : pad + `[${name === '' ? links.picture : name}](${url})`;
}

/** A bookmark or an embed as offidia's `mediaMarkdown` writes it (block-media.js:757-760), D-043: a link to its
 * address under a bookmark's title, else the address; a bookmark's description as a quote line after it, and with
 * `links` its picture where the export shows it. Null for a `src` that is no web address. */
function webMarkdown(b: BlockView, pad: string, links: ExportLinks | undefined): string | null {
	const url = webSrc(b.src);
	if (url === undefined) return null;
	if (b.type === 'embed') return pad + `[${mdEsc(url)}](${url})`;
	let out = pad + `[${mdEsc(b.name || url)}](${url})`;
	if (b.desc !== undefined) out += `\n\n${pad}> ${mdLineEsc(b.desc.replace(/\s*\n\s*/g, ' '))}`;
	const thumb = b.thumb;
	const at = links !== undefined && thumb !== undefined && links.shows(thumb) ? links.file(thumb) : null;
	if (at !== null) out += `\n\n${pad}![](${at})`;
	return out;
}

/** An `image` or `file` block's lines: what `sourceMarkdown` writes, then its caption as a paragraph of its own, which
 * is written also when the source is not; null when there is neither. */
function mediaMarkdown(b: BlockView, pad: string, links: ExportLinks | undefined): string | null {
	const source = sourceMarkdown(b, pad, links);
	const caption = inlineOf(b.html ?? '', links);
	if (caption.trim() === '') return source;
	const line = pad + mdLineEsc(caption);
	return source === null ? line : source + '\n\n' + line;
}

/** A table block as a GFM pipe table (offidia's `md`, block-table.js:394-399): the header row first, else an empty
 * header line of one blank cell per column; then the `---` line; then the other rows. A cell is `inlineMarkdown` of
 * its HTML with every `|` written `\|` and every line break (`  \n`, and the spaces before it) written `<br>`, so a
 * row stays one line. Null for an empty grid (no live row or no live column). A cell's mentions lead where `links`
 * says, when given. */
export function tableMarkdown(table: TableView, links?: ExportLinks): string | null {
	if (table.rows.length === 0 || table.cols.length === 0) return null;
	const line = (cells: readonly string[]): string => '| ' + cells.join(' | ') + ' |';
	const rows = table.rows.map((row) =>
		line(row.cells.map((cell) => inlineOf(cell.html, links).replace(/\|/g, '\\|').replace(/ *\n/g, '<br>')))
	);
	const head = table.hrow ? (rows[0] as string) : line(table.cols.map(() => ' '));
	const body = table.hrow ? rows.slice(1) : rows;
	return [head, line(table.cols.map(() => '---')), ...body].join('\n');
}

/** A table of contents as offidia's `md` writes it: the headings of `blocks` (the blocks exported, so a copy of a
 * selection lists that selection's headings) as a nested list; null when there is none. */
function tocMarkdown(blocks: readonly BlockView[]): string | null {
	const entries = tocEntries(blocks);
	if (entries.length === 0) return null;
	return entries.map((one) => '  '.repeat(one.depth) + '- ' + mdEsc(one.text)).join('\n');
}

/** A breadcrumb as offidia's `md` writes it: the crumbs of `trail` joined by ` / `, each ancestor a link to its page
 * (through `links.page` when given) and the page itself, last, plain text; each title escaped, `untitled` for an
 * empty one. Null for an empty trail. */
function breadcrumbMarkdown(trail: readonly MentionPage[], untitled: string, links: ExportLinks | undefined): string | null {
	if (trail.length === 0) return null;
	const crumbs = trail.map((crumb, i) => {
		const name = mdEsc(crumb.title === '' ? untitled : crumb.title);
		if (i === trail.length - 1) return name;
		const href = links === undefined ? `/p/${crumb.id}` : links.page(crumb.id);
		return `[${name}](${href})`;
	});
	return mdLineEsc(crumbs.join(' / '));
}

/** The block lines of offidia's `blocksToMarkdown`, for Titus's types. Exported for the clipboard
 * (`block-clipboard.ts`), which writes a selection's blocks as Markdown beside its own JSON, and passes no `links`.
 * `trail` is the open page's path, the page last, as a breadcrumb writes it. */
export function blocksToMarkdown(
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	links?: ExportLinks,
	trail: readonly MentionPage[] = []
): string {
	// The shallowest block sets the margin: its pad is empty, a deeper one indents two spaces a level.
	const base = blocks.length === 0 ? 0 : Math.min(...blocks.map((one) => one.indent));
	const out: string[] = [];
	let prevList = false;
	for (const b of blocks) {
		const pad = '  '.repeat(Math.max(0, b.indent - base));
		const t = inlineOf(b.html ?? '', links);
		let line: string | null = null;
		let isList = false;
		switch (b.type) {
			case 'h1':
				line = '# ' + t;
				break;
			case 'h2':
				line = '## ' + t;
				break;
			case 'h3':
				line = '### ' + t;
				break;
			case 'bullet':
			case 'toggle':
				line = pad + '- ' + t;
				isList = true;
				break;
			case 'number':
				line = pad + '1. ' + t;
				isList = true;
				break;
			case 'todo':
				line = pad + `- [${b.checked ? 'x' : ' '}] ` + t;
				isList = true;
				break;
			case 'quote':
				line = pad + '> ' + t;
				break;
			case 'callout':
				line = pad + `> ${b.icon || '💡'} ` + t;
				break;
			case 'code':
				line = '```' + (b.lang ?? '') + '\n' + (b.text ?? '') + '\n```';
				break;
			case 'divider':
				line = '---';
				break;
			case 'equation':
				// an empty one writes nothing: `$$` around nothing reads back as no block
				line = (b.text ?? '').trim() === '' ? null : '$$\n' + (b.text ?? '') + '\n$$';
				break;
			case 'image':
			case 'file':
			case 'video':
			case 'audio':
			case 'pdf':
			case 'bookmark':
			case 'embed':
				// a video, an audio and a PDF as a file is (D-041); a bookmark and an embed as a link (D-043)
				line = mediaMarkdown(b, pad, links);
				break;
			case 'page':
			case 'database': {
				// a database shown in the page as a link to its page, its first view's table under it where the export read
				// the database (D-073)
				const title = titleOf(b.page ?? '');
				const name = mdEsc(title === null || title === '' ? untitled : title);
				const href = links === undefined ? `/p/${b.page ?? ''}` : links.page(b.page ?? '');
				line = pad + `[${name}](${href})`;
				const table = b.type === 'database' && links !== undefined ? links.table?.(b.page ?? '', b.set, 'md', links) : undefined;
				if (table !== undefined) line += '\n\n' + table;
				break;
			}
			case 'table':
				line = b.table === undefined ? null : tableMarkdown(b.table, links);
				break;
			case 'toc':
				line = tocMarkdown(blocks);
				break;
			case 'breadcrumb':
				line = breadcrumbMarkdown(trail, untitled, links);
				break;
			default:
				line = pad + mdLineEsc(t); // `p`
		}
		if (line === null) continue; // media the export cannot carry leaves no line at all
		const gap = out.length !== 0 && !(isList && prevList) ? '\n' : '';
		out.push(gap + line); // blocks part by a blank line; two list items only by a newline
		prevList = isList;
	}
	return out.join('\n');
}

/** The page as Markdown (offidia's `pageToMarkdown`): `# title`, a blank line, the blocks, a final newline. `lead` is
 * Markdown the page holds outside its blocks, written between the title and them after a blank line of its own: a
 * database's table, a row's properties (D-037). */
export function pageToMarkdown(
	title: string,
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	links?: ExportLinks,
	trail: readonly MentionPage[] = [],
	lead = ''
): string {
	const body = blocksToMarkdown(blocks, untitled, titleOf, links, trail);
	const parts = [lead, body].filter((part) => part !== '').join('\n\n');
	return '# ' + mdEsc(title === '' ? untitled : title) + '\n\n' + parts + '\n';
}

/** A Windows device name, alone or before an extension: no file on Windows may be called so. */
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** A title as a file name, safe on every system (D-037): a whitespace run becomes one space; each of
 * `\ / : * ? " < > |`, every other control character and a lone half of a surrogate pair (which no file name
 * and no address can carry, so the link and the archive would name it apart) becomes `-` (offidia's `exportName`
 * writes a space); 80 characters at most; spaces and dots trimmed at both ends, so `..` names nothing; a Windows
 * device name gets `_` in front. Nothing left: `untitled`, made safe the same way. The caller hangs the extension on it. */
export function exportName(title: string, untitled: string): string {
	const safe = title.replace(/\s+/g, ' ').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]|\p{Cs}/gu, '-');
	// Cut between characters, never inside an emoji's two halves.
	const cleaned = Array.from(safe)
		.slice(0, 80)
		.join('')
		.replace(/^[ .]+|[ .]+$/g, '');
	if (cleaned === '') return untitled === '' ? '' : exportName(untitled, '');
	return DEVICE.test(cleaned) ? '_' + cleaned : cleaned;
}
