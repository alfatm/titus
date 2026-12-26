// Every formula of a database over its rows (D-057), worked out in the reader's browser and stored nowhere. Each
// formula is read and checked once, the formulas are worked out in the order they lean on one another, each once a
// row, and each result is put among the row's values as `withMirrors` puts a mirror's, so that filters, sorts,
// groups, search and a CSV read it as any value. A formula on a ring of formulas that name one another, or leaning on
// one, cannot be worked out; nor can one leaning on a formula that is broken.

import { momentOf, relatedTitles, rowValue, sameValue } from '../values';
import type { Field, Row, Value, Words } from '../types';
import { check } from './check';
import { wallOf } from './dates';
import { parse, references } from './parse';
import type { FormulaFault, Node } from './parse';
import { run } from './run';
import { asText, isDate, isList, joinCut, list, text } from './value';
import type { FormulaType, FormulaValue } from './value';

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
			const result = run(node, env);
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
