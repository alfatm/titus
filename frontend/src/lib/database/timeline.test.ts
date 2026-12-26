/**
 * A database as a timeline, apart from its drawing: a row's days by each source of its end, a span written back into
 * values, the span drawn and its cap, ‹ › and the place kept through a scale's change, the ticks of every scale over a
 * year's turn, and the walk of the keys. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import {
	barBox,
	centred,
	dayNumber,
	dayOfNumber,
	drawnSpan,
	fixedBy,
	moveSpan,
	paged,
	readScale,
	rescaled,
	scaleShown,
	scaleTicks,
	spanOf,
	spanWrites,
	timelineKey
} from './timeline';
import type { Drawn, KeyGrid, Scale } from './timeline';
import type { Field, Row, Value } from './types';

const START: Field = { id: 'start', name: 'Start', type: 'date', options: [] };
const END: Field = { id: 'end', name: 'End', type: 'date', options: [] };
const WORKED: Field = { id: 'w', name: 'Worked', type: 'date', options: [], computed: true };

function row(values: Record<string, Value>): Row {
	return {
		id: 'r',
		title: 'R',
		icon: null,
		position: 'a',
		createdBy: '',
		createdAt: '',
		editedBy: '',
		editedAt: '',
		number: null,
		values: new Map(Object.entries(values))
	};
}

/** What `spanWrites` hands, by property id. */
function writes(r: Row, end: Field | undefined, start: string, last: string): Array<[string, Value | null]> {
	return spanWrites(START, end, r, start, last).map((one) => [one.field.id, one.value]);
}

describe('a row on a timeline', () => {
	// Mutation: the end taken from `dateEnd` over the date's own, its time kept in the day, an own end before the start
	// not read from the earlier day, `dateEnd` before the start kept, or a row without a date drawn.
	it('spans from its date to its own end, else the end property, else the same day', () => {
		const own = row({ start: { date: '2026-12-03T09:00', end: '2026-12-05T18:00' }, end: { date: '2026-12-20' } });
		expect(spanOf(START, END, own)).toMatchObject({ start: '2026-12-03', end: '2026-12-05', own: true });
		const reversed = row({ start: { date: '2026-12-09', end: '2026-12-07' } });
		expect(spanOf(START, undefined, reversed)).toMatchObject({ start: '2026-12-07', end: '2026-12-09', own: true });
		const byEnd = row({ start: { date: '2026-12-03' }, end: { date: '2026-12-10T08:00' } });
		expect(spanOf(START, END, byEnd)).toMatchObject({ start: '2026-12-03', end: '2026-12-10', own: false });
		const endBefore = row({ start: { date: '2026-12-03' }, end: { date: '2026-11-30' } });
		expect(spanOf(START, END, endBefore)).toMatchObject({ start: '2026-12-03', end: '2026-12-03' });
		expect(spanOf(START, END, row({ start: { date: '2026-12-03' } }))).toMatchObject({ start: '2026-12-03', end: '2026-12-03' });
		expect(spanOf(START, END, row({ end: { date: '2026-12-03' } }))).toBeUndefined();
	});

	// Mutation: a worked-out date allowed to move, a worked-out end property keeping still a bar whose end is its own.
	it('stands still where a date it would write is worked out', () => {
		const byEnd = row({ start: { date: '2026-12-03' } });
		const span = spanOf(START, WORKED, byEnd);
		expect(span !== undefined && fixedBy(START, WORKED, span)?.id).toBe('w');
		const own = row({ start: { date: '2026-12-03', end: '2026-12-04' } });
		const ownSpan = spanOf(START, WORKED, own);
		expect(ownSpan !== undefined && fixedBy(START, WORKED, ownSpan)).toBeUndefined();
		const worked = row({ w: { date: '2026-12-03' } });
		const workedSpan = spanOf(WORKED, undefined, worked);
		expect(workedSpan !== undefined && fixedBy(WORKED, undefined, workedSpan)?.id).toBe('w');
	});

	// Mutation: an edge stretched past the other, or a move changing the length.
	it('moves both edges, or stretches one never past the other', () => {
		const span = { start: '2026-12-03', end: '2026-12-05' };
		expect(moveSpan(span, 'move', 30)).toEqual({ start: '2027-01-02', end: '2027-01-04' });
		expect(moveSpan(span, 'start', 5)).toEqual({ start: '2026-12-05', end: '2026-12-05' });
		expect(moveSpan(span, 'end', -9)).toEqual({ start: '2026-12-03', end: '2026-12-03' });
		expect(moveSpan(span, 'end', 2)).toEqual({ start: '2026-12-03', end: '2026-12-07' });
	});
});

