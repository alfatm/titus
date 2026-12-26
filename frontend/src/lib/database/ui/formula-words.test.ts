/**
 * The words of formulas: each fault said in both languages, a property by its name, and the help of every function of
 * the table. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { FUNCTIONS } from '../formula/functions';
import type { FormulaFault } from '../formula/parse';
import type { Field } from '../types';
import { faultText, FUNCTION_HELP, functionsByGroup, signature } from './formula-words';

const FIELDS: Field[] = [
	{ id: 'title', name: 'Task', type: 'title', options: [] },
	{ id: 'p1', name: 'Price', type: 'number', options: [] }
];

const span = { at: 0, end: 1 };

/** One fault of each code (and of each way a code is said), with its English sentence. */
const CASES: Array<[FormulaFault, string]> = [
	[{ ...span, code: 'long', max: 5000 }, 'The formula is longer than 5000 characters'],
	[{ ...span, code: 'deep', max: 64 }, 'The formula is nested more than 64 levels deep'],
	[{ ...span, code: 'unclosed', quote: '«' }, 'A text opened with « is not closed'],
	[{ ...span, code: 'char', char: '$' }, 'A formula cannot hold “$”'],
	[{ ...span, code: 'equals' }, 'To compare, write == instead of ='],
	[{ ...span, code: 'unexpected', token: ')' }, '“)” does not belong here'],
	[{ ...span, code: 'end' }, 'The formula ends too early'],
	[{ ...span, code: 'expected', token: ',' }, '“,” is missing here'],
	[{ ...span, code: 'prop' }, 'prop takes a property\'s name in quotes: prop("Name")'],
	[{ ...span, code: 'unknown', name: 'Cost' }, 'No property or function is named “Cost”'],
	[{ ...span, code: 'missing', ref: 'Cost' }, 'No property is named “Cost”'],
	[{ ...span, code: 'missing', ref: '#p1' }, 'The formula reads Price'],
	[{ ...span, code: 'missing', ref: '#gone' }, 'The formula reads a deleted property'],
	[{ ...span, code: 'ambiguous', name: 'Cost' }, 'Two properties are named “Cost”: rename one of them'],
	[{ ...span, code: 'function', name: 'sqrtt' }, 'There is no function “sqrtt”'],
	[{ ...span, code: 'arguments', name: 'if', min: 3, max: 3 }, 'if takes 3 arguments'],
	[{ ...span, code: 'arguments', name: 'sum', min: 1, max: null }, 'sum takes at least 1 arguments'],
	[{ ...span, code: 'arguments', name: 'round', min: 1, max: 2 }, 'round takes 1 to 2 arguments'],
	[{ ...span, code: 'type', wanted: ['number', 'date'], found: 'text' }, 'Expected a number or a date here, not a text'],
	[{ ...span, code: 'type', wanted: ['text'], found: 'number', use: 'format()' }, 'Expected a text here, not a number: use format()'],
	[{ ...span, code: 'unit', unit: 'weeks', units: ['days', 'months'] }, '“weeks” is no unit: write "days" or "months"'],
	[{ ...span, code: 'unit', unit: null, units: ['days'] }, 'A unit is written in quotes: "days"'],
	[{ ...span, code: 'cycle', id: 'p1' }, 'The formulas read one another in a ring, through “Price”'],
	[{ ...span, code: 'broken', id: 'p1' }, 'The formula “Price” it reads has a fault']
];

/** Every code of `FormulaFault`: a code added to the model and missing here fails the type check. */
const CODES: Record<FormulaFault['code'], true> = {
	long: true,
	deep: true,
	unclosed: true,
	char: true,
	equals: true,
	unexpected: true,
	end: true,
	expected: true,
	prop: true,
	unknown: true,
	missing: true,
	ambiguous: true,
	function: true,
	arguments: true,
	type: true,
	unit: true,
	cycle: true,
	broken: true
};

describe('faultText', () => {
	// Mutation: a code said by another's sentence, a branch of a code (a range of arguments, a type with its way out, a
	// unit not written, a property by its id) said by the wrong one, an input left out, a property named by its id.
	it('says each fault in English with what it needs', () => {
		expect(new Set(CASES.map(([f]) => f.code))).toEqual(new Set(Object.keys(CODES)));
		for (const [fault, text] of CASES) expect(faultText(fault, FIELDS, { locale: 'en' })).toBe(text);
	});

	// Mutation: a sentence missing in Russian (said in English or blank), an input it needs left out, a placeholder left
	// unfilled.
	it('says each fault in Russian with what it needs', () => {
		for (const [fault] of CASES) {
			const en = faultText(fault, FIELDS, { locale: 'en' });
			const ru = faultText(fault, FIELDS, { locale: 'ru' });
			expect(ru).not.toBe(en);
			expect(ru).toMatch(/[а-яё]/i);
			expect(ru).not.toMatch(/[{}]/);
			for (const said of ['5000', '64', '«', '$', 'Cost', 'Price', 'sqrtt', 'format()', 'weeks', '"days"']) {
				if (en.includes(said)) expect(ru).toContain(said);
			}
		}
	});
});

describe('the help of the functions', () => {
	// Mutation: a function of the table with no help or no group (missing from the list the editor shows), help for
	// one the table no longer has, a sentence missing in a language, a function listed twice.
	it('gives every function of the table a group and a sentence in both languages', () => {
		expect(Object.keys(FUNCTION_HELP).sort()).toEqual(FUNCTIONS.map((fn) => fn.name).sort());
		for (const fn of FUNCTIONS) {
			const help = FUNCTION_HELP[fn.name];
			const en = help.does({ locale: 'en' });
			const ru = help.does({ locale: 'ru' });
			expect(en.length, fn.name).toBeGreaterThan(10);
			expect(ru, fn.name).toMatch(/[а-яё]/i);
			expect(ru, fn.name).not.toBe(en);
		}
		const listed = functionsByGroup().flatMap((g) => g.functions.map((fn) => fn.name));
		expect(listed.sort()).toEqual(FUNCTIONS.map((fn) => fn.name).sort());
	});

	// Mutation: an optional argument written bare, a repeated one without its ellipsis, the types of an argument not
	// joined.
	it('writes a signature with its optional and repeated arguments', () => {
		const round = FUNCTIONS.find((fn) => fn.name === 'round');
		const sum = FUNCTIONS.find((fn) => fn.name === 'sum');
		expect(round && signature(round)).toBe('round(a number, [a number])');
		expect(sum && signature(sum)).toBe('sum(a number, a number, …)');
	});
});
