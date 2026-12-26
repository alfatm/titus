// The page as HTML: `escHtml` and `blocksToHtml` moved out of `block-clipboard.ts` (offidia's
// `blocksToHtml`, ui-more-menu.js:68-112, which names its sub-page in the export too), and
// `pageToHtml`, which wraps the blocks in a standalone document for *Export…*'s HTML. A block's
// inline HTML goes in as stored — the model sanitised it on the way in — less its comment marks (a comment is the
// page's, never a copy's, D-035) and with each person's chip written as its text (a member's id is the workspace's,
// as in the Markdown), and only the code's text, the media addresses and the written titles are escaped. A table
// (D-031) is a `<table>` with `<th>` for its header cells and the colour a cell shows as `data-color`; its widths
// are not written. An export hands in its `ExportLinks` (D-037): pages, blocks, pictures and files then lead where
// they say; without them the stored links are written as they stand, which only the clipboard wants. An export
// writes each equation as its MathML (D-040), one that does not parse as its source; the clipboard keeps the stored
// span, which Titus's own paste reads back. An export writes each date (D-044) as `<time datetime>` holding the whole
// date in the exporter's language, and never whom it reminds; the clipboard keeps its stored span. An equation block is a paragraph of its displayed MathML, on the clipboard
// too (its TeX annotation is what a paste reads back), and nothing when it is empty. An export writes a Mermaid diagram as
// its picture (D-048), the clipboard its code. A row of columns (D-049) is a `column-list` of `column`s, each growing by
// its share, as Notion's export writes them: stacked on a narrow screen, side by side on a wide one and in print. The
// page's font and small text
// (D-039) ride the document's body, or each page's article, as `data-font` and `data-small`; its cover stands above its
// title, a picture one only where it shows; its tags (D-047) stand in one line under the title.

import { COVER_POS_DEFAULT, coverBackground } from '../cover';
import type { MentionPage } from '../page-ops';
import { tocEntries } from '../toc';
import { filterMarks } from './comment-marks';
import type { ExportLinks } from './export-links';
import { relinkHtml } from './export-links';
import type { PageTitleOf } from './markdown';
import type { PageLook } from './page';
import { htmlToText } from './sanitize';
import { tagColor } from './tag';
import { assetIdOf, webSrc } from '../media/src';
import { texMarkup, texOf } from '../tex';
import { dateWhole } from '../date-words';
import { diagramTitle, exportDrawing, isMermaid, svgDataUrl } from '../mermaid';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { columnsOf, isRow } from './columns';
import { readDate } from './date';
import type { BlockView, TableView } from './schema';
import { cellColor } from './table';

/** A stored inline HTML as the export writes it: its mentions leading where `links` says when given, without comment
 * marks, each person's chip its text; with `links`, each equation its MathML (`texMarkup`, which the export loaded
 * first), or its source when it does not draw, and each date a `<time datetime>` of its whole words in this browser's
 * language. Parsed in a `<template>`, inertly, only when it holds a chip. */
