// A database as a timeline (D-063, offidia's `timelineView`), worked out apart from its drawing: a row's days, the span
// drawn and the place looked at, the ticks of a scale, a span written back into values, and the walk of the keys. Days
// are `YYYY-MM-DD`, counted on the calendar as `calendar.ts` counts them; a bar covers whole days, its times kept out of
// its edges and kept in its values. Where the drawing needs arithmetic on days, a day is its number from 1970-01-01.

import * as m from '#lib/paraglide/messages.js';
import { addDays, addMonths, datedOf, daysBetween, monthOf, monthTitle, weekdayOf } from './calendar';
import { isComputed } from './types';
import type { Field, Row, TimelineScale, Value } from './types';
import { rowValue, sameValue } from './values';

/** A timeline's scales, from the narrowest: the stored ones and month, which is stored as none. */
export type Scale = TimelineScale | 'month';
export const SCALES: readonly Scale[] = ['day', 'week', 'month', 'quarter', 'year'];

/** offidia's scales (`TL_UNITS`): pixels a day, days of room around the rows, the most days drawn. */
export const SCALE_SIZES: Readonly<Record<Scale, { ppd: number; pad: number; max: number }>> = {
	day: { ppd: 36, pad: 21, max: 1500 },
	week: { ppd: 14, pad: 56, max: 5000 },
	month: { ppd: 5, pad: 150, max: 20000 },
	quarter: { ppd: 2, pad: 365, max: 40000 },
	year: { ppd: 0.7, pad: 1095, max: 90000 }
};

/** The scale a member sees: their own, else the view's, else month. */
export function scaleShown(own: Scale | null, stored: TimelineScale | undefined): Scale {
	return own ?? stored ?? 'month';
}

/** A scale this browser kept: one of `SCALES`, anything else none. */
export function readScale(raw: unknown): Scale | null {
	return SCALES.find((one) => one === raw) ?? null;
}

const EPOCH = '1970-01-01';

/** The number of `day`, in days from 1970-01-01. */
export function dayNumber(day: string): number {
	return daysBetween(EPOCH, day);
}

/** The day of number `n`. */
export function dayOfNumber(n: number): string {
	return addDays(EPOCH, n);
}

// ---- A row's days ------------------------------------------------------------------------------------------------------

/** A row's bar: its first and last day, and whether its end is its date's own (else it is `dateEnd`'s, or the day). */
export interface Span {
	row: Row;
	start: string;
	end: string;
	own: boolean;
}

/**
 * The days of `row` on a timeline laid by `field`, ending by `end` (the view's `dateEnd`): from the day of its date;
 * to its own end, else the day of `end`'s date, else the same day. Its own end before its start reads from the earlier
 * day (`datedOf`); `end`'s before its start is the start's day alone. Undefined: no date.
 */
export function spanOf(field: Field, end: Field | undefined, row: Row): Span | undefined {
	const dated = datedOf(field, row);
	if (dated === undefined) return undefined;
	const value = rowValue(field, row);
	if (value !== undefined && 'date' in value && value.end !== undefined) return { row, start: dated.start, end: dated.end, own: true };
	const other = end === undefined ? undefined : rowValue(end, row);
	const last = other !== undefined && 'date' in other ? other.date.slice(0, 10) : dated.start;
	return { row, start: dated.start, end: last < dated.start ? dated.start : last, own: false };
}

/** The property that keeps the bar of `span` still: its date worked out (a formula, a rollup, the time of making or
 * editing), or its end read from a second property worked out. Undefined: it moves. */
export function fixedBy(field: Field, end: Field | undefined, span: Span): Field | undefined {
	if (isComputed(field)) return field;
	return !span.own && end !== undefined && isComputed(end) ? end : undefined;
}

/** How a bar is taken: by its middle, moving it, or by its left or right edge, stretching it. */
export type Grip = 'move' | 'start' | 'end';

