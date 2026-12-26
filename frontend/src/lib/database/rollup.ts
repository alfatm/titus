// Rollups over relations (D-061): what a row's related rows come to, worked out in the reader's browser over the rows
// of the related database it has read for the relation (D-055), and stored nowhere, as a formula is (D-057). A rollup
// names a relation of its database, a property of the related database (or its title) and what to work out: the values
// shown, a column's calculation, or the share done. It runs after the relations are read (the rows a member does not
// see already left out) and before the formulas, which may read it. A formula of the related database is worked out
// there first; one that reads relations, or leans on one that does, is not: the databases its relations name are not
// read here. Each result is put among the row's values under the rollup's id, so filters, sorts, groups, search and a
// CSV read it as any value of its result's type (`withResults`).
//
// One pass over a database keeps an index of each related database's rows by id and what each related row's value
// gives a rollup, read once; a pass ends when the related rows, the properties or the words change. Between those a
// row typed into is the only one worked out again (`RollupMemo`).

import { calcsFor, figure, readingOf } from './calc';
import type { Reading } from './calc';
import { emptyFor } from './filter';
import { formulasOf, fieldsOf, withFormulas, withResults } from './formula/columns';
import type { FormulaColumn } from './formula/columns';
import { parse, references } from './formula/parse';
import { joinCut } from './formula/value';
import { FILES_MAX, OPTION_TYPES, PEOPLE_MAX, VALUE_OPTIONS_MAX, fieldMap } from './types';
import type { Database, Field, FileRef, NumberFormat, Option, Property, RollupCalc, Row, Value, Words } from './types';
import { rowValue, sameValue, shown } from './values';

/** Why a rollup shows no values: what to choose, what is gone, or why it cannot be read here. */
export type RollupFault =
	/** No relation chosen. */
	| 'choose_relation'
	/** The relation it names is deleted or no relation any more. */
	| 'relation_gone'
	/** The relation is an other side whose relation is deleted. */
	| 'unlinked'
	/** No property of the related database chosen. */
	| 'choose_of'
	/** The property it names is deleted there. */
	| 'of_gone'
	/** The property is a rollup: a rollup of a rollup is not worked out. */
	| 'of_rollup'
	/** The property is a relation, or a formula reading relations: the databases they name are not read here. */
	| 'of_relations'
	/** The property is a formula that cannot be worked out. */
	| 'of_broken'
	/** The calculation means nothing for the property's type. */
	| 'calc'
	/** The related database is in the trash, cannot be read now, or is deleted. */
	| 'trashed'
	| 'refused'
	| 'gone';

/** What a rollup's column shows: its values' type (a multi-select's with the related options, a percent's format), or
 * why it shows none. */
export type RollupColumn =
	| { type: 'number' | 'date' | 'text' | 'multi_select' | 'person' | 'files'; format?: NumberFormat; options?: Option[] }
	| { fault: RollupFault };

/** The calculations whose figure is a share in percent. */
const PERCENTS: ReadonlySet<RollupCalc> = new Set(['percent_empty', 'percent_not_empty', 'percent_checked', 'percent_unchecked', 'percent_done']);

/** The types whose `percent_done` means something: a status, done in its *done* group; a checkbox, done ticked. */
const DONE_TYPES: ReadonlySet<Field['type']> = new Set(['status', 'checkbox']);

/** What a rollup over `field` may work out: its values shown, shown once each, every calculation its column takes
 * (`calcsFor`), and the share done over a status or a checkbox. */
export function rollupCalcs(field: Field): RollupCalc[] {
	return ['show', 'show_unique', ...calcsFor(field), ...(DONE_TYPES.has(field.type) ? (['percent_done'] as const) : [])];
}

/** What a rollup may read in `database`: each field as its readers see it (a formula under its result's type), and
 * those it cannot read here (`relational`): a relation, a rollup, a formula reading either or leaning on one that does. */
export function relatedFields(database: Database, words: Words): {
	fields: ReadonlyMap<string, Field>;
	formulas: ReadonlyMap<string, FormulaColumn>;
	relational: ReadonlySet<string>;
} {
	const formulas = formulasOf(database);
	// a formula's type and fault are known from its text alone, with no row
	const columns = withFormulas([], fieldsOf(database), formulas, words).columns;
	// a button holds nothing to roll up (D-071): left out as what cannot be read is
	const relational = new Set(database.properties.flatMap((p) => (p.type === 'relation' || p.type === 'rollup' || p.type === 'button' ? [p.id] : [])));
	const leans = new Map<string, string[]>();
	for (const formula of formulas) {
		const read = parse(formula.expr);
		if ('node' in read) leans.set(formula.id, references(read.node).flatMap((r) => (r.bare || !r.ref.startsWith('#') ? [] : [r.ref.slice(1)])));
	}
	for (let grew = true; grew; ) {
		grew = false;
		for (const [id, named] of leans) {
			if (relational.has(id) || !named.some((one) => relational.has(one))) continue;
			relational.add(id);
			grew = true;
		}
	}
	return { fields: fieldMap(withResults(database, columns)), formulas: columns, relational };
}

