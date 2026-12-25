/**
 * A page's cover values (D-039): the gradient *Add cover* draws, and the presets' names as offidia's. Each test names
 * in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { COVER_GRADIENTS, COVER_SOLIDS, coverBackground, coverOf, randomCover } from './cover';

describe('the cover presets', () => {
	it('a random cover is always one of the 16 gradients, never a plain colour', () => {
		// Mutation caught: the colours drawn from too (offidia's *Add cover* draws gradients only), or the last gradient
		// never drawn (an off-by-one in the pick), or a draw of 1 falling outside the list.
		expect(COVER_SOLIDS).toHaveLength(8);
		expect(COVER_GRADIENTS).toHaveLength(16);
		expect(randomCover(() => 0)).toBe('preset:sunrise');
		expect(randomCover(() => 0.999)).toBe('preset:steel');
		expect(randomCover(() => 1)).toBe('preset:steel');
		for (const name of COVER_GRADIENTS) {
			const at = COVER_GRADIENTS.indexOf(name);
			expect(randomCover(() => (at + 0.5) / COVER_GRADIENTS.length)).toBe(`preset:${name}`);
		}
	});

	it('every preset has offidia\'s background, and a cover that is no preset has none', () => {
		// Mutation caught: a preset name with no colour (a swatch drawing nothing), or a picture read as a preset.
		for (const name of [...COVER_SOLIDS, ...COVER_GRADIENTS]) {
			expect(coverOf(`preset:${name}`)).toBe(`preset:${name}`);
			expect(coverBackground(`preset:${name}`)).toMatch(/^(#[0-9a-f]{6}|linear-gradient\()/);
		}
		expect(coverBackground('preset:red')).toBe('#e16259');
		expect(coverBackground('preset:night')).toBe('linear-gradient(135deg,#0f2027,#203a43,#2c5364)');
		expect(coverBackground('https://pics.test/a.jpg')).toBeUndefined();
		expect(coverBackground('preset:toString')).toBeUndefined();
	});
});
