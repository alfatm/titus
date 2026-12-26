/**
 * A database's document read tolerantly (D-052): malformed entries skipped, marked ones absent, a view's references to
 * what is gone left out of what is read and kept in the document, the table shown while no view stands, and one call
 * of the observer a transaction. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { FORMULA_MAX } from './formula/parse';
import { observeDatabase, readDatabase } from './read';

function entry(fields: Record<string, unknown>): Y.Map<unknown> {
	const map = new Y.Map<unknown>();
	for (const [k, v] of Object.entries(fields)) map.set(k, v);
	return map;
}

/** A document whose roots hold `props` and `views` as given (nested plain objects of maps become maps). */
function docOf(props: Record<string, unknown>, views: Record<string, unknown> = {}): Y.Doc {
	const doc = new Y.Doc();
	doc.transact(() => {
		for (const [id, v] of Object.entries(props)) doc.getMap('props').set(id, v);
		for (const [id, v] of Object.entries(views)) doc.getMap('views').set(id, v);
	});
	return doc;
}

function options(list: Record<string, Record<string, unknown>>): Y.Map<unknown> {
	const map = new Y.Map<unknown>();
	for (const [id, o] of Object.entries(list)) map.set(id, entry(o));
	return map;
}

describe('readDatabase', () => {
	// Mutation: a malformed entry read or thrown on (a bad id, a plain object, an unknown type, a marked one), the
	// title's entry taken for a property, a colour or a status group not checked, a format kept on text.
	it('skips what is malformed and reads the rest', () => {
		const doc = docOf({
			title: entry({ name: 'Task' }),
			'bad id': entry({ name: 'x', type: 'text', pos: 'a0' }),
			plain: { name: 'x', type: 'text' },
			odd: entry({ name: 'x', type: 'sparkline', pos: 'a1' }),
			gone: entry({ name: 'x', type: 'text', pos: 'a2', deleted: true }),
			st: entry({
				name: 'Status',
				type: 'status',
				pos: 'a4',
				options: options({ o2: { name: 'B', pos: 'a2', group: 'weird', color: 'red_bg' }, o1: { name: 'A', pos: 'a1', group: 'done', color: 'red' }, o3: { name: 'C', pos: 'a3', deleted: true } })
			}),
			t: entry({ name: 'Notes', type: 'text', pos: 'a3', format: 'comma' })
		});
		const db = readDatabase(doc);
		expect(db.titleName).toBe('Task');
		expect(db.properties).toEqual([
			{ id: 't', name: 'Notes', type: 'text', options: [] },
			{
				id: 'st',
				name: 'Status',
				type: 'status',
				options: [
					{ id: 'o1', name: 'A', color: 'red', group: 'done' },
					{ id: 'o2', name: 'B', group: 'todo' }
				]
			}
		]);
	});

	// Mutation: the name of a title's entry a restore marked deleted read all the same, so the restored version keeps
	// the later name.
	it("forgets the title column's name once its entry is marked", () => {
		const doc = docOf({ title: entry({ name: 'Task', deleted: true }) });
		expect(readDatabase(doc).titleName).toBe('');
	});

	// Mutation: a view's column, group, filter or sort on a deleted property read, or dropped from the document too.
	it("leaves a view's references to a deleted property out of what is read, in the document still", () => {
		const cols = new Y.Map<unknown>();
		const doc = docOf(
			{ a: entry({ name: 'A', type: 'select', pos: 'a1', deleted: true }), b: entry({ name: 'B', type: 'number', pos: 'a2' }) },
			{ v: entry({ name: 'V', kind: 'chart', pos: 'a0', group: 'a', cols, filter: { op: 'and', items: [{ prop: 'a', is: 'empty' }] }, sorts: [{ prop: 'a' }, { prop: 'b', desc: true }] }) }
		);
		doc.transact(() => cols.set('a', entry({ width: 300 })));
		const [view] = readDatabase(doc).views;
		expect(view).toEqual({
			id: 'v',
			name: 'V',
			kind: 'table',
			columns: [
				{ prop: 'title', hidden: false, wrap: false },
				{ prop: 'b', hidden: false, wrap: false }
			],
			hideEmpty: false,
			filter: null,
			sorts: [{ prop: 'b', desc: true }]
		});
		const stored = doc.getMap('views').get('v') as Y.Map<unknown>;
		expect(stored.get('group')).toBe('a');
		expect(stored.get('sorts')).toHaveLength(2);
	});

	// Mutation: columns not in the view's own order, the title not first while unmoved, a width not clamped, a
	// calculation that does not fit kept, the title hidden.
	it("reads columns in the view's order with their settings", () => {
		const cols = new Y.Map<unknown>();
		const doc = docOf(
			{ a: entry({ name: 'A', type: 'number', pos: 'a1' }), b: entry({ name: 'B', type: 'text', pos: 'a2' }), c: entry({ name: 'C', type: 'checkbox', pos: 'a3' }) },
			{ v: entry({ kind: 'table', pos: 'a0', cols }) }
		);
		doc.transact(() => {
			cols.set('c', entry({ pos: 'a0', width: 5000, calc: 'sum' }));
			cols.set('a', entry({ hidden: true, calc: 'sum', wrap: true }));
			cols.set('title', entry({ hidden: true, width: 10 }));
		});
		expect(readDatabase(doc).views[0].columns).toEqual([
			{ prop: 'title', hidden: false, wrap: false, width: 60 },
			{ prop: 'c', hidden: false, wrap: false, width: 1200 },
			{ prop: 'a', hidden: true, wrap: true, calc: 'sum' },
			{ prop: 'b', hidden: false, wrap: false }
		]);
	});

	// Mutation: a board left ungrouped when it names nothing, or falling back to a select before a status.
	it('groups a board by its first status, then select', () => {
		const doc = docOf(
			{ s: entry({ name: 'S', type: 'select', pos: 'a1' }), st: entry({ name: 'St', type: 'status', pos: 'a2' }), n: entry({ name: 'N', type: 'number', pos: 'a3' }) },
			{ b: entry({ kind: 'board', pos: 'a0', group: 'n' }), t: entry({ kind: 'table', pos: 'a1' }) }
		);
		const [board, table] = readDatabase(doc).views;
		expect(board.group).toBe('st');
		expect(table.group).toBeUndefined();
	});

	// Mutation: a calendar read as a table, a stored date of another type or deleted taken, or no fallback to the first
	// date property.
	it('lays a calendar by its own date property, else the first date one', () => {
		const doc = docOf(
			{
				n: entry({ name: 'N', type: 'number', pos: 'a1' }),
				d1: entry({ name: 'D1', type: 'date', pos: 'a2' }),
				d2: entry({ name: 'D2', type: 'date', pos: 'a3' }),
				gone: entry({ name: 'G', type: 'date', pos: 'a4', deleted: true })
			},
			{ own: entry({ kind: 'calendar', pos: 'a0', date: 'd2' }), num: entry({ kind: 'calendar', pos: 'a1', date: 'n' }), dead: entry({ kind: 'calendar', pos: 'a2', date: 'gone' }) }
		);
		expect(readDatabase(doc).views.map((v) => [v.kind, v.date])).toEqual([
			['calendar', 'd2'],
			['calendar', 'd1'],
			['calendar', 'd1']
		]);
		const none = docOf({ n: entry({ name: 'N', type: 'number', pos: 'a1' }) }, { c: entry({ kind: 'calendar', pos: 'a0', date: 'n' }) });
		expect(readDatabase(none).views[0].date).toBeUndefined();
	});

	// Mutation: a gallery read as a table, a cover naming a property of another type or a deleted one kept, `none` lost,
	// a card size outside small and large kept.
	it('reads what a gallery previews and its card size, anything else as the default', () => {
		const doc = docOf(
			{
				f: entry({ name: 'F', type: 'files', pos: 'a1' }),
				t: entry({ name: 'T', type: 'text', pos: 'a2' }),
				gone: entry({ name: 'G', type: 'files', pos: 'a3', deleted: true })
			},
			{
				files: entry({ kind: 'gallery', pos: 'a0', cover: 'f', card: 'large' }),
				none: entry({ kind: 'gallery', pos: 'a1', cover: 'none', card: 'small' }),
				text: entry({ kind: 'gallery', pos: 'a2', cover: 't', card: 'medium' }),
				dead: entry({ kind: 'gallery', pos: 'a3', cover: 'gone', card: 3 })
			}
		);
		expect(readDatabase(doc).views.map((v) => [v.kind, v.cover, v.card])).toEqual([
			['gallery', 'f', 'large'],
			['gallery', 'none', 'small'],
			['gallery', undefined, undefined],
			['gallery', undefined, undefined]
		]);
	});

	// Mutation: a timeline read as a table, an end property kept that is gone, no date or the view's date, a scale
	// outside the four stored ones kept, `noSide` read from anything but true, or `side` read on the title's column.
	it("reads a timeline's end, scale, its table at the left and the columns there, anything else as none", () => {
		const doc = docOf(
			{
				d1: entry({ name: 'D1', type: 'date', pos: 'a1' }),
				d2: entry({ name: 'D2', type: 'date', pos: 'a2' }),
				n: entry({ name: 'N', type: 'number', pos: 'a3' }),
				gone: entry({ name: 'G', type: 'date', pos: 'a4', deleted: true })
			},
			{
				own: entry({ kind: 'timeline', pos: 'a0', date: 'd1', dateEnd: 'd2', scale: 'week', noSide: true, cols: options({ title: { side: true }, n: { side: true } }) }),
				same: entry({ kind: 'timeline', pos: 'a1', date: 'd2', dateEnd: 'd2', scale: 'month', noSide: 'yes' }),
				num: entry({ kind: 'timeline', pos: 'a2', dateEnd: 'n', scale: 'decade' }),
				dead: entry({ kind: 'timeline', pos: 'a3', dateEnd: 'gone' })
			}
		);
		const views = readDatabase(doc).views;
		expect(views.map((v) => [v.kind, v.date, v.dateEnd, v.scale, v.noSide])).toEqual([
			['timeline', 'd1', 'd2', 'week', true],
			['timeline', 'd2', undefined, undefined, undefined],
			['timeline', 'd1', undefined, undefined, undefined],
			['timeline', 'd1', undefined, undefined, undefined]
		]);
		expect(views[0].columns.filter((c) => c.side === true).map((c) => c.prop)).toEqual(['n']);
	});

	// Mutation: no view shown while none stands, or the table read under an id a first change would not write.
	it('shows a table over every property while no view stands', () => {
		const doc = docOf({ a: entry({ name: 'A', type: 'text', pos: 'a1' }) }, { default: entry({ kind: 'board', deleted: true }) });
		expect(readDatabase(doc).views).toEqual([
			{
				id: 'default-1',
				name: '',
				kind: 'table',
				columns: [
					{ prop: 'title', hidden: false, wrap: false },
					{ prop: 'a', hidden: false, wrap: false }
				],
				hideEmpty: false,
				filter: null,
				sorts: []
			}
		]);
		expect(readDatabase(new Y.Doc()).views[0].id).toBe('default');
	});
});

