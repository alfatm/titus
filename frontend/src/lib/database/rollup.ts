// Rollups over relations (D-061): what a row's related rows come to, worked out in the reader's browser over the rows
// of the related database it has read for the relation (D-055), and stored nowhere, as a formula is (D-057). A rollup
// names a relation of its database, a property of the related database (or its title) and what to work out: the values
// shown, a column's calculation, or the share done. It runs after the relations are read (the rows a member does not
// see already left out) and before the formulas, which may read it. What it reads of the related database is worked
// out there first, in that database's own order (`worked.ts`): its relations, its rollups and its formulas, only those
// the property read needs. Those may read databases further away, at most `REACH_MAX` from the one shown; a rollup
// that would read past them, or that comes back to itself through any databases, is a fault, never a hang. Each result
// is put among the row's values under the rollup's id, so filters, sorts, groups, search and a CSV read it as any value
// of its result's type (`withResults`).
//
// One pass over a database keeps, for each rollup, an index of the related rows by id and what each related row's
// value gives it, read once; a pass ends when the rows of any database it reads, the properties or the words change.
// Between those a row typed into is the only one worked out again (`RollupMemo`).

import { calcsFor, figure, readingOf } from './calc';
import type { Reading } from './calc';
import { emptyFor } from './filter';
import type { ResultColumn } from './formula/columns';
import { parse, references } from './formula/parse';
import { joinCut } from './formula/value';
import { FILES_MAX, OPTION_TYPES, PEOPLE_MAX, ROWS_MAX, VALUE_OPTIONS_MAX, fieldMap } from './types';
import type { Database, Field, FileRef, NumberFormat, Option, Property, RollupCalc, Row, Value, Words } from './types';
import { rowValue, sameValue, shown } from './values';
import { DatabaseWork } from './worked';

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
	/** It comes back to itself through the rollups it reads, in any databases. */
	| 'cycle'
	/** What it reads needs a database more than `REACH_MAX` away from the one shown. */
	| 'too_far'
	/** The property is a formula or a rollup that cannot be worked out. */
	| 'of_broken'
	/** The calculation means nothing for the property's type. */
	| 'calc'
	/** The related database is in the trash, cannot be read now, or is deleted. */
	| 'trashed'
	| 'refused'
	| 'gone';

/** What a rollup's column shows: its values' type (a multi-select's with the related options, a percent's format, a
 * relation's database), or why it shows none. */
export type RollupColumn =
	| { type: 'number' | 'date' | 'text' | 'multi_select' | 'person' | 'files' | 'relation'; format?: NumberFormat; options?: Option[]; target?: string }
	| { fault: RollupFault };

/** How many databases away from the one shown a rollup reads at most (D-061). */
export const REACH_MAX = 3;

/** Where a pass stands: the database worked out (its page `id`), how many databases away from the one shown, and the
 * rollups it is worked out for, each `<database>#<rollup>`. The one shown stands at 0 with none. */
export interface Reach {
	id: string;
	depth: number;
	chain: readonly string[];
}

/** Where the database shown stands; `id` none when the caller does not say it (a ring through it is then cut by the
 * reach). */
const SHOWN: Reach = { id: '', depth: 0, chain: [] };

/** The calculations whose figure is a share in percent. */
const PERCENTS: ReadonlySet<RollupCalc> = new Set(['percent_empty', 'percent_not_empty', 'percent_checked', 'percent_unchecked', 'percent_done']);

/** The types whose `percent_done` means something: a status, done in its *done* group; a checkbox, done ticked. */
const DONE_TYPES: ReadonlySet<Field['type']> = new Set(['status', 'checkbox']);

/** What a rollup over `field` may work out: its values shown, shown once each, every calculation its column takes
 * (`calcsFor`), and the share done over a status or a checkbox. */
export function rollupCalcs(field: Field): RollupCalc[] {
	return ['show', 'show_unique', ...calcsFor(field), ...(DONE_TYPES.has(field.type) ? (['percent_done'] as const) : [])];
}

/** The property ids of `database` that reading `of` needs worked out there: `of`, the properties a formula among them
 * names, the relation a rollup among them reads. */
function closureOf(database: Database, of: string): ReadonlySet<string> {
	const byId = new Map(database.properties.map((p) => [p.id, p]));
	const out = new Set<string>();
	const walk = (id: string): void => {
		const p = byId.get(id);
		if (p === undefined || out.has(id)) return;
		out.add(id);
		if (p.type === 'rollup' && p.relation !== undefined) walk(p.relation);
		if (p.type !== 'formula') return;
		const read = parse(p.expr ?? '');
		if (!('node' in read)) return;
		for (const r of references(read.node)) if (!r.bare && r.ref.startsWith('#')) walk(r.ref.slice(1));
	};
	walk(of);
	return out;
}

