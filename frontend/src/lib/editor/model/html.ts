// The page as HTML: `escHtml` and `blocksToHtml` moved out of `block-clipboard.ts` (offidia's
// `blocksToHtml`, ui-more-menu.js:68-112, which names its sub-page in the export too), and
// `pageToHtml`, which wraps the blocks in a standalone document for *Export…*'s HTML. A block's
// inline HTML goes in as stored — the model sanitised it on the way in — less its comment marks (a comment is the
// page's, never a copy's, D-035) and with each person's chip written as its text (a member's id is the workspace's,
// as in the Markdown), and only the code's text, the media addresses and the written titles are escaped. A table
// (D-031) is a `<table>` with `<th>` for its header cells and the colour a cell shows as `data-color`; its widths
// are not written. An export hands in its `ExportLinks` (D-037): pages, blocks, pictures and files then lead where
// they say; without them the stored links are written as they stand, which only the clipboard wants.

import type { MentionPage } from '../page-ops';
import { tocEntries } from '../toc';
import { filterMarks } from './comment-marks';
import type { ExportLinks } from './export-links';
import { relinkHtml } from './export-links';
import type { PageTitleOf } from './markdown';
import { htmlToText } from './sanitize';
import type { BlockView, TableView } from './schema';
import { cellColor } from './table';

/** A stored inline HTML as the export writes it: its mentions leading where `links` says when given, without comment
 * marks, each person's chip its text. Parsed in a `<template>`, inertly, only when it holds a chip. */