describe('a formula', () => {
	// Mutation: a formula's text read past the limit, a text that is no string or absent read as undefined (taking the
	// formula for another kind of column), its number format dropped as it is for text.
	it('reads its text within the limit, else as no text, and keeps its format', () => {
		const doc = docOf({
			ok: entry({ name: 'Ok', type: 'formula', pos: 'a1', expr: 'prop("x") + 1', format: 'percent' }),
			long: entry({ name: 'Long', type: 'formula', pos: 'a2', expr: '1'.repeat(FORMULA_MAX + 1) }),
			edge: entry({ name: 'Edge', type: 'formula', pos: 'a3', expr: '1'.repeat(FORMULA_MAX) }),
			odd: entry({ name: 'Odd', type: 'formula', pos: 'a4', expr: 42 }),
			none: entry({ name: 'None', type: 'formula', pos: 'a5' })
		});
		const db = readDatabase(doc);
		expect(db.properties.map((p) => [p.name, p.expr?.length, p.format])).toEqual([
			['Ok', 13, 'percent'],
			['Long', 0, undefined],
			['Edge', FORMULA_MAX, undefined],
			['Odd', 0, undefined],
			['None', 0, undefined]
		]);
		expect(db.properties[0].expr).toBe('prop("x") + 1');
	});
});

