// A date in words (D-044): what a member types after `@` read as a date whatever the app's language, and a stored date
// said in the reader's language. Every word comes from `Intl`: the relative days (today, завтра), the weekdays and the
// months it reads, and the words it writes. A stored date is a wall clock's, so it is read and written as UTC fields
// and never shifted by a time zone; only "today" is the reader's own day, read from `now`.

import { validDate } from './model/date';

/** The languages every query is read in, whatever the app's. */
const READ_IN = ['ru', 'en'];

/** A stored date's fields as a UTC moment: its wall clock, never shifted. */
function utcOf(date: string): Date {
	const [day, time = '00:00'] = date.split('T');
	const [y, m, d] = day.split('-').map(Number);
	const [hh, mm] = time.split(':').map(Number);
	return new Date(Date.UTC(y, m - 1, d, hh, mm));
}

/** `YYYY-MM-DD` of a UTC moment's fields. */
function dayOf(at: Date): string {
	return at.toISOString().slice(0, 10);
}

/** The reader's own day at `now`, as a UTC moment at its midnight. */
function todayOf(now: Date): Date {
	return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

/** The day `days` from the reader's today at `now`, as it is stored (`YYYY-MM-DD`). */
export function localDay(now: Date, days = 0): string {
	return dayOf(plusDays(todayOf(now), days));
}

/** `at` moved by `n` days. */
function plusDays(at: Date, n: number): Date {
	return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + n));
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** One `Intl.DateTimeFormat` of UTC fields, made once. */
function format(locale: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	const key = locale + JSON.stringify(opts);
	let made = formats.get(key);
	if (made === undefined) {
		made = new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' });
		formats.set(key, made);
	}
	return made;
}

/** `s` with its first letter as a sentence starts it. */
function capital(s: string, locale: string): string {
	return s.charAt(0).toLocaleUpperCase(locale) + s.slice(1);
}

/** The relative days `Intl` names with one word in the reading languages (today, tomorrow, послезавтра…), by how many
 * days from today, nearest first. */
const dayWords: Array<{ word: string; days: number }> = (() => {
	const out: Array<{ word: string; days: number }> = [];
	for (const days of [0, 1, -1, 2, -2]) {
		for (const locale of READ_IN) {
			const word = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day').toLowerCase();
			if (/^\p{L}+$/u.test(word)) out.push({ word, days });
		}
	}
	return out;
})();

/** Each weekday's names, long and short, in the reading languages: 0 is Sunday. */
const weekdays: Array<{ long: string[]; short: string[] }> = Array.from({ length: 7 }, (_, wd) => {
	const at = new Date(Date.UTC(2023, 0, 1 + wd)); // 2023-01-01 was a Sunday
	const names = (weekday: 'long' | 'short'): string[] =>
		READ_IN.map((locale) => format(locale, { weekday }).format(at).toLowerCase().replace(/\.$/, ''));
	return { long: names('long'), short: names('short') };
});

/** Each month's names in the reading languages, long and short, a Russian one also as a day's month (`декабря`). */
const months: string[][] = Array.from({ length: 12 }, (_, i) => {
	const at = new Date(Date.UTC(2023, i, 15));
	const out = new Set<string>();
	for (const locale of READ_IN) {
		for (const month of ['long', 'short'] as const) {
			out.add(format(locale, { month }).format(at));
			const inDay = format(locale, { month, day: 'numeric' }).formatToParts(at).find((p) => p.type === 'month');
			if (inDay !== undefined) out.add(inDay.value);
		}
	}
	return [...out].map((name) => name.toLowerCase().replace(/\.$/, ''));
});

/** The month (1-12) a word names: at least three of its first letters, a full stop after them allowed; 0 for none. */
function monthOf(word: string): number {
	const w = word.replace(/\.$/, '');
	if (w.length < 3) return 0;
	return months.findIndex((names) => names.some((name) => name.startsWith(w))) + 1;
}

/** The time at the end of `q` (`15:00`, `в 15:00`, `at 15:00`, `в 9`, `at 9`, `3pm`, `3:30 pm`), after a space: the rest
 * of the query and `HH:MM`; undefined time when there is none. A bare hour counts only after `в` or `at`. Null when
 * the end reads as a time that does not exist. */
