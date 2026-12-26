/**
 * Rollups over relations (D-061): what each calculation comes to over each kind of related value, the related rows a
 * member does not see left out, an other side, the values shown, a formula of the related database, every fault, a
 * formula over a rollup, the column read as one of its result's type, the settings stored, writes refused, and the
 * speed of a pass. Each test names the mutation it catches.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { calculate } from './calc';
import { toCsv } from './csv';
import { DatabaseEdit } from './edit';
import { applyFilter } from './filter';
import { withResults } from './formula/columns';
import { groupRows } from './group';
import { readDatabase } from './read';
import { writeRowValue } from './row-doc';
import { RollupMemo, rollupCalcs, withRollups } from './rollup';
import type { RollupColumn, RollupSource } from './rollup';
import { applySorts } from './sort';
import { ALICE, BOB, database, prop, row, words } from './test-rows';
import { TEXT_MAX, isComputed } from './types';
import type { Database, Property, RelatedShow, Row, RollupCalc, Value, View, Words } from './types';
import { DatabaseWork } from './worked';

const PROJECTS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TASKS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const [p1, p2, p3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const [t1, t2, t3, t4] = ['4', '5', '6', '7'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const ASSET = `asset:${'a'.repeat(64)}`;

/** Tasks: hours, a done box, a status, tags, a due date, an owner, files, a note, a formula over the hours, one reading
 * its relation back to projects and one leaning on that, a broken one, a rollup of its own. */
const tasks: Database = database([
	prop('hours', 'number'),
	prop('done', 'checkbox'),
	prop('st', 'status', {
		options: [
			{ id: 'todo', name: 'To do', group: 'todo' },
			{ id: 'fin', name: 'Done', color: 'green', group: 'done' }
		]
	}),
	prop('tags', 'multi_select', {
		options: [
			{ id: 'x', name: 'X', color: 'red' },
			{ id: 'y', name: 'Y' }
		]
	}),
	prop('due', 'date'),
	prop('owner', 'person'),
	prop('att', 'files'),
	prop('note', 'text'),
	prop('proj', 'relation', { target: PROJECTS }),
	prop('fx', 'formula', { expr: 'prop("#hours") * 2' }),
	prop('fxr', 'formula', { expr: 'length(prop("#proj"))' }),
	prop('fxl', 'formula', { expr: 'prop("#fxr") + 1' }),
	prop('bad', 'formula', { expr: 'prop("#hours") +' }),
	prop('own', 'rollup', { relation: 'proj', of: 'title', rollup: 'count_all' })
]);

function taskRows(): Row[] {
	return [
		row(
			t1,
			{
				hours: { number: 2 },
				done: { check: true },
				st: { options: ['fin'] },
				tags: { options: ['x', 'y'] },
				due: { date: '2026-12-01' },
				owner: { people: [ALICE] },
				att: { files: [{ src: ASSET, name: 'a.pdf', type: 'application/pdf', size: 3 }] },
				note: { text: 'alpha' },
				proj: { rows: [p1] }
			},
			{ title: 'One' }
		),
		row(
			t2,
			{
				hours: { number: 3.5 },
				st: { options: ['todo'] },
				tags: { options: ['x'] },
				due: { date: '2026-12-05', end: '2026-12-09' },
				owner: { people: [ALICE, BOB] },
				att: { files: [{ src: ASSET, name: 'a.pdf', type: 'application/pdf', size: 3 }] },
				note: { text: 'alpha' },
				proj: { rows: [p1] }
			},
			{ title: 'Two' }
		),
		row(t3, { note: { text: 'beta' } }, { title: 'Three' }),
		row(t4, { hours: { number: 10 } }, { title: 'Four' })
	];
}

/** A rollup over projects' relation `rel` to tasks. */
function rollup(id: string, of: string | undefined, calc: RollupCalc, over: Partial<Property> = {}): Property {
	return prop(id, 'rollup', { relation: 'rel', ...(of === undefined ? {} : { of }), rollup: calc, ...over });
}

