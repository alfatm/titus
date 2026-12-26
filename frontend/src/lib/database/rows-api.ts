// The rows of a database on the wire (D-052): a row as the server answers it, a value as it is sent, why a write was
// not stored, and the calls the rows' store makes. Nothing here is kept: every call goes straight to the server, never
// through the query cache, since the store is the one holder of what a database's rows are in this tab.

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { DatabaseRow, DatabaseRowInput, RowFile, RowValue, RowValueInput } from '#lib/api/generated';
import { readValue } from './values';
import type { FileRef, Row, Value } from './types';

/** A row as the server answers it; a value the stored shape does not allow (two kinds, past a limit) is left out. */
export function rowOf(wire: DatabaseRow): Row {
	const values = new Map<string, Value>();
	for (const v of wire.values) {
		const value = readValue(rawOf(v));
		if (value !== undefined) values.set(v.property_id, value);
	}
	return {
		id: wire.id,
		title: wire.title,
		icon: wire.icon === undefined || wire.icon === null || wire.icon === '' ? null : wire.icon,
		position: wire.position,
		createdBy: wire.created_by,
		createdAt: wire.created_at,
		editedBy: wire.edited_by,
		editedAt: wire.edited_at,
		number: wire.number,
		values
	};
}

/** The value as the document stores it: each field the wire set, under the key the stored shape names it by. */
function rawOf(v: RowValue): Record<string, unknown> {
	const raw: Record<string, unknown> = {};
	if (v.text !== undefined && v.text !== null) raw.text = v.text;
	if (v.number !== undefined && v.number !== null) raw.number = v.number;
	if (v.checked !== undefined && v.checked !== null) raw.check = v.checked;
	if (v.options !== undefined && v.options !== null) raw.options = v.options;
	if (v.date !== undefined && v.date !== null) raw.date = v.date;
	if (v.date_end !== undefined && v.date_end !== null) raw.end = v.date_end;
	if (v.people !== undefined && v.people !== null) raw.people = v.people;
	if (v.rows !== undefined && v.rows !== null) raw.rows = v.rows;
	if (v.files !== undefined && v.files !== null) raw.files = v.files.map(fileOf);
	return raw;
}

/** A file as the document stores it: its keys in `FileRef`'s order, a type or a size only when the wire set it. */
function fileOf(f: RowFile): FileRef {
	const file: FileRef = { src: f.src, name: f.name };
	if (f.type !== undefined && f.type !== null) file.type = f.type;
	if (f.size !== undefined && f.size !== null) file.size = f.size;
	return file;
}

/** A value to send for the property `prop`; null clears it. */
export function valueInput(prop: string, value: Value | null): RowValueInput {
	if (value === null) return { property_id: prop };
	if ('text' in value) return { property_id: prop, text: value.text };
	if ('number' in value) return { property_id: prop, number: value.number };
	if ('check' in value) return { property_id: prop, checked: true };
	if ('options' in value) return { property_id: prop, options: [...value.options] };
	if ('people' in value) return { property_id: prop, people: [...value.people] };
	if ('rows' in value) return { property_id: prop, rows: [...value.rows] };
	if ('files' in value) return { property_id: prop, files: value.files.map((f) => ({ ...f })) };
	return value.end === undefined
		? { property_id: prop, date: value.date }
		: { property_id: prop, date: value.date, date_end: value.end };
}

/** Why a write was not stored. `unsent`: no answer came (the network): it may be sent again unasked. */
export type Fault = 'unsent' | 'signed-out' | 'locked' | 'trashed' | 'gone' | 'full' | 'invalid' | 'too-long' | 'refused';

/** The statuses a gateway answers with when the server behind it did not: no answer of the server's came. */
const NO_SERVER = new Set([502, 503, 504]);

/** Why a call failed: by the server's code; `unsent` when no answer of the server's came; `refused` for any other answer
 * of the server's, a failure of its own included. */
export function faultOf(error: unknown): Fault {
	if (!(error instanceof RpcError)) {
		// `fetch` rejects with a TypeError when no server answered, and with an AbortError when the request was cut.
		const lost = error instanceof TypeError || (error instanceof Error && error.name === 'AbortError');
		return lost ? 'unsent' : 'refused';
	}
	if (error.is('unauthorized')) return 'signed-out';
	if (error.is('page_locked')) return 'locked';
	if (error.is('page_trashed')) return 'trashed';
	if (error.is('not_found')) return 'gone';
	if (error.is('database_full')) return 'full';
	if (error.is('value_invalid') || error.is('icon_invalid') || error.is('invalid_body')) return 'invalid';
	if (error.is('title_too_long')) return 'too-long';
	if (error.is('internal_error') && NO_SERVER.has(error.status)) return 'unsent';
	return 'refused';
}

