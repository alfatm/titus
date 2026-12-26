// The steps of editing a filter and sorts (D-053, D-054), as offidia's filter and sort popovers take them
// (db-filter-sort.js `filterListEl`, db-popovers.js `openSortPop`): a condition added, retargeted, duplicated or taken
// out, a group added (three deep, the top counted) or joined by `and` or `or`. No DOM: each step answers the whole new
// filter, which the popover hands to its owner, so every rule is tested without a browser. A node is named by its path,
// the indices from the top group down.

import { formatDate, typedNumber } from '../values';
import { NO_VALUE, OPERATORS, conditionDay, opKind } from '../filter';
import { FILTER_CONDITIONS_MAX, FILTER_DEPTH, SORTS_MAX, STATUS_GROUPS, TITLE, isFilter } from '../types';
import type { Condition, Database, Field, Filter, PropertyType, Sort, StatusGroup, Words } from '../types';
import { fieldName, operatorLabel, relativeLabel, statusGroupLabel } from './labels';

/** The indices from the top group down to a node; `[]` is the top group itself. */
export type Path = readonly number[];

/** The types whose values are members. */
const PEOPLE_TYPES: ReadonlySet<PropertyType | 'title'> = new Set(['person', 'created_by', 'edited_by']);

/** How many conditions `filter` holds, at every depth. */
export function countConditions(filter: Filter | null): number {
	if (filter === null) return 0;
	return filter.items.reduce((n, item) => n + (isFilter(item) ? countConditions(item) : 1), 0);
}

/** Whether the group at `path` may hold a group: the new one would stand at most `FILTER_DEPTH` deep, the top counted. */
export function canNest(path: Path): boolean {
	return path.length < FILTER_DEPTH - 1;
}

/** The node at `path`; undefined when there is none. */
export function nodeAt(filter: Filter | null, path: Path): Condition | Filter | undefined {
	let node: Condition | Filter | undefined = filter ?? undefined;
	for (const i of path) {
		if (node === undefined || !isFilter(node)) return undefined;
		node = node.items[i];
	}
	return node;
}

/** `filter` with the group at `path` given new items by `fn`: a copy along the path, the rest shared. A nested group left
 * empty goes; the top left empty is no filter. */
function withGroup(filter: Filter, path: Path, fn: (group: Filter) => Filter): Filter | null {
	const walk = (group: Filter, depth: number): Filter | null => {
		if (depth === path.length) return fn(group);
		const at = path[depth];
		const child = group.items[at];
		if (child === undefined || !isFilter(child)) return group;
		const next = walk(child, depth + 1);
		const items = [...group.items];
		if (next === null || next.items.length === 0) items.splice(at, 1);
		else items[at] = next;
		return { op: group.op, items };
	};
	const out = walk(filter, 0);
	return out === null || out.items.length === 0 ? null : out;
}

/** A new condition on `field`: the first operator of its family, no value yet (counted as none until it has one). */
export function freshCondition(field: Field): Condition {
	return { prop: field.id, is: OPERATORS[opKind(field.type)][0] };
}

/** The condition a new row of the popover starts with: on the title, offidia's. */
function starter(database: Database): Condition {
	return freshCondition({ id: TITLE, name: database.titleName, type: 'title', options: [] });
}

/** `filter` with a new condition at the end of the group at `path`; unchanged past `FILTER_CONDITIONS_MAX`. */
export function addCondition(filter: Filter | null, path: Path, database: Database, field?: Field): Filter {
	const base = filter ?? { op: 'and', items: [] };
	if (countConditions(base) >= FILTER_CONDITIONS_MAX) return base;
	const c = field === undefined ? starter(database) : freshCondition(field);
	return withGroup(base, path, (g) => ({ op: g.op, items: [...g.items, c] })) ?? { op: 'and', items: [c] };
}

/** `filter` with a new group of one fresh condition at the end of the group at `path`, joined the other way than that
 * group (offidia's); unchanged when it would stand too deep or past `FILTER_CONDITIONS_MAX`. */
export function addGroup(filter: Filter | null, path: Path, database: Database): Filter {
	const base = filter ?? { op: 'and', items: [] };
	if (!canNest(path) || countConditions(base) >= FILTER_CONDITIONS_MAX) return base;
	return (
		withGroup(base, path, (g) => ({ op: g.op, items: [...g.items, { op: g.op === 'or' ? 'and' : 'or', items: [starter(database)] }] })) ??
		base
	);
}

/** `filter` with the group at `path` joined by `op`. */
export function setJoin(filter: Filter, path: Path, op: 'and' | 'or'): Filter {
	return withGroup(filter, path, (g) => ({ op, items: g.items })) ?? filter;
}

/** `filter` without the node at `path`; a nested group it empties goes with it, and an empty top is no filter. */
export function removeNode(filter: Filter, path: Path): Filter | null {
	if (path.length === 0) return null;
	const at = path[path.length - 1];
	return withGroup(filter, path.slice(0, -1), (g) => ({ op: g.op, items: g.items.filter((_, i) => i !== at) }));
}

