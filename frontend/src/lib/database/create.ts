// A new database's first shape (D-053), the same wherever one is made: the sidebar's *New database* and the slash
// menu's rows. As offidia starts one: a table, a list, a gallery or a feed with three empty rows, a form with none (D-067), a board with a *Status* to group by, a
// chart with a *Status* to count its rows by (D-066) and a calendar or a timeline with a *Date* to lay its days by, neither with a row: a row with no date shows on no day. A table writes no view: the table shown while no view stands is that table, and a database whose first view
// was written by its maker would differ from one made in the sidebar for nothing.

import { api } from '#lib/api';
import type { DatabaseCreateInput, DatabasePropertyInput, DatabaseViewInput, Page, ViewKind } from '#lib/api/generated';
import { noSession } from '#lib/session/session.svelte';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';
import { STATUS_COLORS } from './edit';
import type { StatusNames } from './edit';
import { faultOf } from './rows-api';
import { STATUS_GROUPS, newId } from './types';
import { statusNames } from './ui/status-names';
import { faultText } from './ui/fault-text';

/** The kinds a database is made as. */
export type NewDatabaseKind = ViewKind;

/** What a new database of a kind starts with. */
export interface FirstShape {
	properties: DatabasePropertyInput[];
	views: DatabaseViewInput[];
	/** How many empty rows are made right after it. */
	rows: number;
}

/** The empty rows a new table or list starts with, as offidia's. */
const START_ROWS = 3;

/** The first shape of a database made as `kind`, a status's options named by `names`. */
export function firstShape(kind: NewDatabaseKind, names: StatusNames): FirstShape {
	if (kind === 'table') return { properties: [], views: [], rows: START_ROWS };
	if (kind === 'list' || kind === 'gallery' || kind === 'feed') return { properties: [], views: [{ id: newId(), name: '', kind }], rows: START_ROWS };
	// a form's rows are its responses (D-067): it starts with none
	if (kind === 'form') return { properties: [], views: [{ id: newId(), name: '', kind }], rows: 0 };
	if (kind === 'calendar' || kind === 'timeline') {
		return {
			properties: [{ id: newId(), name: m.db_type_date(), type: 'date' }],
			views: [{ id: newId(), name: '', kind }],
			rows: 0
		};
	}
	const status = newId();
	const options = STATUS_GROUPS.map((group) => {
		const color = STATUS_COLORS[group];
		return { id: newId(), name: names[group], group, ...(color === undefined ? {} : { color }) };
	});
	return {
		properties: [{ id: status, name: m.db_type_status(), type: 'status', options }],
		views: [kind === 'chart' ? { id: newId(), name: '', kind } : { id: newId(), name: '', kind, group: status }],
		rows: 0
	};
}

/** Where a new database stands: under `parentId` (null: the top level), after its child `afterId` (null: first). */
export interface DatabasePlace {
	parentId: string | null;
	afterId: string | null;
}

/** Make an untitled database of `kind` at `place` through `create`, then its first rows. Answers its id, or throws what
 * `create` threw. Rows that cannot be made leave the database standing, and say so in a toast. */
export async function makeDatabase(
	place: DatabasePlace,
	kind: NewDatabaseKind,
	create: (input: DatabaseCreateInput) => Promise<Page> = (input) => api.databasesservice.create.call(input)
): Promise<string> {
	const shape = firstShape(kind, statusNames());
	const made = await create({
		id: crypto.randomUUID(),
		parent_id: place.parentId ?? undefined,
		after_id: place.afterId ?? undefined,
		title: '',
		properties: shape.properties,
		views: shape.views
	});
	if (shape.rows === 0) return made.id;
	try {
		await api.databasesservice.createRows.call({
			database_id: made.id,
			rows: Array.from({ length: shape.rows }, () => ({ id: crypto.randomUUID(), title: '' }))
		});
	} catch (error) {
		if (noSession(error) === null) toast(m.db_rows_start_failed({ fault: faultText(faultOf(error)) }));
	}
	return made.id;
}
