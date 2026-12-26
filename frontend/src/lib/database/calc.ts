// Column calculations (D-053), offidia's (db-calc.js): counts and shares for every type, sums and spreads for
// numbers, the earliest and latest day and the days between for dates, ticks for a checkbox, whose empty value is its
// unticked one. Every figure is written in the reader's language; a day count is said by `Intl`, so no message key.

import { emptyFor, opKind } from './filter';
import { formatDate, formatNumber, momentDay, momentOf, rowNumberLabel, rowValue, shown } from './values';
import { CALCS, asSeen, fieldOf } from './types';
import type { Calc, Database, Field, Row, Words } from './types';

const NUMBER_CALCS: ReadonlySet<Calc> = new Set(['sum', 'average', 'median', 'min', 'max', 'range']);
const DATE_CALCS: ReadonlySet<Calc> = new Set(['earliest', 'latest', 'date_range']);
const CHECK_CALCS: ReadonlySet<Calc> = new Set(['checked', 'unchecked', 'percent_checked', 'percent_unchecked']);
/** What a row's number takes of the number ones: a sum or an average of names means nothing (D-058). */
const ROW_NUMBER_CALCS: ReadonlySet<Calc> = new Set(['min', 'max']);

/** The calculations `field` takes: the counts for every type but a checkbox, which takes its own and the count of
 * rows; the number ones for a number, the smallest and largest of them for a row's number, the date ones for a date or
 * a moment. A formula not yet worked out takes what any of its result types takes (`asSeen`). */
export function calcsFor(field: Field): Calc[] {
	const kinds = asSeen(field).map((f) => opKind(f.type));
	return CALCS.filter((c) =>
		kinds.some((kind) => {
			if (NUMBER_CALCS.has(c)) return kind === 'number' && (field.type !== 'row_number' || ROW_NUMBER_CALCS.has(c));
			if (DATE_CALCS.has(c)) return kind === 'date';
			if (CHECK_CALCS.has(c)) return kind === 'checkbox';
			return kind !== 'checkbox' || c === 'count_all';
		})
	);
}

/** The items of a value that count apart: each option, member or related row, each file by its name, else the cell's
 * text. */
function items(field: Field, row: Row, words: Words): string[] {
	const moment = momentOf(field, row);
	if (moment !== undefined) return [moment];
	const v = rowValue(field, row);
	if (v === undefined) return [];
	if ('options' in v) return v.options;
	if ('people' in v) return v.people;
	if ('rows' in v) return v.rows;
	if ('files' in v) return v.files.map((f) => f.name);
	if ('date' in v) return [JSON.stringify([v.date, v.end ?? null])];
	return [shown(field, row, words)];
}

/** The first and last day of a value: a range's ends, a moment's day. */
function days(field: Field, row: Row): [string, string] | undefined {
	const moment = momentOf(field, row);
	if (moment !== undefined) {
		const day = momentDay(moment);
		return day === undefined ? undefined : [day, day];
	}
	const v = rowValue(field, row);
	if (v === undefined || !('date' in v)) return undefined;
	return [v.date, v.end ?? v.date];
}

const UTC_DAY = 864e5;

function utcDay(date: string): number {
	const [y, m, d] = date.slice(0, 10).split('-').map(Number);
	return Date.UTC(y, m - 1, d);
}

/** What one row's value gives calculation `calc`, read once: whether it is filled, and only what `calc` counts of it
 * beside (its items, its number, its days). A rollup keeps these for each related row through a pass (D-061). */
export interface Reading {
	filled: boolean;
	items?: readonly string[];
	number?: number;
	days?: readonly [string, string];
}

/** `row`'s value of `field` as `calc` reads it. */
export function readingOf(calc: Calc, field: Field, row: Row, words: Words): Reading {
	const out: Reading = { filled: !emptyFor(field, row) };
	if (calc === 'count_values' || calc === 'unique') out.items = items(field, row, words);
	else if (NUMBER_CALCS.has(calc)) {
		const v = rowValue(field, row);
		if (v !== undefined && 'number' in v) out.number = v.number;
	} else if (DATE_CALCS.has(calc)) out.days = days(field, row);
	return out;
}