/** The rollup properties of `database`. */
export function rollupsOf(database: Database): Property[] {
	return database.properties.filter((p) => p.type === 'rollup');
}

/** The column a rollup's `calc` over the related `field` makes; `field` undefined while the related database is read. */
function columnFor(calc: RollupCalc, field: Field | undefined): RollupColumn {
	if (calc === 'earliest' || calc === 'latest') return { type: 'date' };
	if (PERCENTS.has(calc)) return { type: 'number', format: 'percent' };
	if (calc !== 'show' && calc !== 'show_unique') return { type: 'number' };
	if (field === undefined) return { type: 'text' };
	if (field.type !== 'title' && OPTION_TYPES.has(field.type)) {
		// a multi-select's options: the related names and colours, no status group
		return { type: 'multi_select', options: field.options.map((o) => (o.color === undefined ? { id: o.id, name: o.name } : { id: o.id, name: o.name, color: o.color })) };
	}
	if (field.type === 'person' || field.type === 'created_by' || field.type === 'edited_by') return { type: 'person' };
	return field.type === 'files' ? { type: 'files' } : { type: 'text' };
}

/** What a related database gives the rollups of one pass, each made the first time it is asked for. */
class Related {
	readonly database: Database;
	readonly #rows: readonly Row[];
	readonly #words: Words;
	#read: ReturnType<typeof relatedFields> | null = null;
	#index: ReadonlyMap<string, Row> | null = null;

	constructor(database: Database, rows: readonly Row[], words: Words) {
		this.database = database;
		this.#rows = rows;
		this.#words = words;
	}

	fields(): ReturnType<typeof relatedFields> {
		this.#read ??= relatedFields(this.database, this.#words);
		return this.#read;
	}