/** The days of `span` moved by `days` by `grip`: both edges, or one edge kept on its side of the other. */
export function moveSpan(span: { start: string; end: string }, grip: Grip, days: number): { start: string; end: string } {
	if (grip === 'move') return { start: addDays(span.start, days), end: addDays(span.end, days) };
	if (grip === 'start') {
		const start = addDays(span.start, days);
		return { start: start > span.end ? span.end : start, end: span.end };
	}
	const end = addDays(span.end, days);
	return { start: span.start, end: end < span.start ? span.start : end };
}

/** A stored date (`YYYY-MM-DD` with or without `THH:MM`) on `day`, its time kept. */
function onDay(stored: string, day: string): string {
	return day + stored.slice(10);
}

/**
 * What a bar of `row` moved or stretched to `start`..`end` writes (offidia's `tlSetSpan`): times kept; a range stays a
 * range, its end dropped only when it comes to the start's day and has no time; a single day stretched becomes a range,
 * unless `end` names the view's end property, which then takes the last day, written only when it held a date or the
 * bar spans more than a day. Each cell once, none that would not change; both in one step of the owner's.
 */
export function spanWrites(field: Field, end: Field | undefined, row: Row, start: string, last: string): Array<{ field: Field; value: Value | null }> {
	const value = rowValue(field, row);
	if (value === undefined || !('date' in value)) return [];
	const out: Array<{ field: Field; value: Value | null }> = [];
	const from = onDay(value.date, start);
	let next: { date: string; end?: string };
	if (value.end !== undefined) next = last > start || value.end.length > 10 ? { date: from, end: onDay(value.end, last) } : { date: from };
	else if (end === undefined && last > start) next = { date: from, end: last };
	else next = { date: from };
	if (!sameValue(value, next)) out.push({ field, value: next });
	if (end === undefined || value.end !== undefined) return out;
	const other = rowValue(end, row);
	const had = other !== undefined && 'date' in other;
	if (!had && last <= start) return out;
	const to = had ? { date: onDay(other.date, last) } : { date: last };
	if (!had || !sameValue(other, to)) out.push({ field: end, value: to });
	return out;
}

// ---- The span drawn ----------------------------------------------------------------------------------------------------

/** What the owner keeps of a timeline while the page stands: the day at the left edge of what is looked at (a fraction
 * of a day), and how far ‹ and › have lengthened the span. */
export interface Place {
	left?: number;
	from?: string;
	to?: string;
}

/** The span drawn: its first and last day, whole units of its scale, and their numbers. */
export interface Drawn {
	from: string;
	to: string;
	lo: number;
	hi: number;
}

/** The first day of the unit of `scale` that holds `day`: a week from the language's first day (`first`). */
export function unitOf(day: string, scale: Scale, first: 0 | 1): string {
	if (scale === 'day') return day;
	if (scale === 'week') return addDays(day, -weekdayOf(day, first));
	const month = monthOf(day);
	if (scale === 'month') return month;
	if (scale === 'year') return `${day.slice(0, 4)}-01-01`;
	return addMonths(month, -((Number(day.slice(5, 7)) - 1) % 3));
}

/** The first day of the unit after the one `start` begins. */
export function nextUnit(start: string, scale: Scale): string {
	if (scale === 'day') return addDays(start, 1);
	if (scale === 'week') return addDays(start, 7);
	return addMonths(start, scale === 'month' ? 1 : scale === 'quarter' ? 3 : 12);
}

/**
 * The span a timeline draws (offidia's): every row's days and today, with the scale's room on both sides and what ‹ ›
 * lengthened it by; past the scale's most days, as many around the place looked at (today when none), today and a week
 * on each side of it kept; widened to whole units of the scale.
 */
