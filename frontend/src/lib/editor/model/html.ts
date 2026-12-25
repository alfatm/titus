// The page as HTML: `escHtml` and `blocksToHtml` moved out of `block-clipboard.ts` (offidia's
// `blocksToHtml`, ui-more-menu.js:68-112, which names its sub-page in the export too), and
// `pageToHtml`, which wraps the blocks in a standalone document for *Download as HTML*. A block's
// inline HTML goes in as stored — the model sanitised it on the way in — less its comment marks (a comment is the
// page's, never a copy's, D-035) and with each person's chip written as its text (a member's id is the workspace's,
// as in the Markdown), and only the code's text, the media addresses and the written titles are escaped. A table
// (D-031) is a `<table>` with `<th>` for its header cells and the colour a cell shows as `data-color`; its widths
// are not written.

import { tocEntries } from '../toc';
import { filterMarks } from './comment-marks';
import type { PageTitleOf } from './markdown';
import type { BlockView, TableView } from './schema';
import { cellColor } from './table';

/** A stored inline HTML as the export writes it: without comment marks, each person's chip its text. Parsed in a
 * `<template>`, inertly, only when it holds a chip. */
function exported(html: string): string {
	const unmarked = filterMarks(html);
	if (!unmarked.includes('data-person')) return unmarked;
	const box = document.createElement('template');
	box.innerHTML = unmarked;
	for (const chip of Array.from(box.content.querySelectorAll('span[data-person]'))) {
		chip.replaceWith(...chip.childNodes);
	}
	return box.innerHTML;
}

/** What `& < > "` become inside the written HTML. */
export function escHtml(s: string): string {
	return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

/** A table block as HTML (offidia's export, export.js:283-286): `<table><tbody>`, one `<tr>` per row, `<th>` for a
 * cell of the header row (`hrow`, the first row) or the header column (`hcol`, the first column), else `<td>`; a cell
 * whose `cellColor` is set carries it as `data-color` (escaped); its inline HTML as `exported` writes it. `''` for an
 * empty grid. */
export function tableHtml(table: TableView): string {
	if (table.rows.length === 0 || table.cols.length === 0) return '';
	let out = '<table><tbody>';
	table.rows.forEach((row, r) => {
		out += '<tr>';
		row.cells.forEach((cell, c) => {
			const tag = (table.hrow === true && r === 0) || (table.hcol === true && c === 0) ? 'th' : 'td';
			const color = cellColor(table, r, c);
			const attr = color === undefined ? '' : ` data-color="${escHtml(color)}"`;
			out += `<${tag}${attr}>${exported(cell.html)}</${tag}>`;
		});
		out += '</tr>';
	});
	return out + '</tbody></table>';
}

/** A table of contents as offidia writes it: one `<p>` per heading of `blocks`, four `&nbsp;` in per level below the
 * first, the text escaped; `''` when there is none. */
function tocHtml(blocks: readonly BlockView[]): string {
	return tocEntries(blocks)
		.map((one) => `<p>${'&nbsp;'.repeat((one.level - 1) * 4)}${escHtml(one.text)}</p>`)
		.join('');
}

/** The blocks as HTML: each block one element — the list kinds as `<li>` with one `<ul>`/`<ol>` per
 * run — the inline HTML as `exported` writes it, only the code's text and the attributes escaped. A
 * sub-page is a link to `#p/<id>` under the title `titleOf` answers, `untitled` when it knows none. */
export function blocksToHtml(blocks: readonly BlockView[], untitled: string, titleOf: PageTitleOf): string {
	let out = '';
	let list: 'ul' | 'ol' | null = null;
	const close = (): void => {
		if (list !== null) out += `</${list}>`;
		list = null;
	};
	for (const b of blocks) {
		const html = exported(b.html ?? '');
		const item: 'ul' | 'ol' | null =
			b.type === 'number' ? 'ol' : b.type === 'bullet' || b.type === 'todo' ? 'ul' : null;
		if (item !== null) {
			// a run of items shares one list; the kind changing between them starts the other one
			if (list !== item) {
				close();
				out += `<${item}>`;
				list = item;
			}
			out += `<li>${html}</li>`;
			continue;
		}
		close();
		switch (b.type) {
			case 'h1':
			case 'h2':
			case 'h3':
				out += `<${b.type}>${html}</${b.type}>`;
				break;
			case 'quote':
				out += `<blockquote>${html}</blockquote>`;
				break;
			case 'callout':
				out += `<aside>${html}</aside>`;
				break;
			case 'code':
				out += `<pre><code>${escHtml(b.text ?? '')}</code></pre>`;
				break;
			case 'divider':
				out += '<hr>';
				break;
			case 'image':
				out += `<img src="${escHtml(b.src ?? '')}" alt="${escHtml(b.name ?? '')}">`;
				break;
			case 'file':
				out += `<a href="${escHtml(b.src ?? '')}">${escHtml(b.name ?? '')}</a>`;
				break;
			case 'page': {
				// the title read like Markdown's: the placeholder stands for a known-empty one too
				const title = titleOf(b.page ?? '');
				const name = title === null || title === '' ? untitled : title;
				out += `<p><a href="#p/${escHtml(b.page ?? '')}">${escHtml(name)}</a></p>`;
				break;
			}
			case 'table':
				out += b.table === undefined ? '' : tableHtml(b.table);
				break;
			case 'toc':
				out += tocHtml(blocks);
				break;
			default:
				out += `<p>${html}</p>`;
		}
	}
	close();
	return out;
}

/** A standalone document (offidia's exported HTML file): the language on `<html>`, the title in
 * `<title>` and an `<h1>`, a short inline style that carries the reading width, the system font and
 * the monospace of the code, then the blocks. */
export function pageToHtml(
	title: string,
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	lang: string
): string {
	const head = escHtml(title === '' ? untitled : title);
	return (
		`<!doctype html><html lang="${escHtml(lang)}"><head><meta charset="utf-8"><title>${head}</title>` +
		`<style>body{max-width:780px;margin:0 auto;padding:48px 24px;color:#1a1a1a;` +
		`font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}` +
		`pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#f4f4f5;border-radius:6px}` +
		`pre{padding:12px 14px;overflow-x:auto}code{padding:1px 5px}` +
		`table{border-collapse:collapse;margin:.6em 0}th,td{border:1px solid #e9e9e7;padding:6px 9px;` +
		`vertical-align:top;text-align:left}th{background:#f7f7f5;font-weight:600}</style>` +
		`</head><body><h1>${head}</h1>${blocksToHtml(blocks, untitled, titleOf)}</body></html>`
	);
}
