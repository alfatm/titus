// A date inside a block's text (D-044), as the shared text stores it: one `span`, its text the date itself, so search,
// comments, the caret map and an excerpt read it with no change, whatever the reader's language:
//
//     <span data-date="2026-12-26T15:00" data-remind="1h" data-at="2026-12-26T11:00Z" data-for="<id> <id>">2026-12-26 15:00</span>
//
// `data-date` is a wall clock's words, the same day and hour for every member wherever they are. The three reminder
// attributes stand together or not at all: `data-remind` how long before (counted from 09:00 for a day with no time),
// `data-at` the moment in UTC the browser that set it computed in its member's time zone, `data-for` whom to remind.
// Plain string work, no DOM: the sanitiser writes this form, the server reads it.

import { serverId } from './comment-marks';

/** A date of a text, read from its stored span. */
export interface InlineDate {
	/** `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`. */
	date: string;
	remind?: {
		/** How long before: one of `remindValues(date)`. */
		before: string;
		/** The moment to remind at, `YYYY-MM-DDTHH:MMZ`. */
		at: string;
		/** The members to remind, 1 to 20, each once. */
		for: string[];
	};
}

/** How long before a date with a time a reminder may come. */
export const REMIND_TIMED: readonly string[] = ['0', '5m', '10m', '15m', '30m', '1h', '2h', '1d', '2d'];

/** How long before a day with no time a reminder may come, counted from 09:00 of that day. */
export const REMIND_DAY: readonly string[] = ['0', '1d', '2d', '1w'];

/** The most members one reminder names. */
export const REMIND_MAX = 20;

/** The remind values `date` takes: with a time, or without. */
export function remindValues(date: string): readonly string[] {
	return date.includes('T') ? REMIND_TIMED : REMIND_DAY;
}

