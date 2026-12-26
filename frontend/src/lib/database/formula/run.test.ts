/**
 * Working a formula out (D-057): empties, numbers, texts by characters and within their limit, wall-clock dates, and
 * the functions of the table. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { TEXT_MAX } from '../types';
import { valueOf } from './test-formula';
import { chars } from './value';

describe('numbers and precedence', () => {
	// Mutation: unary minus applied before `^`, or `^` worked out left to right.
	it('works -2^2 as -(2^2) and 2^3^2 as 2^(3^2)', () => {
		expect(valueOf('-2^2')).toBe(-4);
		expect(valueOf('2^3^2')).toBe(512);
		expect(valueOf('2^-1')).toBe(0.5);
		expect(valueOf('1 + 2 * 3 % 4')).toBe(3);
	});

	// Mutation: the result kept with its float noise, or a non-finite number kept.
	it('keeps 15 digits and makes what is no finite number empty', () => {
		expect(valueOf('0.1 + 0.2')).toBe(0.3);
		expect(valueOf('0.1 + 0.2 == 0.3')).toBe(true);
		expect(valueOf('1 / 0')).toBe(null);
		expect(valueOf('sqrt(-1)')).toBe(null);
		expect(valueOf('empty(ln(0))')).toBe(true);
		expect(valueOf('-0 + 0')).toBe(0);
	});

	// Mutation: an empty number left empty in arithmetic, or empties summed as texts.
	it('counts an empty number as 0 in arithmetic', () => {
		expect(valueOf('prop("#n") + 1')).toBe(1);
		expect(valueOf('prop("#n") * 3', { n: 2 })).toBe(6);
		expect(valueOf('prop("#n") + prop("#m")')).toBe(0);
		expect(valueOf('-prop("#n")')).toBe(0);
	});
});

describe('the empty value', () => {
	// Mutation: the empty branch made a 0 or a text.
	it('answers empty through a branch, and the number otherwise', () => {
		const doubled = 'if(empty(prop("#n")), "", prop("#n") * 2)';
		expect(valueOf(doubled)).toBe(null);
		expect(valueOf(doubled, { n: 4 })).toBe(8);
		expect(valueOf('prop("#t") + prop("#u")')).toBe(null);
	});

	// Mutation: an empty side compared as 0, so what has no date is before today.
	it('makes a comparison with an empty side false, two empties equal, an empty and 0 not', () => {
		expect(valueOf('prop("#n") < 5')).toBe(false);
		expect(valueOf('prop("#n") >= 5')).toBe(false);
		expect(valueOf('prop("#d") < today()')).toBe(false);
		expect(valueOf('prop("#n") == ""')).toBe(true);
		expect(valueOf('prop("#n") == prop("#m")')).toBe(true);
		expect(valueOf('prop("#n") == 0')).toBe(false);
		expect(valueOf('prop("#n") != 0')).toBe(true);
	});

	// Mutation: `empty` true for 0 or false, as offidia has it.
	it('calls only the empty value empty', () => {
		expect(valueOf('empty(0)')).toBe(false);
		expect(valueOf('empty(false)')).toBe(false);
		expect(valueOf('empty("")')).toBe(true);
		expect(valueOf('empty(prop("#l"))')).toBe(true);
		expect(valueOf('empty(trim("  "))')).toBe(true);
	});

	// Mutation: an empty check read as true.
	it('reads an empty check as false', () => {
		expect(valueOf('if(prop("#c"), 1, 2)')).toBe(2);
		expect(valueOf('not prop("#c")')).toBe(true);
		expect(valueOf('prop("#c") || true')).toBe(true);
	});
});

describe('texts', () => {
	// Mutation: a branch of another type left as it is, so `length` counts digits of nothing or `+` adds.
	it('makes two branches of different types one text, as format writes it', () => {
		expect(valueOf('if(true, 12, "a")')).toBe('12');
		expect(valueOf('length(if(true, 123, "a"))')).toBe(3);
		expect(valueOf('if(true, 1, "a") + 2')).toBe('12');
		expect(valueOf('prop("#c") ? prop("#d") : 1', { c: true, d: { date: '2026-12-25' } })).toBe('December 25, 2026');
	});

	// Mutation: `+` with a text adding, or a date or list not written as format writes it.
	it('joins with + as format writes each side', () => {
		expect(valueOf('"a" + 1 + true')).toBe('a1true');
		expect(valueOf('1 + "a"')).toBe('1a');
		expect(valueOf('"Due " + prop("#d")', { d: { date: '2026-12-25T15:00', end: '2026-12-26' } })).toBe(
			'Due December 25, 2026 at 3:00 PM → December 26, 2026'
		);
		expect(valueOf('prop("#l") + "!"', { l: ['a', 'b'] })).toBe('a, b!');
	});

	// Mutation: lengths and slices counted in UTF-16 units.
	it('counts characters, not UTF-16 units', () => {
		expect(valueOf('length("👍a")')).toBe(2);
		expect(valueOf('substring("👍ab", 1)')).toBe('ab');
		expect(valueOf('slice("👍ab", 0, 1)')).toBe('👍');
		expect(valueOf('slice("abcd", -2)')).toBe('cd');
	});

	// Mutation: texts ordered by code units instead of the reader's language.
	it('orders texts as the language does', () => {
		expect(valueOf('"a" < "B"')).toBe(true);
		expect(valueOf('"9" < "10"')).toBe(true);
		expect(valueOf('"b" <= "a"')).toBe(false);
	});

	// Mutation: a text made past its limit, or cut only after it was made whole.
	it('cuts a text at its limit as it is made, so a chain does not grow', () => {
		const t = 'x'.repeat(TEXT_MAX);
		expect(valueOf('length(concat(concat(prop("#t"), prop("#t")), prop("#t")))', { t })).toBe(TEXT_MAX);
		expect(valueOf('length(prop("#t") + prop("#t") + "y")', { t })).toBe(TEXT_MAX);
		expect(valueOf('length(repeat("ab", 1000000000))')).toBe(TEXT_MAX);
		expect(valueOf('length(replaceAll(prop("#t"), "x", "yy"))', { t })).toBe(TEXT_MAX);
		const emoji = valueOf('repeat("🙂", 30000)');
		expect(typeof emoji === 'string' && chars(emoji)).toBe(TEXT_MAX);
		expect(valueOf('length(repeat("ab", 3))')).toBe(6);
	});

	// Mutation: a pattern read as a regular expression.
	it('replaces and finds plain text, no pattern', () => {
		expect(valueOf('replace("a.b.c", ".", "-")')).toBe('a-b.c');
		expect(valueOf('replaceAll("a.b.c", ".", "")')).toBe('abc');
		expect(valueOf('replace("abc", "", "x")')).toBe('abc');
		expect(valueOf('contains("abc", ".")')).toBe(false);
		expect(valueOf('contains(prop("#l"), "b")', { l: ['ab', 'b'] })).toBe(true);
		expect(valueOf('contains(prop("#l"), "a")', { l: ['ab', 'b'] })).toBe(false);
		expect(valueOf('startsWith("abc", "ab") and endsWith("abc", "bc")')).toBe(true);
	});

	// Mutation: one of the text functions answering offidia's value or the wrong case.
	it('works the other text functions', () => {
		expect(valueOf('upper("ab") + lower("CD") + trim("  e ")')).toBe('ABcde');
		expect(valueOf('format(1.5) + format(true)')).toBe('1.5true');
		expect(valueOf('join(prop("#l"), " / ")', { l: ['a', 'b'] })).toBe('a / b');
		expect(valueOf('join(prop("#l"))', { l: ['a', 'b'] })).toBe('a, b');
		expect(valueOf('toNumber("1,234.5") + toNumber(true)')).toBe(1235.5);
		expect(valueOf('toNumber("twelve")')).toBe(null);
	});
});

describe('lists', () => {
	// Mutation: an item taken from the wrong end, or duplicates kept.
	it('works first, last, at, unique, slice and concat', () => {
		const l = ['a', 'b', 'a'];
		expect(valueOf('first(prop("#l")) + last(prop("#l")) + at(prop("#l"), 1) + at(prop("#l"), -1)', { l })).toBe('aaba');
		expect(valueOf('unique(prop("#l"))', { l })).toEqual(['a', 'b']);
		expect(valueOf('slice(prop("#l"), 1)', { l })).toEqual(['b', 'a']);
		expect(valueOf('concat(prop("#l"), prop("#l"))', { l })).toEqual([...l, ...l]);
		expect(valueOf('at(prop("#l"), 5)', { l })).toBe(null);
		expect(valueOf('length(prop("#l"))', { l })).toBe(3);
		expect(valueOf('prop("#l") == prop("#l")', { l })).toBe(true);
	});

	// Mutation: a list made past its limit.
	it('cuts a list at 1 000 items', () => {
		const l = Array.from({ length: 600 }, (_, i) => String(i));
		expect(valueOf('length(concat(prop("#l"), prop("#l")))', { l })).toBe(1000);
	});
});

describe('numbers of the table', () => {
	// Mutation: an empty argument counted as 0 in min, mean or median.
	it('leaves empty numbers out of min, max, mean and median', () => {
		expect(valueOf('min(prop("#n"), 3, 2)')).toBe(2);
		expect(valueOf('max(prop("#n"), -3)')).toBe(-3);
		expect(valueOf('mean(prop("#n"), 2, 4)')).toBe(3);
		expect(valueOf('average(1, 2)')).toBe(1.5);
		expect(valueOf('median(5, 1, prop("#n"), 3)')).toBe(3);
		expect(valueOf('median(4, 1, 3, 2)')).toBe(2.5);
		expect(valueOf('sum(prop("#n"), 1, 2)')).toBe(3);
		expect(valueOf('min(prop("#n"))')).toBe(null);
	});

	// Mutation: one of the number functions answering another's value.
	it('works the other number functions', () => {
		expect(valueOf('round(1.005, 2)')).toBe(1.01);
		expect(valueOf('round(2.5) + ceil(1.2) + floor(1.8) + abs(-1) + sign(-3)')).toBe(6);
		expect(valueOf('pow(2, 10) + mod(7, 3) + sqrt(9) + cbrt(8)')).toBe(1030);
		expect(valueOf('log10(1000) + log2(8) + ln(e) + exp(0)')).toBe(8);
		expect(valueOf('round(pi * 100)')).toBe(314);
		expect(valueOf('abs(prop("#n"))')).toBe(null);
	});
});

describe('logic', () => {
	// Mutation: ifs taking the first value instead of the first true condition's, or no last value.
	it('works if, ifs, and, or', () => {
		expect(valueOf('ifs(false, 1, true, 2, 3)')).toBe(2);
		expect(valueOf('ifs(false, 1, false, 2, 3)')).toBe(3);
		expect(valueOf('ifs(false, 1)')).toBe(null);
		expect(valueOf('if(false, 1)')).toBe(null);
		expect(valueOf('and(true, false) or or(false, true)')).toBe(true);
	});
});

describe('dates', () => {
	const d = (date: string) => ({ d: { date } });

	// Mutation: a month added past the month's last day spilling into the next.
	it('lands a month added to the 31st on the last day, a leap day included', () => {
		expect(valueOf('dateAdd(prop("#d"), 1, "month")', d('2026-01-31'))).toEqual({ date: '2026-02-28' });
		expect(valueOf('dateAdd(prop("#d"), 1, "months")', d('2024-01-31'))).toEqual({ date: '2024-02-29' });
		expect(valueOf('dateAdd(prop("#d"), 1, "year")', d('2024-02-29'))).toEqual({ date: '2025-02-28' });
		expect(valueOf('dateSubtract(prop("#d"), 1, "quarters")', d('2026-05-31'))).toEqual({ date: '2026-02-28' });
		expect(valueOf('dateAdd(prop("#d"), 3, "days")', d('2026-01-30'))).toEqual({ date: '2026-02-02' });
		expect(valueOf('dateAdd(prop("#d"), 2, "weeks")', d('2026-12-25'))).toEqual({ date: '2027-01-08' });
	});

	// Mutation: date arithmetic through the local zone, so the hour a summer time takes is skipped or doubled.
	it('moves wall clocks, untouched by a summer time', () => {
		expect(valueOf('dateAdd(prop("#d"), 1, "hours")', d('2026-03-29T01:30'))).toEqual({ date: '2026-03-29T02:30' });
		expect(valueOf('dateAdd(prop("#d"), 90, "minutes")', d('2026-10-25T01:30'))).toEqual({ date: '2026-10-25T03:00' });
		expect(valueOf('dateAdd(prop("#d"), 1, "days")', d('2026-03-28T02:30'))).toEqual({ date: '2026-03-29T02:30' });
		expect(valueOf('dateBetween(prop("#d"), prop("#e"), "hours")', { d: { date: '2026-03-30' }, e: { date: '2026-03-29' } })).toBe(24);
		expect(valueOf('dateAdd(prop("#d"), 1.5, "hours")', d('2026-12-25'))).toEqual({ date: '2026-12-25T01:30' });
	});

	// Mutation: the count rounded instead of cut, or its sign lost when the first date is the earlier.
	it('counts dateBetween either way round, its sign telling which is later', () => {
		const between = (a: string, b: string, unit: string) =>
			valueOf(`dateBetween(prop("#d"), prop("#e"), "${unit}")`, { d: { date: a }, e: { date: b } });
		expect(between('2026-01-03', '2026-01-01', 'days')).toBe(2);
		expect(between('2026-01-01', '2026-01-03', 'days')).toBe(-2);
		expect(between('2026-02-28', '2026-01-31', 'months')).toBe(1);
		expect(between('2026-01-31', '2026-02-28', 'months')).toBe(-1);
		expect(between('2026-02-27', '2026-01-31', 'months')).toBe(0);
		expect(between('2027-12-24', '2026-12-25', 'years')).toBe(0);
		expect(between('2026-12-25T10:59', '2026-12-25T10:00', 'minutes')).toBe(59);
		expect(between('2026-12-25T09:00', '2026-12-25T10:00', 'hours')).toBe(-1);
		expect(between('2026-12-24', '2026-12-25T10:00', 'days')).toBe(-1);
		expect(between('2026-12-25', '2026-12-25', 'weeks')).toBe(0);
	});

	// Mutation: a year outside what a date may have kept.
	it('makes a date outside the years a date may have empty', () => {
		expect(valueOf('dateAdd(prop("#d"), 300, "years")', d('2026-12-25'))).toBe(null);
		expect(valueOf('dateSubtract(prop("#d"), 1, "days")', d('1900-01-01'))).toBe(null);
		expect(valueOf('dateAdd(prop("#d"), 100000000000, "days")', d('2026-12-25'))).toBe(null);
	});

	// Mutation: `day` counted from Sunday at 0, as offidia does.
	it('reads the parts of a date, day 1 on Monday to 7 on Sunday', () => {
		expect(valueOf('day(prop("#d"))', d('2026-12-28'))).toBe(1);
		expect(valueOf('day(prop("#d"))', d('2026-12-27'))).toBe(7);
		const at = d('2026-12-25T15:07');
		const parts = ['year', 'month', 'date', 'hour', 'minute'].map((fn) => valueOf(`${fn}(prop("#d"))`, at));
		expect(parts).toEqual([2026, 12, 25, 15, 7]);
	});

	// Mutation: now() or today() read from the machine's clock instead of the reader's words.
	it('takes now and today from the reader', () => {
		const noon = new Date(2026, 11, 25, 12, 30);
		expect(valueOf('now()', {}, noon)).toEqual({ date: '2026-12-25T12:30' });
		expect(valueOf('today()', {}, noon)).toEqual({ date: '2026-12-25' });
		expect(valueOf('prop("#d") < today()', d('2026-12-24'), noon)).toBe(true);
	});

	// Mutation: a range's end dropped by the date functions, or the pattern's tokens read wrong.
	it('works ranges, parseDate and formatDate', () => {
		const range = { d: { date: '2026-12-25', end: '2026-12-31' } };
		expect(valueOf('dateEnd(prop("#d"))', range)).toEqual({ date: '2026-12-31' });
		expect(valueOf('dateStart(prop("#d"))', range)).toEqual({ date: '2026-12-25' });
		expect(valueOf('dateAdd(prop("#d"), 1, "days")', range)).toEqual({ date: '2026-12-26', end: '2027-01-01' });
		expect(valueOf('dateRange(parseDate("2026-12-31"), parseDate("2026-12-25"))')).toEqual({ date: '2026-12-25', end: '2026-12-31' });
		expect(valueOf('parseDate("2026-12-25 15:00")')).toEqual({ date: '2026-12-25T15:00' });
		expect(valueOf('parseDate("no day")')).toBe(null);
		expect(valueOf('formatDate(prop("#d"))', d('2026-12-25T15:07'))).toBe('2026-12-25');
		expect(valueOf('formatDate(prop("#d"), "dddd, D MMMM YYYY [at] h:mm a, d")', d('2026-12-25T15:07'))).toBe(
			'Friday, 25 December 2026 at 3:07 pm, 5'
		);
		expect(valueOf('prop("#d") == parseDate("2026-12-25")', d('2026-12-25'))).toBe(true);
		expect(valueOf('prop("#d") == parseDate("2026-12-25")', range)).toBe(false);
	});
});
