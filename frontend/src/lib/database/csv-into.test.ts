/**
 * A CSV's rows into a database that stands (D-053): what the member is shown before anything is made, a locked
 * database, the rows past the limit, and the new properties and options made in one step. Each test names the
 * mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { csvInto, newOptions, writeInto } from './csv-into';
import { DatabaseEdit } from './edit';
import { readDatabase } from './read';
import { ALICE, database, prop, words } from './test-rows';

const kind = prop('k', 'select', { name: 'Kind', options: [{ id: 'o1', name: 'Bug' }] });
const db = database([prop('n', 'text', { name: 'Notes' }), kind, prop('at', 'created_at', { name: 'Created' })]);

describe('csvInto', () => {
	it('lists the columns that fill properties, the new ones with their type, the new options, and what does not fit by reason and column', () => {
		// Mutation: a column matched to no property though named as one, a new property's type unguessed, a new option of
		// an own property not counted, a cell left out unsaid, a line a cell instead of a reason and column.
		const table = [
			['Name', 'notes', 'Kind', 'Size', 'Created'],
			['One', 'a', 'Bug', '3', 'x'],
			['Two', 'b', 'Idea', '4', 'y'],
			['Three', '', 'Idea', '5', '']
		];
		const into = csvInto('t.csv', table, db, 0, words(), false);
		expect(into.titleColumn).toBe('Name');
		expect(into.matched.map((m) => [m.column, m.property.id])).toEqual([
			['notes', 'n'],
			['Kind', 'k']
		]);
		expect(into.properties.map((p) => [p.name, p.type])).toEqual([['Size', 'number']]);
		expect(into.options.map((o) => o.option.name)).toEqual(['Idea']);
		expect(newOptions(into)).toBe(1);
		expect(into.left).toEqual([{ why: 'computed', column: 'Created', count: 2 }]);
		expect(into.rows.map((r) => r.title)).toEqual(['One', 'Two', 'Three']);
		expect(into.rows[1].values.get('k')).toEqual({ options: [into.options[0].option.id] });
		expect(into.over).toBe(0);
	});

	it('takes no new property and no new option into a locked database, and still makes the rows', () => {
		// Mutation: the flag unread (a property or an option made on a locked database), the column or the cell left out
		// unsaid, the rows dropped with them.
		const table = [
			['Name', 'Size', 'Kind'],
			['One', '3', 'Bug'],
			['Two', '', 'Idea']
		];
		const into = csvInto('t.csv', table, db, 0, words(), true);
		expect(into.properties).toEqual([]);
		expect(into.options).toEqual([]);
		expect(into.left).toEqual([
			{ why: 'locked', column: 'Size', count: 1 },
			{ why: 'locked', column: 'Kind', count: 1 }
		]);
		expect(into.rows.map((r) => [r.title, [...r.values]])).toEqual([
			['One', [['k', { options: ['o1'] }]]],
			['Two', []]
		]);
	});

	it('names the rows past what the database can still hold by their count, makes none of them, and counts no cell of theirs', () => {
		// Mutation: the rows the database holds not counted against its 10 000, the rows past it made (refused whole by
		// the server), their count unsaid, or their cells counted among what does not fit.
		const table = [['Name', 'Created'], ...Array.from({ length: 5 }, (_, i) => [`r${i}`, 'x'])];
		const into = csvInto('t.csv', table, db, 9_998, words(), false);
		expect(into.rows.map((r) => r.title)).toEqual(['r0', 'r1']);
		expect(into.over).toBe(3);
		expect(into.left).toEqual([{ why: 'computed', column: 'Created', count: 2 }]);
		expect(csvInto('t.csv', table, db, 10_000, words(), false).rows).toEqual([]);
	});

	it('cuts a title past its limit and says so on the title’s column; finds a person by name', () => {
		// Mutation: a long title sent whole (`title_too_long` refuses the whole call), the cut unsaid, a person's name not
		// read as the member.
		const who = database([prop('w', 'person', { name: 'Who' })]);
		const into = csvInto('t.csv', [['Title', 'Who'], ['x'.repeat(501), 'alice']], who, 0, words(), false);
		expect(Array.from(into.rows[0].title)).toHaveLength(500);
		expect(into.left).toEqual([{ why: 'cut', column: 'Title', count: 1 }]);
		expect(into.rows[0].values.get('w')).toEqual({ people: [ALICE] });
	});
});

describe('writeInto', () => {
	it('makes the new properties and options in one step of undo, and the rows name them by the ids the database gave', () => {
		// Mutation: each property its own step of undo, the ids `fromCsv` drew sent with the rows (values of nothing), a
		// new option of an own property not made, a number's format dropped.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const kindId = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
		edit.addOption(kindId, 'Bug');
		const table = [
			['Name', 'Kind', 'Share', 'Tags'],
			['One', 'Idea', '10%', 'a, b']
		];
		const into = csvInto('t.csv', table, readDatabase(doc), 0, words(), false);
		let steps = 0;
		doc.on('afterTransaction', (tr: Y.Transaction) => {
			if (tr.changed.size > 0) steps += 1;
		});
		const [row] = writeInto(into, edit, doc);
		expect(steps).toBe(1);
		const after = readDatabase(doc);
		const share = after.properties.find((p) => p.name === 'Share');
		const tags = after.properties.find((p) => p.name === 'Tags');
		const idea = after.properties.find((p) => p.id === kindId)?.options.find((o) => o.name === 'Idea');
		expect(share?.format).toBe('percent');
		expect(tags?.type).toBe('multi_select');
		expect(row.values.get(share?.id ?? '')).toEqual({ number: 10 });
		expect(row.values.get(kindId)).toEqual({ options: [idea?.id] });
		const tagIds = (row.values.get(tags?.id ?? '') as { options: string[] }).options;
		expect(tagIds.map((id) => tags?.options.find((o) => o.id === id)?.name)).toEqual(['a', 'b']);
	});

	it('writes nothing with no edit, and answers the rows as read', () => {
		// Mutation: a locked database written into.
		const doc = new Y.Doc();
		const into = csvInto('t.csv', [['Name'], ['One']], readDatabase(doc), 0, words(), true);
		let writes = 0;
		doc.on('afterTransaction', () => (writes += 1));
		expect(writeInto(into, null, doc)).toEqual([{ title: 'One', icon: null, values: new Map() }]);
		expect(writes).toBe(0);
	});
});