	/** Its rows by id, each formula a rollup may read worked out first. */
	index(): ReadonlyMap<string, Row> {
		if (this.#index !== null) return this.#index;
		const { relational } = this.fields();
		const formulas = formulasOf(this.database).filter((f) => !relational.has(f.id));
		const rows = formulas.length === 0 ? this.#rows : withFormulas(this.#rows, fieldsOf(this.database), formulas, this.#words).rows;
		this.#index = new Map(rows.map((row) => [row.id, row]));
		return this.#index;
	}
}

/** A rollup that shows values in this pass: the relation it reads and what its rows come to. */
interface Live {
	id: string;
	relation: string;
	related: Related;
	of: Field;
	calc: RollupCalc;
	column: Extract<RollupColumn, { type: unknown }>;
	/** What each related row gives, by its id, read once a pass. */
	read: Map<string, unknown>;
}

/** The value of `row`'s related rows `rows` for `live`; none for nothing to show. */
function rolled(live: Live, rows: readonly Row[], words: Words): Value | undefined {
	const once = <T>(row: Row, make: () => T): T => {
		if (live.read.has(row.id)) return live.read.get(row.id) as T;
		const made = make();
		live.read.set(row.id, made);
		return made;
	};
	const { of, calc, column } = live;
	const unique = calc === 'show_unique';
	if (calc === 'show' || calc === 'show_unique') {
		switch (column.type) {
			case 'multi_select': {
				const standing = new Set(of.options.map((o) => o.id));
				// a multi-select holds an option once, shown or shown once each
				const ids = new Set(
					rows.flatMap((row) =>
						once(row, () => {
							const v = rowValue(of, row);
							return v !== undefined && 'options' in v ? v.options.filter((id) => standing.has(id)) : [];
						})
					)
				);
				return ids.size === 0 ? undefined : { options: [...ids].slice(0, VALUE_OPTIONS_MAX) };
			}
			case 'person': {
				const ids = new Set(
					rows.flatMap((row) =>
						once(row, () => {
							const v = rowValue(of, row);
							return v !== undefined && 'people' in v ? v.people : [];
						})
					)
				);
				return ids.size === 0 ? undefined : { people: [...ids].slice(0, PEOPLE_MAX) };
			}
			case 'files': {
				let files = rows.flatMap((row) =>
					once(row, (): readonly FileRef[] => {
						const v = rowValue(of, row);
						return v !== undefined && 'files' in v ? v.files : [];
					})
				);
				if (unique) {
					const seen = new Set<string>();
					files = files.filter((f) => {
						const key = JSON.stringify(f);
						if (seen.has(key)) return false;
						seen.add(key);
						return true;
					});
				}
				return files.length === 0 ? undefined : { files: files.slice(0, FILES_MAX) };
			}
			default: {
				const parts = rows.map((row) => once(row, () => shown(of, row, words))).filter((t) => t !== '');
				const text = joinCut(unique ? new Set(parts) : parts, ', ');
				return text === '' ? undefined : { text };
			}
		}
	}
	if (calc === 'percent_done') {
		if (rows.length === 0) return undefined;
		const done = rows.reduce((n, row) => n + (once(row, () => isDone(of, row)) ? 1 : 0), 0);
		return { number: Math.round((done / rows.length) * 1000) / 10 };
	}
	const f = figure(
		calc,
		rows.map((row) => once(row, (): Reading => readingOf(calc, of, row, words)))
	);
	// nothing related: a count is 0, a share, a figure or a day is no value
	if (f === undefined || (rows.length === 0 && !('count' in f))) return undefined;
	if ('count' in f) return { number: f.count };
	if ('percent' in f) return { number: f.percent };
	if ('date' in f) return { date: f.date };
	if ('days' in f) return { number: f.days };
	return { number: f.number };
}

/** Whether a related row is done: a status in its *done* group, a ticked checkbox. */
function isDone(field: Field, row: Row): boolean {
	if (field.type !== 'status') return !emptyFor(field, row);
	const v = rowValue(field, row);
	const option = v !== undefined && 'options' in v ? field.options.find((o) => o.id === v.options[0]) : undefined;
	return option?.group === 'done';
}

/** Where a related database is: what `withRollups` asks of the world. */
export type RollupSource = (target: string) => { database: Database; rows: readonly Row[] } | undefined;

/** One pass's rollups over `database`: each one's column, those that show values, and the ids whose values are none
 * of theirs (the rest). */
function plan(
	database: Database,
	source: RollupSource,
	words: Words
): { columns: Map<string, RollupColumn>; live: Live[]; dead: string[] } {
	const columns = new Map<string, RollupColumn>();
	const live: Live[] = [];
	const targets = new Map<string, Related>();
	for (const p of rollupsOf(database)) {
		const calc = p.rollup ?? 'show';
		const at = (fault: RollupFault): void => void columns.set(p.id, { fault });
		if (p.relation === undefined) {
			at('choose_relation');
			continue;
		}
		const relation = database.properties.find((one) => one.id === p.relation);
		const target = relation?.type === 'relation' ? relation.target : undefined;
		if (relation === undefined || target === undefined) {
			at('relation_gone');
			continue;
		}
		const held = source(target);
		const state = words.related?.(relation) ?? (held === undefined ? 'reading' : 'ready');
		if (state === 'unlinked' || state === 'trashed' || state === 'refused' || state === 'gone') {
			at(state);
			continue;
		}
		if (state === 'reading' || held === undefined) {
			// the related database still being read: nothing yet, and no fault
			columns.set(p.id, columnFor(calc, undefined));
			continue;
		}
		let related = targets.get(target);
		if (related === undefined) {
			related = new Related(held.database, held.rows, words);
			targets.set(target, related);
		}
		if (p.of === undefined) {
			at('choose_of');
			continue;
		}
		const read = related.fields();
		const of = read.fields.get(p.of);
		const made = related.database.properties.find((one) => one.id === p.of)?.type;
		const formula = read.formulas.get(p.of);
		if (of === undefined) at('of_gone');
		else if (made === 'rollup') at('of_rollup');
		else if (read.relational.has(p.of)) at('of_relations');
		else if (formula !== undefined && 'fault' in formula) at('of_broken');
		else if (!rollupCalcs(of).includes(calc)) at('calc');
		else {
			const column = columnFor(calc, of) as Live['column'];
			columns.set(p.id, column);
			live.push({ id: p.id, relation: relation.id, related, of, calc, column, read: new Map() });
		}
	}
	const working = new Set(live.map((one) => one.id));
	return { columns, live, dead: [...columns.keys()].filter((id) => !working.has(id)) };
}

/** `rows` with one pass's rollups among their values. */
function apply(rows: readonly Row[], pass: ReturnType<typeof plan>, words: Words): readonly Row[] {
	if (pass.columns.size === 0) return rows;
	let changed = false;
	const out = rows.map((row) => {
		let values: Map<string, Value> | undefined;
		for (const live of pass.live) {
			const held = row.values.get(live.relation);
			const index = live.related.index();
			const related = held !== undefined && 'rows' in held ? held.rows.flatMap((id) => index.get(id) ?? []) : [];
			const next = rolled(live, related, words);
			if (sameValue(next, row.values.get(live.id))) continue;
			values ??= new Map(row.values);
			if (next === undefined) values.delete(live.id);
			else values.set(live.id, next);
		}
		// a rollup that shows nothing owns its id in the rows all the same
		for (const id of pass.dead) {
			if (!row.values.has(id)) continue;
			values ??= new Map(row.values);
			values.delete(id);
		}
		if (values === undefined) return row;
		changed = true;
		return { ...row, values };
	});
	return changed ? out : rows;
}

/**
 * `rows` with each rollup of `database` among their values, under its id: a count or a figure `{number}`, a day
 * `{date}`, the related options `{options}`, people `{people}`, files `{files}`, anything else as a text joined by
 * `, `; none for nothing to show. Each row's relation is read as it stands in `rows` (`withRelated` has left out the
 * related rows the member does not see); the related rows are read through `source`. What a row holds under a
 * rollup's id is none of the rollup's. The very `rows` are answered when nothing changes, and the very `Row` where
 * nothing did. `columns` tells each rollup's type, or its fault.
 */
export function withRollups(
	rows: readonly Row[],
	database: Database,
	source: RollupSource,
	words: Words
): { rows: readonly Row[]; columns: ReadonlyMap<string, RollupColumn> } {
	const pass = plan(database, source, words);
	return { rows: apply(rows, pass, words), columns: pass.columns };
}

/** No rollup: the one answer, so the same columns come back while a database has none. */
const NONE: ReadonlyMap<string, RollupColumn> = new Map();

/** The rollups of one view kept worked out between changes: a row given before, the same object, is not worked out
 * again while the properties, the related databases' rows and the words stay; any of them changing starts a new pass,
 * which works every row out again over one index of the related rows. */
export class RollupMemo {
	#properties = '';
	#database: Database | null = null;
	#words: Words | null = null;
	#pass: ReturnType<typeof plan> | null = null;
	#sources = new Map<string, { database: Database; rows: readonly Row[] } | undefined>();
	#rows = new WeakMap<Row, Row>();