function exported(html: string, links?: ExportLinks): string {
	const unmarked = filterMarks(links === undefined ? html : relinkHtml(html, links));
	const math = links !== undefined && unmarked.includes('data-tex');
	const dates = links !== undefined && unmarked.includes('data-date');
	if (!unmarked.includes('data-person') && !math && !dates) return unmarked;
	const box = document.createElement('template');
	box.innerHTML = unmarked;
	for (const chip of Array.from(box.content.querySelectorAll('span[data-person]'))) {
		chip.replaceWith(...chip.childNodes);
	}
	for (const span of dates ? Array.from(box.content.querySelectorAll('span[data-date]')) : []) {
		const date = readDate(span)?.date;
		if (date === undefined) continue;
		const time = document.createElement('time');
		time.setAttribute('datetime', date);
		time.textContent = dateWhole(date, getLocale());
		span.replaceWith(time);
	}
	if (!math) return box.innerHTML;
	for (const span of Array.from(box.content.querySelectorAll('span[data-tex]'))) {
		const tex = texOf(span);
		const made = texMarkup(tex, false);
		const one = document.createElement('template');
		one.innerHTML = 'mathml' in made ? made.mathml : `<span class="tex-source">${escHtml(tex)}</span>`;
		span.replaceWith(one.content);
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

/** A media block as HTML: without `links`, at its stored `src`; with them, at `links.file`, a picture that does not
 * show written as a link reading its name or `links.picture`, and `''` when `links.file` answers null. A video, an
 * audio and a PDF are a file's link (D-041); a video or an audio whose file the export carries (`links.carried`) is
 * its `<video controls>` / `<audio controls>` at that file first, the link after it. */
function mediaHtml(b: BlockView, links: ExportLinks | undefined): string {
	if (b.type === 'bookmark' || b.type === 'embed') return webHtml(b, links);
	const src = b.src ?? '';
	const name = b.name ?? '';
	const url = links === undefined ? src : links.file(src);
	if (url === null) return '';
	if (b.type === 'image' && (links === undefined || links.shows(src))) {
		return `<img src="${escHtml(url)}" alt="${escHtml(name)}">`;
	}
	const label = b.type === 'image' && name === '' && links !== undefined ? links.picture : name;
	const link = `<a href="${escHtml(url)}">${escHtml(label)}</a>`;
	const player = (b.type === 'video' || b.type === 'audio') && links?.carried?.(src) === true;
	if (!player) return link;
	return `<${b.type} controls preload="metadata" src="${escHtml(url)}"></${b.type}><p>${link}</p>`;
}

/** A bookmark or an embed as offidia's `mediaHtml` writes it (block-media.js:770-776), D-043: a paragraph with the link
 * to its address — a bookmark's title as its words, else the address — and a bookmark's description after a line
 * break; with `links`, a bookmark's icon before the link and its picture after, each where the export shows it (an
 * archive carrying it, the print). `''` for a `src` that is no web address. */
function webHtml(b: BlockView, links: ExportLinks | undefined): string {
	const url = webSrc(b.src);
	if (url === undefined) return '';
	const href = escHtml(url);
	if (b.type === 'embed') return `<p><a href="${href}">${href}</a></p>`;
	const picture = (src: string | undefined, attrs: string): string => {
		if (links === undefined || assetIdOf(src) === undefined || src === undefined || !links.shows(src)) return '';
		const at = links.file(src);
		return at === null ? '' : `<img src="${escHtml(at)}" alt=""${attrs}>`;
	};
	const icon = picture(b.icon, ' width="16" height="16"');
	const desc = b.desc === undefined ? '' : `<br>${escHtml(b.desc)}`;
	const thumb = picture(b.thumb, '');
	return `<p>${icon === '' ? '' : icon + ' '}<a href="${href}">${escHtml(b.name || url)}</a>${desc}</p>` + (thumb === '' ? '' : `<p>${thumb}</p>`);
}

/** What an export writes in front of a block's text: a to-do's box, a callout's icon. The clipboard writes neither, as
 * offidia's does: Titus's own paste reads its JSON, and another app the text. */
function leadHtml(b: BlockView): string {
	if (b.type === 'todo') return `<input type="checkbox" disabled${b.checked === true ? ' checked' : ''}> `;
	if (b.type === 'callout') return escHtml(b.icon || '💡') + ' ';
	return '';
}

/** A table of contents as offidia writes it: one `<p>` per heading of `blocks`, four `&nbsp;` in per level below the
 * first, the text escaped; `''` when there is none. A heading that carries an id in `anchors` is a link to it. */
function tocHtml(blocks: readonly BlockView[], anchors: ReadonlyMap<string, string> | undefined): string {
	return tocEntries(blocks)
		.map((one) => {
			const text = escHtml(one.text);
			const anchor = anchors?.get(one.id);
			const entry = anchor === undefined ? text : `<a href="#${escHtml(encodeURIComponent(anchor))}">${text}</a>`;
			return `<p>${'&nbsp;'.repeat((one.level - 1) * 4)}${entry}</p>`;
		})
		.join('');
}

/** `html` with `id="<anchor>"` on its first element; as it is without an anchor, or when it is no element (a block
 * that writes nothing). */
function withId(html: string, anchor: string | undefined): string {
	if (anchor === undefined) return html;
	return html.replace(/^<([a-z][a-z0-9]*)/, (_, tag: string) => `<${tag} id="${escHtml(anchor)}"`);
}

/** `html`, a block's own, with the block's colour as `data-color` on its first element and on every paragraph of it (a
 * caption, the entries of a table of contents): what `COLOR_STYLE` paints. As it is without a colour. */
function withColor(html: string, color: string | undefined): string {
	if (color === undefined) return html;
	return html.replace(/^<[a-z][a-z0-9]*|<p(?=>)/g, (tag) => `${tag} data-color="${escHtml(color)}"`);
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

/** A code block as `<pre><code>`. In an export (`drawn`) a Mermaid diagram is its picture, drawn by `prepareDiagrams`, as
 * a `data:` image, the code under it only when *Code* or *Both* was chosen; one that does not draw is its code (D-048).
 * The clipboard keeps the code alone, which a paste reads back. */
function codeHtml(b: BlockView, drawn: boolean): string {
	const code = b.text ?? '';
	const pre = `<pre><code>${escHtml(code)}</code></pre>`;
	const made = drawn && isMermaid(b) ? exportDrawing(code) : undefined;
	if (made === undefined || 'error' in made) return pre;
	const alt = diagramTitle(code) || m.mermaid_alt();
	const img =
		`<p class="diagram"><img src="${escHtml(svgDataUrl(made.svg))}" alt="${escHtml(alt)}" ` +
		`width="${Math.round(made.width)}" height="${Math.round(made.height)}"></p>`;
	return b.mview === 'code' || b.mview === 'split' ? img + pre : img;
}

/** One block but a list item as HTML: `html` its inline HTML as `exported` writes it, `lead` what goes in front. */
function blockHtml(
	b: BlockView,
	html: string,
	lead: string,
	untitled: string,
	titleOf: PageTitleOf,
	links: ExportLinks | undefined,
	trail: readonly MentionPage[],
	blocks: readonly BlockView[]
): string {
	switch (b.type) {
		case 'h1':
		case 'h2':
		case 'h3':
			return `<${b.type}>${html}</${b.type}>`;
		case 'quote':
			return `<blockquote>${html}</blockquote>`;
		case 'callout':
			return `<aside>${lead}${html}</aside>`;
		case 'code':
			return codeHtml(b, links !== undefined);
		case 'divider':
			return '<hr>';
		case 'equation': {
			const tex = b.text ?? '';
			if (tex.trim() === '') return '';
			const made = texMarkup(tex, true);
			return 'mathml' in made ? `<p>${made.mathml}</p>` : `<p class="tex-source">${escHtml(tex)}</p>`;
		}
		case 'image':
		case 'file':
		case 'video':
		case 'audio':
		case 'pdf':
		case 'bookmark':
		case 'embed':
			// the caption, a paragraph of its own, written also when the source is not; a video, an audio and a PDF as a
			// file is (D-041); a bookmark and an embed as a link (D-043)
			return mediaHtml(b, links) + (htmlToText(html).trim() === '' ? '' : `<p>${html}</p>`);
		case 'page':
		case 'database': {
			// a database shown in the page as a link to its page, its first view's table under it where the export read the
			// database (D-073); the title read like Markdown's: the placeholder stands for a known-empty one too
			const title = titleOf(b.page ?? '');
			const name = title === null || title === '' ? untitled : title;
			const href = links === undefined ? `#p/${b.page ?? ''}` : links.page(b.page ?? '');
			const table = b.type === 'database' && links !== undefined ? links.table?.(b.page ?? '', b.set, 'html', links) : undefined;
			return `<p><a href="${escHtml(href)}">${escHtml(name)}</a></p>${table ?? ''}`;
		}
		case 'table':
			return b.table === undefined ? '' : tableHtml(b.table, links);
		case 'toc':
			return tocHtml(blocks, links?.anchors);
		case 'breadcrumb':
			return breadcrumbHtml(trail, untitled, links);
		default:
			return `<p>${html}</p>`;
	}
}

/** The blocks as HTML: each block one element — the list kinds as `<li>` with one `<ul>`/`<ol>` per
 * run — the inline HTML as `exported` writes it, only the code's text and the attributes escaped. A
 * sub-page is a link to `#p/<id>` — to `links.page` when given — under the title `titleOf` answers, `untitled` when
 * it knows none. With `links`, a picture or a file leads to `links.file` and a picture that does not show is written
 * as a file is, reading its name or `links.picture`; null writes nothing. A block in `links.anchors` carries its id
 * on its first element, and a table of contents leads to each heading that carries one. A block's colour
 * is written as a cell's is. The clipboard passes no `links`: Titus's own paste reads the colour from its JSON. `trail`
 * is the open page's path, the page last, as a breadcrumb writes it. A row of columns is a `column-list` holding one
 * `column` per column, growing by its share. */
export function blocksToHtml(
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	links?: ExportLinks,
	trail: readonly MentionPage[] = []
): string {
	let out = '';
	// neighbouring full-width blocks are one run, so a list's items share one list
	let wide: BlockView[] = [];
	const flush = (): void => {
		if (wide.length > 0) out += runHtml(wide, blocks, untitled, titleOf, links, trail);
		wide = [];
	};
	for (const part of columnsOf(blocks)) {
		if (!isRow(part)) {
			wide.push(part.block);
			continue;
		}
		flush();
		out += '<div class="column-list">';
		for (const c of part.cols) {
			out += `<div class="column" style="flex:${c.share} 1 0">${runHtml(c.blocks, blocks, untitled, titleOf, links, trail)}</div>`;
		}
		out += '</div>';
	}
	flush();
	return out;
}

/** `run`, blocks standing one under another, as HTML; `blocks` is the whole set, which a table of contents reads. */
function runHtml(
	run: readonly BlockView[],
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	links: ExportLinks | undefined,
	trail: readonly MentionPage[]
): string {
	let out = '';
	let list: 'ul' | 'ol' | null = null;
	const close = (): void => {
		if (list !== null) out += `</${list}>`;
		list = null;
	};
	for (const b of run) {
		const html = exported(b.html ?? '', links);
		const lead = links === undefined ? '' : leadHtml(b);
		const anchor = links?.anchors?.get(b.id);
		const color = links === undefined ? undefined : b.color;
		const item: 'ul' | 'ol' | null =
			b.type === 'number' ? 'ol' : b.type === 'bullet' || b.type === 'todo' ? 'ul' : null;
		if (item !== null) {
			// a run of items shares one list; the kind changing between them starts the other one
			if (list !== item) {
				close();
				out += `<${item}>`;
				list = item;
			}
			out += withId(withColor(`<li>${lead}${html}</li>`, color), anchor);
			continue;
		}
		close();
		out += withId(withColor(blockHtml(b, html, lead, untitled, titleOf, links, trail, blocks), color), anchor);
	}
	close();
	return out;
}

/** The blocks some link of `pages` leads to, by page, so that only those carry an id: each page written once by
 * `blocksToHtml` over `links` that note every block asked of `page` (a block mention, a typed address of a block,
 * however the text names it), and every heading a page's table of contents lists. Only pages of `pages` and blocks
 * standing in them: a link to any other lands where `links` sends it, a page's top for a block it no longer holds. */
export function linkedBlocks(
	pages: readonly { id: string; blocks: readonly BlockView[] }[],
	links: ExportLinks
): Map<string, Set<string>> {
	const asked = new Map<string, Set<string>>();
	const note = (pageId: string, blockId: string): void => {
		const set = asked.get(pageId) ?? new Set<string>();
		set.add(blockId);
		asked.set(pageId, set);
	};
	const noting: ExportLinks = {
		...links,
		page: (pageId, blockId) => {
			if (blockId !== undefined) note(pageId, blockId);
			return links.page(pageId, blockId);
		},
		anchors: undefined
	};
	for (const page of pages) {
		blocksToHtml(page.blocks, '', () => null, noting);
		if (page.blocks.some((one) => one.type === 'toc')) {
			for (const entry of tocEntries(page.blocks)) note(page.id, entry.id);
		}
	}
	const out = new Map<string, Set<string>>();
	for (const page of pages) {
		const held = page.blocks.filter((one) => asked.get(page.id)?.has(one.id) === true).map((one) => one.id);
		if (held.length > 0) out.set(page.id, new Set(held));
	}
	return out;
}

/** The light theme's page palette (`theme.css`), the text's colour and the ground's by name: an exported file is read
 * on white, whatever theme it was made in. */
const LIGHT: Readonly<Record<string, readonly [string, string]>> = {
	gray: ['#787774', '#f1f1ef'],
	brown: ['#9f6b53', '#f4eeee'],
	orange: ['#d9730d', '#fbecdd'],
	yellow: ['#cb912f', '#fbf3db'],
	green: ['#448361', '#edf3ec'],
	blue: ['#337ea9', '#e7f3f8'],
	purple: ['#9065b0', '#f6f3f9'],
	pink: ['#c14c8a', '#faf1f5'],
	red: ['#d44c47', '#fdebec']
};

/** What a `data-color` paints, a block, a table's cell and coloured words alike: `<name>` the text, `<name>_bg`
 * the ground, printed as shown rather than dropped as the browser's print drops grounds to save ink. */
const COLOR_STYLE =
	Object.entries(LIGHT)
		.map(([name, [text, ground]]) => `[data-color="${name}"]{color:${text}}[data-color="${name}_bg"]{background:${ground}}`)
		.join('') + `[data-color]{-webkit-print-color-adjust:exact;print-color-adjust:exact}`;

/** A page's serif face (D-039): offidia's Lyon-Text and Georgia, then common serif faces that hold Cyrillic. */
export const SERIF_STACK = `Lyon-Text, Georgia, 'Noto Serif', 'PT Serif', 'DejaVu Serif', 'Times New Roman', serif`;

/** What a page's look writes on the element holding it, its body or its article (D-039): its font and small text,
 * which `EXPORT_STYLE` draws; the width is the reader's window's, and the lock no reader's concern. */
export function lookAttrs(look: PageLook): string {
	return (look.font === undefined ? '' : ` data-font="${look.font}"`) + (look.smallText === true ? ' data-small' : '');
}

/** A page's cover as the export draws it above the title (D-039): a preset as its colour or gradient; a picture at
 * `links.file`, standing as the page shows it, only when `links.shows` it (an uploaded one outside the app shows only
 * from the archive's own copy); nothing for no cover. */
export function coverHtml(look: PageLook, links?: ExportLinks): string {
	const cover = look.cover;
	if (cover === undefined) return '';
	const background = coverBackground(cover);
	if (background !== undefined) return `<figure class="cover" style="background:${background}"></figure>`;
	const url = links === undefined ? cover : links.file(cover);
	if (url === null || (links !== undefined && !links.shows(cover))) return '';
	const pos = look.coverPos ?? COVER_POS_DEFAULT;
	return `<figure class="cover"><img src="${escHtml(url)}" alt="" style="object-position:center ${pos}%"></figure>`;
}

/** A page's tags as the export draws them under the title (D-047): one line of pills, each in its tag's colour, the
 * names escaped; nothing for none. */
export function tagsHtml(tags: readonly string[]): string {
	if (tags.length === 0) return '';
	return `<p class="tags">${tags.map((name) => `<span data-color="${tagColor(name)}_bg">${escHtml(name)}</span>`).join(' ')}</p>`;
}

/** The style of an exported document, the HTML file's and the print's alike: the reading width, the system font, a
 * picture no wider than the text, the monospace of the code, the table's rules, an option's pill, the colours of
 * `COLOR_STYLE`; printed, the full sheet, each page after the first on a new one, and long lines broken, since what
 * passes a sheet's edge is not in the PDF at all. */
export const EXPORT_STYLE =
	`body{max-width:780px;margin:0 auto;padding:48px 24px;color:#1a1a1a;` +
	`font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}` +
	`pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#f4f4f5;border-radius:6px}` +
	`pre{padding:12px 14px;overflow-x:auto}code{padding:1px 5px}` +
	`table{border-collapse:collapse;margin:.6em 0}th,td{border:1px solid #e9e9e7;padding:6px 9px;` +
	`vertical-align:top;text-align:left}th{background:#f7f7f5;font-weight:600}` +
	`.column{min-width:0}@media (min-width:640px){.column-list{display:flex;gap:24px}}` +
	`img{max-width:100%;height:auto}.diagram{text-align:center}.tex-source{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}` +
	`[data-font=serif]{font-family:${SERIF_STACK}}[data-font=mono]{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}` +
	`[data-small]{font-size:14px}[data-small]>h1:first-of-type{font-size:32px}` +
	`.cover{margin:0 0 24px;height:200px;overflow:hidden;background-size:cover;` +
	`-webkit-print-color-adjust:exact;print-color-adjust:exact}` +
	`.cover img{display:block;width:100%;height:100%;max-width:none;object-fit:cover}` +
	`.tags{margin:-.4em 0 1.2em;font-size:14px}.tags span{border-radius:3px;padding:0 6px}` +
	`.pill{border-radius:3px;padding:0 6px;background:#e3e2e0;white-space:nowrap;print-color-adjust:exact}` +
	`.page-header-icon{font-size:48px;line-height:1}` +
	COLOR_STYLE +
	`@media print{body{max-width:none;padding:0;overflow-wrap:anywhere}pre{white-space:pre-wrap}` +
	`.column-list{display:flex;gap:24px}` +
	`article+article{break-before:page}.cover{height:180px;margin-bottom:12px}}`;

/** What a page holds outside its blocks that its export writes (D-037): a database's icon, drawn above its title as
 * Notion's export draws one, which an import reads back (D-051); and HTML between the title and the blocks, a
 * database's table or a row's properties. */
export interface PageExtra {
	icon?: string;
	lead?: string;
}

/** A page's icon above its title, as Notion's export writes it; nothing for none. */
export function iconHtml(icon: string | undefined): string {
	if (icon === undefined || icon === '') return '';
	return `<div class="page-header-icon"><span class="icon">${escHtml(icon)}</span></div>`;
}

/** A standalone document (offidia's exported HTML file): the language on `<html>`, the title in
 * `<title>` and an `<h1>`, `EXPORT_STYLE`, then the blocks; the page's font and small text on `<body>`, its cover
 * above the `<h1>`, its tags under it; `extra`'s icon above the `<h1>` and its lead before the blocks. */
export function pageToHtml(
	title: string,
	blocks: readonly BlockView[],
	untitled: string,
	titleOf: PageTitleOf,
	lang: string,
	links?: ExportLinks,
	trail: readonly MentionPage[] = [],
	look: PageLook = {},
	tags: readonly string[] = [],
	extra: PageExtra = {}
): string {
	const head = escHtml(title === '' ? untitled : title);
	const above = coverHtml(look, links) + iconHtml(extra.icon);
	const lead = extra.lead ?? '';
	return (
		`<!doctype html><html lang="${escHtml(lang)}"><head><meta charset="utf-8"><title>${head}</title>` +
		`<style>${EXPORT_STYLE}</style>` +
		`</head><body${lookAttrs(look)}>${above}<h1>${head}</h1>${tagsHtml(tags)}${lead}${blocksToHtml(blocks, untitled, titleOf, links, trail)}</body></html>`
	);
}