describe('a span written back', () => {
	// Mutation: a moved range's times dropped, its end not moved with it, or a cell written that would not change.
	it('moves a range with its times', () => {
		const r = row({ start: { date: '2026-12-03T09:00', end: '2026-12-05T18:00' } });
		expect(writes(r, undefined, '2026-12-10', '2026-12-12')).toEqual([['start', { date: '2026-12-10T09:00', end: '2026-12-12T18:00' }]]);
		expect(writes(r, undefined, '2026-12-03', '2026-12-05')).toEqual([]);
	});

	// Mutation: a single day stretched kept a single day, or a range squeezed to one day without a time kept its end
	// (offidia drops it), or one with a time losing its end.
	it('makes a stretched day a range, and a range of one day without a time a day', () => {
		expect(writes(row({ start: { date: '2026-12-03' } }), undefined, '2026-12-03', '2026-12-06')).toEqual([['start', { date: '2026-12-03', end: '2026-12-06' }]]);
		expect(writes(row({ start: { date: '2026-12-03', end: '2026-12-06' } }), undefined, '2026-12-03', '2026-12-03')).toEqual([['start', { date: '2026-12-03' }]]);
		expect(writes(row({ start: { date: '2026-12-03', end: '2026-12-06T10:00' } }), undefined, '2026-12-03', '2026-12-03')).toEqual([
			['start', { date: '2026-12-03', end: '2026-12-03T10:00' }]
		]);
	});

	// Mutation: with an end property the date made a range, the end property left empty when stretched, written while
	// empty for a bar of one day, its time dropped, or both cells handed apart.
	it('writes the end into the end property, empty and held while the bar is one day', () => {
		const empty = row({ start: { date: '2026-12-03T09:00' } });
		expect(writes(empty, END, '2026-12-04', '2026-12-04')).toEqual([['start', { date: '2026-12-04T09:00' }]]);
		expect(writes(empty, END, '2026-12-03', '2026-12-08')).toEqual([['end', { date: '2026-12-08' }]]);
		const held = row({ start: { date: '2026-12-03' }, end: { date: '2026-12-05T17:00' } });
		expect(writes(held, END, '2026-12-13', '2026-12-15')).toEqual([
			['start', { date: '2026-12-13' }],
			['end', { date: '2026-12-15T17:00' }]
		]);
		const own = row({ start: { date: '2026-12-03', end: '2026-12-05' }, end: { date: '2026-12-30' } });
		expect(writes(own, END, '2026-12-04', '2026-12-06')).toEqual([['start', { date: '2026-12-04', end: '2026-12-06' }]]);
	});
});

