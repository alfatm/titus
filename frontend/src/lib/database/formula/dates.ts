// Dates in a formula (D-057) are wall clocks, as a date value stores them (D-044): `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`.
// Their arithmetic runs on UTC fields, so no time zone and no summer time moves an hour; only `now()` and `today()`
// read the reader's own clock. A result whose year `validDate` does not take is no date.

import { validDate } from '#lib/editor/model/date';

/** The units a date moves by, as a formula names them. */
export type Unit = 'years' | 'quarters' | 'months' | 'weeks' | 'days' | 'hours' | 'minutes';

const UNITS: ReadonlyMap<string, Unit> = new Map(
	(['years', 'quarters', 'months', 'weeks', 'days', 'hours', 'minutes'] as const).flatMap((unit) => [
		[unit, unit],
		[unit.slice(0, -1), unit]
	])
);

/** The unit `word` names, plural or singular, in any case; undefined for another word. */
export function unitOf(word: string): Unit | undefined {
	return UNITS.get(word.trim().toLowerCase());
}

/** The words a unit is named by, for a fault to list. */
export const UNIT_WORDS: readonly Unit[] = ['years', 'quarters', 'months', 'weeks', 'days', 'hours', 'minutes'];

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** A stored date's wall clock as milliseconds of its UTC fields. */
export function msOf(date: string): number {
	const y = Number(date.slice(0, 4));
	const m = Number(date.slice(5, 7));
	const d = Number(date.slice(8, 10));
	const timed = date.length > 10;
	return Date.UTC(y, m - 1, d, timed ? Number(date.slice(11, 13)) : 0, timed ? Number(date.slice(14, 16)) : 0);
}

/** The stored form of a wall clock given as milliseconds of UTC fields, with its time or without; null when the year
 * is one `validDate` does not take, or the moment is none. */
