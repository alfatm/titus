// Where a key leads in the table's grid (the APG's data grid): the header is line -1, the table's lines 0 and on. A
// line of cells (a row, a calculations' foot) has one cell a column; a line of one cell (a group's heading, *New*)
// spans them all. The column moved to is the one asked for, so going down through a heading comes back to the same
// column. No DOM: the table asks, then focuses what it is told.

/** A cell of the grid: its line (-1: the header) and its column. */
export interface GridAt {
	line: number;
	col: number;
}

/** What the grid is: how many lines, how many cells the header and each line hold, how many lines a page is. */
export interface GridShape {
	lines: number;
	/** The header's cells: the columns, and the `+` after them where a property may be added. */
	header: number;
	/** The cells of line `line`: the columns, or 1 for a line that spans them. */
	cells(line: number): number;
	/** Lines a PageUp or a PageDown moves by. */
	page: number;
}

/** A key as the grid reads it. */
export interface GridKey {
	key: string;
	ctrl: boolean;
	shift: boolean;
}

/** The cells of `line`, the header included. */
function cellsOf(shape: GridShape, line: number): number {
	return line < 0 ? shape.header : shape.cells(line);
}

/** The cell `at` stands on in its own line: the one cell of a spanning line, else its column within the line. */
export function cellAt(shape: GridShape, at: GridAt): number {
	const cells = cellsOf(shape, at.line);
	return Math.max(0, Math.min(at.col, cells - 1));
}

/** The cell after (`back`: before) `at` in reading order; `'out'` past either end. */
function walk(shape: GridShape, at: GridAt, back: boolean): GridAt | 'out' {
	const col = cellAt(shape, at);
	if (!back) {
		if (col + 1 < cellsOf(shape, at.line)) return { line: at.line, col: col + 1 };
		return at.line + 1 < shape.lines ? { line: at.line + 1, col: 0 } : 'out';
	}
	if (col > 0) return { line: at.line, col: col - 1 };
	if (at.line - 1 < -1) return 'out';
	return { line: at.line - 1, col: cellsOf(shape, at.line - 1) - 1 };
}

/**
 * Where `key` leads from `at`: arrows by one, Home and End to the line's ends, Ctrl+Home to the first cell of the
 * first line under the header and Ctrl+End to the last cell of the last line, PageUp and PageDown by a page (never onto
 * the header), Tab and Shift+Tab through every cell in reading order and `'out'` of the grid at its ends. Null: the key
 * is not the grid's, or leads nowhere from here.
 */
export function moveFor(shape: GridShape, at: GridAt, key: GridKey): GridAt | 'out' | null {
	const last = shape.lines - 1;
	const top = shape.lines > 0 ? 0 : -1;
	const col = cellAt(shape, at);
	const to = (line: number, c: number): GridAt | null =>
		line === at.line && cellAt(shape, { line, col: c }) === col ? null : { line, col: c };
	switch (key.key) {
		case 'ArrowUp':
			return at.line > -1 ? { line: at.line - 1, col: at.col } : null;
		case 'ArrowDown':
			return at.line < last ? { line: at.line + 1, col: at.col } : null;
		case 'ArrowLeft':
			return col > 0 ? { line: at.line, col: col - 1 } : null;
		case 'ArrowRight':
			return col < cellsOf(shape, at.line) - 1 ? { line: at.line, col: col + 1 } : null;
		case 'Home':
			return key.ctrl ? to(top, 0) : to(at.line, 0);
		case 'End':
			return key.ctrl ? to(last < 0 ? -1 : last, cellsOf(shape, last < 0 ? -1 : last) - 1) : to(at.line, cellsOf(shape, at.line) - 1);
		case 'PageUp': {
			if (at.line <= top) return null;
			return { line: Math.max(top, at.line - shape.page), col: at.col };
		}
		case 'PageDown': {
			if (at.line >= last) return null;
			return { line: Math.min(last, Math.max(top, at.line + shape.page)), col: at.col };
		}
		case 'Tab':
			return walk(shape, at, key.shift);
		default:
			return null;
	}
}
