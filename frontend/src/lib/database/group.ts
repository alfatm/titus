// Grouping (D-053), offidia's rules (db-group.js) for the types of the first wave: a select, a multi-select and a
// status by option (every option a group, in the options' order, empty ones too), a checkbox ticked then not, a date
// by month (the shape keeps no setting for days, weeks or years), people by member. Text and numbers are not grouped
// by. The group of rows without a value comes first; a row holding several options or people stands in each of
// theirs. What a row made in a view starts with, so that it shows there, is read from the same rules.

import { addDays, weekdayOf } from './calendar';
import { conditionActive, opKind } from './filter';
import { collator } from './sort';
import { momentDay, momentOf, rowValue, validPageId } from './values';
import { TITLE, fieldMap, fieldOf, isComputed, isFilter } from './types';
import type { Condition, Database, Field, Filter, Option, PropertyType, Row, Value, View, Words } from './types';

/** The types a view may be grouped by. */
export const GROUPED_TYPES: ReadonlySet<PropertyType> = new Set([
	'select',
	'multi_select',
	'status',
	'checkbox',
	'date',
	'person',
	'created_at',
	'created_by',
	'edited_at',
	'edited_by'
]);

/** What a group stands for: no value, an option, ticked or not, a month (`YYYY-MM`), a member. */
export type GroupOf =
	| { kind: 'none' }
	| { kind: 'option'; option: Option }
	| { kind: 'check'; checked: boolean }
	| { kind: 'month'; month: string }
	| { kind: 'member'; member: string };

/** A group: its key (`''` for no value, an option's or a member's id, `1`/`0`, a month), what it stands for, its rows
 * in the order given. */
export interface Group {
	key: string;
	of: GroupOf;
	rows: Row[];
}

/** What a day is counted under: itself, the week holding it, its month, its year. */
export type DateUnit = 'day' | 'week' | 'month' | 'year';

/** The key of `day` (`YYYY-MM-DD`) by `unit`: the day, the first day of its week (`first`: Sunday 0, Monday 1),
 * `YYYY-MM`, `YYYY`. A week is counted on the calendar, so one across a year's turn keeps its first day's year. */
export function dayKey(day: string, unit: DateUnit, first: 0 | 1): string {
	if (unit === 'year') return day.slice(0, 4);
	if (unit === 'month') return day.slice(0, 7);
	return unit === 'week' ? addDays(day, -weekdayOf(day, first)) : day;
}

/**
 * The keys `row` stands under by `field`, any type: each option, member, related row and file (by its name) apart; a
 * date or a moment by `unit`; a checkbox `1` ticked and `0` not; a number as written in JavaScript; a text whole. Empty
 * for no value. What a group and a chart read of a row, one reading of each kind of value.
 */
export function keysOf(field: Field, row: Row, unit: DateUnit, first: 0 | 1): string[] {
	const moment = momentOf(field, row);
	if (moment !== undefined) {
		const day = momentDay(moment);
		return day === undefined ? [] : [dayKey(day, unit, first)];
	}
	const v = rowValue(field, row);
	if (field.type === 'checkbox') return [v === undefined ? '0' : '1'];
	if (v === undefined) return [];
	if ('options' in v) return v.options;
	if ('people' in v) return v.people;
	if ('rows' in v) return v.rows;
	if ('files' in v) return v.files.map((f) => f.name);
	if ('date' in v) return [dayKey(v.date.slice(0, 10), unit, first)];
	if ('number' in v) return [String(v.number)];
	if ('text' in v) return [v.text];
	return ['1'];
}

/** The keys of the groups `row` stands in by `field`, a type grouped by; `['']` for no value. */
export function groupKeys(field: Field, row: Row): string[] {
	const keys = field.type !== 'title' && GROUPED_TYPES.has(field.type) ? keysOf(field, row, 'month', 1) : [];
	return keys.length === 0 ? [''] : keys;
}