function exported(html: string, links?: ExportLinks): string {
	const unmarked = filterMarks(links === undefined ? html : relinkHtml(html, links));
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
 * empty grid. A cell's mentions lead where `links` says, when given. */
export function tableHtml(table: TableView, links?: ExportLinks): string {
	if (table.rows.length === 0 || table.cols.length === 0) return '';
	let out = '<table><tbody>';
	table.rows.forEach((row, r) => {
		out += '<tr>';
		row.cells.forEach((cell, c) => {
			const tag = (table.hrow === true && r === 0) || (table.hcol === true && c === 0) ? 'th' : 'td';
			const color = cellColor(table, r, c);
			const attr = color === undefined ? '' : ` data-color="${escHtml(color)}"`;
			out += `<${tag}${attr}>${exported(cell.html, links)}</${tag}>`;
		});
		out += '</tr>';
	});
	return out + '</tbody></table>';
}

/** An `image` or `file` block as HTML: without `links`, at its stored `src`; with them, at `links.file`, a picture
 * that does not show written as a link reading its name or `links.picture`, and `''` when `links.file` answers null. */
function mediaHtml(b: BlockView, links: ExportLinks | undefined): string {
	const src = b.src ?? '';
	const name = b.name ?? '';
	const url = links === undefined ? src : links.file(src);
	if (url === null) return '';
	if (b.type === 'image' && (links === undefined || links.shows(src))) {
		return `<img src="${escHtml(url)}" alt="${escHtml(name)}">`;
	}
	const label = b.type === 'image' && name === '' && links !== undefined ? links.picture : name;
	return `<a href="${escHtml(url)}">${escHtml(label)}</a>`;
}

/** What an export writes in front of a block's text: a to-do's box, a callout's icon. The clipboard writes neither, as
 * offidia's does: Titus's own paste reads its JSON, and another app the text. */
function leadHtml(b: BlockView): string {
	if (b.type === 'todo') return `<input type="checkbox" disabled${b.checked === true ? ' checked' : ''}> `;
	if (b.type === 'callout') return escHtml(b.icon || '💡') + ' ';
	return '';
}

/** A table of contents as offidia writes it: one `<p>` per heading of `blocks`, four `&nbsp;` in per level below the
 * first, the text escaped; `''` when there is none. */
function tocHtml(blocks: readonly BlockView[]): string {
	return tocEntries(blocks)
		.map((one) => `<p>${'&nbsp;'.repeat((one.level - 1) * 4)}${escHtml(one.text)}</p>`)
		.join('');
}

/** A breadcrumb as offidia writes it: one `<p>` of the crumbs of `trail` joined by ` / `, each title escaped,
 * `untitled` for an empty one, no icon (a picture icon is no text). With `links` each ancestor is a link to
 * `links.page`; the page itself, last, is plain text; the clipboard (no `links`) writes them all as text. `''` for an
 * empty trail. */
function breadcrumbHtml(trail: readonly MentionPage[], untitled: string, links: ExportLinks | undefined): string {
	if (trail.length === 0) return '';
	const crumbs = trail.map((crumb, i) => {
		const name = escHtml(crumb.title === '' ? untitled : crumb.title);
		if (links === undefined || i === trail.length - 1) return name;
		return `<a href="${escHtml(links.page(crumb.id))}">${name}</a>`;
	});
	return `<p>${crumbs.join(' / ')}</p>`;
}

/** The blocks as HTML: each block one element — the list kinds as `<li>` with one `<ul>`/`<ol>` per
 * run — the inline HTML as `exported` writes it, only the code's text and the attributes escaped. A
 * sub-page is a link to `#p/<id>` — to `links.page` when given — under the title `titleOf` answers, `untitled` when
 * it knows none. With `links`, a picture or a file leads to `links.file` and a picture that does not show is written
 * as a file is, reading its name or `links.picture`; null writes nothing. The clipboard passes no `links`. `trail` is
 * the open page's path, the page last, as a breadcrumb writes it. */
export function blocksToHtml(
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	links?: ExportLinks,
	trail: readonly MentionPage[] = []
): string {
	let out = '';
	let list: 'ul' | 'ol' | null = null;
	const close = (): void => {
		if (list !== null) out += `</${list}>`;
		list = null;
	};
	for (const b of blocks) {
		const html = exported(b.html ?? '', links);
		const lead = links === undefined ? '' : leadHtml(b);
		const item: 'ul' | 'ol' | null =
			b.type === 'number' ? 'ol' : b.type === 'bullet' || b.type === 'todo' ? 'ul' : null;
		if (item !== null) {
			// a run of items shares one list; the kind changing between them starts the other one
			if (list !== item) {
				close();
				out += `<${item}>`;
				list = item;
			}
			out += `<li>${lead}${html}</li>`;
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
				out += `<aside>${lead}${html}</aside>`;
				break;
			case 'code':
				out += `<pre><code>${escHtml(b.text ?? '')}</code></pre>`;
				break;
			case 'divider':
				out += '<hr>';
				break;
			case 'image':
			case 'file':
				out += mediaHtml(b, links);
				// the caption, a paragraph of its own, written also when the source is not
				if (htmlToText(html).trim() !== '') out += `<p>${html}</p>`;
				break;
			case 'page': {
				// the title read like Markdown's: the placeholder stands for a known-empty one too
				const title = titleOf(b.page ?? '');
				const name = title === null || title === '' ? untitled : title;
				const href = links === undefined ? `#p/${b.page ?? ''}` : links.page(b.page ?? '');
				out += `<p><a href="${escHtml(href)}">${escHtml(name)}</a></p>`;
				break;
			}
			case 'table':
				out += b.table === undefined ? '' : tableHtml(b.table, links);
				break;
			case 'toc':
				out += tocHtml(blocks);
				break;
			case 'breadcrumb':
				out += breadcrumbHtml(trail, untitled, links);
				break;
			default:
				out += `<p>${html}</p>`;
		}
	}
	close();
	return out;
}

/** The style of an exported document, the HTML file's and the print's alike: the reading width, the system font, a
 * picture no wider than the text, the monospace of the code, the table's rules; printed, the full sheet, each page after
 * the first on a new one, and long lines broken, since what passes a sheet's edge is not in the PDF at all. */
export const EXPORT_STYLE =
	`body{max-width:780px;margin:0 auto;padding:48px 24px;color:#1a1a1a;` +
	`font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}` +
	`pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#f4f4f5;border-radius:6px}` +
	`pre{padding:12px 14px;overflow-x:auto}code{padding:1px 5px}` +
	`table{border-collapse:collapse;margin:.6em 0}th,td{border:1px solid #e9e9e7;padding:6px 9px;` +
	`vertical-align:top;text-align:left}th{background:#f7f7f5;font-weight:600}` +
	`img{max-width:100%;height:auto}` +
	`@media print{body{max-width:none;padding:0;overflow-wrap:anywhere}pre{white-space:pre-wrap}` +
	`article+article{break-before:page}}`;

/** A standalone document (offidia's exported HTML file): the language on `<html>`, the title in
 * `<title>` and an `<h1>`, `EXPORT_STYLE`, then the blocks. */
export function pageToHtml(
	title: string,
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	lang: string,
	links?: ExportLinks,
	trail: readonly MentionPage[] = []
): string {
	const head = escHtml(title === '' ? untitled : title);
	return (
		`<!doctype html><html lang="${escHtml(lang)}"><head><meta charset="utf-8"><title>${head}</title>` +
		`<style>${EXPORT_STYLE}</style>` +
		`</head><body><h1>${head}</h1>${blocksToHtml(blocks, untitled, titleOf, links, trail)}</body></html>`
	);
}
