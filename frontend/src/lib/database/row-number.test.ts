/**
 * A row's number (D-058): the server's own fact about a row, shown by the *ID* property after its prefix, read by
 * sorts, filters, calculations, search, a CSV and formulas as a number. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { calcsFor, calculate } from './calc';
import { toCsv } from './csv';
import { DatabaseEdit } from './edit';
import { applyFilter } from './filter';
import { withFormulas } from './formula/columns';
import { GROUPED_TYPES } from './group';
import { readDatabase } from './read';
import { searchRows } from './search';
import { applySorts } from './sort';
import { database, prop, row, words } from './test-rows';
import { COMPUTED_TYPES } from './types';
import type { View } from './types';
import { cleanPrefix, parseValue, rowValue, shown, typedRowNumber } from './values';

const key = prop('key', 'row_number', { prefix: 'TASK' });
const bare = prop('bare', 'row_number');
const db = database([key, bare]);

describe('reading and writing the property', () => {
	// Mutation: the prefix not read, read on another type, a prefix the shape does not allow (a blank at an end, past 20
	// characters) read as it stands; `setPrefix` writing what was typed uncleaned, or an empty prefix kept as one.
	it('keeps a clean prefix on a row number only', () => {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const id = edit.addProperty({ type: 'row_number', name: 'ID' }) as string;
		const text = edit.addProperty({ type: 'text', name: 'Note' }) as string;
		expect(edit.setPrefix(id, '  TA\u0007SK ')).toBe(true);
		const props = doc.getMap<Y.Map<unknown>>('props');
		props.get(text)?.set('prefix', 'X');
		const read = readDatabase(doc).properties;
		expect(read.find((p) => p.id === id)?.prefix).toBe('TASK');
		expect(read.find((p) => p.id === text)?.prefix).toBeUndefined();
		for (const stored of [' TASK', 'x'.repeat(21), '']) {
			props.get(id)?.set('prefix', stored);
			expect(readDatabase(doc).properties.find((p) => p.id === id)?.prefix).toBeUndefined();
		}
		expect(edit.setPrefix(id, 'BUG')).toBe(true);
		expect(edit.setPrefix(id, 'BUG')).toBe(false);
		const copy = edit.duplicateProperty(id, 'ID 2') as string;
		expect(readDatabase(doc).properties.find((p) => p.id === copy)?.prefix).toBe('BUG');
		expect(edit.setPrefix(id, '   ')).toBe(true);
		expect(props.get(id)?.has('prefix')).toBe(false);
	});

	// Mutation: the cut counting UTF-16 units instead of characters, or the blank before the cut left at the end.
	it('cuts a prefix at 20 characters and trims what the cut leaves', () => {
		expect(cleanPrefix('😀'.repeat(25))).toBe('😀'.repeat(20));
		expect(cleanPrefix(`${'a'.repeat(19)} b`)).toBe('a'.repeat(19));
	});

	// Mutation: the row number left out of the computed types (a member could write it, a paste fill it) or made a type
	// a view groups by.
	it('is computed, and nothing groups by it', () => {
		expect(COMPUTED_TYPES.has('row_number')).toBe(true);
		expect(GROUPED_TYPES.has('row_number')).toBe(false);
		expect(parseValue(key, '12', words())).toBe('unreadable');
	});
});

describe('shown', () => {
	// Mutation: the prefix left out or joined without its hyphen, the number shown through a number's format (`1,234`),
	// a row the server has not numbered yet shown as 0.
	it('says the number after its prefix, alone without one, nothing before the server answers', () => {
		const numbered = row('a', {}, { number: 1234 });
		expect(shown(key, numbered, words())).toBe('TASK-1234');
		expect(shown(bare, numbered, words())).toBe('1234');
		const making = row('b', {}, { number: null });
		expect(rowValue(key, making)).toBeUndefined();
		expect(shown(key, making, words())).toBe('');
	});

	// Mutation: the view's search reading the bare number, not what the cell shows.
	it('is found by the search of a view as it is shown', () => {
		const rows = [row('a', {}, { number: 12 }), row('b', {}, { number: 3 })];
		expect(searchRows(rows, 'task-12', db, words()).map((r) => r.id)).toEqual(['a']);
	});
});

describe('sorts, filters and calculations', () => {
	const rows = [row('ten', {}, { number: 10 }), row('two', {}, { number: 2 }), row('none', {}, { number: null })];

	// Mutation: the key read from another field than the number, the order turned, or a row with none first.
	it('sorts by the number, 2 before 10, a row with none last', () => {
		expect(applySorts(rows, [{ prop: 'key' }], db, words()).map((r) => r.id)).toEqual(['two', 'ten', 'none']);
		expect(applySorts(rows, [{ prop: 'key', desc: true }], db, words()).map((r) => r.id)).toEqual(['ten', 'two', 'none']);
	});

	// Mutation: a value typed as it is shown (`TASK-12`) not read, so the condition counts as none and every row passes;
	// the number compared as text.
	it('filters by a number typed with its prefix or without', () => {
		const filtered = (value: string | number, is = 'eq'): string[] =>
			applyFilter(rows, { op: 'and', items: [{ prop: 'key', is, value }] }, db, words()).map((r) => r.id);
		expect(filtered('TASK-10')).toEqual(['ten']);
		expect(filtered('task-2')).toEqual(['two']);
		expect(filtered(2, 'gt')).toEqual(['ten']);
		expect(filtered('#10', 'lt')).toEqual(['two']);
		expect(typedRowNumber('TASK')).toBeUndefined();
	});

	// Mutation: a sum or an average offered over names, the smallest or largest written without the prefix.
	it('counts, and takes the smallest and the largest as shown', () => {
		expect(calcsFor(key)).not.toContain('sum');
		expect(calcsFor(key)).not.toContain('average');
		expect(calcsFor(key)).toEqual(expect.arrayContaining(['count_all', 'not_empty', 'min', 'max']));
		expect(calculate('min', 'key', rows, db, words())).toBe('TASK-2');
		expect(calculate('max', 'bare', rows, db, words())).toBe('10');
		expect(calculate('not_empty', 'key', rows, db, words())).toBe('2');
	});
});

describe('outside the view', () => {
	// Mutation: the CSV writing the bare number, or the formula reading the number as a text.
	it('is written to a CSV as shown and read by a formula as a number', () => {
		const view: View = {
			id: 'v',
			name: '',
			kind: 'table',
			columns: ['title', 'key', 'bare'].map((p) => ({ prop: p, hidden: false, wrap: false })),
			hideEmpty: false,
			filter: null,
			sorts: []
		};
		const rows = [row('a', {}, { number: 7, title: 'One' })];
		expect(toCsv(rows, view, db, words()).split('\r\n')[1]).toBe('One,TASK-7,7');
		const out = withFormulas(rows, [key], [{ id: 'f', expr: 'prop("#key") * 2' }], words());
		expect(out.rows[0].values.get('f')).toEqual({ number: 14 });
		expect(out.columns.get('f')).toEqual({ type: 'number' });
	});
});
