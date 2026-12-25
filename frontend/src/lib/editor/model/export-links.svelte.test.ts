/**
 * Where an exported page's links lead (client project): pages and blocks at the workspace's address, an uploaded file
 * at the server's, a picture shown only where it loads, and the mentions inside a block's text re-pointed while every
 * other link stands. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { relinkHtml, workspaceLinks } from './export-links';

const ORIGIN = 'https://titus.example';
const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
const ID = 'ab'.repeat(32);

describe('the links of an exported file', () => {
	it('a page and a block lead to the workspace', () => {
		// Catches: the `#` form for a block lost (the block written as `/b/<block>` or dropped); the origin left off.
		const links = workspaceLinks(ORIGIN, 'Picture');
		expect(links.page('P')).toBe(`${ORIGIN}/p/P`);
		expect(links.page('P', 'b1')).toBe(`${ORIGIN}/p/P#b1`);
	});

	it('an uploaded file leads to the server, the rest as `mediaUrl` says', () => {
		// Catches: the raw `src` written (`asset:` opens nothing outside the app); a refused `javascript:` written; an
		// `https` address rewritten under the origin.
		const links = workspaceLinks(ORIGIN, 'Picture');
		expect(links.file(`asset:${ID}`)).toBe(`${ORIGIN}/v1/assets/${ID}`);
		expect(links.file('https://x/y.png')).toBe('https://x/y.png');
		expect(links.file('javascript:x')).toBeNull();
		expect(links.picture).toBe('Picture');
	});

	it('an uploaded picture shows only inside the app, another site’s always', () => {
		// Catches: an uploaded picture written as `<img>` in a file read outside the app (the session's cookie does not
		// travel with it there: a broken picture); `shown` ignored; an `https` picture of another site turned into a link.
		const outside = workspaceLinks(ORIGIN, 'Picture');
		expect(outside.shows(`asset:${ID}`)).toBe(false);
		expect(outside.shows(`${ORIGIN}/v1/assets/${ID}`)).toBe(false);
		expect(outside.shows('https://x/y.png')).toBe(true);
		expect(outside.shows('data:image/png;base64,AA==')).toBe(true);
		expect(outside.shows('javascript:x')).toBe(false);
		expect(workspaceLinks(ORIGIN, 'Picture', true).shows(`asset:${ID}`)).toBe(true);
	});

	it('mentions are relinked, other links kept', () => {
		// Catches: a mention left at `#p/` (dead outside the app); its `data-page` or `data-block` kept; every link
		// rewritten (the `https` one too); a person's chip touched; a text with no mention parsed and re-serialised.
		const links = workspaceLinks(ORIGIN, 'Picture');
		const html =
			`<a href="#p/${P}" data-page="${P}">Plan</a> and ` +
			`<a href="#p/${P}/b/b1" data-page="${P}" data-block="b1">The block</a>, ` +
			`<a href="https://x.y/z">site</a> <span data-person="m1">@Ann</span>`;
		const out = relinkHtml(html, links);
		expect(out).toBe(
			`<a href="${ORIGIN}/p/${P}">Plan</a> and <a href="${ORIGIN}/p/${P}#b1">The block</a>, ` +
				`<a href="https://x.y/z">site</a> <span data-person="m1">@Ann</span>`
		);
		// A parse would close the open `<b>`: the same string back means none was made.
		expect(relinkHtml('a <b>bold', links)).toBe('a <b>bold');
	});

	it('an address without the workspace’s origin gets it, and a page is a page however it is named', () => {
		// Catches: `/p/<id>` left as it stands (`file:///p/…` on a disk); a page named by its whole address not handed
		// to `links.page`, so an archive's page is opened in the workspace; a block's id lost; another site's address or
		// a relative one touched; `//site` read as a path of the workspace.
		const links = { ...workspaceLinks(ORIGIN, 'Picture'), page: (id: string, block?: string) => `page:${id}:${block ?? ''}` };
		const to = (href: string): string | null | undefined => {
			const box = document.createElement('template');
			box.innerHTML = relinkHtml(`<a href="${href}">x</a>`, links);
			return box.content.querySelector('a')?.getAttribute('href');
		};
		expect(to(`/p/${P}`)).toBe(`page:${P}:`);
		expect(to(`/p/${P}#b1`)).toBe(`page:${P}:b1`);
		expect(to(`${ORIGIN}/p/${P}`)).toBe(`page:${P}:`);
		expect(to('/v1/assets/x')).toBe(`${ORIGIN}/v1/assets/x`);
		expect(to('//x.y/z')).toBe('https://x.y/z');
		expect(to('https://x.y/p/q')).toBe('https://x.y/p/q');
		expect(to('mailto:a@b.c')).toBe('mailto:a@b.c');
	});
});
