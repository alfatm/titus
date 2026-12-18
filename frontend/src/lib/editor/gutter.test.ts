/**
 * The row search under the gutter (`rowAtY`), on the boxes the browser tests measure: a row holds the pointer's
 * y with 2px of slack above and below, the gaps and the ends of the page find nothing.
 */
import { describe, expect, it } from 'vitest';

import { rowAtY } from './gutter';
import type { RowBox } from './gutter';

/** Three rows: `[0,20] [24,44] [60,80]`, with gaps between. */
const rows: readonly RowBox[] = [
	{ id: 'a', top: 0, bottom: 20 },
	{ id: 'b', top: 24, bottom: 44 },
	{ id: 'c', top: 60, bottom: 80 }
];

describe('rowAtY', () => {
	it('finds the row holding y, slack and all; the gaps and the ends find nothing', () => {
		// Mutation caught: no slack; the gap read as a row; the search's bounds off by one.
		expect(rowAtY(rows, 10)).toBe('a');
		expect(rowAtY(rows, 21)).toBe('a'); // slack below `a`
		expect(rowAtY(rows, -3)).toBeUndefined(); // above the first
		expect(rowAtY(rows, 30)).toBe('b');
		expect(rowAtY(rows, 59)).toBe('c'); // slack above `c`
		expect(rowAtY(rows, 81)).toBe('c'); // slack below the last
		expect(rowAtY(rows, 52)).toBeUndefined(); // the first gap, far from both
		expect(rowAtY(rows, 83)).toBeUndefined(); // below the last, past its slack
		expect(rowAtY([], 10)).toBeUndefined(); // no rows at all
	});
});