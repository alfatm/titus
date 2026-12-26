/**
 * A formula's type, from the formula alone (D-057): each rule beside its refused twin, the empty value joining any
 * type, and every fault `check` gives, with its span. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { FUNCTIONS, arityOf } from './functions';
import { faultOf, typeOfText } from './test-formula';

describe('arithmetic', () => {
	// Mutation: arithmetic taking a text as offidia does, or the fault not naming toNumber.
	it('takes numbers alone, and names toNumber for a text', () => {
		expect(typeOfText('prop("#n") * 2 - prop("#m") / 3 % 2 ^ 2')).toBe('number');
		expect(faultOf('prop("#t") * 2')).toEqual({ code: 'type', wanted: ['number'], found: 'text', use: 'toNumber', at: 0, end: 10 });
		expect(faultOf('2 ^ prop("#c")')).toEqual({ code: 'type', wanted: ['number'], found: 'check', at: 4, end: 14 });
		expect(typeOfText('-prop("#n")')).toBe('number');
		expect(faultOf('-prop("#t")')).toMatchObject({ code: 'type', use: 'toNumber', at: 1 });
	});

	// Mutation: `+` with a text adding numbers, or a list on one side refused.
	it('joins texts with + when a text or a list is on either side', () => {
		expect(typeOfText('prop("#n") + prop("#m")')).toBe('number');
		expect(typeOfText('prop("#n") + "x"')).toBe('text');
		expect(typeOfText('prop("#l") + 1')).toBe('text');
		expect(typeOfText('prop("#c") + prop("#t")')).toBe('text');
		expect(faultOf('prop("#c") + 1')).toMatchObject({ code: 'type', found: 'check', at: 0, end: 10 });
	});

	// Mutation: a date plus a number taken, or the fault naming another function.
	it('refuses a date in arithmetic, naming dateAdd, dateSubtract or dateBetween', () => {
		expect(faultOf('prop("#d") + 1')).toMatchObject({ code: 'type', found: 'date', use: 'dateAdd', at: 0, end: 14 });
		expect(faultOf('prop("#d") - 1')).toMatchObject({ use: 'dateSubtract' });
		expect(faultOf('prop("#d") - prop("#e")')).toMatchObject({ use: 'dateBetween' });
		expect(typeOfText('dateAdd(prop("#d"), 1, "days")')).toBe('date');
		expect(typeOfText('dateBetween(prop("#d"), prop("#e"), "days")')).toBe('number');
	});
});

describe('comparisons and checks', () => {
	// Mutation: a comparison of two types taken, or one with an empty side refused.
	it('compares two of one type, or one beside the empty value', () => {
		expect(typeOfText('prop("#n") == 1')).toBe('check');
		expect(typeOfText('prop("#n") == ""')).toBe('check');
		expect(typeOfText('prop("#l") != prop("#l")')).toBe('check');
		expect(faultOf('prop("#n") == "1"')).toEqual({ code: 'type', wanted: ['number'], found: 'text', use: 'toNumber', at: 14, end: 17 });
		expect(typeOfText('prop("#d") < prop("#e")')).toBe('check');
		expect(typeOfText('prop("#t") >= "a"')).toBe('check');
		expect(faultOf('prop("#d") < 1')).toMatchObject({ code: 'type', wanted: ['date'], found: 'number' });
		expect(faultOf('prop("#c") < true')).toMatchObject({ code: 'type', wanted: ['number', 'text', 'date'], found: 'check', at: 0 });
		expect(faultOf('prop("#l") > ""')).toMatchObject({ code: 'type', found: 'list' });
	});

	// Mutation: a number or a text read as a check, as offidia's truthiness does.
	it('takes a check in and, or, not and if; a number or a text there is a fault', () => {
		expect(typeOfText('prop("#c") and not prop("#c") || prop("#n") > 1')).toBe('check');
		expect(faultOf('prop("#n") && true')).toMatchObject({ code: 'type', wanted: ['check'], found: 'number', at: 0 });
		expect(faultOf('not prop("#t")')).toMatchObject({ code: 'type', wanted: ['check'], found: 'text', at: 4 });
		expect(faultOf('!prop("#l")')).toMatchObject({ code: 'type', found: 'list' });
		expect(typeOfText('if(prop("#c"), 1, 2)')).toBe('number');
		expect(faultOf('if(prop("#n"), 1, 2)')).toMatchObject({ code: 'type', wanted: ['check'], found: 'number', at: 3, end: 13 });
		expect(faultOf('prop("#t") ? 1 : 2')).toMatchObject({ code: 'type', found: 'text', at: 0 });
		expect(typeOfText('and(prop("#c"), true, false)')).toBe('check');
		expect(faultOf('or(prop("#c"), 1)')).toMatchObject({ code: 'type', found: 'number', at: 15 });
		expect(typeOfText('empty(prop("#n"))')).toBe('check');
	});
});

describe('the empty value and branches', () => {
	// Mutation: the empty text typed as a text, so the doubled price becomes a text.
	it('joins the empty value with any type', () => {
		expect(typeOfText('""')).toBe('empty');
		expect(typeOfText('if(empty(prop("#n")), "", prop("#n") * 2)')).toBe('number');
		expect(typeOfText('prop("#c") ? prop("#l") : ""')).toBe('list');
		expect(typeOfText('if(prop("#c"), prop("#d"))')).toBe('date');
		expect(typeOfText('"" * 2')).toBe('number');
		expect(typeOfText('if(true, "", "")')).toBe('empty');
	});

	// Mutation: two branches of different types taking the first's type.
	it('makes a text of two branches of different types', () => {
		expect(typeOfText('if(prop("#c"), 1, "none")')).toBe('text');
		expect(typeOfText('prop("#c") ? prop("#d") : 1')).toBe('text');
		expect(typeOfText('ifs(prop("#c"), 1, prop("#c"), 2, 3)')).toBe('number');
		expect(typeOfText('ifs(prop("#c"), 1, prop("#c"), "two")')).toBe('text');
		expect(typeOfText('length(if(prop("#c"), 12, "a"))')).toBe('number');
	});
});

describe('functions', () => {
	// Mutation: an argument's type not checked, or the hint missing.
	it('checks each argument against the table', () => {
		expect(typeOfText('upper(prop("#t")) + lower(format(prop("#n")))')).toBe('text');
		expect(faultOf('upper(prop("#n"))')).toEqual({ code: 'type', wanted: ['text'], found: 'number', use: 'format', at: 6, end: 16 });
		expect(faultOf('round(prop("#t"))')).toMatchObject({ code: 'type', use: 'toNumber' });
		expect(faultOf('year(prop("#t"))')).toMatchObject({ code: 'type', wanted: ['date'], use: 'parseDate' });
		expect(typeOfText('length(prop("#l")) + length(prop("#t"))')).toBe('number');
		expect(faultOf('length(prop("#n"))')).toMatchObject({ code: 'type', wanted: ['text', 'list'] });
		expect(typeOfText('slice(prop("#l"), 1)')).toBe('list');
		expect(typeOfText('slice(prop("#t"), 1)')).toBe('text');
		expect(typeOfText('concat(prop("#l"), prop("#l"))')).toBe('list');
		expect(typeOfText('concat(prop("#l"), "a")')).toBe('text');
		expect(typeOfText('sum(prop("#n"), 1, 2) + pi + e() + PI()')).toBe('number');
		expect(faultOf('ifs(prop("#c"), 1, 2, 3)')).toMatchObject({ code: 'type', wanted: ['check'], found: 'number', at: 19 });
	});

	// Mutation: the arity of a function not checked, or a repeated argument counted as needed twice.
	it('counts the arguments', () => {
		expect(faultOf('round()')).toEqual({ code: 'arguments', name: 'round', min: 1, max: 2, at: 0, end: 7 });
		expect(faultOf('pi(1)')).toMatchObject({ code: 'arguments', name: 'pi', min: 0, max: 0 });
		expect(faultOf('ifs(true)')).toMatchObject({ code: 'arguments', name: 'ifs', min: 2, max: null });
		expect(faultOf('abs')).toMatchObject({ code: 'arguments', name: 'abs', at: 0, end: 3 });
		expect(typeOfText('sum(1)')).toBe('number');
		expect(typeOfText('and(true)')).toBe('check');
	});

	// Mutation: a function the language leaves out (a regular expression, a timestamp, a row's id) answered.
	it('knows no test, timestamp, fromTimestamp or id, and no name it does not list', () => {
		for (const name of ['test', 'timestamp', 'fromTimestamp', 'id']) {
			expect(faultOf(`${name}("a", "b")`)).toMatchObject({ code: 'function', name, at: 0 });
		}
		expect(faultOf('shout(1)')).toMatchObject({ code: 'function', name: 'shout' });
		expect(FUNCTIONS.map((f) => f.name)).not.toContain('test');
	});

	// Mutation: a unit worked out from a value, or another word taken.
	it('takes a unit only as a literal word it knows, singular or plural', () => {
		expect(typeOfText('dateAdd(prop("#d"), 1, "Month") == dateSubtract(prop("#e"), 2, "weeks")')).toBe('check');
		expect(faultOf('dateAdd(prop("#d"), 1, "fortnights")')).toMatchObject({ code: 'unit', unit: 'fortnights', at: 23, end: 35 });
		expect(faultOf('dateBetween(prop("#d"), prop("#e"), prop("#t"))')).toMatchObject({ code: 'unit', unit: null });
	});

	// Mutation: a function of the table whose arity reads wrong for the help.
	it('gives each function of the table a name, a description and its arity', () => {
		for (const fn of FUNCTIONS) {
			expect(fn.does.length).toBeGreaterThan(5);
			const { min, max } = arityOf(fn);
			expect(max === null || max >= min).toBe(true);
		}
	});
});

describe('references', () => {
	// Mutation: a property not standing typed as text, or a stored name read as a property.
	it('names a property by its id, a bare name only as a function', () => {
		expect(faultOf('prop("#zz") + 1')).toEqual({ code: 'missing', ref: '#zz', at: 0, end: 11 });
		expect(faultOf('prop("Price")')).toMatchObject({ code: 'missing', ref: 'Price' });
		expect(faultOf('1 + Price')).toEqual({ code: 'unknown', name: 'Price', at: 4, end: 9 });
		expect(typeOfText('today')).toBe('date');
	});
});