/** `filter` with a copy of the node at `path` right after it; unchanged when the copy would pass `FILTER_CONDITIONS_MAX`. */
export function duplicateNode(filter: Filter, path: Path): Filter {
	const node = nodeAt(filter, path);
	if (node === undefined || path.length === 0) return filter;
	const adds = isFilter(node) ? countConditions(node) : 1;
	if (countConditions(filter) + adds > FILTER_CONDITIONS_MAX) return filter;
	const at = path[path.length - 1];
	const copy = structuredClone(node);
	return withGroup(filter, path.slice(0, -1), (g) => ({ op: g.op, items: [...g.items.slice(0, at + 1), copy, ...g.items.slice(at + 1)] })) ?? filter;
}

/** `filter` with the condition at `path` replaced by `c`. */
export function setCondition(filter: Filter, path: Path, c: Condition): Filter {
	if (path.length === 0) return filter;
	const at = path[path.length - 1];
	return withGroup(filter, path.slice(0, -1), (g) => ({ op: g.op, items: g.items.map((item, i) => (i === at ? c : item)) })) ?? filter;
}

/** Whether `value` may stand for `field` as a member, an option of its, or a status's group. */
function chooses(field: Field, value: string): boolean {
	if (PEOPLE_TYPES.has(field.type)) return true;
	if (field.type === 'status' && STATUS_GROUPS.some((g) => value === `g:${g}`)) return true;
	return field.options.some((o) => o.id === value);
}

/**
 * Condition `c` turned to `to`, keeping what still fits (offidia starts it afresh; a member who picks another property
 * keeps what they meant): the operator when the new family has it, else its first; the value when the new field can
 * read it (a text as a text, a number or a text that reads as one as a number, a date as a date, an option or a member
 * of the new field's own), else none.
 */
export function retarget(c: Condition, from: Field | undefined, to: Field): Condition {
	const kind = opKind(to.type);
	const ops = OPERATORS[kind];
	const is = ops.includes(c.is) ? c.is : ops[0];
	const out: Condition = { prop: to.id, is };
	if (NO_VALUE.has(is) || c.value === undefined || c.value === '' || from === undefined) return out;
	const was = opKind(from.type);
	const v = c.value;
	switch (kind) {
		case 'text':
			if (was === 'text' || was === 'number' || was === 'files') out.value = String(v);
			break;
		case 'files':
			if (was === 'text' || was === 'files') out.value = String(v);
			break;
		case 'number': {
			const n = typeof v === 'number' ? v : typedNumber(v);
			if (n !== undefined) out.value = n;
			break;
		}
		case 'date':
			if (was === 'date') out.value = v;
			break;
		case 'option':
		case 'multi':
			if ((was === 'option' || was === 'multi') && typeof v === 'string' && PEOPLE_TYPES.has(from.type) === PEOPLE_TYPES.has(to.type) && chooses(to, v))
				out.value = v;
			break;
		default:
			break;
	}
	return out;
}

/** `filter` with a fresh condition on `field` at the end of its top group: *Filter* from a property's menu. */
export function filterBy(filter: Filter | null, field: Field, database: Database): Filter {
	return addCondition(filter, [], database, field);
}

/** What a condition's value says: an option's or a member's name, a related row's title, a status's group, a day in
 * words, the text; empty when it takes none or has none. */
export function valueText(c: Condition, field: Field, words: Words): string {
	if (NO_VALUE.has(c.is) || c.value === undefined || c.value === '') return '';
	const v = c.value;
	const kind = opKind(field.type);
	if (kind === 'option' || kind === 'multi') {
		const s = String(v);
		if (s.startsWith('g:') && field.type === 'status') return statusGroupLabel(s.slice(2) as StatusGroup);
		if (PEOPLE_TYPES.has(field.type)) return words.member(s);
		if (field.type === 'relation') {
			const row = field.target === undefined ? undefined : words.row(field.target, s);
			// a row not read yet, or in the trash: the condition still stands, said without a title
			return row === undefined || row === null ? '…' : row.title === '' ? words.untitled : row.title;
		}
		return field.options.find((o) => o.id === s)?.name ?? '';
	}
	if (kind === 'date') {
		const said = relativeLabel(String(v));
		if (said !== String(v)) return said;
		const day = conditionDay(v, words.now);
		return day === undefined ? '' : formatDate({ date: day }, words);
	}
	return String(v);
}

/** A condition as a chip says it: `Name: operator value`. */
export function conditionText(c: Condition, field: Field, words: Words): string {
	const value = valueText(c, field, words);
	return `${fieldName(field)}: ${operatorLabel(field, c.is)}${value === '' ? '' : ` ${value}`}`;
}

/** Whether a filter is shown as one chip: a group inside it, or its conditions joined by `or` (offidia's). */
export function filterIsAdvanced(filter: Filter): boolean {
	return filter.items.some(isFilter) || (filter.op === 'or' && filter.items.length > 1);
}

/** Sorts with the one at `from` moved to stand at `to` (an index among the others). */
export function moveSort(sorts: readonly Sort[], from: number, to: number): Sort[] {
	const out = [...sorts];
	const [moved] = out.splice(from, 1);
	if (moved === undefined) return [...sorts];
	out.splice(Math.max(0, Math.min(to, out.length)), 0, moved);
	return out;
}

/** Sorts with one more, on the first field no sort is on yet (title first); unchanged past `SORTS_MAX` or with none left. */
export function addSort(sorts: readonly Sort[], fields: readonly Field[]): Sort[] {
	if (sorts.length >= SORTS_MAX) return [...sorts];
	const free = fields.find((f) => !sorts.some((s) => s.prop === f.id));
	return free === undefined ? [...sorts] : [...sorts, { prop: free.id }];
}
