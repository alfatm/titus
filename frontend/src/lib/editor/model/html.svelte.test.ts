/**
 * The page as HTML (client project): a written title escaped in both places it lands, the list runs
 * closed one per kind, stored inline HTML kept while the code's text is escaped, the sub-page link,
 * and the standalone document's head. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { anchoredLinks, anchorIds, workspaceLinks } from './export-links';
import { blocksToHtml, coverHtml, escHtml, EXPORT_STYLE, linkedBlocks, pageToHtml, tableHtml } from './html';
import { tagColor } from './tag';
import type { BlockView, TableView } from './schema';
import { COLOR_NAMES } from './schema';
import type { MentionPage } from '../page-ops';
import { loadTex } from '../tex';
import { prepareDiagrams } from '../mermaid';

describe('the page as HTML, exported with the workspace’s links', () => {
	const ORIGIN = 'https://titus.example';
	const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
	const ID = 'cd'.repeat(32);

	it('with links, pictures and sub-pages survive', () => {
		// Catches: a cell's HTML skipped by the relink (its mention left at `#p/`); an uploaded picture written as
		// `<img>` (broken outside the app); an `https` picture turned into a link; a file left at `asset:`; a refused
		// `src` still writing an element; the sub-page left at `#p/<id>`; `links` reaching no further than `blocksToHtml`.
		const table: TableView = {
			cols: [{ id: 'c1' }],
			rows: [{ id: 'r1', cells: [{ col: 'c1', html: `<a href="#p/${P}" data-page="${P}">Cell</a>` }] }]
		};
		const blocks: BlockView[] = [
			{ id: 'im1', type: 'image', pos: 'a', indent: 0, src: `asset:${ID}`, name: 'a<b' },
			{ id: 'im2', type: 'image', pos: 'b', indent: 0, src: `asset:${ID}` },
			{ id: 'im3', type: 'image', pos: 'c', indent: 0, src: 'https://x.y/pic.png', name: 'pic' },
			{ id: 'im4', type: 'image', pos: 'd', indent: 0, src: 'javascript:x', name: 'refused' },
			{ id: 'fl1', type: 'file', pos: 'e', indent: 0, src: `asset:${ID}`, name: 'doc.pdf' },
			{ id: 'pg1', type: 'page', pos: 'f', indent: 0, page: P },
			{ id: 't', type: 'table', pos: 'g', indent: 0, html: '', table }
		];
		const links = workspaceLinks(ORIGIN, 'Picture');
		const asset = `${ORIGIN}/v1/assets/${ID}`;
		const body =
			`<a href="${asset}">a&lt;b</a><a href="${asset}">Picture</a><img src="https://x.y/pic.png" alt="pic">` +
			`<a href="${asset}">doc.pdf</a><p><a href="${ORIGIN}/p/${P}">Child</a></p>` +
			`<table><tbody><tr><td><a href="${ORIGIN}/p/${P}">Cell</a></td></tr></tbody></table>`;
		expect(blocksToHtml(blocks, 'Untitled', () => 'Child', links)).toBe(body);
		expect(pageToHtml('T', blocks, 'Untitled', () => 'Child', 'en', links)).toContain(`<h1>T</h1>${body}</body>`);
		// Read inside the app (`shown`), the uploaded picture is a picture again.
		expect(blocksToHtml(blocks.slice(0, 1), 'Untitled', () => null, workspaceLinks(ORIGIN, 'Picture', true))).toBe(
			`<img src="${asset}" alt="a&lt;b">`
		);
	});
});

describe('a link to a block of the exported page', () => {
	const ORIGIN = 'https://titus.example';
	const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
	const Q = '1f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';

	it('lands at the block, which alone carries an id; the table of contents leads to its headings', () => {
		// Catches: every block given an id (the file cluttered); a block named by a typed address, or in a table's cell,
		// not found; a block its page no longer holds given an id nobody carries; the contents written as plain text;
		// an id on a list item's `<ul>` instead of the item; a link to the same file written with the page's address.
		const table: TableView = {
			cols: [{ id: 'c1' }],
			rows: [{ id: 'r1', cells: [{ col: 'c1', html: `<a href="#p/${P}/b/li" data-page="${P}" data-block="li">cell</a>` }] }]
		};
		const blocks: BlockView[] = [
			{ id: 'toc', type: 'toc', pos: 'a', indent: 0 },
			{ id: 'h', type: 'h2', pos: 'b', indent: 0, html: 'Head' },
			{ id: 'li', type: 'bullet', pos: 'c', indent: 0, html: 'item' },
			{ id: 'plain', type: 'p', pos: 'd', indent: 0, html: 'nobody links here' },
			{ id: 't', type: 'table', pos: 'e', indent: 0, html: '', table },
			{
				id: 'm',
				type: 'p',
				pos: 'f',
				indent: 0,
				html: `<a href="${ORIGIN}/p/${Q}#q1">typed</a> <a href="#p/${P}/b/gone" data-page="${P}" data-block="gone">gone</a>`
			}
		];
		const other: BlockView[] = [
			{ id: 'q1', type: 'p', pos: 'a', indent: 0, html: 'there' },
			{ id: 'q2', type: 'p', pos: 'b', indent: 0, html: 'not here' }
		];
		const links = workspaceLinks(ORIGIN, 'Picture');
		const linked = linkedBlocks(
			[
				{ id: P, blocks },
				{ id: Q, blocks: other }
			],
			links
		);
		expect(linked).toEqual(
			new Map([
				[P, new Set(['h', 'li'])],
				[Q, new Set(['q1'])]
			])
		);
		const anchors = anchorIds(linked, (_, blockId) => blockId);
		expect(blocksToHtml(blocks, 'Untitled', () => null, anchoredLinks(links, P, anchors.get(P)!))).toBe(
			'<p>&nbsp;&nbsp;&nbsp;&nbsp;<a href="#h">Head</a></p><h2 id="h">Head</h2><ul><li id="li">item</li></ul>' +
				'<p>nobody links here</p><table><tbody><tr><td><a href="#li">cell</a></td></tr></tbody></table>' +
				`<p><a href="${ORIGIN}/p/${Q}#q1">typed</a> <a href="${ORIGIN}/p/${P}#gone">gone</a></p>`
		);
		// Without anchors (the clipboard, a file nobody links into) no block carries an id and the contents are text.
		expect(blocksToHtml(blocks.slice(0, 2), 'Untitled', () => null, links)).toBe(
			'<p>&nbsp;&nbsp;&nbsp;&nbsp;Head</p><h2>Head</h2>'
		);
	});
});

describe('what an exported block says beside its text, as HTML', () => {
	const links = workspaceLinks('https://titus.example', 'Picture');

	it('a caption follows its picture, and stands alone when there is no source', () => {
		// Catches: the caption dropped; lost with a source nothing is written for; an empty `<p>` for an empty caption.
		const picture: BlockView = { id: 'im', type: 'image', pos: 'a', indent: 0, src: 'https://x.y/p.png', name: 'p', html: '<b>c</b>' };
		const img = '<img src="https://x.y/p.png" alt="p">';
		expect(blocksToHtml([picture], 'Untitled', () => null, links)).toBe(`${img}<p><b>c</b></p>`);
		expect(blocksToHtml([{ ...picture, src: 'javascript:x' }], 'Untitled', () => null, links)).toBe('<p><b>c</b></p>');
		expect(blocksToHtml([{ ...picture, html: '<br>' }], 'Untitled', () => null, links)).toBe(img);
	});

	it('an equation block writes its displayed MathML, its source where it does not parse, nothing when empty; the media are written as a file is, caption and all', async () => {
		// Catches: an equation block written as its bare TeX, as an inline formula (no `display="block"`), or without
		// its TeX annotation (a paste back would not read it); a TeX that does not parse dropped or left unescaped; an
		// empty one written as an empty paragraph; a video, an audio or a PDF falling to a paragraph that loses its address.
		await loadTex();
		const equation: BlockView = { id: 'eq', type: 'equation', pos: 'a', indent: 0, text: 'a<b' };
		const out = blocksToHtml([equation], 'Untitled', () => null, links);
		expect(out).toMatch(/^<p><math[^>]*display="block"[^>]*>[\s\S]*<\/math><\/p>$/);
		expect(out).toContain('<annotation encoding="application/x-tex">a&lt;b</annotation>');
		expect(blocksToHtml([equation], 'Untitled', () => null)).toBe(out);
		expect(blocksToHtml([{ ...equation, text: '\\frac{<' }], 'Untitled', () => null, links)).toBe(
			'<p class="tex-source">\\frac{&lt;</p>'
		);
		expect(blocksToHtml([{ ...equation, text: ' ' }], 'Untitled', () => null, links)).toBe('');
		for (const type of ['video', 'audio', 'pdf'] as const) {
			const card: BlockView = { id: type, type, pos: 'a', indent: 0, src: 'https://x.y/f', name: 'f', html: 'c' };
			expect(blocksToHtml([card], 'Untitled', () => null, links)).toBe('<a href="https://x.y/f">f</a><p>c</p>');
		}
	});

	it('a Mermaid diagram is its picture in an export, its code under it only when Code or Both was chosen; one that does not draw is its code, and the clipboard keeps the code', async () => {
		// Catches: the diagram written as markup (its SVG inline) or not at all; the code written under a diagram shown
		// alone, or left out under one chosen with its code; a diagram that does not draw written as nothing; the clipboard
		// given the picture (a paste would lose the code); a diagram's title not its picture's `alt`.
		const code = 'flowchart LR\n  accTitle: Steps\n  A --> B';
		const bad = 'flowchart LR\n  A -->';
		await prepareDiagrams([code, bad]);
		const block: BlockView = { id: 'd', type: 'code', pos: 'a', indent: 0, lang: 'mermaid', text: code };
		const pre = `<pre><code>${escHtml(code)}</code></pre>`;
		const alone = blocksToHtml([block], 'Untitled', () => null, links);
		expect(alone).toMatch(/^<p class="diagram"><img src="data:image\/svg\+xml;charset=utf-8,[^"]+" alt="Steps" width="\d+" height="\d+"><\/p>$/);
		expect(alone).not.toContain('<svg');
		expect(blocksToHtml([{ ...block, mview: 'preview' }], 'Untitled', () => null, links)).toBe(alone);
		expect(blocksToHtml([{ ...block, mview: 'split' }], 'Untitled', () => null, links)).toBe(alone + pre);
		expect(blocksToHtml([{ ...block, mview: 'code' }], 'Untitled', () => null, links)).toBe(alone + pre);
		expect(blocksToHtml([{ ...block, text: bad }], 'Untitled', () => null, links)).toBe(`<pre><code>${escHtml(bad)}</code></pre>`);
		expect(blocksToHtml([block], 'Untitled', () => null)).toBe(pre);
		expect(blocksToHtml([{ ...block, lang: 'rust' }], 'Untitled', () => null, links)).toBe(pre);
	});

	it('a to-do keeps its box and a callout its icon, in an export alone', () => {
		// Catches: a done task exported as an undone one; the icon dropped; either written on the clipboard.
		const blocks: BlockView[] = [
			{ id: 't1', type: 'todo', pos: 'a', indent: 0, html: 'done', checked: true },
			{ id: 't2', type: 'todo', pos: 'b', indent: 0, html: 'open' },
			{ id: 'c1', type: 'callout', pos: 'c', indent: 0, html: 'note', icon: '⭐' }
		];
		expect(blocksToHtml(blocks, 'Untitled', () => null, links)).toBe(
			'<ul><li><input type="checkbox" disabled checked> done</li><li><input type="checkbox" disabled> open</li></ul>' +
				'<aside>⭐ note</aside>'
		);
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe('<ul><li>done</li><li>open</li></ul><aside>note</aside>');
	});
});

describe('the page as HTML', () => {
	it('escapes a title wearing markup in `<title>` and `<h1>`', () => {
		// Catches: the title written unescaped — `<b>` living in the exported document, or a quote
		// closing an attribute it sits in; one of the two places escaping while the other does not.
		const doc = pageToHtml('a<&"b', [], 'Untitled', () => null, 'en');
		expect(doc).toContain('<title>a&lt;&amp;&quot;b</title>');
		expect(doc).toContain('<h1>a&lt;&amp;&quot;b</h1>');
	});

	it('names a blank title by the placeholder', () => {
		// Catches: the blank title exported as an empty `<title>` and `<h1>` instead of `untitled`.
		const doc = pageToHtml('', [], 'Untitled', () => null, 'en');
		expect(doc).toContain('<title>Untitled</title>');
		expect(doc).toContain('<h1>Untitled</h1>');
	});

	it('runs a bullet run then a number as one `ul` then one `ol`', () => {
		// Catches: a list never closed, or closed between two items of the same run; the two kinds
		// merged into one list; the kind change opening nothing.
		const blocks: BlockView[] = [
			{ id: 'b1', type: 'bullet', pos: 'a', indent: 0, html: 'first' },
			{ id: 'b2', type: 'bullet', pos: 'b', indent: 0, html: 'second' },
			{ id: 'n1', type: 'number', pos: 'c', indent: 0, html: 'one' },
			{ id: 'n2', type: 'number', pos: 'd', indent: 0, html: 'two' },
			{ id: 'b3', type: 'bullet', pos: 'e', indent: 0, html: 'after' }
		];
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe(
			'<ul><li>first</li><li>second</li></ul><ol><li>one</li><li>two</li></ol><ul><li>after</li></ul>'
		);
	});

	it('escapes the code text and keeps a paragraph\'s stored inline HTML', () => {
		// Catches: the code's text written raw (its `a<b` turning into a tag) or the paragraph's
		// stored `<b>x</b>` escaped away — the export losing the bold the reader sees on screen.
		const blocks: BlockView[] = [
			{ id: 'cd', type: 'code', pos: 'a', indent: 0, text: 'a<b' },
			{ id: 'p1', type: 'p', pos: 'b', indent: 0, html: '<b>x</b>' }
		];
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe('<pre><code>a&lt;b</code></pre><p><b>x</b></p>');
	});

	it('links a page block to `#p/<id>` under its title', () => {
		// Catches: the sub-page exported as the empty `<p></p>` it was before; the title unescaped;
		// an unknown page named by its raw id instead of the placeholder.
		const blocks: BlockView[] = [{ id: 'pg', type: 'page', pos: 'a', indent: 0, page: 'sub-1' }];
		expect(blocksToHtml(blocks, 'Untitled', (id) => (id === 'sub-1' ? 'Child <b>' : null))).toBe(
			'<p><a href="#p/sub-1">Child &lt;b&gt;</a></p>'
		);
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe('<p><a href="#p/sub-1">Untitled</a></p>');
	});

	it('links a database shown in the page to its page under its title, for now', () => {
		// Catches: a database block exported as the empty `<p></p>` a block of no known type writes, so the export loses
		// it; the title unescaped.
		const blocks: BlockView[] = [{ id: 'd', type: 'database', pos: 'a', indent: 0, page: 'db-1', set: 'SETaaaaaaaaa' }];
		expect(blocksToHtml(blocks, 'Untitled', (id) => (id === 'db-1' ? 'Tasks <b>' : null))).toBe('<p><a href="#p/db-1">Tasks &lt;b&gt;</a></p>');
	});

	it('writes a table of contents as one `<p>` per heading, four `&nbsp;` in per level, the text escaped', () => {
		// Catches: the indent read from the depth instead of the level, or missing; the heading's text written raw
		// (`<b>` typed as text would become markup); an empty `<p>` for a toc with no heading.
		const blocks: BlockView[] = [
			{ id: 'a', type: 'h2', pos: 'a', indent: 0, html: 'Two &lt;b&gt;' },
			{ id: 'b', type: 'h3', pos: 'b', indent: 0, html: 'Three' },
			{ id: 'c', type: 'toc', pos: 'c', indent: 0 }
		];
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe(
			'<h2>Two &lt;b&gt;</h2><h3>Three</h3>' +
				'<p>&nbsp;&nbsp;&nbsp;&nbsp;Two &lt;b&gt;</p>' +
				'<p>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Three</p>'
		);
		const lone: BlockView[] = [{ id: 'c', type: 'toc', pos: 'a', indent: 0 }];
		expect(blocksToHtml(lone, 'Untitled', () => null)).toBe('');
	});

	it('writes a breadcrumb as one `<p>`: ancestors linked through the export’s links, the page as text, escaped', () => {
		// Catches: the page itself written as a link; a link written for the clipboard (no `links`); a title written
		// raw (`<b>` typed as text would become markup); an empty title left empty; an icon written; an empty `<p>` for
		// an empty trail; the trail left out of `pageToHtml`.
		const crumb: BlockView[] = [{ id: 'bc', type: 'breadcrumb', pos: 'a', indent: 0 }];
		const trail: MentionPage[] = [
			{ id: 'a', title: 'A <b>', icon: '🌿', path: '' },
			{ id: 'e', title: '', icon: null, path: 'A <b>' },
			{ id: 'me', title: 'Me & you', icon: null, path: 'A <b> / ' }
		];
		expect(blocksToHtml(crumb, 'Untitled', () => null, undefined, trail)).toBe(
			'<p>A &lt;b&gt; / Untitled / Me &amp; you</p>'
		);
		const links = workspaceLinks('https://titus.example', 'Picture');
		const linked =
			'<p><a href="https://titus.example/p/a">A &lt;b&gt;</a> / <a href="https://titus.example/p/e">Untitled</a> / ' +
			'Me &amp; you</p>';
		expect(blocksToHtml(crumb, 'Untitled', () => null, links, trail)).toBe(linked);
		expect(pageToHtml('Me', crumb, 'Untitled', () => null, 'en', links, trail)).toContain(`<h1>Me</h1>${linked}`);
		expect(blocksToHtml(crumb, 'Untitled', () => null)).toBe('');
	});

	it('keeps a block chip as its stored anchor', () => {
		// Catches: an export path dropping the chip, or one of its two attributes.
		const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const chip = `<a href="#p/${P}/b/b1" data-page="${P}" data-block="b1">The block</a>`;
		const blocks: BlockView[] = [{ id: 'p', type: 'p', pos: 'a', indent: 0, html: `See ${chip}` }];
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe(`<p>See ${chip}</p>`);
	});

	it('puts `lang` and the document head on `<html>`', () => {
		// Catches: the `lang` attribute dropped or taken from elsewhere than the argument; the
		// doctype, the `<meta charset>` or the `<style>` missing from the standalone file.
		const doc = pageToHtml('T', [], 'Untitled', () => null, 'ru');
		expect(doc.startsWith('<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>T</title><style>')).toBe(
			true
		);
		expect(doc.endsWith('<h1>T</h1></body></html>')).toBe(true);
	});

	it('wears the page\'s font and small text on its body, and the style draws them, the title kept at its size', () => {
		// Catches: the look not written (the file in the default font whatever the page wears), the width or the lock
		// written as if they were the reader's, or the style missing a rule.
		const doc = pageToHtml('T', [], 'Untitled', () => null, 'en', undefined, [], {
			font: 'serif',
			smallText: true,
			fullWidth: true,
			locked: true
		});
		expect(doc).toContain('<body data-font="serif" data-small><h1>T</h1>');
		expect(pageToHtml('T', [], 'Untitled', () => null, 'en')).toContain('<body><h1>T</h1>');
		expect(EXPORT_STYLE).toContain('[data-font=serif]{font-family:Lyon-Text, Georgia');
		expect(EXPORT_STYLE).toContain('[data-font=mono]{font-family:ui-monospace');
		expect(EXPORT_STYLE).toContain('[data-small]{font-size:14px}[data-small]>h1:first-of-type{font-size:32px}');
	});

	it("draws the page's tags in one line under its title, each in its colour, the names as text", () => {
		// Catches: the tags left out of the file, drawn above the title, or a name written as markup; a colour taken
		// from the name as typed rather than its key; an empty line for a page with none; the style missing the line.
		const doc = pageToHtml('T', [], 'Untitled', () => null, 'en', undefined, [], {}, ['<b>x</b>', 'Work']);
		expect(doc).toContain(
			`<h1>T</h1><p class="tags"><span data-color="${tagColor('<b>x</b>')}_bg">&lt;b&gt;x&lt;/b&gt;</span> ` +
				`<span data-color="${tagColor('work')}_bg">Work</span></p></body>`
		);
		expect(pageToHtml('T', [], 'Untitled', () => null, 'en')).toContain('<h1>T</h1></body>');
		expect(EXPORT_STYLE).toContain('.tags{');
	});

	it('draws the page\'s cover above its title: a preset as its colours, a picture only where it shows', () => {
		// Catches: the cover left out of the file; a picture written at its stored `asset:` name or shown where it cannot
		// load (a standalone file has no session); the position dropped; the cover after the title; the print's colours
		// not kept exact.
		const ASSET = `asset:${'d'.repeat(64)}`;
		const doc = pageToHtml('T', [], 'Untitled', () => null, 'en', workspaceLinks('https://titus.example', 'Picture'), [], {
			cover: 'preset:sky'
		});
		expect(doc).toContain(
			'<body><figure class="cover" style="background:linear-gradient(120deg,#a1c4fd,#c2e9fb)"></figure><h1>T</h1>'
		);
		const web = workspaceLinks('https://titus.example', 'Picture');
		expect(coverHtml({ cover: 'https://pics.test/a.jpg', coverPos: 20 }, web)).toBe(
			'<figure class="cover"><img src="https://pics.test/a.jpg" alt="" style="object-position:center 20%"></figure>'
		);
		expect(coverHtml({ cover: ASSET }, web)).toBe('');
		const packed = { ...web, file: () => 'T/Cover.png', shows: () => true };
		expect(coverHtml({ cover: ASSET }, packed)).toBe(
			'<figure class="cover"><img src="T/Cover.png" alt="" style="object-position:center 50%"></figure>'
		);
		expect(coverHtml({}, web)).toBe('');
		expect(EXPORT_STYLE).toContain('.cover{margin:0 0 24px;height:200px;overflow:hidden;background-size:cover;');
		expect(EXPORT_STYLE).toContain('print-color-adjust:exact}.cover img{');
	});

	it('writes a row of columns as a column-list of columns growing by their shares, a list inside a column its own', () => {
		// Catches: columns written one after another with no box (the row lost in the file); a share not written, or
		// written to the wrong column; a list's items split by the row or joined across it; a child written outside its
		// column; full-width items around a row no longer one list.
		const blocks: BlockView[] = [
			{ id: 'w1', type: 'bullet', pos: 'a', indent: 0, html: 'w1' },
			{ id: 'w2', type: 'bullet', pos: 'b', indent: 0, html: 'w2' },
			{ id: 'a1', type: 'bullet', pos: 'c', indent: 0, html: 'a1', col: 'r/a', colw: 2 },
			{ id: 'a2', type: 'bullet', pos: 'd', indent: 0, html: 'a2', col: 'r/a' },
			{ id: 'b1', type: 'p', pos: 'e', indent: 0, html: 'b1', col: 'r/b' },
			{ id: 'b1k', type: 'p', pos: 'f', indent: 1, html: 'kid' },
			{ id: 'z', type: 'bullet', pos: 'g', indent: 0, html: 'z' }
		];
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe(
			'<ul><li>w1</li><li>w2</li></ul><div class="column-list">' +
				'<div class="column" style="flex:2 1 0"><ul><li>a1</li><li>a2</li></ul></div>' +
				'<div class="column" style="flex:1 1 0"><p>b1</p><p>kid</p></div></div><ul><li>z</li></ul>'
		);
		// stacked on a narrow screen, side by side on a wide one and on paper
		expect(EXPORT_STYLE).toContain('@media (min-width:640px){.column-list{display:flex;gap:24px}}');
		expect(EXPORT_STYLE).toMatch(/@media print\{[^@]*\.column-list\{display:flex;gap:24px\}/);
	});

	it('the page\'s style is the shared one', () => {
		// Catches: the file written with a style of its own, apart from the print's; the page break between printed
		// pages dropped from the shared style.
		const doc = pageToHtml('T', [], 'Untitled', () => null, 'en');
		expect(doc).toContain(`<style>${EXPORT_STYLE}</style>`);
		expect(EXPORT_STYLE).toContain('article+article{break-before:page}');
		// A picture or a code line wider than the sheet is cut at its edge.
		expect(EXPORT_STYLE).toContain('img{max-width:100%');
		expect(EXPORT_STYLE).toContain('pre{white-space:pre-wrap}');
	});
});

describe('a table as HTML', () => {
	it('writes a table with th for the header row and column and the colour each cell shows', () => {
		// Catches: header cells written as `td`; the colour precedence reversed (a cell showing its
		// column's or row's colour over its own); the stored inline HTML escaped; an empty grid writing an
		// empty `<table>`.
		const table: TableView = {
			hrow: true,
			hcol: true,
			cols: [{ id: 'c1' }, { id: 'c2', color: 'green' }],
			rows: [
				{ id: 'r1', cells: [{ col: 'c1', html: 'a' }, { col: 'c2', html: '<b>b</b>' }] },
				{ id: 'r2', color: 'red_bg', cells: [{ col: 'c1', html: 'c' }, { col: 'c2', html: 'd', color: 'blue' }] }
			]
		};
		expect(tableHtml(table)).toBe(
			'<table><tbody><tr><th>a</th><th data-color="green"><b>b</b></th></tr>' +
				'<tr><th data-color="red_bg">c</th><td data-color="blue">d</td></tr></tbody></table>'
		);
		const block: BlockView = { id: 't', type: 'table', pos: 'a', indent: 0, html: '', table };
		expect(blocksToHtml([block], 'Untitled', () => null)).toBe(tableHtml(table));
		expect(tableHtml({ cols: [], rows: [] })).toBe('');
		expect(tableHtml({ cols: [{ id: 'c1' }], rows: [] })).toBe('');
	});

	it("a cell's colour shows in the exported file, in the light theme, and is printed", () => {
		// Catches: `data-color` carried with no rule to paint it; a colour name left out of the palette; the dark
		// theme's colours written into a file read on white; the ground dropped by the print.
		const style = document.createElement('style');
		style.textContent = EXPORT_STYLE;
		document.head.append(style);
		const box = document.createElement('div');
		box.innerHTML = tableHtml({
			hrow: true,
			cols: [{ id: 'c1' }, { id: 'c2' }],
			rows: [
				{ id: 'r1', color: 'red_bg', cells: [{ col: 'c1', html: 'a' }, { col: 'c2', html: 'b' }] },
				{ id: 'r2', cells: [{ col: 'c1', html: 'c', color: 'blue' }, { col: 'c2', html: 'd' }] }
			]
		});
		document.body.append(box);
		const [head, , blue, plain] = [...box.querySelectorAll('th, td')];
		expect(getComputedStyle(head!).backgroundColor).toBe('rgb(253, 235, 236)');
		expect(getComputedStyle(blue!).color).toBe('rgb(51, 126, 169)');
		expect(getComputedStyle(plain!).color).not.toBe('rgb(51, 126, 169)');
		box.remove();
		style.remove();
		for (const name of COLOR_NAMES) {
			expect(EXPORT_STYLE).toMatch(new RegExp(`\\[data-color="${name}"\\]\\{color:#[0-9a-f]{6}\\}`));
			expect(EXPORT_STYLE).toMatch(new RegExp(`\\[data-color="${name}_bg"\\]\\{background:#[0-9a-f]{6}\\}`));
		}
		expect(EXPORT_STYLE).toContain('print-color-adjust:exact');
	});

	it("a block's colour is on all it writes in an export, and not in the clipboard's HTML", () => {
		// Catches: the colour dropped from a block or a list item; the entries of a coloured table of contents or a
		// coloured picture's caption left plain; the clipboard's HTML changed.
		const blocks: BlockView[] = [
			{ id: 'a', pos: 'a', indent: 0, type: 'h1', html: 'One', color: 'red' },
			{ id: 'b', pos: 'b', indent: 0, type: 'bullet', html: 'two', color: 'blue_bg' },
			{ id: 'c', pos: 'c', indent: 0, type: 'toc', color: 'gray' },
			{ id: 'd', pos: 'd', indent: 0, type: 'h2', html: 'Three' }
		];
		const links = workspaceLinks('https://titus.test', 'Picture');
		expect(blocksToHtml(blocks, 'Untitled', () => null, links)).toBe(
			'<h1 data-color="red">One</h1><ul><li data-color="blue_bg">two</li></ul>' +
				'<p data-color="gray">One</p><p data-color="gray">&nbsp;&nbsp;&nbsp;&nbsp;Three</p><h2>Three</h2>'
		);
		expect(blocksToHtml(blocks, 'Untitled', () => null)).not.toContain('data-color');
	});
});

describe('comment marks in the export', () => {
	it('exports without comment marks', () => {
		// Catches: the stored string written, a thread's id landing in another app or a downloaded file.
		const U = '11111111-1111-4111-8111-111111111111';
		const mk = (x: string): string => `<span data-comment="${U}">${x}</span>`;
		const table: TableView = {
			cols: [{ id: 'c1' }],
			rows: [{ id: 'r1', cells: [{ col: 'c1', html: `c${mk('<b>e</b>')}ll` }] }]
		};
		const blocks: BlockView[] = [
			{ id: 'p', type: 'p', pos: 'a', indent: 0, html: `a${mk('b')}c` },
			{ id: 'l', type: 'bullet', pos: 'b', indent: 0, html: mk('item') },
			{ id: 't', type: 'table', pos: 'c', indent: 0, html: '', table }
		];
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe(
			'<p>abc</p><ul><li>item</li></ul><table><tbody><tr><td>c<b>e</b>ll</td></tr></tbody></table>'
		);
		expect(tableHtml(table)).not.toContain('data-comment');
	});

	it("a person's chip exports as `@Name`", () => {
		// Catches: the stored chip written as it is, a member's id landing in another app or a downloaded file; a cell
		// exported past the chip rule; the chip's text, or a mark around it, lost with its tag.
		const U = '11111111-1111-4111-8111-111111111111';
		const P = '33333333-3333-4333-8333-333333333333';
		const chip = `<span data-person="${P}">@Ann</span>`;
		const table: TableView = { cols: [{ id: 'c1' }], rows: [{ id: 'r1', cells: [{ col: 'c1', html: `to ${chip}` }] }] };
		const blocks: BlockView[] = [
			{ id: 'p', type: 'p', pos: 'a', indent: 0, html: `Ask <span data-comment="${U}"><b>${chip}</b></span>!` },
			{ id: 't', type: 'table', pos: 'b', indent: 0, html: '', table }
		];
		const out = blocksToHtml(blocks, 'Untitled', () => null);
		expect(out).toBe('<p>Ask <b>@Ann</b>!</p><table><tbody><tr><td>to @Ann</td></tr></tbody></table>');
		expect(out).not.toContain('data-person');
		expect(out).not.toContain(P);
	});

	it('an equation exports as its MathML, its source where the TeX does not parse, and stays stored in the clipboard', async () => {
		// Catches: the stored span written into the file (a bare TeX in another app); the MathML without its annotation;
		// a TeX that does not parse dropped or written as Temml's red markup; the clipboard's HTML (no links) turned to
		// MathML, which a paste back into Titus would not read as an equation.
		await loadTex();
		const eq = (tex: string): string => `<span data-tex="">${tex}</span>`;
		const blocks: BlockView[] = [
			{ id: 'p', type: 'p', pos: 'a', indent: 0, html: `a ${eq('x^2')} b` },
			{ id: 'q', type: 'p', pos: 'b', indent: 0, html: eq('\\frac{&lt;') }
		];
		const out = blocksToHtml(blocks, 'Untitled', () => null, workspaceLinks('https://titus.example', 'Picture'));
		expect(out).toContain('<annotation encoding="application/x-tex">x^2</annotation>');
		expect(out).toMatch(/^<p>a <math[^>]*>.*<\/math> b<\/p>/);
		expect(out).toContain('<p><span class="tex-source">\\frac{&lt;</span></p>');
		expect(out).not.toContain('data-tex');
		expect(blocksToHtml(blocks.slice(0, 1), 'Untitled', () => null)).toBe(`<p>a ${eq('x^2')} b</p>`);
	});
});

describe('a bookmark and an embed as HTML (D-043)', () => {
	it('a link to the address under the title, the description after a break; an embed its address; the caption after', () => {
		// Catches: a bookmark written as a file (its title as a download's name, its description lost); an embed's
		// frame written into the file (another site's page running where the export is read); an address that is no
		// web address written as a link.
		const links = workspaceLinks('https://titus.example', 'Picture');
		const bookmark: BlockView = { id: 'b', type: 'bookmark', pos: 'a', indent: 0, src: 'https://x.y/a?b=1&c', name: 'A <page>', desc: 'About', html: 'c' };
		expect(blocksToHtml([bookmark], 'Untitled', () => null, links)).toBe(
			'<p><a href="https://x.y/a?b=1&amp;c">A &lt;page&gt;</a><br>About</p><p>c</p>'
		);
		const embed: BlockView = { id: 'e', type: 'embed', pos: 'a', indent: 0, src: 'https://youtu.be/x', html: '' };
		expect(blocksToHtml([embed], 'Untitled', () => null, links)).toBe('<p><a href="https://youtu.be/x">https://youtu.be/x</a></p>');
		expect(blocksToHtml([{ ...embed, src: 'javascript:alert(1)' }], 'Untitled', () => null, links)).toBe('');
	});

	it('a bookmark\'s icon and picture are drawn where the export shows them, from the files it carries', () => {
		// Catches: the uploads written at the workspace's address in a file read outside the app (broken pictures that
		// tell the install who reads); the archive's copies of them left unused.
		const carried = new Set(['asset:' + 'a'.repeat(64), 'asset:' + 'b'.repeat(64)]);
		const links = {
			...workspaceLinks('https://titus.example', 'Picture'),
			file: (src: string) => (carried.has(src) ? `files/${src.slice(6, 9)}.png` : null),
			shows: (src: string) => carried.has(src)
		};
		const bookmark: BlockView = {
			id: 'b', type: 'bookmark', pos: 'a', indent: 0, src: 'https://x.y/', name: 'X',
			thumb: 'asset:' + 'a'.repeat(64), icon: 'asset:' + 'b'.repeat(64)
		};
		expect(blocksToHtml([bookmark], 'Untitled', () => null, links)).toBe(
			'<p><img src="files/bbb.png" alt="" width="16" height="16"> <a href="https://x.y/">X</a></p><p><img src="files/aaa.png" alt=""></p>'
		);
		const alone = workspaceLinks('https://titus.example', 'Picture');
		expect(blocksToHtml([bookmark], 'Untitled', () => null, alone)).toBe('<p><a href="https://x.y/">X</a></p>');
	});
});

describe('a video, an audio and a PDF as HTML (D-041)', () => {
	it('a video or an audio whose file the archive carries is its player at that file, then its link; a PDF a link', () => {
		// Catches: the player written for a file the archive does not carry (a `<video>` at the workspace's address,
		// which plays nowhere outside it, or at a remote one); a PDF written as a player; the address unescaped.
		const carried = new Set(['asset:v', 'asset:a', 'asset:p']);
		const links = {
			...workspaceLinks('https://titus.example', 'Picture'),
			file: (src: string) => (carried.has(src) ? `files/${src.slice(6)}&1` : 'https://titus.example/v1/assets/x'),
			carried: (src: string) => carried.has(src)
		};
		const block = (type: 'video' | 'audio' | 'pdf', src: string): BlockView => ({
			id: type,
			type,
			pos: 'a',
			indent: 0,
			src,
			name: 'n'
		});
		expect(blocksToHtml([block('video', 'asset:v')], 'Untitled', () => null, links)).toBe(
			'<video controls preload="metadata" src="files/v&amp;1"></video><p><a href="files/v&amp;1">n</a></p>'
		);
		expect(blocksToHtml([block('audio', 'asset:a')], 'Untitled', () => null, links)).toBe(
			'<audio controls preload="metadata" src="files/a&amp;1"></audio><p><a href="files/a&amp;1">n</a></p>'
		);
		expect(blocksToHtml([block('pdf', 'asset:p')], 'Untitled', () => null, links)).toBe('<a href="files/p&amp;1">n</a>');
		expect(blocksToHtml([block('video', 'asset:elsewhere')], 'Untitled', () => null, links)).toBe(
			'<a href="https://titus.example/v1/assets/x">n</a>'
		);
	});
});

describe('a date as HTML (D-044)', () => {
	const A = '0b5c2a1e-6b1f-4c39-9e8e-5f0a3c2d1b40';
	const stored = `<span data-date="2026-12-26T15:00" data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${A}">2026-12-26 15:00</span>`;
	const blocks: BlockView[] = [{ id: 'p', type: 'p', pos: 'a', indent: 0, html: `On ${stored}.` }];

	it('an export writes a <time datetime> of the whole date in its language, never whom it reminds', () => {
		// Mutation caught: the stored span exported (a reader elsewhere seeing the bare digits and the members' ids); the
		// datetime written in words; the reminder's members written.
		const out = blocksToHtml(blocks, 'Untitled', () => null, workspaceLinks('https://titus.example', 'Picture'));
		expect(out.replace(/\s/gu, ' ')).toMatch(/^<p>On <time datetime="2026-12-26T15:00">December 26, 2026.*3:00 PM<\/time>\.<\/p>$/);
		expect(out).not.toContain(A);
	});

	it('the clipboard keeps the stored span, its reminder too', () => {
		// Mutation caught: the clipboard's HTML turned into the export's `<time>` (a paste inside Titus losing the reminder).
		expect(blocksToHtml(blocks, 'Untitled', () => null)).toBe(`<p>On ${stored}.</p>`);
	});
});
