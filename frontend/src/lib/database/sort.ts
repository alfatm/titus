// Sorts (D-053), offidia's keys (db-filter-sort.js): a number and a row's number (D-058) by its value, a select by its options' order, a status by
// its group then its order, a checkbox unticked first, a date by its text (a wall clock), a moment by its time, a
// relation by the first title it shows, files by the first one's name (D-059), the rest by the text the cell shows in
// the reader's language. A row with no value stands last whichever way; rows with the
// same keys keep their own order (D-012), which is also the order when nothing sorts.

import { momentOf, relatedTitles, rowValue, shown } from './values';
import { STATUS_GROUPS, fieldMap } from './types';
import type { Database, Field, Row, Sort, Words } from './types';

type Key = number | string | null;

const collators = new Map<string, Intl.Collator>();

/** The collator of `locale`: numbers in text by their value, case and accents aside. */
export function collator(locale: string): Intl.Collator {
	let c = collators.get(locale);
	if (c === undefined) {
		c = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
		collators.set(locale, c);
	}
	return c;
}

/** The rows' own order: ascending `(position, id)`. */
export function byPosition(a: Row, b: Row): number {
	if (a.position !== b.position) return a.position < b.position ? -1 : 1;
	return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

/** A function giving the sort key of `field` for a row. */
function keyer(field: Field, words: Words): (row: Row) => Key {
	switch (field.type) {
		case 'number':
		case 'row_number':
			return (row) => {
				const v = rowValue(field, row);
				return v !== undefined && 'number' in v ? v.number : null;
			};
		case 'select':
		case 'status': {
			const rank = new Map(
				field.options.map((o, i) => [
					o.id,
					field.type === 'status' ? STATUS_GROUPS.indexOf(o.group ?? 'todo') * 10_000 + i : i
				])
			);
			return (row) => {
				const v = rowValue(field, row);
				return v !== undefined && 'options' in v ? (rank.get(v.options[0]) ?? null) : null;
			};
		}
		case 'checkbox':
			return (row) => (rowValue(field, row) === undefined ? 0 : 1);
		case 'date':
			return (row) => {
				const v = rowValue(field, row);
				return v !== undefined && 'date' in v ? v.date : null;
			};
		case 'relation':
			return (row) => {
				const v = rowValue(field, row);
				const first = v !== undefined && 'rows' in v ? relatedTitles(field, v.rows, words)[0] : undefined;
				return first ?? null;
			};
		case 'files':
			return (row) => {
				const v = rowValue(field, row);
				return v !== undefined && 'files' in v ? v.files[0].name : null;
			};
		case 'created_at':
		case 'edited_at':
			return (row) => {
				const m = momentOf(field, row);
				const t = m === undefined ? NaN : Date.parse(m);
				return Number.isNaN(t) ? null : t;
			};
		default:
			return (row) => {
				const t = shown(field, row, words);
				return t === '' ? null : t;
			};
	}
}

/** The rows in the order `sorts` give, stable; without sorts, the rows' own order. */
export function applySorts(rows: readonly Row[], sorts: readonly Sort[], database: Database, words: Words): Row[] {
	const own = [...rows].sort(byPosition);
	const fields = fieldMap(database);
	const live = sorts.flatMap((s) => {
		const field = fields.get(s.prop);
		return field === undefined ? [] : [{ key: keyer(field, words), desc: s.desc === true, plain: field.type === 'date' }];
	});
	if (live.length === 0) return own;
	const names = collator(words.locale);
	// a date is a wall clock's text, compared character by character; every other text as the language orders it
	const compareText = (a: string, b: string, plain: boolean): number => (plain ? (a < b ? -1 : 1) : names.compare(a, b));
	const keyed = own.map((row, i) => ({ row, i, keys: live.map((s) => s.key(row)) }));
	keyed.sort((x, y) => {
		for (let k = 0; k < live.length; k++) {
			const a = x.keys[k];
			const b = y.keys[k];
			if (a === b) continue;
			if (a === null) return 1;
			if (b === null) return -1;
			const c = typeof a === 'number' && typeof b === 'number' ? a - b : compareText(String(a), String(b), live[k].plain);
			if (c !== 0) return live[k].desc ? -c : c;
		}
		return x.i - y.i;
	});
	return keyed.map((x) => x.row);
}