export function drawnSpan(spans: ReadonlyArray<{ start: string; end: string }>, today: string, scale: Scale, place: Place, first: 0 | 1): Drawn {
	const { pad, max } = SCALE_SIZES[scale];
	const now = dayNumber(today);
	let lo = now;
	let hi = now;
	for (const span of spans) {
		lo = Math.min(lo, dayNumber(span.start));
		hi = Math.max(hi, dayNumber(span.end));
	}
	if (place.from !== undefined) lo = Math.min(lo, dayNumber(place.from));
	if (place.to !== undefined) hi = Math.max(hi, dayNumber(place.to));
	lo -= pad;
	hi += pad;
	if (hi - lo > max) {
		const at = place.left === undefined ? now : Math.round(place.left);
		lo = Math.max(lo, at - max / 2);
		hi = Math.min(hi, lo + max);
		lo = Math.min(lo, now - 7);
		hi = Math.max(hi, now + 7);
	}
	const from = unitOf(dayOfNumber(Math.floor(lo)), scale, first);
	const to = addDays(nextUnit(unitOf(dayOfNumber(Math.ceil(hi)), scale, first), scale), -1);
	return { from, to, lo: dayNumber(from), hi: dayNumber(to) };
}

/** The place after ‹ (`dir` -1) or › (1) over `days` days looked at from `left`: 0.8 of them on; past the span drawn,
 * the span lengthened to hold them with its room (`from` or `to`). */
export function paged(drawn: Drawn, left: number, days: number, dir: -1 | 1, scale: Scale): Place {
	const next = left + dir * days * 0.8;
	if (next >= drawn.lo && next + days <= drawn.hi + 1) return { left: next };
	const { pad } = SCALE_SIZES[scale];
	return dir < 0 ? { left: next, from: dayOfNumber(Math.floor(next) + pad) } : { left: next, to: dayOfNumber(Math.ceil(next + days) - pad) };
}

/** The day at the left edge after the scale changes from `was` to `now` pixels a day, `width` pixels looked at: the
 * day in the middle stays in the middle. */
export function rescaled(left: number, width: number, was: number, now: number): number {
	return left + width / 2 / was - width / 2 / now;
}

/** The day at the left edge that puts `today` in the middle of `width` pixels. */
export function centred(today: string, width: number, ppd: number): number {
	return dayNumber(today) + 0.5 - width / 2 / ppd;
}

/** A bar's box on a track drawn from day `lo`: its left and width in pixels, at least 8 wide. */
export function barBox(span: { start: string; end: string }, lo: number, ppd: number): { left: number; width: number } {
	const start = dayNumber(span.start);
	return { left: (start - lo) * ppd, width: Math.max(8, (dayNumber(span.end) - start + 1) * ppd) };
}

// ---- The scale's labels ------------------------------------------------------------------------------------------------

/** One label of the scale: the unit from `day` to the day before `next`, and whether it holds today. */
export interface Tick {
	day: string;
	next: string;
	label: string;
	today: boolean;
}

/** The unit the upper line of labels counts in: months over days and weeks, years over months and quarters, none
 * over years. */
export function upperScale(scale: Scale): Scale | null {
	if (scale === 'day' || scale === 'week') return 'month';
	return scale === 'year' ? null : 'year';
}

/** A language's words for a year and a short month, made once: a span of decades labels hundreds of units. */
const formats = new Map<string, { year: Intl.NumberFormat; month: Intl.DateTimeFormat }>();

function formatsOf(locale: string): { year: Intl.NumberFormat; month: Intl.DateTimeFormat } {
	let made = formats.get(locale);
	if (made === undefined) {
		made = { year: new Intl.NumberFormat(locale, { useGrouping: false }), month: new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }) };
		formats.set(locale, made);
	}
	return made;
}

