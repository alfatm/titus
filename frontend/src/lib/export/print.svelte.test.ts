/**
 * The PDF's document (client project): the pages of the set as one document, each an article, the links into the set
 * leading inside it. The frame and the print dialog are the browser's, pinned in `export-dialog.browser.test.ts`. Each
 * test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { workspaceLinks } from '#lib/editor/model/export-links';
import { EXPORT_STYLE } from '#lib/editor/model/html';
import { tagColor } from '#lib/editor/model/tag';
import type { MentionPage } from '#lib/editor/page-ops';
import { printDocument } from './print';
import type { ReadPage } from './read-page.svelte';

const ORIGIN = 'https://titus.example';
const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const OUT = 'cccccccc-3333-4333-8333-333333333333';
const ID = 'cd'.repeat(32);

describe('the print', () => {
	it("writes what a page holds beside its blocks, with the set's links: a database's icon and table", () => {
		// Catches: the extra left out of the PDF; written with the workspace's links, so a row of the set is left
		// for the app; the icon written under the title.
		const pages: ReadPage[] = [
			{ id: A, title: 'Tasks', blocks: [] },
			{ id: B, title: 'Row', blocks: [] }
		];
		const links = workspaceLinks(ORIGIN, 'Picture', true);
		const extraOf = (page: ReadPage, set: typeof links) =>
			page.id === A ? { icon: '📋', lead: `<table><tr><td><a href="${set.page(B)}">Row</a></td></tr></table>` } : {};
		const doc = printDocument(pages, 'Untitled', () => null, () => [], 'en', links, extraOf);
		expect(doc).toContain(
			`<article id="x-${A}"><div class="page-header-icon"><span class="icon">📋</span></div><h1>Tasks</h1>` +
				`<table><tr><td><a href="#x-${B}">Row</a></td></tr></table></article>`
		);
		expect(doc).toContain(`<article id="x-${B}"><h1>Row</h1></article>`);
	});

	it('writes a database shown in a page as its table under its link, with the set’s links (D-073)', () => {
		// Catches: the table left out of the print (the hook not handed into each page's links); a row of the set linked
		// to the workspace.
		const pages: ReadPage[] = [
			{ id: A, title: 'Page', blocks: [{ id: 'd', type: 'database', pos: 'a', indent: 0, page: OUT, set: 's1' }] },
			{ id: B, title: 'Row', blocks: [] }
		];
		const base = workspaceLinks(ORIGIN, 'Picture', true);
		const links = { ...base, table: (id: string, set: string | undefined, format: 'md' | 'html', within: typeof base) => `<table data-of="${id}-${set}-${format}"><tr><td><a href="${within.page(B)}">Row</a></td></tr></table>` };
		const doc = printDocument(pages, 'Untitled', () => 'Tasks', () => [], 'en', links);
		expect(doc).toContain(`<p><a href="${ORIGIN}/p/${OUT}">Tasks</a></p><table data-of="${OUT}-s1-html"><tr><td><a href="#x-${B}">Row</a></td></tr></table>`);
	});

	it('pages in one document', () => {
		// Catches: links into the set left at the workspace (a sub-page, a mention, a typed address of a block of one);
		// a page outside the set sent inside it; the second page without its own `h1` or article; the breadcrumb of
		// each page written with the first's path; an uploaded picture written as a link (the print loads it with the
		// session); the style without the page break between pages.
		const pages: ReadPage[] = [
			{
				id: A,
				title: 'First',
				blocks: [
					{ id: 's', type: 'page', pos: 'a', indent: 0, page: B },
					{
						id: 'm',
						type: 'p',
						pos: 'b',
						indent: 0,
						html: `<a href="${ORIGIN}/p/${B}#blk">block</a> <a href="#p/${OUT}" data-page="${OUT}">out</a>`
					},
					{ id: 'i', type: 'image', pos: 'c', indent: 0, src: `asset:${ID}`, name: 'pic' }
				]
			},
			{ id: B, title: '', blocks: [{ id: 'c', type: 'breadcrumb', pos: 'a', indent: 0 }] }
		];
		const pathOf = (page: ReadPage): MentionPage[] =>
			page.id === B
				? [
						{ id: A, title: 'First', icon: null, path: '' },
						{ id: B, title: '', icon: null, path: 'First' }
					]
				: [{ id: A, title: 'First', icon: null, path: '' }];
		const links = workspaceLinks(ORIGIN, 'Picture', true);
		const doc = printDocument(pages, 'Untitled', () => 'Second', pathOf, 'ru', links);
		expect(doc.startsWith(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>First</title>`)).toBe(
			true
		);
		expect(doc).toContain(`<style>${EXPORT_STYLE}</style>`);
		expect(EXPORT_STYLE).toContain('break-before:page');
		expect(doc).toContain(
			`<body><article id="x-${A}"><h1>First</h1><p><a href="#x-${B}">Second</a></p>` +
				`<p><a href="#x-${B}">block</a> <a href="${ORIGIN}/p/${OUT}">out</a></p>` +
				`<img src="${ORIGIN}/v1/assets/${ID}" alt="pic"></article>` +
				`<article id="x-${B}"><h1>Untitled</h1><p><a href="#x-${A}">First</a> / Untitled</p></article></body>`
		);
	});

	it('each page wears its own font and small text on its article', () => {
		// Catches: the look not written in the print, or the first page's look worn by every page.
		const pages: ReadPage[] = [
			{ id: A, title: 'First', blocks: [], look: { font: 'mono', smallText: true } },
			{ id: B, title: 'Second', blocks: [] }
		];
		const doc = printDocument(pages, 'Untitled', () => null, () => [], 'en', workspaceLinks(ORIGIN, 'Picture', true));
		expect(doc).toContain(`<article id="x-${A}" data-font="mono" data-small><h1>First</h1></article>`);
		expect(doc).toContain(`<article id="x-${B}"><h1>Second</h1></article>`);
	});

	it("each page's tags stand in its article under its title", () => {
		// Catches: the tags left out of the print, drawn before the title, or one page's tags drawn on another.
		const pages: ReadPage[] = [
			{ id: A, title: 'First', blocks: [], tags: ['Work'] },
			{ id: B, title: 'Second', blocks: [] }
		];
		const doc = printDocument(pages, 'Untitled', () => null, () => [], 'en', workspaceLinks(ORIGIN, 'Picture', true));
		expect(doc).toContain(`<h1>First</h1><p class="tags"><span data-color="${tagColor('Work')}_bg">Work</span></p></article>`);
		expect(doc).toContain(`<article id="x-${B}"><h1>Second</h1></article>`);
	});

	it('each page\'s cover stands in its article above its title', () => {
		// Catches: the cover left out of the print, or drawn after the title, or one page's cover drawn on another.
		const pages: ReadPage[] = [
			{ id: A, title: 'First', blocks: [], look: { cover: 'preset:red' } },
			{ id: B, title: 'Second', blocks: [] }
		];
		const doc = printDocument(pages, 'Untitled', () => null, () => [], 'en', workspaceLinks(ORIGIN, 'Picture', true));
		expect(doc).toContain(`<article id="x-${A}"><figure class="cover" style="background:#e16259"></figure><h1>First</h1>`);
		expect(doc).toContain(`<article id="x-${B}"><h1>Second</h1></article>`);
	});

	it('a link to a block of the set lands at that block, its id holding its page’s', () => {
		// Catches: a block link sent to its page's top; the page's id left out of the anchor (two pages' block `h`
		// one id in one document); every block given an id; the contents of a page leading nowhere in the PDF.
		const heading = { id: 'h', type: 'h1' as const, pos: 'a', indent: 0, html: 'Head' };
		const pages: ReadPage[] = [
			{
				id: A,
				title: 'First',
				blocks: [
					{ id: 't', type: 'toc', pos: '0', indent: 0 },
					heading,
					{ id: 'm', type: 'p', pos: 'b', indent: 0, html: `<a href="#p/${B}/b/h">there</a>` }
				]
			},
			{ id: B, title: 'Second', blocks: [heading, { id: 'n', type: 'p', pos: 'b', indent: 0, html: 'not linked' }] }
		];
		const doc = printDocument(pages, 'Untitled', () => null, () => [], 'en', workspaceLinks(ORIGIN, 'Picture', true));
		expect(doc).toContain(
			`<article id="x-${A}"><h1>First</h1><p><a href="#x-${A}-h">Head</a></p><h1 id="x-${A}-h">Head</h1>` +
				`<p><a href="#x-${B}-h">there</a></p></article>` +
				`<article id="x-${B}"><h1>Second</h1><h1 id="x-${B}-h">Head</h1><p>not linked</p></article>`
		);
	});
});