describe('observeDatabase', () => {
	// Mutation: the observer called once a change instead of once a transaction, for another root, after the
	// unsubscribe, or not for a change deep inside an option.
	it('calls once a transaction that touched properties or views', () => {
		const opts = options({ o: { name: 'A', pos: 'a1' } });
		const doc = docOf({ s: entry({ name: 'S', type: 'select', pos: 'a1', options: opts }) });
		let calls = 0;
		const stop = observeDatabase(doc, () => calls++);
		doc.transact(() => {
			doc.getMap('props').set('x', entry({ name: 'X', type: 'text' }));
			doc.getMap('views').set('v', entry({ kind: 'table' }));
		});
		expect(calls).toBe(1);
		doc.transact(() => (opts.get('o') as Y.Map<unknown>).set('name', 'B'));
		expect(calls).toBe(2);
		doc.getMap('blocks').set('b', entry({ type: 'paragraph' }));
		doc.getText('title').insert(0, 'T');
		expect(calls).toBe(2);
		stop();
		doc.getMap('props').set('y', entry({ name: 'Y', type: 'text' }));
		expect(calls).toBe(2);
	});
});

describe('a relation', () => {
	const TARGET = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';

	// Mutation: a relation read without its target, or with a target or a mirror the shape does not write (it would
	// point at nothing, or take values though it is another's other side); a target read on a property of another type.
	it('reads what it points at, and is skipped when that is malformed', () => {
		const doc = docOf({
			rel: entry({ name: 'Projects', type: 'relation', pos: 'a0', target: TARGET }),
			back: entry({ name: 'Tasks', type: 'relation', pos: 'a1', target: TARGET, mirror: 'rel' }),
			none: entry({ name: 'x', type: 'relation', pos: 'a2' }),
			upper: entry({ name: 'x', type: 'relation', pos: 'a3', target: TARGET.toUpperCase() }),
			odd: entry({ name: 'x', type: 'relation', pos: 'a4', target: TARGET, mirror: 'bad id' }),
			text: entry({ name: 'Notes', type: 'text', pos: 'a5', target: TARGET, mirror: 'rel' })
		});
		expect(readDatabase(doc).properties).toEqual([
			{ id: 'rel', name: 'Projects', type: 'relation', options: [], target: TARGET },
			{ id: 'back', name: 'Tasks', type: 'relation', options: [], target: TARGET, mirror: 'rel' },
			{ id: 'text', name: 'Notes', type: 'text', options: [] }
		]);
	});
});