/** A row to make: its id drawn by the caller, so a request sent again makes nothing. */
export interface NewRow {
	id: string;
	title: string;
	icon: string | null;
	values: ReadonlyMap<string, Value>;
}

/** A row to make as the server takes it. */
export function rowInput(row: NewRow): DatabaseRowInput {
	return {
		id: row.id,
		title: row.title,
		icon: row.icon ?? undefined,
		values: [...row.values].map(([prop, value]) => valueInput(prop, value))
	};
}

/** The most rows one call makes (`createRows`). */
export const ROWS_PER_CALL = 200;

/** The largest body the server reads: axum's own limit, which it keeps. */
export const BODY_MAX_BYTES = 2 * 2 ** 20;

/** The length of an id drawn for a page: a UUID's. */
const ID_CHARS = 36;

/** The bytes of `value` written as JSON, as a request's body. */
export function jsonBytes(value: unknown): number {
	return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** `rows` cut into calls of `createRows`, in order: each of at most `ROWS_PER_CALL` rows and `BODY_MAX_BYTES` bytes as
 * `wire` writes them, measured with a database's and an `after_id`'s ids as long as drawn ones. A row past the bytes
 * alone goes in a call of its own, which the server refuses by name. */
export function rowCalls<T>(rows: readonly T[], wire: (row: T) => DatabaseRowInput): T[][] {
	const envelope = jsonBytes({ database_id: '0'.repeat(ID_CHARS), after_id: '0'.repeat(ID_CHARS), rows: [] });
	const calls: T[][] = [];
	let call: T[] = [];
	let bytes = envelope;
	for (const row of rows) {
		const size = jsonBytes(wire(row)) + 1; // and the comma before it
		if (call.length > 0 && (call.length >= ROWS_PER_CALL || bytes + size > BODY_MAX_BYTES)) {
			calls.push(call);
			call = [];
			bytes = envelope;
		}
		call.push(row);
		bytes += size;
	}
	if (call.length > 0) calls.push(call);
	return calls;
}

/** What the rows' store asks of the server. */
export interface RowsCalls {
	/** The rows named, or all of them (null); the caller keeps to 500 ids. */
	read(ids: readonly string[] | null): Promise<Row[]>;
	setValues(row: string, values: ReadonlyMap<string, Value | null>): Promise<Row>;
	/** The title as stored. */
	setTitle(row: string, title: string): Promise<string>;
	/** The caller keeps to one call's rows and bytes (`rowCalls`). */
	create(after: string | null, rows: readonly NewRow[]): Promise<Row[]>;
	/** One row made from the row template `template` (D-060), its `values` over the template's; its title and icon are
	 * the template's business, never sent. Absent: no row is made from a template, and each such creation is refused. */
	createFromTemplate?(after: string | null, row: NewRow, template: string): Promise<Row>;
	trash(row: string): Promise<void>;
	restore(row: string): Promise<void>;
	/** The copy's id. */
	copy(row: string): Promise<string>;
	/** Its new position. */
	place(row: string, after: string | null): Promise<string>;
}

/** The calls over the API for the database `database`. */
export function rowsCalls(database: string): RowsCalls {
	return {
		read: async (ids) => {
			const wire = await api.databasesservice.rows.call({
				database_id: database,
				ids: ids === null ? undefined : [...ids]
			});
			return wire.map(rowOf);
		},
		setValues: async (row, values) => {
			const wire = await api.databasesservice.setValues.call({
				id: row,
				values: [...values].map(([prop, value]) => valueInput(prop, value))
			});
			return rowOf(wire);
		},
		setTitle: async (row, title) => (await api.pagesservice.setHeader.call({ id: row, title })).title,
		create: async (after, rows) => {
			const wire = await api.databasesservice.createRows.call({
				database_id: database,
				after_id: after ?? undefined,
				rows: rows.map(rowInput)
			});
			return wire.map(rowOf);
		},
		createFromTemplate: async (after, row, template) => {
			const wire = await api.databasesservice.createRowFromTemplate.call({
				id: row.id,
				database_id: database,
				template_id: template,
				after_id: after ?? undefined,
				values: [...row.values].map(([prop, value]) => valueInput(prop, value))
			});
			return rowOf(wire);
		},
		trash: async (row) => {
			await api.pagesservice.delete.call({ id: row });
		},
		restore: async (row) => {
			await api.pagesservice.restore.call({ id: row });
		},
		copy: async (row) => (await api.pagesservice.createCopy.call({ id: row })).id,
		place: async (row, after) =>
			(await api.pagesservice.setPlace.call({ id: row, parent_id: database, after_id: after ?? undefined })).position
	};
}