	/** The rows' rollups worked out, as `withRollups` answers them; the same `columns` while the pass stands. */
	work(database: Database, rows: readonly Row[], source: RollupSource, words: Words): { rows: readonly Row[]; columns: ReadonlyMap<string, RollupColumn> } {
		if (!database.properties.some((p) => p.type === 'rollup')) {
			this.#pass = null;
			this.#database = null;
			return { rows, columns: NONE };
		}
		let fresh = this.#pass === null || words !== this.#words;
		if (database !== this.#database) {
			const properties = JSON.stringify(database.properties);
			fresh ||= properties !== this.#properties;
			this.#properties = properties;
			this.#database = database;
		}
		// each related database a rollup reads, as `source` has it now: its rows or its properties changed is a new pass
		const sources = new Map<string, { database: Database; rows: readonly Row[] } | undefined>();
		for (const p of rollupsOf(database)) {
			const target = database.properties.find((one) => one.id === p.relation)?.target;
			if (target === undefined || sources.has(target)) continue;
			const held = source(target);
			sources.set(target, held);
			const was = this.#sources.get(target);
			fresh ||= !this.#sources.has(target) || was?.database !== held?.database || was?.rows !== held?.rows;
		}
		this.#sources = sources;
		this.#words = words;
		if (fresh || this.#pass === null) {
			this.#pass = plan(database, source, words);
			this.#rows = new WeakMap();
		}
		const pass = this.#pass;
		const missing = rows.filter((row) => !this.#rows.has(row));
		if (missing.length > 0) {
			const worked = apply(missing, pass, words);
			missing.forEach((row, i) => this.#rows.set(row, worked[i]));
		}
		let changed = false;
		const out = rows.map((row) => {
			const done = this.#rows.get(row) ?? row;
			if (done !== row) changed = true;
			return done;
		});
		return { rows: changed ? out : rows, columns: pass.columns };
	}
}

