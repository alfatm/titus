/**
 * The making of a CSV's plan into a database that stands (D-053): the new properties and options made in one step, and
 * the rows' values and the updated cells under the ids the database gave. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { writeInto } from './csv-into';
import { FIRST_CHOICES, planCsv } from './csv-merge';
import { DatabaseEdit } from './edit';
import { readDatabase } from './read';
import { row, words } from './test-rows';
import { TITLE } from './types';
import type { Database, Row } from './types';

/** The plan of `table` into `of` over `rows`. */
function plan(table: string[][], of: Database, rows: Row[] = [], locked = false, way: 'add' | 'merge' = 'add') {
	return planCsv('t.csv', table, of, rows, null, { ...FIRST_CHOICES, way }, words(), locked);
}

describe('writeInto', () => {
	it('makes the new properties and options in one step of undo, and the rows name them by the ids the database gave', () => {
		// Mutation: each property its own step of undo, the ids `planCsv` drew sent with the rows (values of nothing), a
		// new option of an own property not made, a number's format dropped.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const kindId = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
		edit.addOption(kindId, 'Bug');
		const table = [
			['Name', 'Kind', 'Share', 'Tags'],
			['One', 'Idea', '10%', 'a, b']
		];
		const into = plan(table, readDatabase(doc));
		let steps = 0;
		doc.on('afterTransaction', (tr: Y.Transaction) => {
			if (tr.changed.size > 0) steps += 1;
		});
		const { rows: [made], cells } = writeInto(into, edit, doc);
		expect(steps).toBe(1);
		expect(cells).toEqual([]);
		const after = readDatabase(doc);
		const share = after.properties.find((p) => p.name === 'Share');
		const tags = after.properties.find((p) => p.name === 'Tags');
		const idea = after.properties.find((p) => p.id === kindId)?.options.find((o) => o.name === 'Idea');
		expect(share?.format).toBe('percent');
		expect(tags?.type).toBe('multi_select');
		expect(made.values.get(share?.id ?? '')).toEqual({ number: 10 });
		expect(made.values.get(kindId)).toEqual({ options: [idea?.id] });
		const tagIds = (made.values.get(tags?.id ?? '') as { options: string[] }).options;
		expect(tagIds.map((id) => tags?.options.find((o) => o.id === id)?.name)).toEqual(['a', 'b']);
	});

	it('hands the updated cells, the title among them, under the ids the database gave a new property and a new option', () => {
		// Mutation: an updated cell naming the drawn id of a new property or option (a value of nothing), the title's
		// change dropped from the cells.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const kindId = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
		const numberId = edit.addProperty({ type: 'number', name: 'Code' }) as string;
		const rows = [row('r1', { [numberId]: { number: 7 } }, { title: 'Old' })];
		const table = [
			['Code', 'Name', 'Kind', 'Note'],
			['7', 'New', 'Idea', 'hello']
		];
		const into = plan(table, readDatabase(doc), rows, false, 'merge');
		expect(into.key).toBe(numberId);
		const { rows: made, cells } = writeInto(into, edit, doc);
		const after = readDatabase(doc);
		const note = after.properties.find((p) => p.name === 'Note')?.id;
		const idea = after.properties.find((p) => p.id === kindId)?.options.find((o) => o.name === 'Idea')?.id;
		expect(made).toEqual([]);
		expect(cells).toEqual([
			{ row: 'r1', prop: TITLE, value: { text: 'New' } },
			{ row: 'r1', prop: kindId, value: { options: [idea] } },
			{ row: 'r1', prop: note, value: { text: 'hello' } }
		]);
	});

	it('writes nothing with no edit, and answers the rows as read', () => {
		// Mutation: a locked database written into.
		const doc = new Y.Doc();
		const into = plan([['Name'], ['One']], readDatabase(doc), [], true);
		let writes = 0;
		doc.on('afterTransaction', () => (writes += 1));
		expect(writeInto(into, null, doc)).toEqual({ rows: [{ title: 'One', icon: null, values: new Map() }], cells: [] });
		expect(writes).toBe(0);
	});
});