/** The days of month `m` (1-12) of year `y`. */
function daysIn(y: number, m: number): number {
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** `[y, m, d, hh, mm]` of a day and an optional time that exist, the year within `[lo, hi]`; undefined otherwise. */
function parts(value: string, re: RegExp, lo: number, hi: number): number[] | undefined {
	const hit = re.exec(value);
	if (hit === null) return undefined;
	const [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
	const hh = hit[4] === undefined ? 0 : Number(hit[4]);
	const mm = hit[5] === undefined ? 0 : Number(hit[5]);
	if (y < lo || y > hi || m < 1 || m > 12 || d < 1 || d > daysIn(y, m) || hh > 23 || mm > 59) return undefined;
	return [y, m, d, hh, mm];
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;
const AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z$/;

/** `value` as a stored date: `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, a day and a time that exist, year 1900 to 2199;
 * undefined for anything else, a value of another type included. */
export function validDate(value: unknown): string | undefined {
	return typeof value === 'string' && parts(value, DATE_RE, 1900, 2199) !== undefined ? value : undefined;
}

/** `value` as a moment to remind at, `YYYY-MM-DDTHH:MMZ`: a week before 1900 still is one. */
function validAt(value: string | null): string | undefined {
	return value !== null && parts(value, AT_RE, 1899, 2199) !== undefined ? value : undefined;
}

/** `value` as whom to remind: 1 to 20 members' ids, one space between, each once. */
function validFor(value: string | null): string[] | undefined {
	if (value === null) return undefined;
	const ids = value.split(' ');
	if (ids.length < 1 || ids.length > REMIND_MAX || new Set(ids).size !== ids.length) return undefined;
	return ids.every((id) => serverId(id) !== undefined) ? ids : undefined;
}

/** What a date is read from: an element, or anything else that answers its attributes. */
export interface DateAttrs {
	getAttribute(name: string): string | null;
}

/** The date `attrs` hold; undefined when `data-date` is not one. A reminder whose attributes are not all there and
 * right goes, the date staying. */
export function readDate(attrs: DateAttrs): InlineDate | undefined {
	const date = validDate(attrs.getAttribute('data-date'));
	if (date === undefined) return undefined;
	const before = attrs.getAttribute('data-remind');
	const at = validAt(attrs.getAttribute('data-at'));
	const who = validFor(attrs.getAttribute('data-for'));
	if (before === null || !remindValues(date).includes(before) || at === undefined || who === undefined) return { date };
	return { date, remind: { before, at, for: who } };
}

/** The text of a date's span: the date with its `T` as a space, in every language. */
export function dateText(date: string): string {
	return date.replace('T', ' ');
}

/** The stored form of `date`: its attributes in their order, its text the date. Empty for a date that is not one; a
 * reminder that is not right is left out. */
export function dateHtml(date: InlineDate): string {
	const day = validDate(date.date);
	if (day === undefined) return '';
	const read = date.remind === undefined ? { date: day } : readDate(attrsOf(day, date.remind));
	const r = read?.remind;
	const remind = r === undefined ? '' : ` data-remind="${r.before}" data-at="${r.at}" data-for="${r.for.join(' ')}"`;
	return `<span data-date="${day}"${remind}>${dateText(day)}</span>`;
}

/** `date` and `remind` as the attributes they are stored as. */
function attrsOf(date: string, remind: NonNullable<InlineDate['remind']>): DateAttrs {
	const map: Record<string, string> = {
		'data-date': date,
		'data-remind': remind.before,
		'data-at': remind.at,
		'data-for': remind.for.join(' ')
	};
	return { getAttribute: (name) => (Object.hasOwn(map, name) ? map[name] : null) };
}

/** How the stored span of a date opens: the sanitiser writes it so and only so. */
export const DATE_OPEN = '<span data-date="';

/** The dates of a stored text, in order: where each span opens, where it ends (after its `</span>`), and what it holds.
 * The stored form nests nothing in one, so its first `</span>` closes it; a span that does not read as a date is left
 * out. */
export function storedDates(html: string): Array<{ start: number; end: number; date: InlineDate }> {
	const out: Array<{ start: number; end: number; date: InlineDate }> = [];
	let at = html.indexOf(DATE_OPEN);
	while (at >= 0) {
		const close = html.indexOf('</span>', at);
		if (close < 0) break;
		const open = html.slice(at, html.indexOf('>', at) + 1);
		const attrs: Record<string, string> = {};
		for (const hit of open.matchAll(/ (data-[a-z]+)="([^"]*)"/g)) attrs[hit[1]] = hit[2];
		const date = readDate({ getAttribute: (name) => (Object.hasOwn(attrs, name) ? attrs[name] : null) });
		if (date !== undefined) out.push({ start: at, end: close + 7, date });
		at = html.indexOf(DATE_OPEN, close + 7);
	}
	return out;
}

/** The offset east of UTC, in minutes, of a time zone at a moment (milliseconds since the epoch). */
export type ZoneOffset = (ms: number) => number;

/** This browser's time zone. */
const localZone: ZoneOffset = (ms) => -new Date(ms).getTimezoneOffset();

/** The moment a wall clock `wall` (its fields read as UTC, in milliseconds) stands for in `zone`. An hour a clock
 * change repeats gives its first moment; one it skips is read with the offset before the change, landing after it as a
 * clock moved on would. Never throws. */
function momentOf(wall: number, zone: ZoneOffset): number {
	const half = 12 * 3600_000;
	const early = wall - zone(wall - half) * 60_000;
	const late = wall - zone(wall + half) * 60_000;
	const fits = [early, late].filter((ms) => ms + zone(ms) * 60_000 === wall);
	return fits.length > 0 ? Math.min(...fits) : early;
}

/** `remindAt` in the time zone `zone`. */
export function remindAtIn(date: string, before: string, zone: ZoneOffset): string {
	const p = parts(date, DATE_RE, 1900, 2199) ?? [1970, 1, 1, 0, 0];
	const timed = date.includes('T');
	const [y, m, d] = p;
	const hh = timed ? p[3] : 9;
	const mm = timed ? p[4] : 0;
	const hit = /^(\d+)([mhdw])$/.exec(before);
	const n = hit === null ? 0 : Number(hit[1]);
	const unit = hit?.[2] ?? 'm';
	// days and weeks move the wall clock by whole days, so a clock change between keeps the hour
	const days = unit === 'd' ? n : unit === 'w' ? n * 7 : 0;
	const minutes = unit === 'h' ? n * 60 : unit === 'm' ? n : 0;
	const ms = momentOf(Date.UTC(y, m - 1, d - days, hh, mm), zone) - minutes * 60_000;
	return new Date(ms).toISOString().slice(0, 16) + 'Z';
}

/** The moment to remind at, in UTC to the minute (`YYYY-MM-DDTHH:MMZ`): `before` ahead of `date` read as this browser's
 * wall clock, a day with no time counted from 09:00. */
export function remindAt(date: string, before: string): string {
	return remindAtIn(date, before, localZone);
}

/** `d` moved to `date`, its reminder kept: its moment computed again, a remind value the new form does not have (a time
 * added or taken away) made `0`. */
export function withDate(d: InlineDate, date: string): InlineDate {
	if (d.remind === undefined) return { date };
	const before = remindValues(date).includes(d.remind.before) ? d.remind.before : '0';
	return { date, remind: { before, at: remindAt(date, before), for: [...d.remind.for] } };
}
