// Filters (D-053, D-054): offidia's operators (db-filter-sort.js) for the types of the first wave, conditions joined
// by `and` or `or` in groups at most three deep, worked out in the browser over the rows it was sent. A condition
// still waiting for its value counts as none, so an `or` group being written does not let every row through. Dates
// are wall clocks compared as text; a row's created and edited moments are compared by the reader's day. A relation
// compares as a multi-select does, by the related row's id (D-055); files by their names, or by having any (D-059).

import { localDay } from '#lib/editor/date-words';
import { validDate } from '#lib/editor/model/date';
import { momentDay, momentOf, rowValue, shown, typedRowNumber, validPageId } from './values';
import {
	FILTER_CONDITIONS_MAX,
	FILTER_DEPTH,
	SORTS_MAX,
	STATUS_GROUPS,
	TEXT_MAX,
	TITLE,
	asSeen,
	fieldMap,
	isFilter,
	validId
} from './types';
import type { Condition, Database, Field, Filter, PropertyType, Row, Sort, Words } from './types';

/** The families of operators: each type compares as one of these. */
export type OpKind = 'text' | 'number' | 'option' | 'multi' | 'date' | 'checkbox' | 'files';

/** The family `type` compares in. */
export function opKind(type: PropertyType | 'title'): OpKind {
	switch (type) {
		case 'number':
		case 'row_number':
			return 'number';
		case 'select':
		case 'status':
			return 'option';
		case 'multi_select':
		case 'person':
		case 'created_by':
		case 'edited_by':
		case 'relation':
			return 'multi';
		case 'date':
		case 'created_at':
		case 'edited_at':
			return 'date';
		case 'checkbox':
			return 'checkbox';
		case 'files':
			return 'files';
		default:
			return 'text';
	}
}

/** The operators of each family, offidia's, in the order a menu lists them. */
export const OPERATORS: Readonly<Record<OpKind, readonly string[]>> = {
	text: ['contains', 'not_contains', 'is', 'is_not', 'starts', 'empty', 'not_empty'],
	number: ['eq', 'ne', 'gt', 'lt', 'ge', 'le', 'empty', 'not_empty'],
	option: ['is', 'is_not', 'empty', 'not_empty'],
	multi: ['has', 'has_not', 'empty', 'not_empty'],
	date: ['is', 'before', 'after', 'on_before', 'on_after', 'empty', 'not_empty'],
	checkbox: ['checked', 'unchecked'],
	files: ['contains', 'not_contains', 'empty', 'not_empty']
};

/** The operators that take no value. */
export const NO_VALUE: ReadonlySet<string> = new Set(['empty', 'not_empty', 'checked', 'unchecked']);

/** The relative days a date condition may compare with, Notion's names: how far from the reader's today, in days or
 * months. Resolved each time the filter runs. */
export const DATE_RELATIVE: Readonly<Record<string, readonly [number, 'd' | 'm']>> = {
	today: [0, 'd'],
	yesterday: [-1, 'd'],
	tomorrow: [1, 'd'],
	one_week_ago: [-7, 'd'],
	one_week_from_now: [7, 'd'],
	one_month_ago: [-1, 'm'],
	one_month_from_now: [1, 'm'],
	one_year_ago: [-12, 'm'],
	one_year_from_now: [12, 'm']
};

const ANY_OPERATOR: ReadonlySet<string> = new Set(Object.values(OPERATORS).flat());

/** The day `n` months from the reader's today, the day of month kept where the month has it, else its last. */
function monthsFromToday(now: Date, n: number): string {
	const y = now.getFullYear();
	const m = now.getMonth() + n;
	const last = new Date(y, m + 1, 0).getDate();
	const at = new Date(y, m, Math.min(now.getDate(), last));
	return localDay(at);
}

/** The day (`YYYY-MM-DD`) a date condition's value stands for: a relative word from `now`, else the stored date's
 * day; undefined for neither. */
export function conditionDay(value: unknown, now: Date): string | undefined {
	if (typeof value === 'string' && Object.hasOwn(DATE_RELATIVE, value)) {
		const [n, unit] = DATE_RELATIVE[value];
		return unit === 'd' ? localDay(now, n) : monthsFromToday(now, n);
	}
	return validDate(value)?.slice(0, 10);
}

/** Whether a condition has what it needs to compare: an operator without a value, or a value. */
export function conditionActive(c: Condition): boolean {
	return NO_VALUE.has(c.is) || (c.value !== undefined && c.value !== '');
}

/** Whether `value` may stand in a condition on `field` with `is`: an option of its, a status group, a member, a
 * page's id for a relation. */