/** `database` with only the properties reading `of` needs, and no view: what a rollup works out of it. */
function prunedFor(database: Database, of: string): Database {
	const needed = closureOf(database, of);
	return { ...database, properties: database.properties.filter((p) => needed.has(p.id)), views: [] };
}

/**
 * Every database the rollups of `database` (the page `id`) read, as far as `databaseOf` knows their properties: the
 * databases their relations name, and further those a property read there needs (a relation's, a rollup's, through
 * formulas), at most `REACH_MAX` away. What the page joins beside its own relations' databases, and what a pass
 * looks at to know whether it still stands.
 */
export function reachedBy(id: string, database: Database, databaseOf: (target: string) => Database | undefined): ReadonlySet<string> {
	const out = new Set<string>();
	const visit = (at: string, db: Database, p: Property, depth: number, chain: readonly string[]): void => {
		const key = `${at}#${p.id}`;
		if (chain.includes(key) || depth >= REACH_MAX) return;
		const target = db.properties.find((one) => one.id === p.relation && one.type === 'relation')?.target;
		if (target === undefined) return;
		out.add(target);
		const related = databaseOf(target);
		if (related === undefined || p.of === undefined) return;
		const needed = closureOf(related, p.of);
		for (const q of related.properties) {
			if (!needed.has(q.id)) continue;
			if (q.type === 'relation' && q.target !== undefined && depth + 2 <= REACH_MAX) out.add(q.target);
			if (q.type === 'rollup') visit(target, related, q, depth + 1, [...chain, key]);
		}
	};
	for (const p of rollupsOf(database)) visit(id, database, p, 0, []);
	return out;
}

/**
 * What a rollup may read of the related database `target`, as its readers see it: each field under its result's type
 * (a formula's, a rollup's), the buttons left out, which hold nothing (D-071). `databaseOf` gives what is known of a
 * database's properties; no row is read. Undefined while `target` is not known.
 */
export function relatedFields(target: string, databaseOf: (target: string) => Database | undefined, words: Words): ReadonlyMap<string, Field> | undefined {
	const database = databaseOf(target);
	if (database === undefined) return undefined;
	const worked = new DatabaseWork<Words>().work({
		id: target,
		database,
		rows: [],
		source: (t) => {
			const held = databaseOf(t);
			return held === undefined ? undefined : { database: held, rows: [] };
		},
		row: words.row,
		words: () => words,
		reach: { depth: 1, chain: [] }
	});
	const fields = new Map(fieldMap(worked.database));
	for (const p of database.properties) if (p.type === 'button') fields.delete(p.id);
	return fields;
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
	// a relation's rows, as its cell shows them, each once
	if (field.type === 'relation' && field.target !== undefined) return { type: 'relation', target: field.target };
	return field.type === 'files' ? { type: 'files' } : { type: 'text' };
}

/** The faults of what a rollup reads that are said as its own: where it stands, and what cannot be read. */
const PASSED: ReadonlySet<RollupFault> = new Set(['cycle', 'too_far', 'trashed', 'refused', 'gone', 'unlinked']);

/** What the related database gives one rollup in a pass: its rows with the property read worked out there first, in
 * that database's own order, each made the first time it is asked for. */
class Related {
	readonly #target: string;
	readonly #database: Database;
	readonly #rows: readonly Row[];
	readonly #of: string;
	readonly #source: RollupSource;
	readonly #words: Words;
	readonly #reach: Reach;
	#worked: { database: Database; rows: readonly Row[]; columns: ReadonlyMap<string, ResultColumn> } | null = null;
	#index: ReadonlyMap<string, Row> | null = null;

	constructor(target: string, held: { database: Database; rows: readonly Row[] }, of: string, source: RollupSource, words: Words, reach: Reach) {
		this.#target = target;
		this.#database = prunedFor(held.database, of);
		this.#rows = held.rows;
		this.#of = of;
		this.#source = source;
		this.#words = words;
		this.#reach = reach;
	}

