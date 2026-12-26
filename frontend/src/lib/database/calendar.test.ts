/**
 * A database as a calendar, apart from its drawing: the weeks of a month in a language's first day of the week, rows
 * laid in them, and a date moved by whole days, wall clocks through the change of the clocks. Each test names the
 * mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	addDays,
	addMonths,
	barsOn,
	datedOf,
	dayForNew,
	daysBetween,
	drawnOrder,
	firstWeekday,
	hiddenOn,
	layMonth,
	layWeek,
	monthTitle,
	monthWeeks,
	moved,
	todayOf,
	weekdayNames
} from './calendar';
import type { Dated } from './calendar';
import type { Property, Row, Value } from './types';

const DUE: Property = { id: 'due', name: 'Due', type: 'date', options: [] };

function row(id: string, value?: Value): Row {
	return {
		id,
		title: id,
		icon: null,
		position: id,
		createdBy: '',
		createdAt: '',
		editedBy: '',
		editedAt: '',
		number: null,
		values: new Map(value === undefined ? [] : [['due', value]])
	};
}

function dated(id: string, start: string, end = start, time?: string): Dated {
	const out: Dated = { row: row(id), start, end };
	if (time !== undefined) out.time = time;
	return out;
}

describe('the weeks of a month', () => {
	// Mutation: the week starting on Monday in English or on Sunday elsewhere, a week too many or too few, or a month
	// read from the day given instead of its first.
	it('starts the week by the language and shows the weeks the month touches', () => {
		expect(firstWeekday('en')).toBe(0);
		expect(firstWeekday('ru')).toBe(1);
		const en = monthWeeks('2026-02-17', 0);
		expect(en).toHaveLength(4);
		expect([en[0][0], en[3][6]]).toEqual(['2026-02-01', '2026-02-28']);
		const ru = monthWeeks('2026-02-17', 1);
		expect(ru).toHaveLength(5);
		expect([ru[0][0], ru[4][6]]).toEqual(['2026-01-26', '2026-03-01']);
		expect(monthWeeks('2026-02-01', 1, 6)).toHaveLength(6);
		expect(weekdayNames('en', 0)[0].long).toBe('Sunday');
		expect(weekdayNames('ru', 1)[0].long).toBe('понедельник');
		expect(monthTitle('2026-12-09', 'en')).toBe('December 2026');
	});

	// Mutation: a month's step leaving the day past the month's end, a step over a year's end, or a leap year missed.
	it('steps days and months across their ends', () => {
		expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
		expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
		expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
		expect(addMonths('2027-01-15', -1)).toBe('2026-12-15');
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
		expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
		expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
	});

	// Mutation: today read in UTC rather than the reader's day, or a new row from the bar taking today in a month
	// that does not hold it.
	it("takes the reader's today, and today only in its own month", () => {
		expect(todayOf(new Date(2026, 11, 26, 23, 59))).toBe('2026-12-26');
		expect(dayForNew('2026-12-01', '2026-12-26')).toBe('2026-12-26');
		expect(dayForNew('2027-01-01', '2026-12-26')).toBe('2027-01-01');
	});
});

describe('the rows laid in a week', () => {
	// Mutation: the end before the start read as it stands, a time kept in the day, the time of the later end taken,
	// or a value of another kind read as a date.
	it("reads a row's days from the earlier, its time out of the day", () => {
		expect(datedOf(DUE, row('a', { date: '2026-12-10T15:00', end: '2026-12-08T09:00' }))).toMatchObject({ start: '2026-12-08', end: '2026-12-10', time: '09:00' });
		expect(datedOf(DUE, row('b', { date: '2026-12-10' }))).toMatchObject({ start: '2026-12-10', end: '2026-12-10' });
		expect(datedOf(DUE, row('b', { date: '2026-12-10' }))?.time).toBeUndefined();
		expect(datedOf(DUE, row('c', { text: '2026-12-10' }))).toBeUndefined();
		expect(datedOf(DUE, row('d'))).toBeUndefined();
	});

	// Mutation: single days laid before ranges, a range begun later laid before one begun earlier, a range not cut at
	// the week's edges, or a range laid day by day onto different lines.
	it('lays ranges first, earlier begun first, each one bar on one line, cut at the edges', () => {
		const days = monthWeeks('2026-12-01', 0)[1];
		expect(days[0]).toBe('2026-12-06');
		const week = layWeek(days, [
			dated('s1', '2026-12-08'),
			dated('r3', '2026-12-09', '2026-12-10'),
			dated('r2', '2026-12-07', '2026-12-15'),
			dated('r1', '2026-12-01', '2026-12-08'),
			dated('s2', '2026-12-09', '2026-12-09', '09:30'),
			dated('out', '2026-12-13')
		]);
		expect(week.bars.map((b) => [b.row.id, b.from, b.to, b.line, b.begins, b.ends])).toEqual([
			['r1', 0, 2, 0, false, true],
			['r2', 1, 6, 1, true, false],
			['r3', 3, 4, 0, true, true],
			['s1', 2, 2, 2, true, true],
			['s2', 3, 3, 2, true, true]
		]);
		expect(week.bars.find((b) => b.row.id === 's2')?.time).toBe('09:30');
		expect(week.lines).toBe(3);
		expect(barsOn(week, 3).map((b) => b.row.id)).toEqual(['r3', 'r2', 's2']);
	});

	// Mutation: the order given kept among timed events, or a day without a time laid after the timed.
	it('lays a day by its hours, those without a time first in the order given', () => {
		const days = monthWeeks('2026-12-01', 0)[1];
		const at = (id: string, time?: string): Dated => dated(id, '2026-12-08', '2026-12-08', time);
		const week = layWeek(days, [at('late', '18:00'), at('b'), at('early', '09:30'), at('a')]);
		expect(barsOn(week, 2).map((b) => b.row.id)).toEqual(['b', 'a', 'early', 'late']);
	});

	// Mutation: *+N more* counting the lines shown, or a bar past the limit not counted on each of its days.
	it('counts what stands past the lines shown, day by day', () => {
		const days = monthWeeks('2026-12-01', 0)[1];
		const week = layWeek(days, [
			dated('r', '2026-12-07', '2026-12-08'),
			...Array.from({ length: 6 }, (_, i) => dated(`a${i}`, '2026-12-07')),
			...Array.from({ length: 4 }, (_, i) => dated(`b${i}`, '2026-12-08'))
		]);
		expect(hiddenOn(week, 1, 5)).toBe(2);
		expect(hiddenOn(week, 2, 5)).toBe(0);
		expect(hiddenOn(week, 0, 5)).toBe(0);
	});

	// Mutation: rows without a date not counted, rows out of the weeks shown laid, or a row laid twice in a week.
	it('lays a month and counts the rows without a date', () => {
		const weeks = monthWeeks('2026-12-01', 0);
		const laid = layMonth(weeks, [row('a', { date: '2026-12-30', end: '2027-01-05' }), row('b'), row('c', { date: '2027-03-01' }), row('d', { text: 'x' })], DUE);
		expect(laid.undated).toBe(2);
		expect(laid.weeks.map((w) => w.bars.map((b) => b.row.id))).toEqual([[], [], [], [], ['a']]);
		expect(laid.weeks[4].bars[0]).toMatchObject({ from: 3, to: 6, begins: true, ends: false });
	});

	// Mutation: the order drawn walking rows as given instead of week, day and line, or a range counted on each day.
	it('answers the rows in the order drawn, each once', () => {
		const weeks = monthWeeks('2026-12-01', 0);
		const laid = layMonth(
			weeks,
			[row('late', { date: '2026-12-20' }), row('long', { date: '2026-12-01', end: '2026-12-10' }), row('one', { date: '2026-12-01' })],
			DUE
		);
		expect(drawnOrder(laid.weeks)).toEqual(['long', 'one', 'late']);
	});

	// Mutation: a laying that compares every row with every other in a day (quadratic past a few thousand).
	it('lays ten thousand rows of one month within a generous bound', () => {
		const rows = Array.from({ length: 10_000 }, (_, i) =>
			row(`r${i}`, i % 10 === 0 ? { date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, end: '2026-12-29' } : { date: `2026-12-${String((i % 31) + 1).padStart(2, '0')}T10:00` })
		);
		const t0 = performance.now();
		const laid = layMonth(monthWeeks('2026-12-01', 1), rows, DUE);
		expect(performance.now() - t0).toBeLessThan(1000);
		expect(laid.weeks.reduce((n, w) => n + w.bars.length, 0)).toBeGreaterThan(10_000);
	});
});

describe('a date moved by whole days', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// Mutation: the end left where it was, the time dropped or moved, a month's or a year's end not crossed.
	it('moves a date and its end alike, times kept, across a year', () => {
		expect(moved({ date: '2026-12-31T23:30', end: '2027-01-02' }, 1)).toEqual({ date: '2027-01-01T23:30', end: '2027-01-03' });
		expect(moved({ date: '2027-03-01' }, -1)).toEqual({ date: '2027-02-28' });
		expect(moved({ date: '2026-12-10T09:00', end: '2026-12-08T18:00' }, 7)).toEqual({ date: '2026-12-17T09:00', end: '2026-12-15T18:00' });
	});

	// Mutation: days counted in milliseconds of the local clock, which a day of 23 or 25 hours shifts by an hour.
	it('counts days, not hours, through the change of the clocks', () => {
		vi.stubEnv('TZ', 'Europe/Berlin');
		expect(moved({ date: '2026-03-28T23:30' }, 1)).toEqual({ date: '2026-03-29T23:30' });
		expect(moved({ date: '2026-10-26T00:30' }, -1)).toEqual({ date: '2026-10-25T00:30' });
		expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
		expect(monthWeeks('2026-03-01', 1).flat()).toContain('2026-03-29');
		expect(new Set(monthWeeks('2026-03-01', 1).flat()).size).toBe(42);
	});
});