export function dateOfMs(ms: number, timed: boolean): string | null {
	if (!Number.isFinite(ms)) return null;
	const at = new Date(ms);
	const day = `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
	const out = timed ? `${day}T${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}` : day;
	return validDate(out) ?? null;
}

/** The reader's own wall clock at `now`, to the minute. */
export function wallOf(now: Date): string | null {
	return dateOfMs(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes()), true);
}

/** The reader's own day at `now`. */
export function dayOf(now: Date): string | null {
	return dateOfMs(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()), false);
}

/** Milliseconds of `ms` moved by `n` whole months, the day of month kept where the month has it, else its last. */
function plusMonths(ms: number, n: number): number {
	const at = new Date(ms);
	const total = at.getUTCFullYear() * 12 + at.getUTCMonth() + n;
	const y = Math.floor(total / 12);
	const m = total - y * 12;
	const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
	return Date.UTC(y, m, Math.min(at.getUTCDate(), last), at.getUTCHours(), at.getUTCMinutes());
}

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;

/** `date` moved by `n` units: whole years, quarters, months, weeks and days move the calendar, hours and minutes the
 * clock, and give a day with no time one. Null when it leaves the years a date may have. */
export function addTo(date: string, n: number, unit: Unit): string | null {
	// a count no calendar holds would lose its digits in the arithmetic below
	if (!Number.isFinite(n) || Math.abs(n) > 1e7) return null;
	const ms = msOf(date);
	const timed = date.length > 10 || unit === 'hours' || unit === 'minutes';
	const whole = Math.trunc(n);
	switch (unit) {
		case 'years':
			return dateOfMs(plusMonths(ms, whole * 12), timed);
		case 'quarters':
			return dateOfMs(plusMonths(ms, whole * 3), timed);
		case 'months':
			return dateOfMs(plusMonths(ms, whole), timed);
		case 'weeks':
			return dateOfMs(ms + whole * 7 * DAY, timed);
		case 'days':
			return dateOfMs(ms + whole * DAY, timed);
		case 'hours':
			return dateOfMs(ms + Math.trunc(n * 60) * MINUTE, timed);
		case 'minutes':
			return dateOfMs(ms + whole * MINUTE, timed);
	}
}

/** Whole months from `from` to the later `to`. */
function monthsUpTo(from: number, to: number): number {
	const a = new Date(from);
	const b = new Date(to);
	let m = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
	if (m > 0 && plusMonths(from, m) > to) m--;
	return m;
}

/** `a` − `b` in whole units, cut toward zero; the same count either way round, its sign telling which is later. */
export function between(a: string, b: string, unit: Unit): number {
	const x = msOf(a);
	const y = msOf(b);
	const sign = x < y ? -1 : 1;
	const [from, to] = x < y ? [x, y] : [y, x];
	let count: number;
	switch (unit) {
		case 'years':
			count = Math.floor(monthsUpTo(from, to) / 12);
			break;
		case 'quarters':
			count = Math.floor(monthsUpTo(from, to) / 3);
			break;
		case 'months':
			count = monthsUpTo(from, to);
			break;
		case 'weeks':
			count = Math.floor((to - from) / (7 * DAY));
			break;
		case 'days':
			count = Math.floor((to - from) / DAY);
			break;
		case 'hours':
			count = Math.floor((to - from) / (60 * MINUTE));
			break;
		case 'minutes':
			count = Math.floor((to - from) / MINUTE);
			break;
	}
	return count === 0 ? 0 : sign * count;
}

/** The parts of a date a formula reads. */
export type DatePart = 'year' | 'month' | 'date' | 'day' | 'hour' | 'minute';

/** One part of `date`: `day` is 1 (Monday) to 7 (Sunday), as Notion counts it. */
export function partOf(date: string, which: DatePart): number {
	const at = new Date(msOf(date));
	switch (which) {
		case 'year':
			return at.getUTCFullYear();
		case 'month':
			return at.getUTCMonth() + 1;
		case 'date':
			return at.getUTCDate();
		case 'day':
			return ((at.getUTCDay() + 6) % 7) + 1;
		case 'hour':
			return at.getUTCHours();
		case 'minute':
			return at.getUTCMinutes();
	}
}

const namers = new Map<string, Intl.DateTimeFormat>();

/** One name of a UTC moment's fields in `locale` (a month's, a weekday's), its formatter made once. */
function nameOf(at: Date, locale: string, opts: Intl.DateTimeFormatOptions): string {
	const key = locale + JSON.stringify(opts);
	let made = namers.get(key);
	if (made === undefined) {
		made = new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' });
		namers.set(key, made);
	}
	return made.format(at);
}

const TOKENS = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|dd|d|HH|H|hh|h|mm|m|A|a/g;

/** `date` written by `pattern`, offidia's tokens (`YYYY-MM-DD`, `D MMMM`, `dddd HH:mm`, `[text]` as it is), month
 * and weekday names in `locale`; `d` is the weekday as `day` counts it. */
export function formatWith(date: string, pattern: string, locale: string): string {
	const at = new Date(msOf(date));
	const h = at.getUTCHours();
	const field = (token: string): string => {
		switch (token) {
			case 'YYYY':
				return pad(at.getUTCFullYear(), 4);
			case 'YY':
				return pad(at.getUTCFullYear() % 100);
			case 'MMMM':
				return nameOf(at, locale, { month: 'long' });
			case 'MMM':
				return nameOf(at, locale, { month: 'short' });
			case 'MM':
				return pad(at.getUTCMonth() + 1);
			case 'M':
				return String(at.getUTCMonth() + 1);
			case 'DD':
				return pad(at.getUTCDate());
			case 'D':
				return String(at.getUTCDate());
			case 'dddd':
				return nameOf(at, locale, { weekday: 'long' });
			case 'ddd':
			case 'dd':
				return nameOf(at, locale, { weekday: 'short' });
			case 'd':
				return String(partOf(date, 'day'));
			case 'HH':
				return pad(h);
			case 'H':
				return String(h);
			case 'hh':
				return pad(h % 12 || 12);
			case 'h':
				return String(h % 12 || 12);
			case 'mm':
				return pad(at.getUTCMinutes());
			case 'm':
				return String(at.getUTCMinutes());
			case 'A':
				return h < 12 ? 'AM' : 'PM';
			default:
				return h < 12 ? 'am' : 'pm';
		}
	};
	return pattern.replace(TOKENS, (token: string, literal: string | undefined) => literal ?? field(token));
}