function valueFits(field: Field, c: Condition): boolean {
	if (NO_VALUE.has(c.is) || c.value === undefined || c.value === '') return true;
	const kind = opKind(field.type);
	if (kind !== 'option' && kind !== 'multi') return true;
	if (typeof c.value !== 'string') return false;
	if (field.type === 'status' && STATUS_GROUPS.some((g) => c.value === `g:${g}`)) return true;
	if (field.type === 'person' || field.type === 'created_by' || field.type === 'edited_by') return true;
	if (field.type === 'relation') return validPageId(c.value);
	return field.options.some((o) => o.id === c.value);
}

function cleanNode(
	raw: unknown,
	depth: number,
	seen: { n: number },
	fields: ReadonlyMap<string, Field> | null
): Condition | Filter | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	const o = raw as Record<string, unknown>;
	if (Array.isArray(o.items)) {
		if (depth > FILTER_DEPTH) return undefined;
		const items = cleanItems(o.items, depth, seen, fields);
		if (fields !== null && items.length === 0 && o.items.length > 0) return undefined;
		return { op: o.op === 'or' ? 'or' : 'and', items };
	}
	const prop = o.prop;
	if (typeof prop !== 'string' || !(prop === TITLE || validId(prop))) return undefined;
	if (typeof o.is !== 'string' || !ANY_OPERATOR.has(o.is)) return undefined;
	const value =
		typeof o.value === 'number' && Number.isFinite(o.value) ? o.value : typeof o.value === 'string' ? o.value.slice(0, TEXT_MAX) : undefined;
	const c: Condition = value === undefined || NO_VALUE.has(o.is) ? { prop, is: o.is } : { prop, is: o.is, value };
	if (fields !== null) {
		const field = fields.get(prop);
		// a formula not yet worked out keeps what fits any of its result types (`asSeen`)
		const fits = field !== undefined && asSeen(field).some((f) => OPERATORS[opKind(f.type)].includes(c.is) && valueFits(f, c));
		if (!fits) return undefined;
	}
	if (seen.n >= FILTER_CONDITIONS_MAX) return undefined;
	seen.n++;
	return c;
}

function cleanItems(
	raw: unknown[],
	depth: number,
	seen: { n: number },
	fields: ReadonlyMap<string, Field> | null
): Array<Condition | Filter> {
	const out: Array<Condition | Filter> = [];
	for (const item of raw) {
		const node = cleanNode(item, depth + 1, seen, fields);
		if (node !== undefined) out.push(node);
	}
	return out;
}

/**
 * A stored filter as the shape allows it: an `and`/`or` group whose nested groups go at most `FILTER_DEPTH` deep, at
 * most `FILTER_CONDITIONS_MAX` conditions, each an operator of the families. With `fields`, conditions on a field that
 * is no longer there, with an operator its type has not, or naming an option that is gone, are left out, and so is a
 * group they emptied. Null for nothing to apply.
 */
export function cleanFilter(raw: unknown, fields: ReadonlyMap<string, Field> | null): Filter | null {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	if (!Array.isArray(o.items)) return null;
	const items = cleanItems(o.items, 1, { n: 0 }, fields);
	return items.length === 0 ? null : { op: o.op === 'or' ? 'or' : 'and', items };
}

/** Stored sorts as the shape allows them: at most `SORTS_MAX`, one a property; with `fields`, those on a field that is
 * gone left out. */
export function cleanSorts(raw: unknown, fields: ReadonlyMap<string, Field> | null): Sort[] {
	if (!Array.isArray(raw)) return [];
	const out: Sort[] = [];
	for (const s of raw) {
		if (out.length >= SORTS_MAX) break;
		if (typeof s !== 'object' || s === null) continue;
		const { prop, desc } = s as Record<string, unknown>;
		if (typeof prop !== 'string' || !(prop === TITLE || validId(prop))) continue;
		if (fields !== null && !fields.has(prop)) continue;
		// a button holds nothing to sort by (D-071)
		if (fields?.get(prop)?.type === 'button') continue;
		if (out.some((x) => x.prop === prop)) continue;
		out.push(desc === true ? { prop, desc: true } : { prop });
	}
	return out;
}

/** Whether `field` holds nothing for `row`. */
export function emptyFor(field: Field, row: Row): boolean {
	if (field.type === 'created_at' || field.type === 'edited_at') return momentOf(field, row) === undefined;
	return rowValue(field, row) === undefined;
}

/** The first day and the last day `field` holds for `row`: a range's ends, a single day twice, a moment's day. */
function daysOf(field: Field, row: Row): [string, string] | undefined {
	const moment = momentOf(field, row);
	if (moment !== undefined) {
		const day = momentDay(moment);
		return day === undefined ? undefined : [day, day];
	}
	const v = rowValue(field, row);
	if (v === undefined || !('date' in v)) return undefined;
	const start = v.date.slice(0, 10);
	return [start, v.end === undefined ? start : v.end.slice(0, 10)];
}

