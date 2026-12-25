/**
 * A date's stored form (D-044) as plain string work: what is a date, the reminder that stands only whole, the form
 * written back, the moment a reminder comes at across a clock change, and a date moved under its reminder. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { dateHtml, readDate, remindAtIn, storedDates, validDate, withDate } from './date';
import type { ZoneOffset } from './date';

const A = '0b5c2a1e-6b1f-4c39-9e8e-5f0a3c2d1b40';
const B = '1c6d3b2f-7c2a-4d4a-8f9f-6a1b4d3e2c51';

/** Attributes as an element would answer them. */
const attrs = (map: Record<string, string>) => ({
	getAttribute: (name: string) => (Object.hasOwn(map, name) ? map[name] : null)
});

/** A zone of +60 minutes that moves to +120 at 2026-03-29T01:00Z and back at 2026-10-25T01:00Z, as central Europe's. */
const europe: ZoneOffset = (ms) =>
	ms >= Date.UTC(2026, 2, 29, 1) && ms < Date.UTC(2026, 9, 25, 1) ? 120 : 60;

describe('validDate', () => {
	it('takes a day or a day and a time that exist, years 1900 to 2199, and nothing else', () => {
		// Mutation caught: the month's length unchecked (02-30 taken), the leap rule wrong, the year range dropped, the
		// hour or minute range dropped, a value of another type taken.
		expect(validDate('2026-12-25')).toBe('2026-12-25');
		expect(validDate('2028-02-29T23:59')).toBe('2028-02-29T23:59');
		expect(validDate('1900-01-01')).toBe('1900-01-01');
		expect(validDate('2199-12-31')).toBe('2199-12-31');
		for (const bad of ['2026-02-29', '2100-02-29', '2026-02-30', '1899-12-31', '2200-01-01', '2026-12-25T24:00',
			'2026-12-25T10:60', '2026-1-05', '2026-12-25T9:00', ' 2026-12-25', '2026-12-25Z']) {
			expect(validDate(bad), bad).toBe(undefined);
		}
		expect(validDate(20261225)).toBe(undefined);
		expect(validDate(null)).toBe(undefined);
	});
});

describe('readDate and dateHtml', () => {
	it('reads a reminder only when all three of its attributes stand and are right, the date staying', () => {
		// Mutation caught: a reminder kept with one attribute missing or wrong; the date dropped with its reminder; a
		// remind value of the other form taken (`1w` on a date with a time, `5m` on a day).
		const full = { 'data-date': '2026-12-26T15:00', 'data-remind': '1h', 'data-at': '2026-12-26T13:00Z', 'data-for': `${A} ${B}` };
		expect(readDate(attrs(full))).toEqual({ date: '2026-12-26T15:00', remind: { before: '1h', at: '2026-12-26T13:00Z', for: [A, B] } });
		const broken: Array<Record<string, string>> = [
			{ ...full, 'data-remind': '1w' },
			{ ...full, 'data-at': '2026-12-26T13:00' },
			{ ...full, 'data-for': `${A}  ${B}` },
			{ ...full, 'data-for': `${A} ${A}` },
			{ ...full, 'data-for': A.toUpperCase() },
			{ ...full, 'data-for': Array.from({ length: 21 }, (_, i) => A.slice(0, -2) + String(i).padStart(2, '0')).join(' ') },
			{ ...full, 'data-for': '' }
		];
		for (const one of broken) expect(readDate(attrs(one))).toEqual({ date: '2026-12-26T15:00' });
		const { 'data-at': _gone, ...noAt } = full;
		expect(readDate(attrs(noAt))).toEqual({ date: '2026-12-26T15:00' });
		expect(readDate(attrs({ 'data-date': '2026-12-26', 'data-remind': '5m', 'data-at': '2026-12-26T08:55Z', 'data-for': A }))).toEqual({ date: '2026-12-26' });
		expect(readDate(attrs({ 'data-date': '2026-12-32' }))).toBe(undefined);
	});

	it('writes the stored form: the attributes in their order, the text the date with a space for its T', () => {
		// Mutation caught: the attributes in another order (two members' browsers writing one date two ways, each
		// rewriting the other's); the text written in a language's words; a wrong reminder written.
		expect(dateHtml({ date: '2026-12-26T15:00', remind: { before: '1h', at: '2026-12-26T13:00Z', for: [A, B] } })).toBe(
			`<span data-date="2026-12-26T15:00" data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${A} ${B}">2026-12-26 15:00</span>`
		);
		expect(dateHtml({ date: '2026-12-26' })).toBe('<span data-date="2026-12-26">2026-12-26</span>');
		expect(dateHtml({ date: '2026-12-26', remind: { before: '5m', at: '2026-12-26T08:55Z', for: [A] } })).toBe(
			'<span data-date="2026-12-26">2026-12-26</span>'
		);
		expect(dateHtml({ date: 'tomorrow' })).toBe('');
	});

	it('finds the dates of a stored text with where each span opens and ends', () => {
		// Mutation caught: the span's end taken before its `</span>` (a change cutting the close tag off).
		const html = `a <span data-date="2026-12-26">2026-12-26</span> b`;
		expect(storedDates(html)).toEqual([{ start: 2, end: html.length - 2, date: { date: '2026-12-26' } }]);
	});
});

describe('remindAt', () => {
	it('counts a day without a time from 09:00, and days and weeks by the wall clock across a clock change', () => {
		// Mutation caught: 09:00 not used for a day; `1d` taken as 1440 minutes (an hour off across the change in March);
		// the zone's offset read at the wrong side of the change.
		expect(remindAtIn('2026-12-26', '0', europe)).toBe('2026-12-26T08:00Z');
		expect(remindAtIn('2026-03-30', '1d', europe)).toBe('2026-03-29T07:00Z');
		expect(remindAtIn('2026-04-01', '1w', europe)).toBe('2026-03-25T08:00Z');
		expect(remindAtIn('2026-12-26T15:00', '1h', europe)).toBe('2026-12-26T13:00Z');
		expect(remindAtIn('2026-12-26T15:00', '30m', europe)).toBe('2026-12-26T13:30Z');
	});

	it('gives one moment for an hour a clock change skips or repeats, and never throws', () => {
		// Mutation caught: a skipped hour throwing or landing before the change; a repeated hour taking its second moment.
		expect(remindAtIn('2026-03-29T02:30', '0', europe)).toBe('2026-03-29T01:30Z');
		expect(remindAtIn('2026-10-25T02:30', '0', europe)).toBe('2026-10-25T00:30Z');
	});
});

describe('withDate', () => {
	it('keeps a reminder over a changed date: its moment computed again, a value the new form lacks made 0', () => {
		// Mutation caught: the reminder dropped on a change; its moment left as it was; `1h` kept on a day with no time.
		const was = { date: '2026-12-26T15:00', remind: { before: '1h', at: 'x', for: [A] } };
		const moved = withDate(was, '2026-12-27T15:00');
		expect(moved.remind?.before).toBe('1h');
		expect(moved.remind?.for).toEqual([A]);
		expect(moved.remind?.at).toBe(new Date(2026, 11, 27, 14, 0).toISOString().slice(0, 16) + 'Z');
		const day = withDate(was, '2026-12-27');
		expect(day.remind?.before).toBe('0');
		expect(day.remind?.at).toBe(new Date(2026, 11, 27, 9, 0).toISOString().slice(0, 16) + 'Z');
		expect(withDate({ date: '2026-12-26' }, '2026-12-27')).toEqual({ date: '2026-12-27' });
	});
});
