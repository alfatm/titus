// Every formula of a database over its rows (D-057), worked out in the reader's browser and stored nowhere. Each
// formula is read and checked once, the formulas are worked out in the order they lean on one another, each once a
// row, and each result is put among the row's values as `withMirrors` puts a mirror's, so that filters, sorts,
// groups, search and a CSV read it as any value. A formula on a ring of formulas that name one another, or leaning on
// one, cannot be worked out; nor can one leaning on a formula that is broken. A formula reading a relation whose
// database is still being read waits: it shows nothing until then, never a fault. Its readers then see each formula
// property under its result's type (`withResults`), so nothing past this file needs a word about formulas.

import { calcsFor } from '../calc';
import { cleanFilter } from '../filter';
import { GROUPED_TYPES } from '../group';
import { momentOf, relatedTitles, rowValue, sameValue } from '../values';
import { TITLE, fieldMap, isComputed } from '../types';
import type { Database, Field, Property, Row, Value, View, Words } from '../types';
import { check } from './check';
import { wallOf } from './dates';
import { parse, references } from './parse';
import type { FormulaFault, Node } from './parse';
import { run } from './run';
import { asText, isDate, isList, joinCut, list, text } from './value';
import type { FormulaType, FormulaValue } from './value';
import type { RollupColumn } from '../rollup';

/** A formula property: its id and its text as stored (`prop("#<id>")`). */
export interface Formula {
	id: string;
	expr: string;
}

/** What a formula's column shows: its values' type, or why it shows none. */
export type FormulaColumn = { type: 'number' | 'text' | 'checkbox' | 'date' } | { fault: FormulaFault };

/** A column that shows values. */
type Shown = Extract<FormulaColumn, { type: unknown }>;

/** The type a property is in a formula; formulas are answered apart. */
function typeOfField(field: Field): FormulaType {
	switch (field.type) {
		case 'number':
		case 'row_number':
			return 'number';
		case 'checkbox':
			return 'check';
		case 'date':
		case 'created_at':
		case 'edited_at':
			return 'date';
		case 'multi_select':
		case 'person':
		case 'relation':
		case 'files':
		case 'created_by':
		case 'edited_by':
			return 'list';
		case 'title':
		case 'text':
		case 'url':
		case 'email':
		case 'phone':
		case 'select':
		case 'status':
		// a formula is answered by its own type before this is asked, a rollup read under its result's (`seenAs`)
		case 'formula':
		case 'rollup':
		// a button holds nothing and is never offered to a formula (D-071)
		case 'button':
			return 'text';
	}
}

/** The names of options `ids` of `field`, those that have one. */
function optionNames(field: Field, ids: readonly string[]): string[] {
	const byId = new Map(field.options.map((o) => [o.id, o.name]));
	return ids.flatMap((id) => {
		const name = byId.get(id);
		return name === undefined || name === '' ? [] : [name];
	});
}

/** What `field` holds for `row`, as a formula reads it: a select its option's name, people, related rows and files
 * their names, a created or edited moment the reader's own wall clock, a checkbox true or false. */
function fieldValue(field: Field, row: Row, words: Words): FormulaValue {
	switch (field.type) {
		case 'title':
			return text(row.title);
		case 'created_at':
		case 'edited_at': {
			const moment = momentOf(field, row);
			const at = moment === undefined ? NaN : Date.parse(moment);
			const wall = Number.isNaN(at) ? null : wallOf(new Date(at));
			return wall === null ? null : { date: wall };
		}
		case 'created_by':
		case 'edited_by': {
			const v = rowValue(field, row);
			return v !== undefined && 'people' in v ? list(v.people.map((id) => words.member(id))) : null;
		}
		case 'checkbox':
			return rowValue(field, row) !== undefined;
		default:
			break;
	}
	const v = rowValue(field, row);
	if (v === undefined) return null;
	if ('text' in v) return text(v.text);
	if ('number' in v) return v.number;
	if ('date' in v) return v.end === undefined ? { date: v.date } : { date: v.date, end: v.end };
	if ('options' in v) {
		const names = optionNames(field, v.options);
		return field.type === 'multi_select' ? list(names) : text(names[0] ?? '');
	}
	if ('people' in v) return list(v.people.map((id) => words.member(id)));
	if ('rows' in v) return list(relatedTitles(field, v.rows, words));
	if ('files' in v) return list(v.files.map((f) => f.name));
	return null;
}