type Test = (row: Row) => boolean | null;

/** A condition as a test of a row; null when it counts as none (no field, no value yet). */
function conditionTest(c: Condition, fields: ReadonlyMap<string, Field>, words: Words): Test | null {
	const field = fields.get(c.prop);
	if (field === undefined || !conditionActive(c)) return null;
	if (c.is === 'empty') return (row) => emptyFor(field, row);
	if (c.is === 'not_empty') return (row) => !emptyFor(field, row);
	const kind = opKind(field.type);
	switch (kind) {
		case 'checkbox': {
			const want = c.is === 'checked';
			return (row) => !emptyFor(field, row) === want;
		}
		case 'number': {
			// a row's number is typed as it shows, `TASK-12` as well as `12` (D-058)
			const b = field.type === 'row_number' ? (typedRowNumber(String(c.value)) ?? NaN) : Number(c.value);
			if (!Number.isFinite(b)) return null;
			return (row) => {
				const v = rowValue(field, row);
				if (v === undefined || !('number' in v)) return false;
				const a = v.number;
				switch (c.is) {
					case 'eq':
						return a === b;
					case 'ne':
						return a !== b;
					case 'gt':
						return a > b;
					case 'lt':
						return a < b;
					case 'ge':
						return a >= b;
					case 'le':
						return a <= b;
					default:
						return null;
				}
			};
		}
		case 'option': {
			const want = String(c.value);
			const group = field.type === 'status' && want.startsWith('g:') ? want.slice(2) : undefined;
			const groupOf = new Map(field.options.map((o) => [o.id, o.group ?? 'todo']));
			return (row) => {
				const v = rowValue(field, row);
				const id = v !== undefined && 'options' in v ? v.options[0] : undefined;
				const same = id !== undefined && (group === undefined ? id === want : groupOf.get(id) === group);
				return c.is === 'is_not' ? !same : same;
			};
		}
		case 'multi': {
			const want = String(c.value);
			return (row) => {
				const v = rowValue(field, row);
				const ids = v === undefined ? [] : 'options' in v ? v.options : 'people' in v ? v.people : 'rows' in v ? v.rows : [];
				const has = ids.includes(want);
				return c.is === 'has_not' ? !has : has;
			};
		}
		case 'date': {
			const b = conditionDay(c.value, words.now);
			if (b === undefined) return null;
			return (row) => {
				const days = daysOf(field, row);
				if (days === undefined) return false;
				const [a, z] = days;
				switch (c.is) {
					case 'is':
						return a <= b && b <= z;
					case 'before':
						return a < b;
					case 'after':
						return z > b;
					case 'on_before':
						return a <= b;
					case 'on_after':
						return z >= b;
					default:
						return null;
				}
			};
		}
		case 'files': {
			const b = String(c.value).toLowerCase();
			return (row) => {
				const v = rowValue(field, row);
				const has = v !== undefined && 'files' in v && v.files.some((f) => f.name.toLowerCase().includes(b));
				return c.is === 'not_contains' ? !has : has;
			};
		}
		default: {
			const b = String(c.value).toLowerCase();
			return (row) => {
				const a = shown(field, row, words).toLowerCase();
				switch (c.is) {
					case 'contains':
						return a.includes(b);
					case 'not_contains':
						return !a.includes(b);
					case 'is':
						return a === b;
					case 'is_not':
						return a !== b;
					case 'starts':
						return a.startsWith(b);
					default:
						return null;
				}
			};
		}
	}
}

/** A group as a test: `and` fails at the first failing test, `or` passes at the first passing one; tests that count
 * as none are skipped, and a group of none counts as none. */
function groupTest(f: Filter, fields: ReadonlyMap<string, Field>, words: Words): Test | null {
	const tests = f.items
		.map((n) => (isFilter(n) ? groupTest(n, fields, words) : conditionTest(n, fields, words)))
		.filter((t): t is Test => t !== null);
	if (tests.length === 0) return null;
	const or = f.op === 'or';
	return (row) => {
		let seen = false;
		for (const t of tests) {
			const r = t(row);
			if (r === null) continue;
			seen = true;
			if (r === or) return or;
		}
		return seen ? !or : null;
	};
}

/** The rows `filter` lets through, in their order. */
export function applyFilter(rows: readonly Row[], filter: Filter | null, database: Database, words: Words): Row[] {
	if (filter === null) return [...rows];
	const test = groupTest(filter, fieldMap(database), words);
	return test === null ? [...rows] : rows.filter((row) => test(row) !== false);
}