/** The words of one label of `scale` for the unit beginning `day`, in `locale`. */
function labelOf(day: string, scale: Scale, locale: string, upper: boolean): string {
	const year = Number(day.slice(0, 4));
	const month = Number(day.slice(5, 7));
	if (upper) return scale === 'month' ? monthTitle(day, locale) : formatsOf(locale).year.format(year);
	if (scale === 'day' || scale === 'week') return String(Number(day.slice(8)));
	if (scale === 'month') return formatsOf(locale).month.format(new Date(Date.UTC(year, month - 1, 1)));
	if (scale === 'quarter') return m.db_tl_quarter({ q: Math.floor((month - 1) / 3) + 1 });
	return formatsOf(locale).year.format(year);
}

/** The units of `scale` over `drawn`, each with its label in `locale`; the upper line's first unit may begin before the
 * span drawn. */
function unitsOver(drawn: Drawn, scale: Scale, first: 0 | 1, locale: string, today: string, upper: boolean): Tick[] {
	const out: Tick[] = [];
	for (let day = unitOf(drawn.from, scale, first); day <= drawn.to; ) {
		const next = nextUnit(day, scale);
		out.push({ day, next, label: labelOf(day, scale, locale, upper), today: today >= day && today < next });
		day = next;
	}
	return out;
}

/** The two lines of labels over `drawn` at `scale`: the upper one in larger units (`upperScale`), the lower one a unit
 * of the scale each. */
export function scaleTicks(drawn: Drawn, scale: Scale, first: 0 | 1, locale: string, today: string): { upper: Tick[]; lower: Tick[] } {
	const up = upperScale(scale);
	return {
		upper: up === null ? [] : unitsOver(drawn, up, first, locale, today, true),
		lower: unitsOver(drawn, scale, first, locale, today, false)
	};
}

// ---- The keys ----------------------------------------------------------------------------------------------------------

/** What a key on a cell of the timeline's grid does: go to another cell, move or stretch the bar a day, open the row,
 * edit the cell. */
export type KeyAct =
	| { kind: 'go'; line: number; col: number }
	| { kind: 'shift'; grip: Grip; days: number }
	| { kind: 'open' }
	| { kind: 'edit' };

/** The grid as the keys walk it: its lines, the columns of a row's line (the side's cells, then the track), and the
 * lines a page is. Any other line is one cell. */
export interface KeyGrid {
	lines: number;
	rowLine(line: number): boolean;
	cols: number;
	page: number;
}

/**
 * The key `key` on cell `col` of line `line`: ↑ ↓ Home End PageUp PageDown walk the lines, keeping the column; ← → the
 * cells of a row; Enter on the track opens its row, on a side cell or F2 edits it; Alt+← → moves the bar a day,
 * Alt+Shift+← → its end. Null: not the timeline's.
 */
export function timelineKey(grid: KeyGrid, line: number, col: number, key: { key: string; alt: boolean; shift: boolean; ctrl: boolean }): KeyAct | null {
	if (key.ctrl) return null;
	const track = grid.cols - 1;
	const row = grid.rowLine(line);
	const arrow = key.key === 'ArrowLeft' ? -1 : key.key === 'ArrowRight' ? 1 : 0;
	if (key.alt) return row && arrow !== 0 && col === track ? { kind: 'shift', grip: key.shift ? 'end' : 'move', days: arrow } : null;
	if (key.shift) return null;
	const last = grid.lines - 1;
	const go = (to: number, c = col): KeyAct => ({ kind: 'go', line: Math.max(0, Math.min(last, to)), col: c });
	switch (key.key) {
		case 'ArrowUp':
			return go(line - 1);
		case 'ArrowDown':
			return go(line + 1);
		case 'Home':
			return go(0);
		case 'End':
			return go(last);
		case 'PageUp':
			return go(line - grid.page);
		case 'PageDown':
			return go(line + grid.page);
		case 'ArrowLeft':
		case 'ArrowRight':
			return row ? go(line, Math.max(0, Math.min(track, col + arrow))) : null;
		case 'Enter':
			return row ? (col === track ? { kind: 'open' } : { kind: 'edit' }) : null;
		case 'F2':
			return row && col < track ? { kind: 'edit' } : null;
		default:
			return null;
	}
}