/** A month (`YYYY-MM`) as `locale` names it: `December 2026`, `декабрь 2026 г.`. */
export function monthLabel(month: string, locale: string): string {
	const [y, m] = month.split('-').map(Number);
	return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/**
 * The rows of `view` in groups by its property, in the order the groups show: no value first, then the options in
 * their order, ticked before unticked, months ascending, members by name. Every option and both states of a checkbox
 * are a group even with no row; no value is one when a row has none, or always on a board. `hideEmpty` leaves out
 * every group with no row. Empty when the view groups by nothing.
 */
export function groupRows(rows: readonly Row[], view: View, database: Database, words: Words): Group[] {
	const field = view.group === undefined ? undefined : fieldOf(database, view.group);
	if (field === undefined || field.type === 'title' || !GROUPED_TYPES.has(field.type)) return [];
	const groups = new Map<string, Group>();
	const none: Group = { key: '', of: { kind: 'none' }, rows: [] };
	const kind = opKind(field.type);
	if (kind === 'option' || field.type === 'multi_select') {
		for (const option of field.options) groups.set(option.id, { key: option.id, of: { kind: 'option', option }, rows: [] });
	} else if (kind === 'checkbox') {
		groups.set('1', { key: '1', of: { kind: 'check', checked: true }, rows: [] });
		groups.set('0', { key: '0', of: { kind: 'check', checked: false }, rows: [] });
	}
	const people = field.type === 'person' || field.type === 'created_by' || field.type === 'edited_by';
	for (const row of rows) {
		for (const key of groupKeys(field, row)) {
			if (key === '') {
				none.rows.push(row);
				continue;
			}
			let g = groups.get(key);
			if (g === undefined) {
				g = { key, of: people ? { kind: 'member', member: key } : { kind: 'month', month: key }, rows: [] };
				groups.set(key, g);
			}
			g.rows.push(row);
		}
	}
	let list = [...groups.values()];
	if (kind === 'date') list.sort((a, b) => (a.key < b.key ? -1 : 1));
	else if (people) {
		const names = collator(words.locale);
		const name = new Map(list.map((g) => [g.key, words.member(g.key)]));
		list.sort((a, b) => names.compare(name.get(a.key) ?? '', name.get(b.key) ?? '') || (a.key < b.key ? -1 : 1));
	}
	if (none.rows.length > 0 || view.kind === 'board') list = [none, ...list];
	return view.hideEmpty ? list.filter((g) => g.rows.length > 0) : list;
}

/** The conditions a row must meet: those joined by `and` from the top, through groups joined by `and` (or holding one
 * item), offidia's `filterAndConds`. */
function requiredConditions(filter: Filter): Condition[] {
	const out: Condition[] = [];
	const walk = (f: Filter): void => {
		if (f.op === 'or' && f.items.length > 1) return;
		for (const n of f.items) {
			if (isFilter(n)) walk(n);
			else out.push(n);
		}
	};
	walk(filter);
	return out;
}

/** The value a row needs to stand in group `key` of `field`; null for no value; undefined when nothing can be said
 * (a computed value: a row's own facts, a formula). */
function groupValue(field: Field, key: string): Value | null | undefined {
	if (field.type === 'title' || !GROUPED_TYPES.has(field.type)) return undefined;
	if (isComputed(field)) return undefined;
	if (key === '') return null;
	switch (field.type) {
		case 'checkbox':
			return key === '1' ? { check: true } : null;
		case 'date':
			return /^\d{4}-\d{2}$/.test(key) ? { date: `${key}-01` } : undefined;
		case 'person':
			return { people: [key] };
		default:
			return field.options.some((o) => o.id === key) ? { options: [key] } : undefined;
	}
}

/** `value` joined to what `into` already holds for the same multi-select or person, else in its place. */
function joined(into: Map<string, Value>, prop: string, value: Value): void {
	const was = into.get(prop);
	if (was !== undefined && 'options' in was && 'options' in value) into.set(prop, { options: [...new Set([...was.options, ...value.options])] });
	else if (was !== undefined && 'people' in was && 'people' in value) into.set(prop, { people: [...new Set([...was.people, ...value.people])] });
	else if (was !== undefined && 'rows' in was && 'rows' in value) into.set(prop, { rows: [...new Set([...was.rows, ...value.rows])] });
	else into.set(prop, value);
}

/** The value a required condition gives a new row, if it says one: a text `is`/`contains`, a number `eq`, an option
 * `is` (a status group's first option), a multi-select, person or relation `has`, a ticked box, a date `is` on a stored
 * day. */
function conditionValue(field: Field, c: Condition): Value | undefined {
	// a worked-out value is nobody's to write: a row made under a filter on a formula starts with nothing of it
	if (!conditionActive(c) || field.type === 'title' || isComputed(field)) return undefined;
	const value = c.value;
	switch (field.type) {
		case 'text':
		case 'url':
		case 'email':
		case 'phone':
			return (c.is === 'is' || c.is === 'contains') && value !== undefined ? { text: String(value) } : undefined;
		case 'number': {
			const n = Number(value);
			return c.is === 'eq' && Number.isFinite(n) ? { number: n } : undefined;
		}
		case 'select':
		case 'status': {
			if (c.is !== 'is' || typeof value !== 'string') return undefined;
			if (field.type === 'status' && value.startsWith('g:')) {
				const first = field.options.find((o) => (o.group ?? 'todo') === value.slice(2));
				return first === undefined ? undefined : { options: [first.id] };
			}
			return field.options.some((o) => o.id === value) ? { options: [value] } : undefined;
		}
		case 'multi_select':
			return c.is === 'has' && typeof value === 'string' && field.options.some((o) => o.id === value) ? { options: [value] } : undefined;
		case 'person':
			return c.is === 'has' && typeof value === 'string' ? { people: [value] } : undefined;
		case 'relation':
			// the other side holds nothing of its own: a row made there names nobody (D-055)
			return c.is === 'has' && typeof value === 'string' && field.mirror === undefined && validPageId(value) ? { rows: [value] } : undefined;
		case 'checkbox':
			return c.is === 'checked' ? { check: true } : undefined;
		case 'date':
			return c.is === 'is' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? { date: value } : undefined;
		default:
			return undefined;
	}
}

/**
 * What a row made in a view starts with, so that it shows there: the values its required conditions say (`is`,
 * `contains`, `eq`, `has`, `checked`, joined by `and`), then the value of the group it is made in (`group.key`, as
 * `groupRows` keys it), which wins over a condition on the same property. The title is never among them.
 */
export function presetValues(
	filter: Filter | null,
	group: { prop: string; key: string } | null,
	database: Database
): Map<string, Value> {
	const out = new Map<string, Value>();
	const fields = fieldMap(database);
	if (filter !== null) {
		for (const c of requiredConditions(filter)) {
			const field = fields.get(c.prop);
			if (field === undefined || c.prop === TITLE) continue;
			const v = conditionValue(field, c);
			if (v !== undefined) joined(out, c.prop, v);
		}
	}
	const field = group === null ? undefined : fields.get(group.prop);
	if (group !== null && field !== undefined) {
		const v = groupValue(field, group.key);
		if (v === null) out.delete(group.prop);
		else if (v !== undefined && (field.type === 'multi_select' || field.type === 'person')) joined(out, group.prop, v);
		else if (v !== undefined) out.set(group.prop, v);
	}
	return out;
}

/**
 * What `row` is to hold in `field` once its card goes from group `from` to group `to` (keys as `groupRows` gives them),
 * offidia's `groupValueFor`: a multi-select or a person loses `from` and gains `to`, once; anything else becomes `to`;
 * null clears, and the group of no value clears whole, so the card lands where it was dropped. Undefined: nothing to
 * write (the same group, an option that no longer stands), or it cannot be said: a date by month (which day?), a
 * computed value (a moment, who made or last edited the row, a formula).
 */
export function movedValue(field: Field, row: Row, from: string, to: string): Value | null | undefined {
	if (from === to || field.type === 'title' || !GROUPED_TYPES.has(field.type)) return undefined;
	if (isComputed(field)) return undefined;
	if (to === '') return null;
	switch (field.type) {
		case 'checkbox':
			return to === '1' ? { check: true } : null;
		case 'date':
			return undefined;
		case 'person': {
			const v = rowValue(field, row);
			const kept = (v !== undefined && 'people' in v ? v.people : []).filter((id) => id !== from && id !== to);
			return { people: [...kept, to] };
		}
		case 'multi_select': {
			if (!field.options.some((o) => o.id === to)) return undefined;
			const v = rowValue(field, row);
			const kept = (v !== undefined && 'options' in v ? v.options : []).filter((id) => id !== from && id !== to);
			return { options: [...kept, to] };
		}
		default:
			return field.options.some((o) => o.id === to) ? { options: [to] } : undefined;
	}
}
