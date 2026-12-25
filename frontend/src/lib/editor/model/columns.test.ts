/**
 * Reading columns (D-049): `columnsOf` over blocks in page order, each rule of the reading as a case, and the one
 * property everything rests on: whatever the blocks say, every block comes back exactly once, in its place. Each test
 * names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { columnsOf, flatten, isRow, newName, placesOf, validCol, validShare } from './columns';
import type { ColumnBlock, PagePart } from './columns';

interface B extends ColumnBlock {
	id: string;
}

const b = (id: string, col?: string, indent = 0, colw?: number): B => ({ id, indent, col, colw });

/** The parts as plain shapes: a full-width block's id, or the row as `{ row: [[key, share, ...ids]] }`. */
function shape(parts: readonly PagePart<B>[]): Array<string | Record<string, Array<Array<string | number>>>> {
	return parts.map((part) =>
		isRow(part) ? { [part.row]: part.cols.map((c) => [c.key, c.share, ...c.blocks.map((one) => one.id)]) } : part.block.id
	);
}

describe('columnsOf', () => {
	it('reads blocks without a column as full width, one part each', () => {
		// Mutation caught: full-width blocks grouped into one part, or a block dropped.
		expect(shape(columnsOf([b('a'), b('b', undefined, 1)]))).toEqual(['a', 'b']);
	});

	it('reads a run naming one row as its columns, in the order they first appear, each with its share', () => {
		// Mutation caught: columns sorted by name instead of first appearance; the share not read, or read from the last
		// block instead of the first valid one.
		const parts = columnsOf([b('x'), b('1', 'r/z', 0, 2), b('2', 'r/z', 0, 3), b('3', 'r/a'), b('y')]);
		expect(shape(parts)).toEqual(['x', { r: [['z', 2, '1', '2'], ['a', 1, '3']] }, 'y']);
	});

	it('puts a deeper block where the nearest depth-0 block before it stands, its own column ignored', () => {
		// Mutation caught: a child's own `col` read (it would open a column of its own), a child after a row read at
		// full width, or a page opening with a child dropped.
		const parts = columnsOf([b('k', 'r/b', 1), b('1', 'r/a'), b('1k', 'r/b', 1), b('2', 'r/b'), b('2k', undefined, 2)]);
		expect(shape(parts)).toEqual(['k', { r: [['a', 1, '1', '1k'], ['b', 1, '2', '2k']] }]);
	});

	it('reads the same row after a break as another row', () => {
		// Mutation caught: rows keyed by name across the page (the second run's blocks pulled up into the first).
		const parts = columnsOf([b('1', 'r/a'), b('2', 'r/b'), b('x'), b('3', 'r/a'), b('4', 'r/b')]);
		expect(shape(parts)).toEqual([{ r: [['a', 1, '1'], ['b', 1, '2']] }, 'x', { r: [['a', 1, '3'], ['b', 1, '4']] }]);
	});

	it('reads a block naming a column already left in the column it stands after', () => {
		// Mutation caught: the block moved back into the column it names (page order broken by reading).
		const parts = columnsOf([b('1', 'r/a'), b('2', 'r/b'), b('3', 'r/a'), b('4', 'r/c')]);
		expect(shape(parts)).toEqual([{ r: [['a', 1, '1'], ['b', 1, '2', '3'], ['c', 1, '4']] }]);
		expect(flatten(parts).map((one) => one.id)).toEqual(['1', '2', '3', '4']);
	});

	it('reads a sixth and later column in the fifth', () => {
		// Mutation caught: no cap (six columns drawn), or the overflow dropped or read in the first column.
		const parts = columnsOf(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((k) => b(k, `r/${k}`)));
		expect(shape(parts)).toEqual([{ r: [['a', 1, 'a'], ['b', 1, 'b'], ['c', 1, 'c'], ['d', 1, 'd'], ['e', 1, 'e', 'f', 'g']] }]);
	});

	it('reads a run of one column as no row: its blocks full width', () => {
		// Mutation caught: a one-column row drawn, or its blocks dropped with it.
		expect(shape(columnsOf([b('1', 'r/a'), b('1k', undefined, 1), b('2', 'r/a')]))).toEqual(['1', '1k', '2']);
	});

	it('reads a malformed column as full width and a share out of range as none', () => {
		// Mutation caught: `col` taken unchecked (an upper-case or overlong name opening a column), a share of 0 or 40 kept,
		// or a child's share counted for its column.
		const parts = columnsOf([
			b('1', 'r/a', 0, 0),
			b('1k', undefined, 1, 4),
			b('2', 'r/a', 0, 1.5),
			b('3', 'r/b', 0, 40),
			b('4', 'R/a'),
			b('5', 'r/' + 'a'.repeat(17))
		]);
		expect(shape(parts)).toEqual([{ r: [['a', 1.5, '1', '1k', '2'], ['b', 1, '3']] }, '4', '5']);
	});

	it('never loses, repeats or reorders a block, for any blocks at all', () => {
		// Mutation caught: any rule that moves, drops or doubles a block (a column read by name, a sixth column dropped, a
		// child placed into another column, a closing run forgotten); a row of one or more than five columns; an empty
		// column; two neighbouring rows under one name.
		let state = 0x2545f491;
		const roll = (n: number): number => {
			state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
			return Math.floor((state / 0x100000000) * n);
		};
		const cols = [undefined, undefined, 'r/a', 'r/b', 'r/c', 'r/d', 'r/e', 'r/f', 's/a', 's/b', 'R/a', 'r/', 'x'];
		const shares = [undefined, 0.5, 2, 1, 0, 11, Number.NaN];
		for (let round = 0; round < 3000; round++) {
			const blocks = Array.from({ length: roll(24) }, (_, k) =>
				b(String(k), cols[roll(cols.length)], roll(4) === 0 ? 1 + roll(3) : 0, shares[roll(shares.length)])
			);
			const parts = columnsOf(blocks);
			const back = flatten(parts);
			expect(back.length).toBe(blocks.length);
			back.forEach((one, k) => expect(one).toBe(blocks[k]));
			parts.forEach((part, k) => {
				if (!isRow(part)) return;
				expect(part.cols.length).toBeGreaterThanOrEqual(2);
				expect(part.cols.length).toBeLessThanOrEqual(5);
				for (const c of part.cols) expect(c.blocks[0]?.indent).toBe(0);
				const before = parts[k - 1];
				if (before !== undefined && isRow(before)) expect(before.row).not.toBe(part.row);
			});
			expect(placesOf(blocks).size).toBe(blocks.length);
		}
	});
});