function timeOf(q: string): { rest: string; time?: string } | null {
	const hit = /(?:^|\s)(?:(в|at)\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/u.exec(q);
	if (hit === null || (hit[1] === undefined && hit[3] === undefined && hit[4] === undefined) || hit.index === 0) {
		return { rest: q };
	}
	let h = Number(hit[2]);
	const min = hit[3] === undefined ? 0 : Number(hit[3]);
	if (hit[4] !== undefined) {
		if (h < 1 || h > 12) return null;
		h = (h % 12) + (hit[4] === 'pm' ? 12 : 0);
	}
	if (h > 23 || min > 59) return null;
	const pad = (n: number): string => String(n).padStart(2, '0');
	return { rest: q.slice(0, hit.index).trim().replace(/,$/, ''), time: `${pad(h)}:${pad(min)}` };
}

/** `y-m-d` when it is a day that exists; undefined otherwise. */
function ymd(y: number, m: number, d: number): string | undefined {
	const pad = (n: number): string => String(n).padStart(2, '0');
	return validDate(`${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`);
}

/** A day with no year given: this year's, next year's when this year's is more than 90 days gone. */
function yearFor(m: number, d: number, today: Date): string | undefined {
	const y = today.getUTCFullYear();
	const day = ymd(y, m, d);
	if (day === undefined) return ymd(y + 1, m, d);
	return utcOf(day).getTime() < plusDays(today, -90).getTime() ? ymd(y + 1, m, d) : day;
}

/** The day the words `w` name, today being `today`: a relative day, a weekday, or a date of digits or a month's name. */
function dayFrom(w: string, today: Date, locale: string): string | undefined {
	if (w.length >= 2 && /^\p{L}+$/u.test(w)) {
		const word = dayWords.find((one) => one.word.startsWith(w));
		if (word !== undefined) return dayOf(plusDays(today, word.days));
		const wd = weekdays.findIndex((one) => one.long.some((name) => name.startsWith(w)) || one.short.includes(w));
		if (wd >= 0) return dayOf(plusDays(today, (wd - today.getUTCDay() + 7) % 7 || 7));
		return undefined;
	}
	let hit = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(w);
	if (hit !== null) return ymd(Number(hit[1]), Number(hit[2]), Number(hit[3]));
	hit = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\.?$/.exec(w);
	if (hit !== null) {
		const [d, m] = [Number(hit[1]), Number(hit[2])];
		return hit[3] === undefined ? yearFor(m, d, today) : ymd(Number(hit[3]), m, d);
	}
	hit = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(w);
	if (hit !== null) {
		const [a, b] = [Number(hit[1]), Number(hit[2])];
		const dayFirst = !locale.startsWith('en');
		const read = (m: number, d: number): string | undefined =>
			hit?.[3] === undefined ? (ymd(2000, m, d) === undefined ? undefined : yearFor(m, d, today)) : ymd(Number(hit[3]), m, d);
		return (dayFirst ? read(b, a) : read(a, b)) ?? (dayFirst ? read(a, b) : read(b, a));
	}
	hit = /^(\d{1,2})(?:st|nd|rd|th)?\s+(\p{L}+\.?)(?:\s+(\d{4})(?:\s*г\.?)?)?$/u.exec(w);
	const named = hit ?? /^(\p{L}+\.?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/u.exec(w);
	if (named === null) return undefined;
	const [d, word] = hit !== null ? [Number(named[1]), named[2]] : [Number(named[2]), named[1]];
	const m = monthOf(word);
	if (m === 0) return undefined;
	return named[3] === undefined ? yearFor(m, d, today) : ymd(Number(named[3]), m, d);
}

/**
 * The date `query` names, as it is stored (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`), read whatever `locale` is: сегодня,
 * завтра, вчера, послезавтра, позавчера, today, tomorrow, yesterday, from two of their first letters; a weekday whole
 * or from two of its first letters, the next such day with today left out; `2026-12-25`, `25.12`, `25.12.2026`,
 * `25 дек`, `25 декабря 2026`, `Dec 25`, `December 25, 2026`; `12/25`, month first in English and day first otherwise,
 * the other way round when only that is a date; any of them followed by a time (`15:00`, `в 15:00`, `at 15:00`,
 * `3pm`, `3:30 pm`). A day with no year is this year's, next year's when this year's is more than 90 days gone.
 * Undefined when it names none.
 */
export function parseDate(query: string, now: Date, locale: string): string | undefined {
	const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
	if (q === '') return undefined;
	const timed = timeOf(q);
	if (timed === null || timed.rest === '') return undefined;
	const day = dayFrom(timed.rest, todayOf(now), locale);
	if (day === undefined) return undefined;
	return validDate(timed.time === undefined ? day : `${day}T${timed.time}`);
}

/** Whether `query` can only be meant as a date: it holds a digit, or is a relative day's or a weekday's whole name. The
 * first letters of one (`th`) may as well begin a member's name. */
export function plainlyDate(query: string): boolean {
	const q = query.trim().toLowerCase();
	return /\d/.test(q) || dayWords.some((one) => one.word === q) || weekdays.some((one) => one.long.includes(q));
}

/** Whether `query`, naming no date yet, may become one as it is typed on: digits and the marks between a date's
 * parts, a month's first letters, a date with a time half typed. */
export function mayBeDate(query: string, now: Date, locale: string): boolean {
	const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
	if (q === '' || parseDate(q, now, locale) !== undefined) return false;
	if (/^\d[\d\-./:, ]*$/.test(q)) return true;
	const lead = /^(\p{L}+)\.?(?:\s[\d,.: ]*)?$/u.exec(q);
	if (lead !== null && lead[1].length >= 3 && monthOf(lead[1]) > 0) return true;
	const tail = /^\d{1,2}(?:st|nd|rd|th)?\s+(\p{L}+)\.?(?:\s+\d{0,4})?$/u.exec(q);
	if (tail !== null && months.some((names) => names.some((name) => name.startsWith(tail[1])))) return true;
	const cut = q.replace(/\s+(?:в|at)?\s*(?:\d{1,2}(?::\d{0,2})?\s*(?:a|p|am|pm)?)?$/u, '');
	return cut !== q && cut !== '' && parseDate(cut, now, locale) !== undefined;
}

/** The time of `date` as `locale` writes it (`15:00`, `3:00 PM`); empty for a day with no time. */
export function timeLabel(date: string, locale: string): string {
	return date.includes('T') ? format(locale, { hour: 'numeric', minute: '2-digit' }).format(utcOf(date)) : '';
}

/** `date` said for a reader whose day is `now`'s, in `locale`: Today, Tomorrow, Yesterday, else `26 декабря` /
 * `December 26`, with the year when it is not this one; then the time as the language writes it. */
export function dateLabel(date: string, now: Date, locale: string): string {
	const at = utcOf(date);
	const today = todayOf(now);
	const diff = Math.round((utcOf(date.slice(0, 10)).getTime() - today.getTime()) / 864e5);
	const day =
		Math.abs(diff) <= 1
			? capital(new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(diff, 'day'), locale)
			: format(locale, {
					day: 'numeric',
					month: 'long',
					...(at.getUTCFullYear() === today.getUTCFullYear() ? {} : { year: 'numeric' })
				}).format(at);
	return date.includes('T') ? `${day} ${timeLabel(date, locale)}` : day;
}

/** The whole of `date` in `locale`: its day, month and year, and its time. */
export function dateWhole(date: string, locale: string): string {
	const time = date.includes('T') ? { hour: 'numeric', minute: '2-digit' } as const : {};
	return format(locale, { day: 'numeric', month: 'long', year: 'numeric', ...time }).format(utcOf(date));
}

/** The whole of `date` with its weekday, in `locale`: a chip's title. */
export function dateTitle(date: string, locale: string): string {
	const time = date.includes('T') ? { hour: 'numeric', minute: '2-digit' } as const : {};
	const words = format(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', ...time });
	return capital(words.format(utcOf(date)), locale);
}
