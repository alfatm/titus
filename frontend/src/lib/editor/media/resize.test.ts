/**
 * The width an edge drag of a picture gives it. The mutations these catch: the left handle's sign or the
 * centre's doubling lost (a left drag growing the picture, or a centred one moving on one side only), and a
 * clamp end dropped (a picture dragged to 0px, or one wider than the page).
 */
import { describe, expect, it } from 'vitest';

import { resizedWidth } from './resize';

describe('resizedWidth', () => {
	it('grows by the handle held, doubled at the centre', () => {
		// the mutation: the left handle's sign or the centre's doubling lost
		expect(resizedWidth(300, 50, 'r', undefined, 700)).toBe(350);
		expect(resizedWidth(300, 50, 'l', undefined, 700)).toBe(250);
		expect(resizedWidth(300, 50, 'r', 'center', 700)).toBe(400);
	});

	it('clamps to the column and never below 60px', () => {
		// the mutation: a clamp end dropped (a picture of 0px, or wider than the page)
		expect(resizedWidth(300, -500, 'r', undefined, 700)).toBe(60);
		expect(resizedWidth(300, 900, 'r', undefined, 700)).toBe(700);
		expect(resizedWidth(100, 10, 'r', undefined, 40)).toBe(80);
	});
});