function projectsWith(...rollups: Property[]): Database {
	return database([prop('rel', 'relation', { target: TASKS }), ...rollups]);
}

/** Projects: p1 related to t1, t2 and t3; p2 to nothing; p3 to t4 alone. */
function projectRows(): Row[] {
	return [row(p1, { rel: { rows: [t1, t2, t3] } }), row(p2), row(p3, { rel: { rows: [t4] } })];
}

const source = (rows: readonly Row[] = taskRows(), db: Database = tasks): RollupSource => (target) => (target === TASKS ? { database: db, rows } : undefined);

function said(show: RelatedShow): Words {
	return { ...words(), related: () => show };
}

/** Each rollup's value for each project, by rollup id. */
function results(calcs: Record<string, [string | undefined, RollupCalc]>, w: Words = said('ready')): Map<string, Array<Value | undefined>> {
	const db = projectsWith(...Object.entries(calcs).map(([id, [of, calc]]) => rollup(id, of, calc)));
	const out = withRollups(projectRows(), db, source(), w);
	return new Map(Object.keys(calcs).map((id) => [id, out.rows.map((r) => r.values.get(id))]));
}

describe('withRollups', () => {
	// Mutation: a calculation's figure taken from the wrong rows (the related rows of another project, the whole related
	// database), a median of an even count as its upper middle, a range as the largest alone, a share not in percent.
	it('works out every calculation over numbers', () => {
		const r = results({
			all: ['hours', 'count_all'],
			vals: ['hours', 'count_values'],
			uniq: ['note', 'unique'],
			empty: ['hours', 'empty'],
			full: ['hours', 'not_empty'],
			pe: ['hours', 'percent_empty'],
			pn: ['hours', 'percent_not_empty'],
			sum: ['hours', 'sum'],
			avg: ['hours', 'average'],
			med: ['hours', 'median'],
			min: ['hours', 'min'],
			max: ['hours', 'max'],
			range: ['hours', 'range']
		});
		expect(r.get('all')?.[0]).toEqual({ number: 3 });
		expect(r.get('vals')?.[0]).toEqual({ number: 2 });
		expect(r.get('uniq')?.[0]).toEqual({ number: 2 });
		expect(r.get('empty')?.[0]).toEqual({ number: 1 });
		expect(r.get('full')?.[0]).toEqual({ number: 2 });
		expect(r.get('pe')?.[0]).toEqual({ number: 33.3 });
		expect(r.get('pn')?.[0]).toEqual({ number: 66.7 });
		expect(r.get('sum')?.[0]).toEqual({ number: 5.5 });
		expect(r.get('avg')?.[0]).toEqual({ number: 2.75 });
		expect(r.get('med')?.[0]).toEqual({ number: 2.75 });
		expect(r.get('min')?.[0]).toEqual({ number: 2 });
		expect(r.get('max')?.[0]).toEqual({ number: 3.5 });
		expect(r.get('range')?.[0]).toEqual({ number: 1.5 });
		expect(r.get('sum')?.[2]).toEqual({ number: 10 });
	});

	// Mutation: a range's end left out of the latest day, the days between counted from the first end, a date not a date.
	it('works out the dates', () => {
		const r = results({ first: ['due', 'earliest'], last: ['due', 'latest'], span: ['due', 'date_range'] });
		expect(r.get('first')?.[0]).toEqual({ date: '2026-12-01' });
		expect(r.get('last')?.[0]).toEqual({ date: '2026-12-09' });
		expect(r.get('span')?.[0]).toEqual({ number: 8 });
	});

	// Mutation: an unticked box counted as ticked, a status done by any option, the share done over the ticked alone.
	it('counts ticks and the share done of a checkbox and a status', () => {
		const r = results({
			on: ['done', 'checked'],
			off: ['done', 'unchecked'],
			pon: ['done', 'percent_checked'],
			poff: ['done', 'percent_unchecked'],
			dbox: ['done', 'percent_done'],
			dst: ['st', 'percent_done']
		});
		expect(r.get('on')?.[0]).toEqual({ number: 1 });
		expect(r.get('off')?.[0]).toEqual({ number: 2 });
		expect(r.get('pon')?.[0]).toEqual({ number: 33.3 });
		expect(r.get('poff')?.[0]).toEqual({ number: 66.7 });
		expect(r.get('dbox')?.[0]).toEqual({ number: 33.3 });
		expect(r.get('dst')?.[0]).toEqual({ number: 33.3 });
	});

	// Mutation: nothing related counted as no value (a project with no task shows no count), or a share, a sum, a mean
	// or a day of nothing shown as 0.
	it('counts 0 over nothing related, and gives no share, sum, mean or day', () => {
		const r = results({
			all: ['hours', 'count_all'],
			empty: ['hours', 'empty'],
			pe: ['hours', 'percent_empty'],
			sum: ['hours', 'sum'],
			avg: ['hours', 'average'],
			first: ['due', 'earliest'],
			done: ['st', 'percent_done'],
			show: ['note', 'show']
		});
		expect(r.get('all')?.[1]).toEqual({ number: 0 });
		expect(r.get('empty')?.[1]).toEqual({ number: 0 });
		for (const id of ['pe', 'sum', 'avg', 'first', 'done', 'show']) expect(r.get(id)?.[1]).toBeUndefined();
	});

	// Mutation: options shown as a text, their names or colours not the related property's, an option twice in one
	// value, a status's group kept on a multi-select's pill.
	it('shows options as a multi-select of the related options', () => {
		const db = projectsWith(rollup('ro', 'tags', 'show'), rollup('rs', 'st', 'show'));
		const out = withRollups(projectRows(), db, source(), said('ready'));
		expect(out.columns.get('ro')).toEqual({
			type: 'multi_select',
			options: [
				{ id: 'x', name: 'X', color: 'red' },
				{ id: 'y', name: 'Y' }
			]
		});
		expect(out.rows[0].values.get('ro')).toEqual({ options: ['x', 'y'] });
		expect(out.columns.get('rs')).toEqual({
			type: 'multi_select',
			options: [
				{ id: 'todo', name: 'To do' },
				{ id: 'fin', name: 'Done', color: 'green' }
			]
		});
		expect(out.rows[0].values.get('rs')).toEqual({ options: ['fin', 'todo'] });
	});

	// Mutation: people shown as names in a text, a member twice; files deduplicated by `show`, or not by `show_unique`;
	// a text not joined by `, `, an empty one joined in, or `show_unique` keeping a text twice.
	it('shows people, files and texts', () => {
		const db = projectsWith(
			rollup('pp', 'owner', 'show'),
			rollup('fa', 'att', 'show'),
			rollup('fu', 'att', 'show_unique'),
			rollup('tx', 'note', 'show'),
			rollup('tu', 'note', 'show_unique'),
			rollup('ti', 'title', 'show')
		);
		const out = withRollups(projectRows(), db, source(), said('ready'));
		expect(out.columns.get('pp')).toEqual({ type: 'person' });
		expect(out.rows[0].values.get('pp')).toEqual({ people: [ALICE, BOB] });
		expect(out.columns.get('fa')).toEqual({ type: 'files' });
		expect((out.rows[0].values.get('fa') as { files: unknown[] }).files).toHaveLength(2);
		expect((out.rows[0].values.get('fu') as { files: unknown[] }).files).toHaveLength(1);
		expect(out.columns.get('tx')).toEqual({ type: 'text' });
		expect(out.rows[0].values.get('tx')).toEqual({ text: 'alpha, alpha, beta' });
		expect(out.rows[0].values.get('tu')).toEqual({ text: 'alpha, beta' });
		expect(out.rows[0].values.get('ti')).toEqual({ text: 'One, Two, Three' });
	});

	// Mutation: a shown text past the stored limit kept whole.
	it('cuts a shown text at the limit of a text', () => {
		const long = 'x'.repeat(TEXT_MAX - 2);
		const rows = [row(t1, { note: { text: long } }), row(t2, { note: { text: 'tail' } })];
		const db = projectsWith(rollup('tx', 'note', 'show'));
		const out = withRollups([row(p1, { rel: { rows: [t1, t2] } })], db, source(rows), said('ready'));
		const value = out.rows[0].values.get('tx') as { text: string };
		expect(value.text.length).toBe(TEXT_MAX);
		expect(value.text.endsWith('x, ')).toBe(true);
	});

	// Mutation: a formula of the related database read as what its rows hold under its id (nothing), not worked out.
	it('works out a formula of the related database first', () => {
		const r = results({ sum: ['fx', 'sum'] });
		expect(r.get('sum')?.[0]).toEqual({ number: 11 });
	});

	// Mutation: a formula reading relations of its own worked out over databases that are not read, or one leaning on it
	// let through.
	it('refuses a formula there that reads relations, or leans on one that does', () => {
		const db = projectsWith(rollup('a', 'fxr', 'show'), rollup('b', 'fxl', 'sum'), rollup('c', 'proj', 'count_values'));
		const out = withRollups(projectRows(), db, source(), said('ready'));
		expect(out.columns.get('a')).toEqual({ fault: 'of_relations' });
		expect(out.columns.get('b')).toEqual({ fault: 'of_relations' });
		expect(out.columns.get('c')).toEqual({ fault: 'of_relations' });
		expect(out.rows[0].values.has('a')).toBe(false);
	});

	// Mutation: a fault missed (a value shown where a setting names nothing), or said as another.
	it('names each fault, and shows no value under one', () => {
		const db = projectsWith(
			prop('nr', 'rollup', { rollup: 'count_all' }),
			rollup('gone', 'hours', 'sum', { relation: 'nothing' }),
			rollup('notrel', 'hours', 'sum', { relation: 'plain' }),
			rollup('noof', undefined, 'sum'),
			rollup('ofgone', 'deleted', 'sum'),
			rollup('nest', 'own', 'show'),
			rollup('broken', 'bad', 'show'),
			rollup('unfit', 'note', 'sum')
		);
		const withPlain: Database = { ...db, properties: [...db.properties, prop('plain', 'text')] };
		const rows = projectRows().map((r) => (r.id === p1 ? { ...r, values: new Map([...r.values, ['unfit', { number: 9 }]]) } : r));
		const out = withRollups(rows, withPlain, source(), said('ready'));
		expect(Object.fromEntries(out.columns)).toEqual({
			nr: { fault: 'choose_relation' },
			gone: { fault: 'relation_gone' },
			notrel: { fault: 'relation_gone' },
			noof: { fault: 'choose_of' },
			ofgone: { fault: 'of_gone' },
			nest: { fault: 'of_rollup' },
			broken: { fault: 'of_broken' },
			unfit: { fault: 'calc' }
		});
		// what a row holds under a rollup's id is none of the rollup's
		expect(out.rows[0].values.has('unfit')).toBe(false);
		for (const show of ['trashed', 'refused', 'gone', 'unlinked'] as const) {
			expect(withRollups(rows, projectsWith(rollup('s', 'hours', 'sum')), source(), said(show)).columns.get('s')).toEqual({ fault: show });
		}
	});

	// Mutation: a related database still being read said as a fault, or shown as a value worked out over nothing.
	it('waits, with no fault, while the related database is read', () => {
		const db = projectsWith(rollup('n', 'hours', 'count_all'), rollup('s', 'tags', 'show'), rollup('d', 'due', 'latest'));
		const out = withRollups(projectRows(), db, () => undefined, said('reading'));
		expect(Object.fromEntries(out.columns)).toEqual({ n: { type: 'number' }, s: { type: 'text' }, d: { type: 'date' } });
		expect(out.rows[1].values.has('n')).toBe(false);
	});

	// Mutation: `percent_done` offered over a text, `show` not offered, a sum offered over a text.
	it('offers what means something for the related type', () => {
		expect(rollupCalcs(prop('n', 'text'))).not.toContain('sum');
		expect(rollupCalcs(prop('n', 'text'))).not.toContain('percent_done');
		expect(rollupCalcs(prop('n', 'number'))).toEqual(expect.arrayContaining(['show', 'show_unique', 'sum', 'median']));
		expect(rollupCalcs(tasks.properties[2])).toContain('percent_done');
		expect(rollupCalcs(prop('c', 'checkbox'))).toEqual(['show', 'show_unique', 'count_all', 'checked', 'unchecked', 'percent_checked', 'percent_unchecked', 'percent_done']);
	});
});

