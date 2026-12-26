// What a row comes to hold in a group (D-072), offidia's `groupValueFor` and `groupPreset`: moved into one by a drag or
// the keyboard, or made in it by *New*, together with what the view's filter says (D-053). Read from the keys
// `group.ts` gives, so a row lands in the group it was put in.

import { addDays, daysBetween, moved, weekdayOf } from './calendar';
import { conditionActive } from './filter';
import { RELATIVE, groupable } from './group';
import type { Level } from './group';
import { rowValue, validPageId } from './values';
import { TITLE, fieldMap, isComputed, isFilter } from './types';
import type { Condition, Database, Field, Filter, Row, Value } from './types';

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

/** `value` joined to what `into` already holds for the same multi-select, person or relation, else in its place. */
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

/** `YYYY-MM-DD` of year `y`, month `mo` (1 to 12) and day `d`, cut to the month's last day. */
function clampedDay(y: number, mo: number, d: number): string {
	const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
	return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The day a date at `base` (none: a row with no date) takes in group `key` of `level`, offidia's `dateForGroup`: a
 * word of *Relative* its day from today; a year or a month keeps the day of the month, cut to the month's length; a
 * week keeps the day of the week; a day is itself. */
function dayForGroup(level: Level, base: string | undefined, key: string): string | undefined {
	const rel = RELATIVE[key];
	if (rel !== undefined) return addDays(level.today, rel[1]);
	if (/^\d{4}$/.test(key)) return base === undefined ? `${key}-01-01` : clampedDay(Number(key), Number(base.slice(5, 7)), Number(base.slice(8, 10)));
	if (/^\d{4}-\d{2}$/.test(key)) return clampedDay(Number(key.slice(0, 4)), Number(key.slice(5, 7)), base === undefined ? 1 : Number(base.slice(8, 10)));
	if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return undefined;
	return level.by === 'week' && base !== undefined ? addDays(key, weekdayOf(base, level.first)) : key;
}

/**
 * What `row` is to hold in the level's property once it goes from group `from` to group `to` (keys as `levelKeys`
 * gives them), offidia's `groupValueFor`: a multi-select, a person or a relation loses `from` and gains `to`, once; a
 * status by its group takes the group's first option; a date moves into the group keeping its time, its day as
 * `dayForGroup` keeps it, and a range its length; a number, a text and anything else becomes `to`; null clears, and the
 * group of no value clears whole, so the row lands where it was dropped. Undefined: nothing to write (the same group,
 * an option that no longer stands), or it cannot be said: a range of numbers or a first letter (which value?), the
 * other side of a relation and a worked-out value (a moment, who made or last edited the row, a formula, a rollup).
 */
export function movedValue(level: Level, row: Row, from: string, to: string): Value | null | undefined {
	const { field } = level;
	if (from === to || !groupable(field) || isComputed(field) || (field.type === 'relation' && field.mirror !== undefined)) return undefined;
	if (to === '') return null;
	const v = rowValue(field, row);
	switch (field.type) {
		case 'checkbox':
			return to === '1' ? { check: true } : null;
		case 'date': {
			const date = v !== undefined && 'date' in v ? v : undefined;
			const day = dayForGroup(level, date?.date.slice(0, 10), to);
			if (day === undefined) return undefined;
			return date === undefined ? { date: day } : moved(date, daysBetween(date.date.slice(0, 10), day));
		}
		case 'number': {
			const n = Number(to);
			return level.step === undefined && Number.isFinite(n) ? { number: n } : undefined;
		}
		case 'text':
		case 'url':
		case 'email':
		case 'phone':
			return level.by === 'alpha' ? undefined : { text: to };
		case 'person': {
			const kept = (v !== undefined && 'people' in v ? v.people : []).filter((id) => id !== from && id !== to);
			return { people: [...kept, to] };
		}
		case 'relation': {
			if (!validPageId(to)) return undefined;
			const kept = (v !== undefined && 'rows' in v ? v.rows : []).filter((id) => id !== from && id !== to);
			return { rows: [...kept, to] };
		}
		case 'multi_select': {
			if (!field.options.some((o) => o.id === to)) return undefined;
			const kept = (v !== undefined && 'options' in v ? v.options : []).filter((id) => id !== from && id !== to);
			return { options: [...kept, to] };
		}
		default: {
			if (field.type === 'status' && level.by === 'group') {
				const option = v !== undefined && 'options' in v ? field.options.find((o) => o.id === v.options[0]) : undefined;
				if (option !== undefined && `g:${option.group ?? 'todo'}` === to) return undefined;
				const first = field.options.find((o) => `g:${o.group ?? 'todo'}` === to);
				return first === undefined ? undefined : { options: [first.id] };
			}
			return field.options.some((o) => o.id === to) ? { options: [to] } : undefined;
		}
	}
}

const NO_ROW: Row = {
	id: '',
	title: '',
	icon: null,
	position: '',
	createdBy: '',
	createdAt: '',
	editedBy: '',
	editedAt: '',
	number: null,
	values: new Map()
};

/** The value a row needs to stand in group `key` of `level`: what a row with no value moved there takes, a range of
 * numbers its start; null for no value; undefined when nothing can be said (a first letter, a worked-out value). */
function groupValue(level: Level, key: string): Value | null | undefined {
	if (key === '') return isComputed(level.field) ? undefined : null;
	if (level.field.type === 'number' && level.step !== undefined) {
		const n = Number(key);
		return Number.isFinite(n) ? { number: n } : undefined;
	}
	return movedValue(level, NO_ROW, '', key);
}

/**
 * What a row made in a view starts with, so that it shows there: the values its required conditions say (`is`,
 * `contains`, `eq`, `has`, `checked`, joined by `and`), then the value of each group it is made in (its key as
 * `levelKeys` gives it, at its level), which wins over a condition on the same property. The title is never among
 * them.
 */
export function presetValues(filter: Filter | null, groups: ReadonlyArray<{ level: Level; key: string }>, database: Database): Map<string, Value> {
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
	for (const { level, key } of groups) {
		const prop = level.field.id;
		const v = groupValue(level, key);
		const many = level.field.type === 'multi_select' || level.field.type === 'person' || level.field.type === 'relation';
		if (v === null) out.delete(prop);
		else if (v !== undefined && many) joined(out, prop, v);
		else if (v !== undefined) out.set(prop, v);
	}
	return out;
}

/** A value a row moved between groups takes. */
export interface GroupCell {
	field: Field;
	value: Value | null;
}

/**
 * What moving `row` from the group at `from` to the group at `to` (their keys at each of `levels`, `Group.path`)
 * writes: at each level whose key changes, `movedValue` there, as one move. The first level that cannot say its value
 * refuses the move whole and is returned in place of the cells.
 */
export function movedCells(levels: readonly Level[], row: Row, from: readonly string[], to: readonly string[]): GroupCell[] | Level {
	const out: GroupCell[] = [];
	for (const [i, level] of levels.entries()) {
		const a = from[i] ?? '';
		const b = to[i] ?? '';
		if (a === b) continue;
		const value = movedValue(level, row, a, b);
		if (value === undefined) return level;
		out.push({ field: level.field, value });
	}
	return out;
}
