/**
 * A block address read as the server's `model::link` reads it (D-034): the stored mention's href, and a pasted
 * address of this origin. Each test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { BLOCK_ID_MAX, blockMentionHref, blockMentionRef, pastedBlockRef } from './block-ref';

const PAGE = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
const BLOCK = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const ORIGIN = 'https://t.example';

describe('a block mention href', () => {
	it('names a uuid page and a block id, the page written lower case', () => {
		// Catches: the page id's case kept (the tree lookup by the lower-case id misses); a uuid block id refused.
		expect(blockMentionRef(`#p/${PAGE}/b/${BLOCK}`)).toEqual({ pageId: PAGE, blockId: BLOCK });
		expect(blockMentionRef(`#p/${PAGE.toUpperCase()}/b/b-help028`)).toEqual({ pageId: PAGE, blockId: 'b-help028' });
		expect(blockMentionRef(`#p/${PAGE}/b/${'b'.repeat(BLOCK_ID_MAX)}`)?.blockId).toHaveLength(BLOCK_ID_MAX);
	});

	it('refuses anything but exactly `#p/<uuid>/b/<id>`', () => {
		// Catches: a prefix match (`#p/<u>/b/x/b/y` taken as block `x`); any page text taken for an id; an empty, spaced
		// or too long block id taken.
		for (const href of [
			'#p/x/b/y',
			`#p/${PAGE}/b/`,
			`#p/${PAGE}/b/a b`,
			`#p/${PAGE}/b/${'b'.repeat(BLOCK_ID_MAX + 1)}`,
			`#p/${PAGE}`,
			`#p/${PAGE}/b/x/b/y`,
			`x#p/${PAGE}/b/y`
		]) {
			expect(blockMentionRef(href), href).toBeNull();
		}
	});

	it('writes back what it reads', () => {
		// Catches: the href written in another form than the one `blockMentionRef` and the server read.
		const ref = { pageId: PAGE, blockId: 'b1' };
		expect(blockMentionHref(ref)).toBe(`#p/${PAGE}/b/b1`);
		expect(blockMentionRef(blockMentionHref(ref))).toEqual(ref);
	});
});

describe('a pasted block address', () => {
	it("takes this origin's `/p/<page>#<block>`, trimmed, and the stored form", () => {
		// Catches: the clipboard's surrounding whitespace not trimmed; the stored form refused on paste.
		expect(pastedBlockRef(`  ${ORIGIN}/p/${PAGE}#${BLOCK}\n`, ORIGIN)).toEqual({ pageId: PAGE, blockId: BLOCK });
		expect(pastedBlockRef(`${ORIGIN}/p/${PAGE.toUpperCase()}#b1`, ORIGIN)).toEqual({ pageId: PAGE, blockId: 'b1' });
		expect(pastedBlockRef(`#p/${PAGE}/b/b1`, ORIGIN)).toEqual({ pageId: PAGE, blockId: 'b1' });
	});

	it('refuses another origin, a bare path, a page alone, a trailing slash and a query', () => {
		// Catches: another origin's address taken; a bare path taken (it names no workspace); the page alone or a
		// decorated path read as a block.
		for (const text of [
			`https://other.example/p/${PAGE}#b1`,
			`/p/${PAGE}#b1`,
			`${ORIGIN}/p/${PAGE}`,
			`${ORIGIN}/p/${PAGE}/#b1`,
			`${ORIGIN}/p/${PAGE}?x#b1`,
			`${ORIGIN}.evil/p/${PAGE}#b1`,
			`${ORIGIN}/p/${PAGE}#b1 and more`
		]) {
			expect(pastedBlockRef(text, ORIGIN), text).toBeNull();
		}
	});
});