describe('DatabaseWork', () => {
	const related = (trashed: ReadonlySet<string>) => (_target: string, id: string) => (trashed.has(id) ? null : { title: id, icon: null });

	function worked(db: Database, rows: readonly Row[], over: { trashed?: Set<string>; tasksDb?: Database; tasksRows?: readonly Row[] } = {}) {
		const work = new DatabaseWork<Words>();
		return work.work({
			id: PROJECTS,
			database: db,
			rows,
			source: source(over.tasksRows ?? taskRows(), over.tasksDb ?? tasks),
			row: related(over.trashed ?? new Set()),
			words: () => said('ready')
		});
	}

	// Mutation: a related row in the trash counted (rollups before the relations are read), or the order of the chain
	// reversed so that a formula reads a rollup not yet worked out.
	it('counts only the related rows that stand, and lets a formula read a rollup', () => {
		const db = projectsWith(rollup('n', 'hours', 'count_all'), prop('f', 'formula', { expr: 'prop("#n") * 10' }));
		const out = worked(db, projectRows(), { trashed: new Set([t2]) });
		expect(out.rows[0].values.get('n')).toEqual({ number: 2 });
		expect(out.rows[0].values.get('f')).toEqual({ number: 20 });
		expect(out.database.properties.find((p) => p.id === 'n')).toMatchObject({ type: 'number', computed: true, rollup: 'count_all' });
	});

	// Mutation: a rollup over an other side read before the other side is put in (it reads nothing).
	it('reads an other side', () => {
		const projects = database([prop('back', 'relation', { target: TASKS, mirror: 'proj' }), rollup('h', 'hours', 'sum', { relation: 'back' })]);
		const out = worked(projects, projectRows());
		expect(out.rows[0].values.get('h')).toEqual({ number: 5.5 });
	});

	// Mutation: a formula reading a rollup worked out over nothing while the related database is read.
	it('makes a formula over a waiting rollup wait too', () => {
		const db = projectsWith(rollup('n', 'hours', 'count_all'), prop('f', 'formula', { expr: 'prop("#n") + 1' }));
		const work = new DatabaseWork<Words>();
		const out = work.work({ id: PROJECTS, database: db, rows: projectRows(), source: () => undefined, row: () => undefined, words: () => said('reading') });
		expect(out.rows[0].values.has('f')).toBe(false);
		expect(out.columns.get('f')).toEqual({ type: 'number' });
	});

	// Mutation: a result's column not read as a column of its type: a filter on its options, a sort by its number, a
	// group by its options, a calculation or a CSV over it reading nothing.
	it('filters, sorts, groups, calculates and exports a result as a column of its type', () => {
		const db = projectsWith(rollup('n', 'hours', 'sum'), rollup('t', 'tags', 'show'));
		const out = worked(db, projectRows());
		const w = said('ready');
		const has = applyFilter(out.rows, { op: 'and', items: [{ prop: 't', is: 'has', value: 'y' }] }, out.database, w);
		expect(has.map((r) => r.id)).toEqual([p1]);
		expect(applySorts(out.rows, [{ prop: 'n', desc: true }], out.database, w).map((r) => r.id)).toEqual([p3, p1, p2]);
		const view: View = {
			id: 'v',
			name: '',
			kind: 'table',
			columns: [
				{ prop: 'title', hidden: false, wrap: false },
				{ prop: 'n', hidden: false, wrap: false },
				{ prop: 't', hidden: false, wrap: false }
			],
			group: 't',
			hideEmpty: false,
			filter: null,
			sorts: []
		};
		const groups = groupRows(out.rows, view, out.database, w);
		expect(groups.find((g) => g.key === 'x')?.rows.map((r) => r.id)).toEqual([p1]);
		expect(calculate('sum', 'n', out.rows, out.database, w)).toBe('15.5');
		expect(toCsv(out.rows, view, out.database, w).split('\r\n')[1]).toContain('"X, Y"');
	});

	// Mutation: a cell typed works every row out again; or a change of the related rows served from what was kept.
	it('works out one row for a cell typed, every row for a related change', () => {
		const memo = new RollupMemo();
		const db = projectsWith(rollup('n', 'hours', 'sum'));
		const rows = projectRows();
		const tasksRows = taskRows();
		const w = said('ready');
		const first = memo.work(db, rows, source(tasksRows), w);
		const typed = [{ ...rows[0], values: new Map([...rows[0].values, ['rel', { rows: [t4] }]]) }, ...rows.slice(1)];
		const second = memo.work(db, typed, source(tasksRows), w);
		expect(second.rows[0].values.get('n')).toEqual({ number: 10 });
		expect(second.rows[2]).toBe(first.rows[2]);
		const moved = tasksRows.map((r) => (r.id === t4 ? { ...r, values: new Map([['hours', { number: 1 }]]) } : r));
		expect(memo.work(db, typed, source(moved), w).rows[2].values.get('n')).toEqual({ number: 1 });
	});
});