describe('the names and shares', () => {
	it('lets only `<row>/<column>` of 1 to 16 a-z0-9 each through, and a share 0.1 to 10 rounded to a thousandth', () => {
		// Mutation caught: a bound off by one (16 refused, 17 kept; 0.1 or 10 refused), no rounding, a number of the wrong
		// type kept.
		expect(validCol('a/0')).toBe('a/0');
		expect(validCol(`${'a'.repeat(16)}/${'9'.repeat(16)}`)).toBeDefined();
		for (const bad of ['', 'a', 'a/', '/a', 'a/b/c', 'A/b', `${'a'.repeat(17)}/b`, 'a-b/c', 3, null]) {
			expect(validCol(bad)).toBeUndefined();
		}
		expect(validShare(0.1)).toBe(0.1);
		expect(validShare(10)).toBe(10);
		expect(validShare(1.23456)).toBe(1.235);
		for (const bad of [0.0999, 10.001, Number.NaN, Number.POSITIVE_INFINITY, '2', undefined]) {
			expect(validShare(bad)).toBeUndefined();
		}
	});

	it('draws names a column may carry, different each time', () => {
		// Mutation caught: a name outside the alphabet or too long (a row the reader refuses), or a constant name (two rows
		// pasted side by side merging).
		const names = new Set(Array.from({ length: 50 }, () => newName()));
		expect(names.size).toBe(50);
		for (const name of names) expect(validCol(`${name}/${name}`)).toBeDefined();
	});
});
