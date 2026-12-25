// Where a key leads in the table's grid. Each test names in a comment the mutation it catches.
import { describe, expect, it } from 'vitest';

import { cellAt, moveFor } from './grid-keys';
import type { GridKey, GridShape } from './grid-keys';

/** Three columns and a `+` in the header; lines 0 and 2 rows, line 1 a group's heading. */
const shape: GridShape = { lines: 3, header: 4, cells: (line) => (line === 1 ? 1 : 3), page: 2 };
const key = (k: string, over: Partial<GridKey> = {}): GridKey => ({ key: k, ctrl: false, shift: false, ...over });

describe('the cell a key leads to', () => {
	it('moves by the arrows and keeps the column through a spanning line', () => {
		// Mutation: the column taken from the spanning line's one cell (back at column 0 below it), or the header not reached.
		expect(moveFor(shape, { line: 0, col: 2 }, key('ArrowDown'))).toEqual({ line: 1, col: 2 });
		expect(cellAt(shape, { line: 1, col: 2 })).toBe(0);
		expect(moveFor(shape, { line: 1, col: 2 }, key('ArrowDown'))).toEqual({ line: 2, col: 2 });
		expect(moveFor(shape, { line: 0, col: 1 }, key('ArrowUp'))).toEqual({ line: -1, col: 1 });
		expect(moveFor(shape, { line: -1, col: 1 }, key('ArrowUp'))).toBeNull();
		expect(moveFor(shape, { line: 2, col: 1 }, key('ArrowDown'))).toBeNull();
	});

	it('moves sideways within a line, reaching the header\'s + and not past the last column', () => {
		// Mutation: Right past the line's last cell, or the header's `+` left out.
		expect(moveFor(shape, { line: -1, col: 2 }, key('ArrowRight'))).toEqual({ line: -1, col: 3 });
		expect(moveFor(shape, { line: 0, col: 2 }, key('ArrowRight'))).toBeNull();
		expect(moveFor(shape, { line: 1, col: 2 }, key('ArrowLeft'))).toBeNull();
		expect(moveFor(shape, { line: 0, col: 0 }, key('ArrowLeft'))).toBeNull();
	});

	it('goes to the ends by Home, End and with Ctrl to the grid\'s first and last cells', () => {
		// Mutation: Ctrl+Home onto the header, or Ctrl+End to the last line's first cell.
		expect(moveFor(shape, { line: 2, col: 1 }, key('Home'))).toEqual({ line: 2, col: 0 });
		expect(moveFor(shape, { line: 2, col: 1 }, key('End'))).toEqual({ line: 2, col: 2 });
		expect(moveFor(shape, { line: 2, col: 2 }, key('Home', { ctrl: true }))).toEqual({ line: 0, col: 0 });
		expect(moveFor(shape, { line: 0, col: 0 }, key('End', { ctrl: true }))).toEqual({ line: 2, col: 2 });
		expect(moveFor(shape, { line: 2, col: 2 }, key('End', { ctrl: true }))).toBeNull();
	});

	it('pages by the page\'s lines and never onto the header', () => {
		// Mutation: PageUp landing on the header, or PageDown past the last line.
		expect(moveFor(shape, { line: 2, col: 1 }, key('PageUp'))).toEqual({ line: 0, col: 1 });
		expect(moveFor(shape, { line: 0, col: 1 }, key('PageDown'))).toEqual({ line: 2, col: 1 });
		expect(moveFor(shape, { line: 0, col: 1 }, key('PageUp'))).toBeNull();
		expect(moveFor({ ...shape, page: 20 }, { line: 1, col: 1 }, key('PageDown'))).toEqual({ line: 2, col: 1 });
	});

	it('walks every cell by Tab in reading order and leaves the grid at its ends', () => {
		// Mutation: Tab from a line's last cell staying in the line, Shift+Tab from the header's first cell kept in, or a
		// spanning line walked as three cells.
		expect(moveFor(shape, { line: 0, col: 2 }, key('Tab'))).toEqual({ line: 1, col: 0 });
		expect(moveFor(shape, { line: 1, col: 2 }, key('Tab'))).toEqual({ line: 2, col: 0 });
		expect(moveFor(shape, { line: 2, col: 0 }, key('Tab', { shift: true }))).toEqual({ line: 1, col: 0 });
		expect(moveFor(shape, { line: 0, col: 0 }, key('Tab', { shift: true }))).toEqual({ line: -1, col: 3 });
		expect(moveFor(shape, { line: 2, col: 2 }, key('Tab'))).toBe('out');
		expect(moveFor(shape, { line: -1, col: 0 }, key('Tab', { shift: true }))).toBe('out');
	});

	it('leaves a key that is not the grid\'s alone', () => {
		// Mutation: a letter or Enter read as a move.
		expect(moveFor(shape, { line: 0, col: 0 }, key('a'))).toBeNull();
		expect(moveFor(shape, { line: 0, col: 0 }, key('Enter'))).toBeNull();
	});
});