/** What a calculation comes to: a count, a share in percent (one decimal), a figure, a day, a number of days. */
export type Figure = { count: number } | { percent: number } | { number: number } | { date: string } | { days: number };

/** `calc` over `readings` (each `readingOf` the same `calc`); undefined when there is nothing to say: no number for
 * the number ones, no day for the date ones. A share of no rows is 0. */
export function figure(calc: Calc, readings: readonly Reading[]): Figure | undefined {
	const n = readings.length;
	const filled = (): number => readings.reduce((k, r) => k + (r.filled ? 1 : 0), 0);
	const share = (a: number): Figure => ({ percent: n === 0 ? 0 : Math.round((a / n) * 1000) / 10 });
	switch (calc) {
		case 'count_all':
			return { count: n };
		case 'count_values':
			return { count: readings.reduce((k, r) => k + (r.items?.length ?? 0), 0) };
		case 'unique':
			return { count: new Set(readings.flatMap((r) => r.items ?? [])).size };
		case 'empty':
		case 'unchecked':
			return { count: n - filled() };
		case 'not_empty':
		case 'checked':
			return { count: filled() };
		case 'percent_empty':
		case 'percent_unchecked':
			return share(n - filled());
		case 'percent_not_empty':
		case 'percent_checked':
			return share(filled());
		case 'earliest':
		case 'latest':
		case 'date_range': {
			const all = readings.flatMap((r) => (r.days === undefined ? [] : [r.days]));
			if (all.length === 0) return undefined;
			const first = all.map((d) => d[0]).sort()[0];
			const last = all.map((d) => d[1]).sort()[all.length - 1];
			if (calc === 'earliest') return { date: first };
			if (calc === 'latest') return { date: last };
			return { days: Math.round((utcDay(last) - utcDay(first)) / UTC_DAY) };
		}
		default: {
			const xs = readings.flatMap((r) => (r.number === undefined ? [] : [r.number])).sort((a, b) => a - b);
			if (xs.length === 0) return undefined;
			const tidy = (x: number): Figure => ({ number: Number(x.toPrecision(12)) });
			const sum = xs.reduce((a, b) => a + b, 0);
			const mid = xs.length >> 1;
			switch (calc) {
				case 'sum':
					return tidy(sum);
				case 'average':
					return tidy(Math.round((sum / xs.length) * 1e4) / 1e4);
				case 'median':
					return tidy(xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2);
				case 'min':
					return tidy(xs[0]);
				case 'max':
					return tidy(xs[xs.length - 1]);
				case 'range':
					return tidy(xs[xs.length - 1] - xs[0]);
				default:
					return undefined;
			}
		}
	}
}

/** `calc` of the column `prop` over `rows`, as the footer shows it; empty when there is nothing to show or the
 * calculation does not fit the column. */
export function calculate(calc: Calc, prop: string, rows: readonly Row[], database: Database, words: Words): string {
	const field = fieldOf(database, prop);
	if (field === undefined || !calcsFor(field).includes(calc)) return '';
	const f = figure(
		calc,
		rows.map((row) => readingOf(calc, field, row, words))
	);
	if (f === undefined) return '';
	if ('count' in f) return new Intl.NumberFormat(words.locale).format(f.count);
	if ('percent' in f) return `${new Intl.NumberFormat(words.locale, { maximumFractionDigits: 1 }).format(f.percent)}%`;
	if ('date' in f) return formatDate({ date: f.date }, words);
	if ('days' in f) return new Intl.NumberFormat(words.locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(f.days);
	return field.type === 'row_number' ? rowNumberLabel(field, f.number) : formatNumber(f.number, field.format, words.locale);
}