/** A result as a value of its column: an empty result, and false, is no value. */
function stored(column: Shown, v: FormulaValue, locale: string): Value | undefined {
	if (v === null) return undefined;
	switch (column.type) {
		case 'number':
			return typeof v === 'number' ? { number: v } : undefined;
		case 'checkbox':
			return v === true ? { check: true } : undefined;
		case 'date':
			if (!isDate(v)) return undefined;
			return v.end === undefined ? { date: v.date } : { date: v.date, end: v.end };
		case 'text': {
			const t = isList(v) ? joinCut(v, ', ') : asText(v, locale);
			return t === '' ? undefined : { text: t };
		}
	}
}

function columnOf(type: FormulaType): Shown {
	switch (type) {
		case 'number':
			return { type: 'number' };
		case 'check':
			return { type: 'checkbox' };
		case 'date':
			return { type: 'date' };
		default:
			return { type: 'text' };
	}
}

/** The formulas in the order they lean on one another, those leaned on first, and those on a ring with
 * its number: Tarjan's strongly connected components, which come out each after every one it leans on. */
function ordered(
	ids: readonly string[],
	leans: ReadonlyMap<string, readonly string[]>
): { order: string[]; ring: Map<string, number> } {
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const stack: string[] = [];
	const onStack = new Set<string>();
	const order: string[] = [];
	const ring = new Map<string, number>();
	let next = 0;
	const visit = (id: string): void => {
		index.set(id, next);
		low.set(id, next);
		next++;
		stack.push(id);
		onStack.add(id);
		for (const to of leans.get(id) ?? []) {
			if (!index.has(to)) {
				visit(to);
				low.set(id, Math.min(low.get(id) ?? 0, low.get(to) ?? 0));
			} else if (onStack.has(to)) {
				low.set(id, Math.min(low.get(id) ?? 0, index.get(to) ?? 0));
			}
		}
		if (low.get(id) !== index.get(id)) return;
		const component: string[] = [];
		for (;;) {
			const top = stack.pop();
			if (top === undefined) break;
			onStack.delete(top);
			component.push(top);
			if (top === id) break;
		}
		const selfish = (leans.get(id) ?? []).includes(id);
		if (component.length > 1 || selfish) for (const member of component) ring.set(member, index.get(id) ?? 0);
		order.push(...component);
	};
	for (const id of ids) if (!index.has(id)) visit(id);
	return { order, ring };
}

/**
 * `rows` with each formula's result among their values, under the formula's id: a number `{number}`, a text `{text}`,
 * true `{check: true}`, a date `{date, end?}`, a list its items joined by `, `; an empty result, and false, no entry.
 * What a row holds under a formula's id is none of the formula's. The very `rows` are answered when nothing changes,
 * and the very `Row` where nothing did. `columns` tells each formula's type, or its fault.
 */
