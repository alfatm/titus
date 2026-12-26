// The words of the database model: names found whole, operators as their family says them, a calculation's two words.
import { describe, expect, it } from 'vitest';

import { prop } from '../test-rows';
import type { Field } from '../types';
import { calcLabel, fieldName, kindIcon, kindLabel, operatorLabel, relativeLabel, wordsOf } from './labels';

const ANN = '11111111-1111-4111-8111-111111111111';
const ANN2 = '22222222-2222-4222-8222-222222222222';
const BOB = '33333333-3333-4333-8333-333333333333';

describe('wordsOf', () => {
	it('finds a member by the whole name, case aside, and nobody by a name two bear', () => {
		// Mutation caught: a name found by its start (`Bo` finds Bob), or with its case (`bob` finds nobody), or the last of
		// two members bearing one name taken (`Ann` finds the second Ann).
		const words = wordsOf(
			[
				{ id: ANN, name: 'Ann' },
				{ id: ANN2, name: 'ann' },
				{ id: BOB, name: 'Bob' }
			],
			new Date(2026, 11, 25),
			'en'
		);
		expect(words.memberNamed('bob')).toBe(BOB);
		expect(words.memberNamed(' BOB ')).toBe(BOB);
		expect(words.memberNamed('Bo')).toBeUndefined();
		expect(words.memberNamed('Ann')).toBeUndefined();
		expect(words.member(BOB)).toBe('Bob');
		expect(words.member('44444444-4444-4444-8444-444444444444')).toBe('Unknown member');
	});
});

describe('the words of keys', () => {
	it('says a number operator as a mark and the others as words, an unknown one as it is stored', () => {
		// Mutation caught: a number's `eq` said as a text's `is`, `has` left without the text's word, or an unknown
		// operator dropped to an empty label.
		const num = prop('n', 'number') as Field;
		const tags = prop('t', 'multi_select') as Field;
		const day = prop('d', 'date') as Field;
		expect(operatorLabel(num, 'ge')).toBe('≥');
		expect(operatorLabel(num, 'empty')).toBe('Is empty');
		expect(operatorLabel(tags, 'has_not')).toBe('Does not contain');
		expect(operatorLabel(day, 'on_before')).toBe('Is on or before');
		expect(operatorLabel(day, 'weird')).toBe('weird');
		expect(relativeLabel('one_week_from_now')).toBe('1 week from now');
		expect(relativeLabel('toString')).toBe('toString');
	});

	it('gives a calculation its full word and the short one, the full one where it has no other', () => {
		// Mutation caught: the short word of a percentage not shared with its count's (`Empty`), or a sum given none.
		expect(calcLabel('percent_empty')).toEqual({ full: 'Percent empty', short: 'Empty' });
		expect(calcLabel('sum')).toEqual({ full: 'Sum', short: 'Sum' });
		expect(calcLabel('date_range')).toEqual({ full: 'Date range', short: 'Span' });
	});

	it("names a field by its name, the title's or the type's word when it has none", () => {
		// Mutation caught: a blank name shown blank in a header, or the title named as a text.
		expect(fieldName({ id: 'title', name: '', type: 'title', options: [] })).toBe('Title');
		expect(fieldName(prop('p', 'phone', { name: ' ' }) as Field)).toBe('Phone');
		expect(fieldName(prop('p', 'phone', { name: 'Mobile' }) as Field)).toBe('Mobile');
	});
});

describe('the kinds of views', () => {
	it('names and marks a calendar as its own kind', () => {
		// Mutation caught: a calendar named or marked as another kind, so its tab and *Add a view* say a table.
		expect(kindLabel('calendar')).toBe('Calendar');
		expect(new Set(['table', 'board', 'list', 'calendar'] as const).size).toBe(new Set((['table', 'board', 'list', 'calendar'] as const).map(kindIcon)).size);
	});
});
