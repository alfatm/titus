// A database as a calendar (D-053's second wave, offidia's `calendarView`), worked out apart from its drawing: the weeks
// of a month, the rows laid in them, and a date value moved by whole days. Days are `YYYY-MM-DD`, a stored date's own
// words (D-044): wall clocks, the same day for every member wherever they are, so every step here counts days on the
// calendar and never milliseconds, which a change of the clocks would shift by an hour. The date picker's month shares
// the same arithmetic.

import type { Field, Row } from './types';
import { rowValue } from './values';

/** The day a week starts on in `locale`: Sunday (0) in English, Monday (1) in any other language. */
export function firstWeekday(locale: string): 0 | 1 {
	return locale.startsWith('en') ? 0 : 1;
}

/** `YYYY-MM-DD` of a UTC moment's fields. */
function dayOfUtc(at: Date): string {
	return at.toISOString().slice(0, 10);
}

/** A day as a UTC moment at its midnight: a calendar's day, out of every time zone's reach. */
export function utcOf(day: string): Date {
	const [y, mo, d] = day.split('-').map(Number);
	return new Date(Date.UTC(y, mo - 1, d));
}

/** `day` moved by `n` days. */
export function addDays(day: string, n: number): string {
	const at = utcOf(day);
	return dayOfUtc(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + n)));
}

/** `day` moved by `n` months, kept within the month it lands in (31 January and one month: the last of February). */
export function addMonths(day: string, n: number): string {
	const at = utcOf(day);
	const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + n + 1, 0)).getUTCDate();
	return dayOfUtc(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + n, Math.min(at.getUTCDate(), last))));
}

/** How many days `to` stands after `from`; negative before. */
export function daysBetween(from: string, to: string): number {
	return Math.round((utcOf(to).getTime() - utcOf(from).getTime()) / 86_400_000);
}

/** The reader's day of the moment `now`, in this browser's time zone. */
export function todayOf(now: Date): string {
	return dayOfUtc(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
}

/** The reader's minute of the moment `now` as a date with a time stores it (`YYYY-MM-DDTHH:MM`). */
export function nowOf(now: Date): string {
	const two = (n: number): string => String(n).padStart(2, '0');
	return `${todayOf(now)}T${two(now.getHours())}:${two(now.getMinutes())}`;
}

/** The first day of the month that holds `day`. */
export function monthOf(day: string): string {
	return `${day.slice(0, 7)}-01`;
}

/** The day of the week of `day` counted from the week's first day (0 to 6). */
export function weekdayOf(day: string, first: 0 | 1): number {
	return (utcOf(day).getUTCDay() - first + 7) % 7;
}

/**
 * The weeks shown for the month that holds `month`, seven days each from the week's first day: from the week that
 * holds the month's first day to the one that holds its last, or `count` weeks from the first.
 */
export function monthWeeks(month: string, first: 0 | 1, count?: number): string[][] {
	const start = monthOf(month);
	const from = addDays(start, -weekdayOf(start, first));
	const last = addDays(addMonths(start, 1), -1);
	const n = count ?? Math.ceil((daysBetween(from, last) + 1) / 7);
	return Array.from({ length: n }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(from, w * 7 + d)));
}

/** The names of the days of the week in `locale`, from the week's first day: short and whole. */
export function weekdayNames(locale: string, first: 0 | 1): Array<{ short: string; long: string }> {
	const fmt = (weekday: 'short' | 'long'): Intl.DateTimeFormat => new Intl.DateTimeFormat(locale, { weekday, timeZone: 'UTC' });
	return Array.from({ length: 7 }, (_, i) => {
		const at = new Date(Date.UTC(2023, 0, 1 + ((first + i) % 7))); // 2023-01-01 was a Sunday
		return { short: fmt('short').format(at), long: fmt('long').format(at) };
	});
}

/** The month that holds `month` as a heading in `locale`, its first letter a capital: `December 2026`, `Декабрь 2026 г.`. */
export function monthTitle(month: string, locale: string): string {
	const words = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utcOf(monthOf(month)));
	return words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
}

/** The day a row made from the bar takes: today when the month shown holds it, else the month's first day. */
export function dayForNew(month: string, today: string): string {
	return monthOf(today) === monthOf(month) ? today : monthOf(month);
}

// ---- The rows in the weeks -------------------------------------------------------------------------------------------

/** A row's days in a calendar: its first and last day, its time when it has one. */
export interface Dated {
	row: Row;
	start: string;
	end: string;
	/** `HH:MM` of the first day, when the value has a time. */
	time?: string;
}

/**
 * The days of `row` by `field`, a date property: its value as the type reads it (`rowValue`), the times kept out of
 * the day. A range whose end stands before its start is read from the earlier day, its time with it. Undefined: no date.
 */
export function datedOf(field: Field, row: Row): Dated | undefined {
	const value = rowValue(field, row);
	if (value === undefined || !('date' in value)) return undefined;
	const [a, b] = value.end !== undefined && value.end < value.date ? [value.end, value.date] : [value.date, value.end ?? value.date];
	const out: Dated = { row, start: a.slice(0, 10), end: b.slice(0, 10) };
	if (a.length > 10) out.time = a.slice(11, 16);
	return out;
}

