// A CSV's rows into a database that stands (D-053): the file read as an import reads a table (D-051), and the making of
// what its plan (`planCsv`) says once the member answers: the new properties and options, which the rows' values and
// the updated cells then name.

import * as Y from 'yjs';

import { LOCAL } from '#lib/editor/model/page';
import { parseCsv } from '#lib/import/csv';
import { decodeText } from '#lib/import/decode';
import { TEXT_MAX_BYTES } from '#lib/import/read';
import type { CsvPlan } from './csv-merge';
import type { DatabaseEdit } from './edit';
import type { NewRow } from './rows-api';
import type { Value } from './types';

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

/** What an import writes: the rows to make, and the cells of rows that stand (`title` for the title). */
export interface Written {
	rows: Array<Omit<NewRow, 'id'>>;
	cells: Array<{ row: string; prop: string; value: Value }>;
}

/**
 * The new properties and options of `plan` written by `edit` into `doc` as one step of this member's undo (D-006),
 * then the rows to make and the cells to change, their values under the ids the database gave them: `DatabaseEdit`
 * draws an id of its own for each, so the ids `planCsv` drew are carried over to them. A value of a property or an
 * option that could not be made (the database filled up meanwhile) is left out. With no `edit` (a locked database)
 * nothing is written.
 */
export function writeInto(plan: CsvPlan, edit: DatabaseEdit | null, doc: Y.Doc): Written {
	const props = new Map<string, string | null>();
	const options = new Map<string, string | null>();
	if (edit !== null && (plan.properties.length > 0 || plan.options.length > 0)) {
		doc.transact(() => {
			for (const property of plan.properties) {
				const id = edit.addProperty({ type: property.type, name: property.name });
				props.set(property.id, id);
				if (id === null) continue;
				if (property.format !== undefined) edit.setFormat(id, property.format);
				for (const option of property.options) options.set(option.id, edit.addOption(id, option.name, option.color, option.group));
			}
			for (const { prop, option } of plan.options) options.set(option.id, edit.addOption(prop, option.name, option.color, option.group));
		}, LOCAL);
	}
	/** `values` under the ids the database gave. */
	const given = (values: ReadonlyMap<string, Value>): Map<string, Value> => {
		const out = new Map<string, Value>();
		for (const [drawn, value] of values) {
			const prop = props.has(drawn) ? props.get(drawn) : drawn;
			if (prop === null || prop === undefined) continue;
			if (!('options' in value)) {
				out.set(prop, value);
				continue;
			}
			const ids = value.options.flatMap((id) => {
				const one = options.has(id) ? options.get(id) : id;
				return one === null || one === undefined ? [] : [one];
			});
			if (ids.length > 0) out.set(prop, { options: ids });
		}
		return out;
	};
	return {
		rows: plan.rows.map((row) => ({ title: row.title, icon: null, values: given(row.values) })),
		cells: plan.updates.flatMap(({ row, cells }) => [...given(cells)].map(([prop, value]) => ({ row, prop, value })))
	};
}