export function withFormulas(
	rows: readonly Row[],
	fields: readonly Field[],
	formulas: readonly Formula[],
	words: Words
): { rows: readonly Row[]; columns: ReadonlyMap<string, FormulaColumn> } {
	const columns = new Map<string, FormulaColumn>();
	if (formulas.length === 0) return { rows, columns };
	const byId = new Map(fields.map((field) => [field.id, field]));
	const formulaIds = new Set(formulas.map((f) => f.id));
	const nodes = new Map<string, Node>();
	const leans = new Map<string, string[]>();
	for (const formula of formulas) {
		if (formula.expr.trim() === '') continue;
		const read = parse(formula.expr);
		if ('fault' in read) {
			columns.set(formula.id, { fault: read.fault });
			continue;
		}
		nodes.set(formula.id, read.node);
		const named = references(read.node).flatMap((r) => (r.bare || !r.ref.startsWith('#') ? [] : [r.ref.slice(1)]));
		leans.set(
			formula.id,
			named.filter((id) => formulaIds.has(id))
		);
	}
	const { order, ring } = ordered(
		formulas.map((f) => f.id),
		leans
	);
	const types = new Map<string, FormulaType>();
	const live: Array<{ id: string; node: Node; column: Shown }> = [];
	// formulas reading a relation whose database is still being read, or leaning on one that does: none shows a value yet
	const waiting = new Set<string>();
	for (const id of order) {
		const node = nodes.get(id);
		if (node === undefined) {
			// a blank formula shows nothing; one that does not read has its fault already
			if (!columns.has(id)) {
				columns.set(id, { type: 'text' });
				types.set(id, 'empty');
			}
			continue;
		}
		// on a ring: the first formula it names on the same ring; else the first it names that cannot be worked out
		const onRing = ring.get(id);
		const leaned = references(node).find((r) => {
			const to = r.ref.slice(1);
			if (r.bare || !r.ref.startsWith('#') || !formulaIds.has(to)) return false;
			if (onRing !== undefined) return ring.get(to) === onRing;
			const column = columns.get(to);
			return column !== undefined && 'fault' in column;
		});
		if (leaned !== undefined) {
			const to = leaned.ref.slice(1);
			const column = columns.get(to);
			const cycle = onRing !== undefined || (column !== undefined && 'fault' in column && column.fault.code === 'cycle');
			columns.set(id, { fault: { code: cycle ? 'cycle' : 'broken', id: to, at: leaned.at, end: leaned.end } });
			continue;
		}
		const checked = check(node, (ref) => {
			if (formulaIds.has(ref)) return types.get(ref);
			const field = byId.get(ref);
			return field === undefined ? undefined : typeOfField(field);
		});
		if ('fault' in checked) {
			columns.set(id, { fault: checked.fault });
			continue;
		}
		const column = columnOf(checked.type);
		columns.set(id, column);
		types.set(id, checked.type);
		live.push({ id, node, column });
		const waits = references(node).some((r) => {
			const to = r.ref.slice(1);
			if (r.bare || !r.ref.startsWith('#')) return false;
			if (formulaIds.has(to)) return waiting.has(to);
			const field = byId.get(to);
			// a rollup waits on its relation as the relation does (D-061)
			const relation = field?.rollup !== undefined ? byId.get(field.relation ?? '') : field;
			return relation !== undefined && relation.type === 'relation' && words.related?.(relation) === 'reading';
		});
		if (waits) waiting.add(id);
	}
	// a formula that shows nothing (blank or broken) owns its id in the rows all the same
	const working = new Set(live.map((one) => one.id));
	const dead = formulas.map((f) => f.id).filter((id) => !working.has(id));
	let changed = false;
	const out = rows.map((row) => {
		const results = new Map<string, FormulaValue>();
		const env = {
			value: (ref: string): FormulaValue => {
				if (formulaIds.has(ref)) return results.get(ref) ?? null;
				const field = byId.get(ref);
				return field === undefined ? null : fieldValue(field, row, words);
			},
			words
		};
		let values: Map<string, Value> | undefined;
		for (const { id, node, column } of live) {
			const result = waiting.has(id) ? null : run(node, env);
			results.set(id, result);
			const next = stored(column, result, words.locale);
			if (sameValue(next, row.values.get(id))) continue;
			values ??= new Map(row.values);
			if (next === undefined) values.delete(id);
			else values.set(id, next);
		}
		for (const id of dead) {
			if (!row.values.has(id)) continue;
			values ??= new Map(row.values);
			values.delete(id);
		}
		if (values === undefined) return row;
		changed = true;
		return { ...row, values };
	});
	return { rows: changed ? out : rows, columns };
}

/** The formula properties of `database`, each with its text as stored. */
export function formulasOf(database: Database): Formula[] {
	return database.properties.flatMap((p) => (p.type === 'formula' ? [{ id: p.id, expr: p.expr ?? '' }] : []));
}

