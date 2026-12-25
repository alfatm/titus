/**
 * What a version changed against the version before it, block by block, by id — offidia's compare read
 * the other way round. `BlockView`s built by hand: no document, no DOM (the server project). Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { blockSig, diffBlocks, diffTable, diffText, tableSame } from './diff';
import type { BlockView, TableView } from './schema';

/** A paragraph block: `html` defaults to the id's upper case, so two blocks share content unless told. */
function block(id: string, pos: string, extra: Partial<BlockView> = {}): BlockView {
	return { id, type: 'p', pos, indent: 0, html: id.toUpperCase(), ...extra };
}

describe('diffBlocks', () => {
	it('marks the later page against the earlier one, with the removed blocks slotted where they stood', () => {
		// Catches: removed blocks appended at the end; `chg` taken from one side instead of compared;
		// the arguments read the other way round (`x` would be `del`).
		const after = [block('a', '1'), block('x', '2'), block('b', '3', { html: 'B2' }), block('d', '4')];
		const before = [block('a', '1'), block('z', '2'), block('b', '3'), block('d', '4'), block('y', '5')];
		const rows = diffBlocks(after, before);
		expect(rows.map((row) => [row.block.id, row.mark])).toEqual([
			['a', null],
			['x', 'add'],
			['z', 'del'],
			['b', 'chg'],
			['d', null],
			['y', 'del']
		]);
	});

	it('marks a move nothing, and the signature reads only the content', () => {
		// Catches: `pos` or `open` in the signature.
		const after = [block('a', '2'), block('b', '3')];
		const before = [block('b', '1'), block('a', '3')]; // only the order differs; `pos` moved with it
		expect(diffBlocks(after, before).map((row) => [row.block.id, row.mark])).toEqual([
			['a', null],
			['b', null]
		]);
		expect(blockSig(block('t', '1'))).toBe(blockSig(block('t', '9'))); // a move: `pos` alone
		expect(blockSig(block('t', '1', { open: true }))).toBe(blockSig(block('t', '1', { open: false }))); // folding
		expect(blockSig(block('t', '1', { color: 'red' }))).not.toBe(blockSig(block('t', '1')));
		expect(blockSig(block('t', '1', { checked: true }))).not.toBe(blockSig(block('t', '1')));
	});

	it('marks every block add against an empty base', () => {
		// Catches: an empty base taken as "nothing to compare".
		const rows = diffBlocks([block('a', '1'), block('b', '2')], []);
		expect(rows.map((row) => [row.block.id, row.mark])).toEqual([
			['a', 'add'],
			['b', 'add']
		]);
	});
});

describe('diffText', () => {
	it('joins a short kept run between two changes and keeps each deletion before its insertion', () => {
		// Catches: short kept runs not joined (the second case would come back as letter pieces); an
		// insertion put before its deletion.
		expect(diffText('cat', 'cut')).toEqual([
			{ kind: 'same', text: 'c' },
			{ kind: 'del', text: 'a' },
			{ kind: 'ins', text: 'u' },
			{ kind: 'same', text: 't' }
		]);
		expect(diffText('the quick brown fox', 'the quick red fox jumps')).toEqual([
			{ kind: 'same', text: 'the quick ' },
			{ kind: 'del', text: 'brown' },
			{ kind: 'ins', text: 'red' },
			{ kind: 'same', text: ' fox' },
			{ kind: 'ins', text: ' jumps' }
		]);
	});

	it('diffs code points, never UTF-16 halves', () => {
		// Catches: a diff over UTF-16 units (half a surrogate pair cut from its mate).
		expect(diffText('a😀b', 'a😃b')).toEqual([
			{ kind: 'same', text: 'a' },
			{ kind: 'del', text: '😀' },
			{ kind: 'ins', text: '😃' },
			{ kind: 'same', text: 'b' }
		]);
	});

	it('round-trips equal, empty and 2,000 fixed-seed pairs of texts', () => {
		// Catches: a backtrack off by one (a character lost or doubled).
		expect(diffText('abcabc', 'abcabc')).toEqual([{ kind: 'same', text: 'abcabc' }]);
		expect(diffText('', '')).toEqual([]);
		expect(diffText('', 'abc')).toEqual([{ kind: 'ins', text: 'abc' }]);
		expect(diffText('abc', '')).toEqual([{ kind: 'del', text: 'abc' }]);
		// A fixed-seed generator (no `Math.random`): the same 2,000 pairs every run.
		let state = 0x9e3779b9;
		const roll = (): number => {
			state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
			return state / 0x100000000;
		};
		const text = (): string => {
			let out = '';
			const len = 1 + Math.floor(roll() * 30);
			for (let i = 0; i < len; i += 1) out += 'abcde '[Math.floor(roll() * 6)];
			return out;
		};
		for (let i = 0; i < 2000; i += 1) {
			const before = text();
			const after = text();
			const runs = diffText(before, after);
			let from = '';
			let to = '';
			for (const run of runs) {
				if (run.kind !== 'ins') from += run.text;
				if (run.kind !== 'del') to += run.text;
			}
			expect(from, `the runs rebuilt ${JSON.stringify(before)}`).toBe(before);
			expect(to, `the runs rebuilt ${JSON.stringify(after)}`).toBe(after);
		}
	});

	it('gives up past MAX_EDITS and trims the common head and tail', () => {
		// Catches: no cap (the first case would run unbounded); the head and tail not trimmed.
		const middle = (base: number): string =>
			Array.from({ length: 600 }, (_, i) => String.fromCodePoint(base + i)).join('');
		expect(diffText('x' + middle(0x4e00) + 'y', 'x' + middle(0x5000) + 'y')).toEqual([
			{ kind: 'same', text: 'x' },
			{ kind: 'del', text: middle(0x4e00) },
			{ kind: 'ins', text: middle(0x5000) },
			{ kind: 'same', text: 'y' }
		]);
		const head = 'a'.repeat(24_995);
		const tail = 'b'.repeat(24_995);
		expect(diffText(head + '0123456789' + tail, head + 'XYZ' + tail)).toEqual([
			{ kind: 'same', text: head },
			{ kind: 'del', text: '0123456789' },
			{ kind: 'ins', text: 'XYZ' },
			{ kind: 'same', text: tail }
		]);
	});
});
/** A table view by hand: `rows` row ids by `cols` column ids, each cell's html `${row}${col}` unless `html` says. */
function grid(rows: string[], cols: string[], html: Record<string, string> = {}): TableView {
	return {
		cols: cols.map((id) => ({ id })),
		rows: rows.map((row) => ({
			id: row,
			cells: cols.map((col) => ({ col, html: html[`${row}:${col}`] ?? `${row}${col}` }))
		}))
	};
}

