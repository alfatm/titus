/**
 * What the editor of a formula works out as the member types: the draft reviewed as it would be stored, and what
 * completion offers at the caret. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { row, words } from '../test-rows';
import type { Field } from '../types';
import { insertion, review, suggestAt } from './formula-edit';

const FIELDS: Field[] = [
	{ id: 'title', name: 'Task', type: 'title', options: [] },
	{ id: 'p1', name: 'Price', type: 'number', options: [] },
	{ id: 'p2', name: 'Unit price', type: 'number', options: [] },
	{ id: 'f', name: 'Total', type: 'formula', options: [], expr: '' },
	{ id: 'g', name: 'Twice', type: 'formula', options: [], expr: 'prop("#f") * 2' }
];

describe('review', () => {
	// Mutation: a blank draft taken for a fault (never stored, so a formula could not be cleared), a draft naming no
	// property or not checking given a stored text, the stored text keeping the name instead of the id, the first
	// row's result not worked out, or a ring through another formula missed.
	it('says a draft blank, faulty or right with its stored text and the first row', () => {
		expect(review('  ', 'f', FIELDS, undefined, words())).toEqual({ blank: true, stored: '' });
		expect(review('prop("Cost") + 1', 'f', FIELDS, undefined, words())).toMatchObject({ fault: { code: 'missing' } });
		expect(review('"a" * 2', 'f', FIELDS, undefined, words())).toMatchObject({ fault: { code: 'type' } });
		expect(review('prop("Twice") + 1', 'f', FIELDS, undefined, words())).toMatchObject({ fault: { code: 'cycle' } });
		const sample = row('r', { p1: { number: 4 } });
		expect(review('prop("Price") * 3', 'f', FIELDS, sample, words())).toEqual({
			stored: 'prop("#p1") * 3',
			type: 'number',
			value: { number: 12 },
			row: true
		});
		expect(review('Price > 1', 'f', FIELDS, undefined, words())).toMatchObject({ stored: 'prop("#p1") > 1', type: 'checkbox', row: false });
	});
});

describe('suggestAt', () => {
	// Mutation: the formula offered to itself, functions offered after `prop("`, a name holding what is typed ranked
	// before one starting with it, the replaced span not starting at the typed word, more than eight items, or names
	// offered inside a text.
	it('offers properties and functions by what is typed, and nothing inside a text', () => {
		const word = suggestAt('1 + pri', 7, FIELDS, 'f');
		expect(word?.from).toBe(4);
		expect(word?.items.map((s) => ('field' in s ? s.field.name : s.fn.name))).toEqual(['Price', 'Unit price']);
		const quoted = suggestAt('prop("to', 8, FIELDS, 'g');
		expect(quoted).toEqual({ from: 5, items: [{ field: FIELDS[3] }], quoted: true });
		expect(suggestAt('prop("to', 8, FIELDS, 'f')).toBeNull();
		expect(suggestAt('"pri', 4, FIELDS, 'f')).toBeNull();
		expect(suggestAt('1.5', 3, FIELDS, 'f')).toBeNull();
		expect(suggestAt('e', 1, FIELDS, 'f')?.items.length).toBe(8);
		expect(suggestAt('round', 5, FIELDS, 'f')).toBeNull();
	});

	// Mutation: a function put in without its brackets or the caret left past them, a property after `prop("` put in
	// with a second `prop(`.
	it('puts a function in with the caret between its brackets, a property as its reference', () => {
		const fn = suggestAt('ro', 2, FIELDS, 'f')?.items.find((s) => 'fn' in s && s.fn.name === 'round');
		expect(fn && insertion(fn, FIELDS, false)).toEqual({ text: 'round()', caret: 6 });
		const quoted = insertion({ field: FIELDS[2] }, FIELDS, true);
		expect(quoted.text.startsWith('prop(')).toBe(false);
		expect(quoted.text.endsWith(')')).toBe(true);
		expect(insertion({ field: FIELDS[1] }, FIELDS, false).text).toMatch(/Price/);
	});
});