/** A row's bar in one week: the days it covers there (0 to 6), its line, whether it begins and ends within the week. */
export interface Bar {
	row: Row;
	from: number;
	to: number;
	line: number;
	begins: boolean;
	ends: boolean;
	time?: string;
	/** The row's whole value spans more than one day. */
	range: boolean;
}

/** A week laid: its days, its bars in the order they were laid, and how many lines they take. */
export interface Week {
	days: string[];
	bars: Bar[];
	lines: number;
}

/**
 * The rows of `dated` laid in the week `days`: one bar a row, cut at the week's edges; the ranges first, those begun
 * earlier before those begun later and the longer before the shorter, then the single days: those without a time in
 * the order given, then the timed by their hour. Each bar takes the first line free along all its days, so a range
 * keeps one line through its week.
 */
export function layWeek(days: readonly string[], dated: readonly Dated[]): Week {
	const first = days[0];
	const last = days[days.length - 1];
	const ranges: Dated[] = [];
	const singles: Dated[] = [];
	for (const one of dated) {
		if (one.end < first || one.start > last) continue;
		if (one.start === one.end) singles.push(one);
		else ranges.push(one);
	}
	ranges.sort((a, b) => (a.start !== b.start ? (a.start < b.start ? -1 : 1) : a.end === b.end ? 0 : a.end > b.end ? -1 : 1));
	singles.sort((a, b) => ((a.time ?? '') === (b.time ?? '') ? 0 : (a.time ?? '') < (b.time ?? '') ? -1 : 1));
	const taken: boolean[][] = days.map(() => []);
	/** The lowest line that may still be free on each day: lines below it are taken. */
	const low = days.map(() => 0);
	let lines = 0;
	const bars: Bar[] = [];
	for (const one of [...ranges, ...singles]) {
		const from = one.start < first ? 0 : daysBetween(first, one.start);
		const to = one.end > last ? days.length - 1 : daysBetween(first, one.end);
		let line = Math.max(...low.slice(from, to + 1));
		while (taken.slice(from, to + 1).some((day) => day[line] === true)) line++;
		for (let d = from; d <= to; d++) {
			taken[d][line] = true;
			while (taken[d][low[d]] === true) low[d]++;
		}
		lines = Math.max(lines, line + 1);
		const bar: Bar = { row: one.row, from, to, line, begins: one.start >= first, ends: one.end <= last, range: one.start !== one.end };
		if (one.time !== undefined) bar.time = one.time;
		bars.push(bar);
	}
	return { days: [...days], bars, lines };
}

/** The weeks `weeks` with `rows` laid in them by the date property `field`, and how many rows hold no date. */
export function layMonth(weeks: readonly (readonly string[])[], rows: readonly Row[], field: Field): { weeks: Week[]; undated: number } {
	const dated: Dated[] = [];
	let undated = 0;
	for (const row of rows) {
		const one = datedOf(field, row);
		if (one === undefined) undated++;
		else dated.push(one);
	}
	const first = weeks[0]?.[0] ?? '';
	const last = weeks[weeks.length - 1]?.[6] ?? '';
	const shown = dated.filter((one) => one.end >= first && one.start <= last);
	return { weeks: weeks.map((days) => layWeek(days, shown)), undated };
}

/** The bars over day `d` (0 to 6) of `week`, by their line. */
export function barsOn(week: Week, d: number): Bar[] {
	return week.bars.filter((bar) => bar.from <= d && bar.to >= d).sort((a, b) => a.line - b.line);
}

/** How many bars over day `d` of `week` stand on a line at or past `limit`: what *+N more* counts. */
export function hiddenOn(week: Week, d: number, limit: number): number {
	let n = 0;
	for (const bar of week.bars) if (bar.from <= d && bar.to >= d && bar.line >= limit) n++;
	return n;
}

/** The rows drawn in `weeks`, in the order drawn: week by week, day by day, line by line, each row once. */
export function drawnOrder(weeks: readonly Week[]): string[] {
	const seen = new Set<string>();
	for (const week of weeks) {
		for (let d = 0; d < week.days.length; d++) {
			for (const bar of barsOn(week, d)) seen.add(bar.row.id);
		}
	}
	return [...seen];
}

// ---- A date moved ------------------------------------------------------------------------------------------------------

/** A stored date (`YYYY-MM-DD` with or without `THH:MM`) moved by `days` days, its time kept. */
function shifted(date: string, days: number): string {
	return addDays(date.slice(0, 10), days) + date.slice(10);
}

/** A date value moved by whole days: its start and its end alike, their times kept, so a range keeps its length. */
export function moved(value: { date: string; end?: string }, days: number): { date: string; end?: string } {
	const out: { date: string; end?: string } = { date: shifted(value.date, days) };
	if (value.end !== undefined) out.end = shifted(value.end, days);
	return out;
}
