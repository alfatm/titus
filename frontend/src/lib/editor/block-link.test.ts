/** The hash a block link carries: only a whole uuid between `#` and the end of the hash is a block. */
import { describe, expect, it } from 'vitest';

import { blockIdOf } from './block-link';

describe('blockIdOf', () => {
	it('names the block a `#<uuid>` hash carries, as written', () => {
		// Mutation caught: the `i` flag dropped (an upper-case uuid reads as no block); the id
		// lowercased (block ids are compared as stored, so a copied link would miss its block).
		const id = '5f4dcc3b-5aa7-4d0c-9dd7-b5d625f30a41';
		expect(blockIdOf('#' + id)).toBe(id);

		const upper = '5F4DCC3B-5AA7-4D0C-9DD7-B5D625F30A41';
		expect(blockIdOf('#' + upper)).toBe(upper);
	});

	it('any other hash names no block', () => {
		// Mutation caught: the `^`/`$` anchors dropped — `#intro` or a uuid with extra characters
		// would read as a block, and a plain slug would ask for a jump the page cannot show.
		expect(blockIdOf('')).toBeNull();
		expect(blockIdOf('#')).toBeNull();
		expect(blockIdOf('#intro')).toBeNull();
		expect(blockIdOf('#5f4dcc3b-5aa7-4d0c-9dd7-b5d625f30a41x')).toBeNull();
		expect(blockIdOf('5f4dcc3b-5aa7-4d0c-9dd7-b5d625f30a41')).toBeNull();
	});
});
