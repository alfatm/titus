/**
 * What a version of a row, and of a database, changed against the version before it (D-073): pure functions over
 * values and databases as the model reads them. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Database, Property, Value, View } from '#lib/database/types';
import { compareDatabase, compareRow, valuesGone, versionFields } from './row-compare';

const FIELDS: Property[] = [
	{ id: 'note', name: 'Note', type: 'text', options: [] },
	{ id: 'n', name: 'Amount', type: 'number', options: [] },
	{ id: 'ok', name: 'Done', type: 'checkbox', options: [] },
	{ id: 'st', name: 'Status', type: 'select', options: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] },
	{ id: 'tags', name: 'Tags', type: 'multi_select', options: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }, { id: 'z', name: 'Z' }] },
	{ id: 'day', name: 'Day', type: 'date', options: [] },
	{ id: 'who', name: 'People', type: 'person', options: [] },
	{ id: 'rel', name: 'Related', type: 'relation', options: [], target: 'db2' },
	{ id: 'files', name: 'Files', type: 'files', options: [] }
];

function values(entries: Record<string, Value>): ReadonlyMap<string, Value> {
	return new Map(Object.entries(entries));
}

describe('compareRow', () => {
	it('marks each kind of value set where nothing stood, and counts them', () => {
		// Catches: a set value marked changed or not marked; the counts not kept.
		const now = values({ note: { text: 'hi' }, n: { number: 3 }, ok: { check: true }, st: { options: ['a'] }, day: { date: '2026-12-01' } });
		const out = compareRow(FIELDS, now, values({}));
		for (const id of ['note', 'n', 'ok', 'st', 'day']) expect(out.marks.get(id)).toEqual({ mark: 'add' });
		expect(out.counts).toEqual({ add: 5, del: 0, chg: 0 });
	});

	it('marks a cleared value with what it held', () => {
		// Catches: a cleared value's old value dropped, so nothing could be struck.
		const out = compareRow(FIELDS, values({}), values({ note: { text: 'gone' }, ok: { check: true } }));
		expect(out.marks.get('note')).toEqual({ mark: 'del', was: { text: 'gone' } });
		expect(out.marks.get('ok')).toEqual({ mark: 'del', was: { check: true } });
		expect(out.counts).toEqual({ add: 0, del: 2, chg: 0 });
	});

	it('marks a value replaced whole with the old value beside it', () => {
		// Catches: a select (one option) taken as a list; a date's end ignored.
		const out = compareRow(
			FIELDS,
			values({ note: { text: 'new' }, st: { options: ['b'] }, day: { date: '2026-12-01', end: '2026-12-03' } }),
			values({ note: { text: 'old' }, st: { options: ['a'] }, day: { date: '2026-12-01' } })
		);
		expect(out.marks.get('note')).toEqual({ mark: 'chg', was: { text: 'old' } });
		expect(out.marks.get('st')).toEqual({ mark: 'chg', was: { options: ['a'] } });
		expect(out.marks.get('day')).toEqual({ mark: 'chg', was: { date: '2026-12-01' } });
	});

	it('marks a list partly changed by what came and went, what stayed kept', () => {
		// Catches: a list replaced whole; came and went swapped; a file compared by reference.
		const a = { src: 'https://e.test/a', name: 'a' };
		const b = { src: 'https://e.test/b', name: 'b' };
		const out = compareRow(
			FIELDS,
			values({ tags: { options: ['x', 'z'] }, who: { people: ['u1', 'u3'] }, rel: { rows: ['r1'] }, files: { files: [{ ...a }, b] } }),
			values({ tags: { options: ['x', 'y'] }, who: { people: ['u1', 'u2'] }, rel: { rows: ['r1', 'r2'] }, files: { files: [a] } })
		);
		expect(out.marks.get('tags')).toEqual({ mark: 'chg', kept: { options: ['x'] }, came: { options: ['z'] }, went: { options: ['y'] } });
		expect(out.marks.get('who')).toEqual({ mark: 'chg', kept: { people: ['u1'] }, came: { people: ['u3'] }, went: { people: ['u2'] } });
		expect(out.marks.get('rel')).toEqual({ mark: 'chg', kept: { rows: ['r1'] }, came: null, went: { rows: ['r2'] } });
		expect(out.marks.get('files')).toEqual({ mark: 'chg', kept: { files: [a] }, came: { files: [b] }, went: null });
		expect(out.counts.chg).toBe(4);
	});

	it('reads the same list in another order as one change, and an equal value as none', () => {
		// Catches: a reordered list marked with nothing come or gone; an unchanged value marked.
		const out = compareRow(FIELDS, values({ tags: { options: ['y', 'x'] }, n: { number: 1 } }), values({ tags: { options: ['x', 'y'] }, n: { number: 1 } }));
		expect(out.marks.get('tags')).toEqual({ mark: 'chg', was: { options: ['x', 'y'] } });
		expect(out.marks.has('n')).toBe(false);
	});

	it('reads values as today’s types read them: an option deleted since is no value', () => {
		// Catches: values compared raw, so a removed option deleted since marks a change nobody can see.
		const out = compareRow(FIELDS, values({ tags: { options: ['x'] } }), values({ tags: { options: ['x', 'gone'] } }));
		expect(out.marks.has('tags')).toBe(false);
		const cleared = compareRow(FIELDS, values({}), values({ st: { options: ['gone'] } }));
		expect(cleared.marks.has('st')).toBe(false);
	});

	it('marks everything as set on the row’s first version', () => {
		// Catches: a null base (the first version) read as no comparison.
		const out = compareRow(FIELDS, values({ note: { text: 'a' } }), null);
		expect(out.marks.get('note')).toEqual({ mark: 'add' });
	});
});

describe('the properties a version shows', () => {
	const database: Database = {
		titleName: 'Name',
		properties: [
			...FIELDS,
			{ id: 'f', name: 'Formula', type: 'formula', options: [], expr: '1' },
			{ id: 'ru', name: 'Rollup', type: 'rollup', options: [], relation: 'rel' },
			{ id: 'num', name: 'ID', type: 'row_number', options: [] },
			{ id: 'by', name: 'Made by', type: 'created_by', options: [] },
			{ id: 'back', name: 'Back', type: 'relation', options: [], target: 'db2', mirror: 'rel' }
		],
		views: []
	};

	it('leaves out every worked-out value', () => {
		// Catches: a formula, a rollup, the ID, a page's fact or the other side of a relation shown as of today.
		expect(versionFields(database).map((p) => p.id)).toEqual(FIELDS.map((p) => p.id));
	});

	it('counts the values of properties deleted since', () => {
		// Catches: values of deleted properties shown, or not counted.
		expect(valuesGone(database, values({ note: { text: 'a' }, old1: { text: 'b' }, old2: { number: 1 } }))).toBe(2);
	});
});

function view(id: string, over: Partial<View> = {}): View {
	return { id, name: '', kind: 'table', columns: [], hideEmpty: false, filter: null, sorts: [], ...over };
}

describe('compareDatabase', () => {
	const before: Database = {
		titleName: '',
		properties: [
			{ id: 'a', name: 'A', type: 'text', options: [] },
			{ id: 'b', name: 'B', type: 'select', options: [{ id: 'o1', name: 'One' }, { id: 'o2', name: 'Two' }] },
			{ id: 'c', name: 'C', type: 'number', options: [] }
		],
		views: [view('v1', { name: 'All' }), view('v2', { name: 'Board', kind: 'board' }), view('v3', { name: 'Old' })]
	};
	const now: Database = {
		titleName: 'Task',
		properties: [
			{ id: 'a', name: 'A2', type: 'text', options: [] },
			{ id: 'b', name: 'B', type: 'select', options: [{ id: 'o1', name: 'One' }, { id: 'o3', name: 'Three' }] },
			{ id: 'd', name: 'D', type: 'date', options: [] }
		],
		views: [view('v1', { name: 'All', sorts: [{ prop: 'a' }] }), view('v2', { name: 'Board', kind: 'list' }), view('v4', { name: 'New' })]
	};

	it('marks properties added, removed, renamed and retyped, a removed one where it stood', () => {
		// Catches: a removed property dropped or put last; a rename not kept; options' changes unmarked.
		const out = compareDatabase(now, before);
		expect(out.properties.map((p) => [p.id, p.mark])).toEqual([
			['title', 'chg'],
			['a', 'chg'],
			['b', 'chg'],
			['c', 'del'],
			['d', 'add']
		]);
		expect(out.properties[1]).toMatchObject({ name: 'A2', wasName: 'A' });
		expect(out.properties[2]?.options).toEqual([
			{ id: 'o1', name: 'One', mark: null },
			{ id: 'o2', name: 'Two', mark: 'del' },
			{ id: 'o3', name: 'Three', mark: 'add' }
		]);
		const retyped = compareDatabase({ ...before, properties: [{ ...before.properties[0], type: 'url' } as Property] }, { ...before, views: before.views });
		expect(retyped.properties[1]).toMatchObject({ mark: 'chg', type: 'url', wasType: 'text' });
	});

	it('marks views added, removed, renamed or rekinded, and a change of their own settings', () => {
		// Catches: a view's filter or sort change not said; a rekinded view not kept as it was.
		const out = compareDatabase(now, before);
		expect(out.views.map((v) => [v.id, v.mark, v.settings])).toEqual([
			['v1', 'chg', true],
			['v2', 'chg', false],
			['v3', 'del', false],
			['v4', 'add', false]
		]);
		expect(out.views[1]).toMatchObject({ kind: 'list', wasKind: 'board' });
		expect(out.counts).toEqual({ add: 2, del: 2, chg: 5 });
	});

	it('marks everything added on the first version, and nothing without a comparison', () => {
		// Catches: the first version (null) read as no comparison, or no comparison read as the first version.
		const first = compareDatabase(before, null);
		expect(first.properties.map((p) => p.mark)).toEqual([null, 'add', 'add', 'add']);
		expect(first.views.every((v) => v.mark === 'add')).toBe(true);
		const plain = compareDatabase(now, undefined);
		expect(plain.properties.every((p) => p.mark === null) && plain.views.every((v) => v.mark === null)).toBe(true);
		expect(plain.counts).toEqual({ add: 0, del: 0, chg: 0 });
	});

	it('says a view’s settings changed for its own columns, not for a column every view gains with a property', () => {
		// Catches: every view marked *settings changed* when a property is added or removed.
		const cols = (hidden: boolean) => [
			{ prop: 'title', hidden: false, wrap: false },
			{ prop: 'a', hidden, wrap: false }
		];
		const was: Database = { titleName: '', properties: [{ id: 'a', name: 'A', type: 'text', options: [] }], views: [view('v1', { columns: cols(false) })] };
		const grown: Database = {
			titleName: '',
			properties: [...was.properties, { id: 'b', name: 'B', type: 'text', options: [] }],
			views: [view('v1', { columns: [...cols(false), { prop: 'b', hidden: false, wrap: false }] })]
		};
		expect(compareDatabase(grown, was).views[0]).toMatchObject({ mark: null, settings: false });
		const hid: Database = { ...was, views: [view('v1', { columns: cols(true) })] };
		expect(compareDatabase(hid, was).views[0]).toMatchObject({ mark: 'chg', settings: true });
	});
});