describe('the span drawn', () => {
	// Mutation: today left out, the room on each side dropped, the edges not whole units, or ‹ ›'s lengthening ignored.
	it('holds every row and today with its room, in whole units', () => {
		const spans = [{ start: '2026-11-10', end: '2026-11-12' }, { start: '2027-02-01', end: '2027-02-20' }];
		expect(drawnSpan(spans, '2026-12-25', 'month', {}, 0)).toMatchObject({ from: '2026-06-01', to: '2027-07-31' });
		expect(drawnSpan([], '2026-12-25', 'day', {}, 1)).toMatchObject({ from: '2026-12-04', to: '2027-01-15' });
		expect(drawnSpan([], '2026-12-25', 'week', {}, 1)).toMatchObject({ from: '2026-10-26', to: '2027-02-21' });
		expect(drawnSpan([], '2026-12-25', 'day', { from: '2026-10-01', to: '2027-03-01' }, 0)).toMatchObject({ from: '2026-09-10', to: '2027-03-22' });
	});

	// Mutation: the cap not applied, centred elsewhere than the place looked at, or today pushed out of it.
	it("draws at most the scale's days around the place looked at, today kept", () => {
		const far = [{ start: '2000-01-01', end: '2000-01-02' }, { start: '2040-01-01', end: '2040-01-02' }];
		const one = drawnSpan(far, '2026-12-25', 'day', {}, 0);
		expect(one.hi - one.lo).toBeLessThanOrEqual(1500 + 2);
		expect(one.lo).toBeLessThanOrEqual(dayNumber('2026-12-25') - 7);
		const there = drawnSpan(far, '2026-12-25', 'day', { left: dayNumber('2035-06-01') }, 0);
		expect(there.lo).toBeLessThanOrEqual(dayNumber('2026-12-18'));
		expect(there.hi).toBeGreaterThan(dayNumber('2028-06-01'));
		expect(there.hi - one.hi).toBeGreaterThan(0);
		const year = drawnSpan(far, '2026-12-25', 'year', {}, 0);
		expect([year.from, year.to]).toEqual(['1997-01-01', '2043-12-31']);
	});

	// Mutation: ‹ › stepping a whole width, lengthening the span when it holds the step, or not when it does not.
	it('pages by 0.8 of the width, lengthening the span past its edge', () => {
		const drawn: Drawn = { from: '2026-12-01', to: '2026-12-31', lo: dayNumber('2026-12-01'), hi: dayNumber('2026-12-31') };
		const left = dayNumber('2026-12-10');
		expect(paged(drawn, left, 10, 1, 'day')).toEqual({ left: left + 8 });
		expect(paged(drawn, left, 10, -1, 'day')).toEqual({ left: left - 8 });
		const early = dayNumber('2026-12-05');
		expect(paged(drawn, early, 10, -1, 'day')).toEqual({ left: early - 8, from: dayOfNumber(early - 8 + 21) });
		expect(paged(drawn, dayNumber('2026-12-20'), 10, 1, 'day')).toEqual({ left: dayNumber('2026-12-28'), to: dayOfNumber(dayNumber('2027-01-07') - 21) });
	});

	// Mutation: a change of scale keeping the left edge instead of the middle, today not centred, or a bar's box off by a
	// day or narrower than 8.
	it('keeps the middle through a change of scale, centres today, and boxes a bar', () => {
		const left = 100;
		const next = rescaled(left, 360, 36, 5);
		expect(next + 360 / 2 / 5).toBeCloseTo(left + 360 / 2 / 36);
		expect(centred('1970-01-11', 100, 5)).toBe(10 + 0.5 - 10);
		const lo = dayNumber('2026-12-01');
		expect(barBox({ start: '2026-12-03', end: '2026-12-05' }, lo, 36)).toEqual({ left: 72, width: 108 });
		expect(barBox({ start: '2026-12-03', end: '2026-12-03' }, lo, 0.7)).toEqual({ left: 1.4, width: 8 });
	});

	// Mutation: a member's own scale not over the view's, month not the default, or a kept word of no scale taken.
	it("shows the member's scale, else the view's, else month", () => {
		expect(scaleShown('day', 'year')).toBe('day');
		expect(scaleShown(null, 'year')).toBe('year');
		expect(scaleShown(null, undefined)).toBe('month');
		expect([readScale('quarter'), readScale('decade'), readScale(null)]).toEqual(['quarter', null, null]);
	});
});