	/** The related database worked out for the property read: its relations, its rollups, its formulas (`worked.ts`). */
	private worked(): { database: Database; rows: readonly Row[]; columns: ReadonlyMap<string, ResultColumn> } {
		this.#worked ??= new DatabaseWork<Words>().work({
			id: this.#target,
			database: this.#database,
			rows: this.#rows,
			source: this.#source,
			row: this.#words.row,
			words: () => this.#words,
			reach: { depth: this.#reach.depth, chain: this.#reach.chain }
		});
		return this.#worked;
	}

	/** Each field there as its readers see it. */
	fields(): ReadonlyMap<string, Field> {
		return fieldMap(this.worked().database);
	}

	/** Why the property read cannot be worked out, said as the rollup's own: a ring or a reach past the limit among what it
	 * needs, a database there that cannot be read, a formula or a rollup with a fault of its own; undefined for none. */
	fault(): RollupFault | undefined {
		const { columns } = this.worked();
		const said: RollupFault[] = [];
		for (const p of this.#database.properties) {
			const column = columns.get(p.id);
			if (column !== undefined && 'fault' in column) {
				if (p.type === 'rollup' && PASSED.has(column.fault as RollupFault)) said.push(column.fault as RollupFault);
				else if (p.id === this.#of) said.push('of_broken');
			}
			if (p.type !== 'relation') continue;
			if (this.#reach.depth >= REACH_MAX) said.push('too_far');
			const state = this.#words.related?.(p);
			if (state !== undefined && PASSED.has(state as RollupFault)) said.push(state as RollupFault);
		}
		return ['cycle', 'too_far', 'trashed', 'refused', 'gone', 'unlinked', 'of_broken'].find((one) => said.includes(one as RollupFault)) as RollupFault | undefined;
	}

	/** Its rows by id, worked out. */
	index(): ReadonlyMap<string, Row> {
		this.#index ??= new Map(this.worked().rows.map((row) => [row.id, row]));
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
			case 'relation': {
				// the related rows' rows, each once, as a relation's cell shows them
				const ids = new Set(
					rows.flatMap((row) =>
						once(row, () => {
							const v = rowValue(of, row);
							return v !== undefined && 'rows' in v ? v.rows : [];
						})
					)
				);
				return ids.size === 0 ? undefined : { rows: [...ids].slice(0, ROWS_MAX) };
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
	words: Words,
	reach: Reach
): { columns: Map<string, RollupColumn>; live: Live[]; dead: string[] } {
	const columns = new Map<string, RollupColumn>();
	const live: Live[] = [];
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
		const key = `${reach.id}#${p.id}`;
		if (reach.chain.includes(key)) {
			at('cycle');
			continue;
		}
		if (reach.depth >= REACH_MAX) {
			at('too_far');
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
		if (p.of === undefined) {
			at('choose_of');
			continue;
		}
		const related = new Related(target, held, p.of, source, words, { id: target, depth: reach.depth + 1, chain: [...reach.chain, key] });
		const of = related.fields().get(p.of);
		const fault = of === undefined || held.database.properties.find((one) => one.id === p.of)?.type === 'button' ? 'of_gone' : related.fault();
		if (fault !== undefined) at(fault);
		else if (of === undefined || !rollupCalcs(of).includes(calc)) at('calc');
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
 * nothing did. `columns` tells each rollup's type, or its fault. `reach` says where the database stands among those
 * a rollup reads.
 */
export function withRollups(
	rows: readonly Row[],
	database: Database,
	source: RollupSource,
	words: Words,
	reach: Reach = SHOWN
): { rows: readonly Row[]; columns: ReadonlyMap<string, RollupColumn> } {
	const pass = plan(database, source, words, reach);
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
	#reach: Reach = SHOWN;
	#rows = new WeakMap<Row, Row>();

	/** The rows' rollups worked out, as `withRollups` answers them; the same `columns` while the pass stands. */
	work(
		database: Database,
		rows: readonly Row[],
		source: RollupSource,
		words: Words,
		reach: Reach = SHOWN
	): { rows: readonly Row[]; columns: ReadonlyMap<string, RollupColumn> } {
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
		// each database a rollup reads, as `source` has it now: its rows or its properties changed is a new pass
		const sources = new Map<string, { database: Database; rows: readonly Row[] } | undefined>();
		for (const target of reachedBy(reach.id, database, (t) => source(t)?.database)) {
			const held = source(target);
			sources.set(target, held);
			const was = this.#sources.get(target);
			fresh ||= !this.#sources.has(target) || was?.database !== held?.database || was?.rows !== held?.rows;
		}
		this.#sources = sources;
		this.#words = words;
		fresh ||= reach.id !== this.#reach.id || reach.depth !== this.#reach.depth || reach.chain.join() !== this.#reach.chain.join();
		this.#reach = reach;
		if (fresh || this.#pass === null) {
			this.#pass = plan(database, source, words, reach);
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

