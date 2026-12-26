/**
 * Column calculations (D-053) and the search box. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { calcsFor, calculate } from './calc';
import { searchRows } from './search';
import { ALICE, database, prop, row, words } from './test-rows';

const tags = prop('tg', 'multi_select', { options: [{ id: 'x', name: 'Red' }, { id: 'y', name: 'Blue' }] });
const db = database([prop('n', 'number', { format: 'comma' }), prop('c', 'checkbox'), prop('d', 'date'), tags, prop('who', 'person'), prop('t', 'text')]);
const rows = [
	row('a', { n: { number: 1000 }, c: { check: true }, d: { date: '2026-12-20', end: '2026-12-28' }, tg: { options: ['x', 'y'] } }, { title: 'Alpha' }),
	row('b', { n: { number: 3 }, d: { date: '2026-12-10' }, tg: { options: ['x'] }, who: { people: [ALICE] } }, { title: 'Beta' }),
	row('c', { n: { number: 2 } }),
	row('d', { t: { text: 'secret word' } })
];

describe('calculate', () => {
	// Mutation: a calculation offered to a type it does not fit (a sum of dates, counts of a checkbox).
	it('offers each type its calculations', () => {
		expect(calcsFor(prop('c', 'checkbox'))).toEqual(['count_all', 'checked', 'unchecked', 'percent_checked', 'percent_unchecked']);
		expect(calcsFor(prop('d', 'date'))).toContain('date_range');
		expect(calcsFor(prop('d', 'date'))).not.toContain('sum');
		expect(calcsFor(prop('t', 'text'))).not.toContain('earliest');
		expect(calculate('sum', 'd', rows, db, words())).toBe('');
	});

	// Mutation: the median of an even count not averaged, the format left out, a row with no number counted.
	it('sums and spreads numbers in their format', () => {
		const w = words();
		expect(calculate('sum', 'n', rows, db, w)).toBe('1,005');
		expect(calculate('median', 'n', rows, db, w)).toBe('3');
		expect(calculate('average', 'n', rows, db, w)).toBe('335');
		expect(calculate('range', 'n', rows, db, w)).toBe('998');
	});

	// Mutation: each option not counted apart, the unique count over rows instead of items, a share not rounded.
	it('counts values, unique values and shares', () => {
		const w = words();
		expect(calculate('count_values', 'tg', rows, db, w)).toBe('3');
		expect(calculate('unique', 'tg', rows, db, w)).toBe('2');
		expect(calculate('percent_empty', 'tg', rows, db, w)).toBe('50%');
		expect(calculate('percent_checked', 'c', rows, db, w)).toBe('25%');
		expect(calculate('count_all', 'title', rows, db, w)).toBe('4');
	});

	// Mutation: the latest day read from a range's start, or the span counted without its end.
	it('spans dates from the earliest start to the latest end', () => {
		const w = words();
		expect(calculate('earliest', 'd', rows, db, w)).toBe('December 10');
		expect(calculate('latest', 'd', rows, db, w)).toBe('December 28');
		expect(calculate('date_range', 'd', rows, db, w)).toBe('18 days');
	});
});

describe('searchRows', () => {
	// Mutation: the title or option names not searched, or the query compared with case.
	it('finds a row by its title or the text of a cell', () => {
		const w = words();
		expect(searchRows(rows, 'ALPHA', db, w).map((r) => r.id)).toEqual(['a']);
		expect(searchRows(rows, 'blue', db, w).map((r) => r.id)).toEqual(['a']);
		expect(searchRows(rows, 'alice', db, w).map((r) => r.id)).toEqual(['b']);
		expect(searchRows(rows, 'word', db, w).map((r) => r.id)).toEqual(['d']);
		expect(searchRows(rows, '  ', db, w)).toHaveLength(4);
	});
});

describe('a relation', () => {
	const TARGET = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
	const [r1, r2] = ['1', '2'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
	const rel = prop('rl', 'relation', { target: TARGET });
	const rdb = database([rel]);
	const rrows = [row('a', { rl: { rows: [r1, r2] } }), row('b', { rl: { rows: [r2] } }), row('c')];

	// Mutation: a relation's values counted as one text each (its titles, empty while the related database is not
	// read) instead of by related row, or offered sums.
	it('counts as a multi-select does, by related row', () => {
		expect(calcsFor(rel)).toEqual(calcsFor(tags));
		expect(calculate('count_values', 'rl', rrows, rdb, words())).toBe('3');
		expect(calculate('unique', 'rl', rrows, rdb, words())).toBe('2');
		expect(calculate('empty', 'rl', rrows, rdb, words())).toBe('1');
	});
});