describe('the ticks of a scale', () => {
	const span = (from: string, to: string): Drawn => ({ from, to, lo: dayNumber(from), hi: dayNumber(to) });
	const ticks = (scale: Scale, from: string, to: string, first: 0 | 1 = 1) => scaleTicks(span(from, to), scale, first, 'en', '2027-01-01');

	// Mutation: a unit's edge off by one across the year's turn, the wrong upper unit, a week not from the language's
	// first day, a quarter's number off, or today not marked.
	it("counts every scale over the year's turn", () => {
		const day = ticks('day', '2026-12-30', '2027-01-02');
		expect(day.lower.map((t) => [t.day, t.label, t.today])).toEqual([
			['2026-12-30', '30', false],
			['2026-12-31', '31', false],
			['2027-01-01', '1', true],
			['2027-01-02', '2', false]
		]);
		expect(day.upper.map((t) => [t.day, t.next, t.label])).toEqual([
			['2026-12-01', '2027-01-01', 'December 2026'],
			['2027-01-01', '2027-02-01', 'January 2027']
		]);
		expect(ticks('week', '2026-12-28', '2027-01-10').lower.map((t) => [t.day, t.next])).toEqual([
			['2026-12-28', '2027-01-04'],
			['2027-01-04', '2027-01-11']
		]);
		expect(ticks('week', '2026-12-27', '2027-01-09', 0).lower.map((t) => t.day)).toEqual(['2026-12-27', '2027-01-03']);
		const month = ticks('month', '2026-11-01', '2027-01-31');
		expect(month.lower.map((t) => t.label)).toEqual(['Nov', 'Dec', 'Jan']);
		expect(month.upper.map((t) => t.label)).toEqual(['2026', '2027']);
		const quarter = ticks('quarter', '2026-07-01', '2027-03-31');
		expect(quarter.lower.map((t) => [t.day, t.label, t.today])).toEqual([
			['2026-07-01', 'Q3', false],
			['2026-10-01', 'Q4', false],
			['2027-01-01', 'Q1', true]
		]);
		const year = ticks('year', '2026-01-01', '2027-12-31');
		expect(year.lower.map((t) => [t.day, t.next, t.label])).toEqual([
			['2026-01-01', '2027-01-01', '2026'],
			['2027-01-01', '2028-01-01', '2027']
		]);
		expect(year.upper).toEqual([]);
	});
});

describe('the keys', () => {
	const grid: KeyGrid = { lines: 5, rowLine: (line) => line !== 0 && line !== 4, cols: 3, page: 2 };
	const press = (line: number, col: number, key: string, more: { alt?: boolean; shift?: boolean; ctrl?: boolean } = {}) =>
		timelineKey(grid, line, col, { key, alt: more.alt ?? false, shift: more.shift ?? false, ctrl: more.ctrl ?? false });

	// Mutation: the column lost going up and down, the walk past the ends, ← → on a heading, Enter on the track editing,
	// Alt+arrows on a side cell moving the bar, Alt+Shift moving the whole bar, or Ctrl taken.
	it('walks the lines and cells, opens on the track, edits a side cell, and moves or stretches the bar', () => {
		expect(press(2, 2, 'ArrowUp')).toEqual({ kind: 'go', line: 1, col: 2 });
		expect(press(0, 2, 'ArrowUp')).toEqual({ kind: 'go', line: 0, col: 2 });
		expect(press(3, 1, 'PageDown')).toEqual({ kind: 'go', line: 4, col: 1 });
		expect(press(2, 2, 'ArrowLeft')).toEqual({ kind: 'go', line: 2, col: 1 });
		expect(press(2, 2, 'ArrowRight')).toEqual({ kind: 'go', line: 2, col: 2 });
		expect(press(0, 0, 'ArrowRight')).toBeNull();
		expect(press(2, 2, 'Enter')).toEqual({ kind: 'open' });
		expect(press(2, 0, 'Enter')).toEqual({ kind: 'edit' });
		expect(press(2, 1, 'F2')).toEqual({ kind: 'edit' });
		expect(press(2, 2, 'ArrowRight', { alt: true })).toEqual({ kind: 'shift', grip: 'move', days: 1 });
		expect(press(2, 2, 'ArrowLeft', { alt: true, shift: true })).toEqual({ kind: 'shift', grip: 'end', days: -1 });
		expect(press(2, 0, 'ArrowLeft', { alt: true })).toBeNull();
		expect(press(2, 2, 'ArrowUp', { ctrl: true })).toBeNull();
	});
});