describe('stored settings', () => {
	function doc(): { doc: Y.Doc; edit: DatabaseEdit; id: string } {
		const d = new Y.Doc();
		const edit = new DatabaseEdit(d);
		const rel = edit.addRelation({ target: TASKS, name: 'Tasks' });
		const id = edit.addProperty({ type: 'rollup', name: 'Hours' });
		if (rel === null || id === null) throw new Error('not made');
		return { doc: d, edit, id };
	}

	// Mutation: a setting not written, two steps for one change, a calculation that is none or an id in no shape
	// written, or the copy of a rollup losing its settings.
	it('sets the settings in one step, refuses what is none, and copies them', () => {
		const { doc: d, edit, id } = doc();
		const rel = readDatabase(d).properties[0].id;
		expect(readDatabase(d).properties[1]).toMatchObject({ type: 'rollup', rollup: 'show' });
		let steps = 0;
		d.on('afterTransaction', () => steps++);
		expect(edit.setRollup(id, { relation: rel, of: 'hours', rollup: 'sum' })).toBe(true);
		expect(steps).toBe(1);
		expect(readDatabase(d).properties[1]).toMatchObject({ relation: rel, of: 'hours', rollup: 'sum' });
		expect(edit.setRollup(id, { relation: rel, of: 'hours', rollup: 'sum' })).toBe(false);
		expect(edit.setRollup(id, { rollup: 'mean' as RollupCalc })).toBe(false);
		expect(edit.setRollup(id, { of: 'a b' })).toBe(false);
		expect(edit.setRollup(rel, { of: 'hours' })).toBe(false);
		expect(steps).toBe(1);
		const copy = edit.duplicateProperty(id, 'Copy');
		expect(readDatabase(d).properties.find((p) => p.id === copy)).toMatchObject({ type: 'rollup', relation: rel, of: 'hours', rollup: 'sum' });
	});

	// Mutation: a malformed setting read as it stands (an id in no shape, a calculation that is none) instead of none.
	it('reads malformed settings as none', () => {
		const { doc: d, id } = doc();
		const map = d.getMap('props').get(id) as Y.Map<unknown>;
		d.transact(() => {
			map.set('relation', 'not an id');
			map.set('of', 42);
			map.set('calc', 'mean');
		});
		const read = readDatabase(d).properties[1];
		expect(read.relation).toBeUndefined();
		expect(read.of).toBeUndefined();
		expect(read.rollup).toBe('show');
	});

	// Mutation: a filter stored on a rollup's options dropped as it is read, before the result's type is known.
	it('keeps what a view sets on a rollup until its result is known', () => {
		const { doc: d, edit, id } = doc();
		const view = edit.addView('table', '');
		if (view === null) throw new Error('no view');
		edit.saveFilters(view, { op: 'and', items: [{ prop: id, is: 'has', value: 'x' }] }, []);
		expect(edit.saveFilters(view, { op: 'and', items: [{ prop: id, is: 'has', value: 'x' }] }, [])).toBe(false);
		expect(readDatabase(d).views.find((v) => v.id === view)?.filter?.items).toHaveLength(1);
	});

	// Mutation: a gallery's preview by a rollup of files refused or dropped as it is read, or left acting while the
	// rollup shows no files.
	it("previews a gallery's cards by a rollup only while it shows files", () => {
		const { doc: d, edit, id } = doc();
		const view = edit.addView('gallery', '') ?? '';
		expect(edit.setCover(view, id)).toBe(true);
		const db = readDatabase(d);
		const coverUnder = (column: RollupColumn): string | undefined => withResults(db, new Map([[id, column]])).views.find((v) => v.id === view)?.cover;
		expect(coverUnder({ type: 'files' })).toBe(id);
		expect(coverUnder({ type: 'number' })).toBeUndefined();
	});

	// Mutation: a value written into a rollup, raw or as its readers see it.
	it('refuses every write into a rollup', () => {
		const raw = rollup('r', 'hours', 'sum');
		expect(isComputed(raw)).toBe(true);
		expect(isComputed({ ...raw, type: 'number', computed: true })).toBe(true);
		const d = new Y.Doc();
		expect(writeRowValue(d, raw, { number: 1 }, null, () => undefined)).toBe(false);
		expect(writeRowValue(d, { ...raw, type: 'number', computed: true }, { number: 1 }, null, () => undefined)).toBe(false);
	});
});