describe('diffTable', () => {
	it('diffTable marks rows and columns by id and a cell only where both its row and column stay', () => {
		// Catches: rows compared by index (r3 in r2's place would read as a changed row); a cell of an added column
		// reported as changed; an unchanged cell reported.
		const before = grid(['r1', 'r2'], ['c1', 'c2']);
		const after = grid(['r1', 'r3'], ['c1', 'c2', 'c3'], { 'r1:c1': '<b>new</b>' });
		const diff = diffTable(after, before);
		expect([...diff.rows]).toEqual([
			['r3', 'add'],
			['r2', 'del']
		]);
		expect([...diff.cols]).toEqual([['c3', 'add']]);
		expect([...diff.cells]).toEqual([['r1:c1', 'r1c1']]);
		expect(tableSame(diff)).toBe(false);
	});

	it('diffTable of equal tables is tableSame, and a colour or width change alone marks no cell', () => {
		// Catches: colours compared as cell content.
		const before = grid(['r1', 'r2'], ['c1', 'c2']);
		expect(tableSame(diffTable(grid(['r1', 'r2'], ['c1', 'c2']), before))).toBe(true);
		const after = grid(['r1', 'r2'], ['c1', 'c2']);
		after.hrow = true;
		after.cols[0].width = 240;
		after.cols[1].color = 'blue';
		after.rows[0].color = 'red';
		after.rows[1].cells[0].color = 'green_bg';
		expect(tableSame(diffTable(after, before))).toBe(true);
	});
});

describe('a comment on a text', () => {
	it('a comment on a text changes nothing in it', () => {
		// Catches: marks compared, so that a version adding nothing but a comment marks its block or cell changed.
		const U = '11111111-1111-4111-8111-111111111111';
		const marked = `a<span data-comment="${U}">bc</span>d`;
		expect(blockSig(block('a', '1', { html: marked }))).toBe(blockSig(block('a', '1', { html: 'abcd' })));
		expect(diffBlocks([block('a', '1', { html: marked })], [block('a', '1', { html: 'abcd' })])[0].mark).toBeNull();
		const before = grid(['r1'], ['c1'], { 'r1:c1': 'abcd' });
		expect(tableSame(diffTable(grid(['r1'], ['c1'], { 'r1:c1': marked }), before))).toBe(true);
		const table = (html: string): BlockView =>
			block('t', '1', { type: 'table', html: '', table: grid(['r1'], ['c1'], { 'r1:c1': html }) });
		expect(blockSig(table(marked))).toBe(blockSig(table('abcd')));
		// a mark and a changed letter: still a change, the earlier cell kept as stored
		const changed = `a<span data-comment="${U}">bX</span>d`;
		expect(blockSig(block('a', '1', { html: changed }))).not.toBe(blockSig(block('a', '1', { html: 'abcd' })));
		const diff = diffTable(grid(['r1'], ['c1'], { 'r1:c1': changed }), grid(['r1'], ['c1'], { 'r1:c1': marked }));
		expect([...diff.cells]).toEqual([['r1:c1', marked]]);
	});
});
