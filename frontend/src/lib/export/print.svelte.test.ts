/**
 * The PDF's document (client project): the pages of the set as one document, each an article, the links into the set
 * leading inside it. The frame and the print dialog are the browser's, pinned in `export-dialog.browser.test.ts`. Each
 * test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { workspaceLinks } from '#lib/editor/model/export-links';
import { EXPORT_STYLE } from '#lib/editor/model/html';
import type { MentionPage } from '#lib/editor/page-ops';
import { printDocument } from './print';
import type { ReadPage } from './read-page.svelte';

const ORIGIN = 'https://titus.example';
const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const OUT = 'cccccccc-3333-4333-8333-333333333333';
const ID = 'cd'.repeat(32);

describe('the print', () => {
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
});