/** Every field a formula of `database` may read: the title and each live property. */
export function fieldsOf(database: Database): Field[] {
	// a button holds no value to read (D-071)
	return [{ id: TITLE, name: database.titleName, type: 'title', options: [] }, ...database.properties.filter((p) => p.type !== 'button')];
}

/** The property a board falls back to grouping by: its first status, then its first select. */
function boardGroup(properties: readonly Property[]): string | undefined {
	return (properties.find((p) => p.type === 'status') ?? properties.find((p) => p.type === 'select'))?.id;
}

/** `view` with what it sets on a worked-out column of a type it no longer fits left out of what acts: a condition, a
 * sort, a calculation, the group, a calendar's date, a gallery's preview. What is stored is not touched, so each acts again once the column
 * is of that type again. The very `view` when nothing of it changes. */
function fitted(view: View, database: Database, fields: ReadonlyMap<string, Field>): View {
	const worked = (id: string | undefined): boolean => {
		const field = id === undefined ? undefined : fields.get(id);
		return field !== undefined && field.computed === true;
	};
	let out = view;
	const filter = view.filter === null ? null : cleanFilter(view.filter, fields);
	if (JSON.stringify(filter) !== JSON.stringify(view.filter)) out = { ...out, filter };
	if (view.columns.some((c) => c.calc !== undefined && worked(c.prop))) {
		const columns = view.columns.map((c) => {
			const field = fields.get(c.prop);
			if (c.calc === undefined || field === undefined || field.computed !== true || calcsFor(field).includes(c.calc)) return c;
			const { calc: _calc, ...rest } = c;
			return rest;
		});
		if (columns.some((c, i) => c !== view.columns[i])) out = { ...out, columns };
	}
	if (worked(view.group)) {
		const field = fields.get(view.group ?? '');
		if (field !== undefined && !GROUPED_TYPES.has(field.type as Property['type'])) {
			const { group: _group, ...rest } = out;
			const fallback = view.kind === 'board' ? boardGroup(database.properties) : undefined;
			out = fallback === undefined ? rest : { ...rest, group: fallback };
		}
	}
	if (worked(view.date) && fields.get(view.date ?? '')?.type !== 'date') {
		const { date: _date, ...rest } = out;
		const fallback = database.properties.find((p) => p.type === 'date' && !isComputed(p))?.id;
		out = fallback === undefined ? rest : { ...rest, date: fallback };
	}
	if (worked(view.cover) && fields.get(view.cover ?? '')?.type !== 'files') {
		const { cover: _cover, ...rest } = out;
		out = rest;
	}
	return out;
}

/** What a worked-out column shows: a formula's (D-057) or a rollup's (D-061). */
export type ResultColumn = FormulaColumn | RollupColumn;

/** `p` as its readers see it when it is worked out: a formula or a rollup bearing its column's type (a blank one, or one
 * that cannot be worked out, a text) and `computed`; a rollup also its related options, a share's format, and the database
 * of the related rows' relation it shows. Any other
 * property as it stands. */
export function seenAs(p: Property, column: ResultColumn | undefined): Property {
	if (p.type !== 'formula' && p.type !== 'rollup') return p;
	if (column === undefined || 'fault' in column) return { ...p, type: 'text', computed: true };
	const seen: Property = { ...p, type: column.type, computed: true };
	if ('options' in column && column.options !== undefined) seen.options = column.options;
	if ('format' in column && column.format !== undefined) seen.format = column.format;
	if ('target' in column && column.target !== undefined) seen.target = column.target;
	return seen;
}

/** `database` as its readers see it: each formula and rollup property bears its result's type, and `computed`
 * (`seenAs`), and what a view sets on one of a type it no longer fits is left out of what acts. */
export function withResults(database: Database, columns: ReadonlyMap<string, ResultColumn>): Database {
	if (!database.properties.some((p) => p.type === 'formula' || p.type === 'rollup')) return database;
	const seen: Database = { ...database, properties: database.properties.map((p) => seenAs(p, columns.get(p.id))) };
	const fields = fieldMap(seen);
	return { ...seen, views: database.views.map((view) => fitted(view, seen, fields)) };
}
