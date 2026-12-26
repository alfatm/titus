// A CSV's rows into a database that stands (D-053): the file read as an import reads a table (D-051), its columns
// filling the database's properties by name and the rest made new properties of a guessed type (`fromCsv`); what the
// member is shown before anything is made; and the making of the new properties and options, which the rows' values
// then name.

import * as Y from 'yjs';

import { LOCAL } from '#lib/editor/model/page';
import { parseCsv } from '#lib/import/csv';
import { decodeText } from '#lib/import/decode';
import { TITLE_MAX_CHARS } from '#lib/import/fit';
import { DATABASE_ROWS_MAX, TEXT_MAX_BYTES } from '#lib/import/read';
import { fromCsv } from './csv';
import type { LeftWhy } from './csv';
import type { DatabaseEdit } from './edit';
import type { NewRow } from './rows-api';
import type { Database, Option, Property, ReadWords, Value } from './types';

/** A file's rows, or why there are none to show: past the import's limit on a text, not readable, nothing in it. */
export type CsvRead = { table: string[][] } | { fault: 'too_large' | 'unreadable' | 'empty' };

/** The rows of a `.csv` or `.tsv` file, read as an import reads one. */
export async function readCsvFile(file: File): Promise<CsvRead> {
	if (file.size > TEXT_MAX_BYTES) return { fault: 'too_large' };
	let bytes: Uint8Array;
	try {
		bytes = new Uint8Array(await file.arrayBuffer());
	} catch {
		return { fault: 'unreadable' };
	}
	const table = parseCsv(decodeText(bytes), /\.tsv$/i.test(file.name));
	return table.length === 0 ? { fault: 'empty' } : { table };
}

/** What does not fit, one line a reason and column, with how many cells of the rows to be made. */
export interface IntoLine {
	why: LeftWhy;
	/** The column's name as the file's first row gives it. */
	column: string;
	count: number;
}

/** What a CSV's rows come to in a database, before anything is made. */
export interface CsvInto {
	/** The file's name. */
	file: string;
	/** The column that gives the rows' titles, by its name. */
	titleColumn: string;
	/** The rows to make, in the file's order: at most what the database can still hold. */
	rows: Array<{ title: string; values: Map<string, Value> }>;
	/** The rows past what the database can still hold: not made. */
	over: number;
	/** The columns that fill a property the database has. */
	matched: Array<{ column: string; property: Property }>;
	/** The new properties, with their options; ids drawn. */
	properties: Property[];
	/** New options of the database's own properties. */
	options: Array<{ prop: string; option: Option }>;
	/** What does not fit. */
	left: IntoLine[];
}

/** How many options the new properties bring and the database's own gain. */
export function newOptions(into: CsvInto): number {
	return into.options.length + into.properties.reduce((n, p) => n + p.options.length, 0);
}

/**
 * The table of the file `file` as rows of `database`, which holds `held` rows: `fromCsv` read with `words` (a person
 * found by name as `memberNamed` finds one), taking no new property or option when `locked`. The rows past what the
 * database can still hold of its 10 000 are counted and dropped, and what did not fit in the rest is counted by reason
 * and column; a title past its limit is cut to it and counted on the title's column.
 */
export function csvInto(file: string, table: readonly string[][], database: Database, held: number, words: ReadWords, locked: boolean): CsvInto {
	const csv = fromCsv(table, database, words, locked);
	const head = table[0] ?? [];
	const nameOf = (column: number): string => (head[column] ?? '').trim();
	const room = Math.max(0, DATABASE_ROWS_MAX - held);
	const kept = csv.rows.slice(0, room);
	const lines = new Map<string, IntoLine>();
	const line = (why: LeftWhy, column: string): IntoLine => {
		const key = `${why}\u0000${column}`;
		let one = lines.get(key);
		if (one === undefined) {
			one = { why, column, count: 0 };
			lines.set(key, one);
		}
		return one;
	};
	for (const left of csv.left) {
		if (left.row > kept.length) continue;
		const one = line(left.why, nameOf(left.column));
		if (left.row > 0) one.count += 1;
	}
	const titleColumn = nameOf(csv.titleColumn);
	const rows = kept.map((row) => {
		const chars = Array.from(row.title);
		if (chars.length <= TITLE_MAX_CHARS) return row;
		line('cut', titleColumn).count += 1;
		return { ...row, title: chars.slice(0, TITLE_MAX_CHARS).join('') };
	});
	const own = new Map(database.properties.map((p) => [p.id, p]));
	const matched = csv.matched.flatMap(({ column, prop }) => {
		const property = own.get(prop);
		return property === undefined ? [] : [{ column: nameOf(column), property }];
	});
	return {
		file,
		titleColumn,
		rows,
		over: csv.rows.length - kept.length,
		matched,
		properties: csv.properties,
		options: csv.options,
		left: [...lines.values()]
	};
}

/**
 * The new properties and options of `into` written by `edit` into `doc` as one step of this member's undo (D-006),
 * then the rows to make, their values under the ids the database gave them: `DatabaseEdit` draws an id of its own for
 * each, so the ids `fromCsv` drew are carried over to them. A value of a property or an option that could not be made
 * (the database filled up meanwhile) is left out. With no `edit` (a locked database) nothing is written.
 */
export function writeInto(into: CsvInto, edit: DatabaseEdit | null, doc: Y.Doc): Array<Omit<NewRow, 'id'>> {
	const props = new Map<string, string | null>();
	const options = new Map<string, string | null>();
	if (edit !== null && (into.properties.length > 0 || into.options.length > 0)) {
		doc.transact(() => {
			for (const property of into.properties) {
				const id = edit.addProperty({ type: property.type, name: property.name });
				props.set(property.id, id);
				if (id === null) continue;
				if (property.format !== undefined) edit.setFormat(id, property.format);
				for (const option of property.options) options.set(option.id, edit.addOption(id, option.name, option.color, option.group));
			}
			for (const { prop, option } of into.options) options.set(option.id, edit.addOption(prop, option.name, option.color, option.group));
		}, LOCAL);
	}
	return into.rows.map((row) => {
		const values = new Map<string, Value>();
		for (const [drawn, value] of row.values) {
			const prop = props.has(drawn) ? props.get(drawn) : drawn;
			if (prop === null || prop === undefined) continue;
			if (!('options' in value)) {
				values.set(prop, value);
				continue;
			}
			const ids = value.options.flatMap((id) => {
				const given = options.has(id) ? options.get(id) : id;
				return given === null || given === undefined ? [] : [given];
			});
			if (ids.length > 0) values.set(prop, { options: ids });
		}
		return { title: row.title, icon: null, values };
	});
}
