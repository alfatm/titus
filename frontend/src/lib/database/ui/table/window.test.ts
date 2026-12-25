// The arithmetic of a long table's window. Each test names in a comment the mutation it catches.
import { describe, expect, it } from 'vitest';

import { anchorShift, chunkCount, chunkHeights, chunkLines, chunkOf, chunkTops, chunksIn, drawnChunks, segments, widened } from './window';

describe('chunks', () => {
	it('cuts the lines into chunks, the last one short', () => {
		// Mutation: `floor` for `ceil` (the short last chunk lost), or the last chunk running past the lines.
		expect(chunkCount(0)).toBe(0);
		expect(chunkCount(10_000)).toBe(200);
		expect(chunkCount(10_001)).toBe(201);
		expect(chunkLines(200, 10_001)).toEqual({ from: 10_000, to: 10_001 });
		expect(chunkOf(49)).toBe(0);
		expect(chunkOf(50)).toBe(1);
	});

	it('keeps a measured height and scales the estimates of the others by how the measured ones came out', () => {
		// Mutation: a measured chunk taking its estimate back, or the ratio left at 1 (wrapped rows guessed too short).
		const heights = chunkHeights([100, 100, 100, 50], new Map([[1, 150]]));
		expect(heights).toEqual([150, 150, 150, 75]);
		expect(chunkHeights([100, 100], new Map())).toEqual([100, 100]);
	});

	it('finds the chunks a span meets, and the edge one for a span past the table', () => {
		// Mutation: a chunk that only touches the span's start counted in, or a span past the end drawing nothing.
		const tops = chunkTops([100, 100, 100]);
		expect(tops).toEqual([0, 100, 200, 300]);
		expect(chunksIn(tops, 100, 150)).toEqual({ first: 1, last: 1 });
		expect(chunksIn(tops, 50, 250)).toEqual({ first: 0, last: 2 });
		expect(chunksIn(tops, 400, 500)).toEqual({ first: 2, last: 2 });
		expect(chunksIn(tops, -300, -10)).toEqual({ first: 0, last: 0 });
		expect(chunksIn([0], 0, 100)).toBeNull();
		expect(widened(100, 200, 1)).toEqual({ from: 0, to: 300 });
	});
});

describe('what is drawn', () => {
	it('draws the window and the chunks kept drawn, and every chunk while printing', () => {
		// Mutation: the chunk of the focus or an editor left out when far from the window, or printing drawing the window only.
		expect([...drawnChunks({ first: 2, last: 3 }, [9], 10, false)].sort((a, b) => a - b)).toEqual([2, 3, 9]);
		expect(drawnChunks({ first: 0, last: 0 }, [], 4, true).size).toBe(4);
		expect([...drawnChunks({ first: 2, last: 9 }, [-1, 12], 4, false)]).toEqual([2, 3]);
	});

	it('stands one gap for each run of chunks not drawn, of their heights', () => {
		// Mutation: a gap a chunk (the runs not joined), or a gap's height missing a chunk of its run.
		expect(segments([10, 20, 30, 40, 50], new Set([2]))).toEqual([
			{ kind: 'gap', first: 0, height: 30 },
			{ kind: 'chunk', index: 2 },
			{ kind: 'gap', first: 3, height: 90 }
		]);
		expect(segments([10, 20], new Set([0, 1]))).toEqual([
			{ kind: 'chunk', index: 0 },
			{ kind: 'chunk', index: 1 }
		]);
	});

	it('moves the scroller by the changes of the chunks wholly above the window, and by no other', () => {
		// Mutation: a chunk the window's top cuts counted (the read line jumps), or the sign of the change turned.
		expect(anchorShift([100, 100, 100], [150, 80, 300], 250)).toBe(30);
		expect(anchorShift([100, 100, 100], [150, 80, 300], 199)).toBe(50);
		expect(anchorShift([100, 100], [100, 140], 0)).toBe(0);
	});
});
