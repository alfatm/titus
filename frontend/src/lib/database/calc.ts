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

/** `calc` of the column `prop` over `rows`, as the footer shows it; empty when there is nothing to show or the
 * calculation does not fit the column. */
export function calculate(calc: Calc, prop: string, rows: readonly Row[], database: Database, words: Words): string {
	const field = fieldOf(database, prop);
	if (field === undefined || !calcsFor(field).includes(calc)) return '';
	const count = (n: number): string => new Intl.NumberFormat(words.locale).format(n);
	const share = (a: number): string =>
		`${new Intl.NumberFormat(words.locale, { maximumFractionDigits: 1 }).format(rows.length === 0 ? 0 : Math.round((a / rows.length) * 1000) / 10)}%`;
	const filled = (): number => rows.reduce((n, row) => n + (emptyFor(field, row) ? 0 : 1), 0);
	switch (calc) {
		case 'count_all':
			return count(rows.length);
		case 'count_values':
			return count(rows.reduce((n, row) => n + items(field, row, words).length, 0));
		case 'unique':
			return count(new Set(rows.flatMap((row) => items(field, row, words))).size);
		case 'empty':
			return count(rows.length - filled());
		case 'not_empty':
			return count(filled());
		case 'percent_empty':
			return share(rows.length - filled());
		case 'percent_not_empty':
			return share(filled());
		case 'checked':
			return count(filled());
		case 'unchecked':
			return count(rows.length - filled());
		case 'percent_checked':
			return share(filled());
		case 'percent_unchecked':
			return share(rows.length - filled());
		case 'earliest':
		case 'latest':
		case 'date_range': {
			const all = rows.map((row) => days(field, row)).filter((d): d is [string, string] => d !== undefined);
			if (all.length === 0) return '';
			const first = all.map((d) => d[0]).sort()[0];
			const last = all.map((d) => d[1]).sort()[all.length - 1];
			if (calc === 'earliest') return formatDate({ date: first }, words);
			if (calc === 'latest') return formatDate({ date: last }, words);
			const n = Math.round((utcDay(last) - utcDay(first)) / UTC_DAY);
			return new Intl.NumberFormat(words.locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(n);
		}
		default: {
			const xs = rows
				.map((row) => rowValue(field, row))
				.flatMap((v) => (v !== undefined && 'number' in v ? [v.number] : []))
				.sort((a, b) => a - b);
			if (xs.length === 0) return '';
			const num = (x: number): string =>
				field.type === 'row_number' ? rowNumberLabel(field, x) : formatNumber(Number(x.toPrecision(12)), field.format, words.locale);
			const sum = xs.reduce((a, b) => a + b, 0);
			const mid = xs.length >> 1;
			switch (calc) {
				case 'sum':
					return num(sum);
				case 'average':
					return num(Math.round((sum / xs.length) * 1e4) / 1e4);
				case 'median':
					return num(xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2);
				case 'min':
					return num(xs[0]);
				case 'max':
					return num(xs[xs.length - 1]);
				case 'range':
					return num(xs[xs.length - 1] - xs[0]);
				default:
					return '';
			}
		}
	}
}
