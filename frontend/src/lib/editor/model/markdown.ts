// The page as Markdown, ported from offidia's `ui-more-menu.js` (`mdEsc`, `mdLineEsc`, `inlineMd`,
// `pageToMarkdown`, `blocksToMarkdown`) for Titus's block types. Offidia's `mdEsc` first asks whether the
// text survives a Markdown reader and escapes only when it does not; Titus escapes plainly, and the
// `mdLineEsc` that follows is what keeps a line's start from reading as a heading, a list or a fence.
// A table is a GFM pipe table (D-031), as offidia's `md` writes it: no header column, colours or widths.

import { tocEntries } from '../toc';
import type { BlockView, TableView } from './schema';

/** What the page's links read: a sub-page block's title by page id, null when unknown. */
export type PageTitleOf = (id: string) => string | null;

/** offidia's `mdEsc`: every character that could start a Markdown run takes a backslash. */
function mdEsc(t: string): string {
	return t.replace(/[\\`*_~[\]<]/g, '\\$&');
}

/**
 * offidia's `mdLineEsc`, ported as is: when the text starts as something a Markdown reader would take
 * for structure, a backslash goes before it (and before the number's digits, for `1\.` to read as `1.`).
 * `list`: the text of a list item, where only a to-do's box marking is guarded against.
 */
function mdLineEsc(t: string, list = false): string {
	return (
		list
			? /^\[[ xX]?\]\s/
			: /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\[[ xX]?\]\s|`{3,}|~{3,}|\$\$|!\[|(-{3,}|\*{3,}|_{3,})\s*$)/
	).test(t)
		? t.replace(/^(\d+)?/, '$1\\')
		: t;
}

/** The wrappers of inlineMd: the tag name and the characters it becomes. */
const WRAP: Readonly<Record<string, string>> = { B: '**', I: '*', S: '~~' };

/** A block's inline HTML as Markdown (offidia's `inlineMd`). */
export function inlineMarkdown(html: string): string {
	// A `<template>` parses inertly: nothing stored in the HTML loads or runs (offidia's `INERT`).
	const box = document.createElement('template');
	box.innerHTML = html;
	return walkInert(box.content);
}

/** The nodes under `node` as Markdown: text escaped, the inline tags turned, everything else its contents. */
function walkInert(node: Node): string {
	let out = '';
	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === 3) {
			out += mdEsc((child as Text).data);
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

/** A table block as a GFM pipe table (offidia's `md`, block-table.js:394-399): the header row first, else an empty
 * header line of one blank cell per column; then the `---` line; then the other rows. A cell is `inlineMarkdown` of
 * its HTML with every `|` written `\|` and every line break (`  \n`, and the spaces before it) written `<br>`, so a
 * row stays one line. Null for an empty grid (no live row or no live column). */
export function tableMarkdown(table: TableView): string | null {
	if (table.rows.length === 0 || table.cols.length === 0) return null;
	const line = (cells: readonly string[]): string => '| ' + cells.join(' | ') + ' |';
	const rows = table.rows.map((row) =>
		line(row.cells.map((cell) => inlineMarkdown(cell.html).replace(/\|/g, '\\|').replace(/ *\n/g, '<br>')))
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
	return entries.map((one) => '  '.repeat(one.depth) + '- ' + mdLineEsc(mdEsc(one.text), true)).join('\n');
}

/** The block lines of offidia's `blocksToMarkdown`, for Titus's types. Exported for the clipboard
 * (`block-clipboard.ts`), which writes a selection's blocks as Markdown beside its own JSON. */
export function blocksToMarkdown(blocks: readonly BlockView[], untitled: string, titleOf: PageTitleOf): string {
	// The shallowest block sets the margin: its pad is empty, a deeper one indents two spaces a level.
	const base = blocks.length === 0 ? 0 : Math.min(...blocks.map((one) => one.indent));
	const out: string[] = [];
	let prevList = false;
	for (const b of blocks) {
		const pad = '  '.repeat(Math.max(0, b.indent - base));
		const t = inlineMarkdown(b.html ?? '');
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
				line = pad + '- ' + mdLineEsc(t, true);
				isList = true;
				break;
			case 'number':
				line = pad + '1. ' + mdLineEsc(t, true);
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
			case 'image':
				line = exportable(b.src) ? `![${b.name ?? ''}](${b.src})` : null;
				break;
			case 'file':
				line = exportable(b.src) ? pad + `[${b.name ?? ''}](${b.src})` : null;
				break;
			case 'page': {
				const title = titleOf(b.page ?? '');
				const name = title === null || title === '' ? untitled : title;
				line = pad + `[${name}](/p/${b.page ?? ''})`;
				break;
			}
			case 'table':
				line = b.table === undefined ? null : tableMarkdown(b.table);
				break;
			case 'toc':
				line = tocMarkdown(blocks);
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

/** The page as Markdown (offidia's `pageToMarkdown`): `# title`, a blank line, the blocks, a final newline. */
export function pageToMarkdown(
	title: string,
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf
): string {
	return '# ' + (title === '' ? untitled : title) + '\n\n' + blocksToMarkdown(blocks, untitled, titleOf) + '\n';
}

/**
 * The download's name stem (offidia's export file name): each of `\ / : * ? " < > |` and every control
 * character becomes `-`, the ends trim, the length caps at 100, nothing left means `untitled`. The
 * caller hangs `.md` on it.
 */
export function markdownFileName(title: string, untitled: string): string {
	const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-').trim().slice(0, 100);
	return cleaned === '' ? untitled : cleaned;
}