describe('speed', () => {
	// Mutation: the related rows scanned for each row (no index), each related row read for every row naming it, or a
	// cell typed working every row out again.
	it('works ten thousand rows over ten thousand related rows in one pass, and a cell typed alone', () => {
		const many = 10_000;
		const id = (n: number, k: string): string => `${k}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
		const related = Array.from({ length: many }, (_, i) => row(id(i, 'c'), { hours: { number: i % 7 }, st: { options: [i % 3 === 0 ? 'fin' : 'todo'] } }));
		const rows = Array.from({ length: many }, (_, i) => row(id(i, 'd'), { rel: { rows: [id(i, 'c'), id((i + 1) % many, 'c'), id((i + 2) % many, 'c')] } }));
		const db = projectsWith(rollup('sum', 'hours', 'sum'), rollup('done', 'st', 'percent_done'));
		const memo = new RollupMemo();
		const w = said('ready');
		let at = performance.now();
		const first = memo.work(db, rows, source(related), w);
		const pass = performance.now() - at;
		const typed = [...rows];
		typed[5000] = { ...rows[5000], values: new Map([['rel', { rows: [id(0, 'c')] }]]) };
		at = performance.now();
		const second = memo.work(db, typed, source(related), w);
		const one = performance.now() - at;
		expect(first.rows[0].values.get('sum')).toEqual({ number: 3 });
		expect(second.rows[5000].values.get('sum')).toEqual({ number: 0 });
		expect(second.rows[4999]).toBe(first.rows[4999]);
		expect(pass).toBeLessThan(3000);
		expect(one).toBeLessThan(200);
	});
});
