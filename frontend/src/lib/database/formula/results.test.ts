/**
 * A formula as a column (D-057): its readers see it under its result's type (`withResults`), so filters, sorts,
 * calculations and groups read it as any column of that type; what a view sets on it that no longer fits is left out of
 * what acts and stays stored; the memory that keeps rows worked out; the clock a formula needs. Each test names the
 * mutation it catches.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { calculate } from '../calc';
import { DatabaseEdit } from '../edit';
import { applyFilter } from '../filter';
import { groupRows } from '../group';
import { readDatabase } from '../read';
import { applySorts } from '../sort';
import { database, prop, row, words } from '../test-rows';
import type { Database, Property, Row, View } from '../types';
import { clockOf } from './clock.svelte';
import { fieldsOf, formulasOf, withFormulas, withResults } from './columns';
import { FormulaMemo } from './memo';

/** A table view over every property, with what `over` sets. */
function view(db: Database, over: Partial<View> = {}): View {
	return {
		id: 'v',
		name: '',
		kind: 'table',
		columns: [{ prop: 'title', hidden: false, wrap: false }, ...db.properties.map((p) => ({ prop: p.id, hidden: false, wrap: false }))],
		hideEmpty: false,
		filter: null,
		sorts: [],
		...over
	};
}

function formula(id: string, expr: string, over: Partial<Property> = {}): Property {
	return prop(id, 'formula', { expr, ...over });
}

/** `db` and `rows` as a view's readers see them. */
function seen(db: Database, rows: readonly Row[]): { db: Database; rows: readonly Row[] } {
	const done = withFormulas(rows, fieldsOf(db), formulasOf(db), words());
	return { db: withResults(db, done.columns), rows: done.rows };
}

describe('withResults', () => {
	// Mutation: a result type taken from anything but the formula (left `formula`, or a fixed `text`), `computed`
	// forgotten, or the text or the format dropped on the way.
	it('gives each formula its result type and `computed`, keeping its text and format', () => {
		const db = database([
			prop('n', 'number'),
			formula('fn', 'prop("#n") * 2', { format: 'percent' }),
			formula('ft', 'format(prop("#n"))'),
			formula('fc', 'prop("#n") > 1'),
			formula('fd', 'today()')
		]);
		const { db: out } = seen(db, []);
		const by = new Map(out.properties.map((p) => [p.id, p]));
		expect(by.get('fn')).toMatchObject({ type: 'number', computed: true, expr: 'prop("#n") * 2', format: 'percent' });
		expect(by.get('ft')).toMatchObject({ type: 'text', computed: true });
		expect(by.get('fc')).toMatchObject({ type: 'checkbox', computed: true });
		expect(by.get('fd')).toMatchObject({ type: 'date', computed: true });
		expect(by.get('n')).toBe(db.properties[0]);
	});

	// Mutation: a faulty or blank formula given no type (left `formula`) or a type it cannot show.
	it('makes a faulty and a blank formula a text column', () => {
		const db = database([formula('bad', 'prop("#gone") + 1'), formula('blank', '')]);
		const { db: out } = seen(db, []);
		expect(out.properties.map((p) => [p.id, p.type, p.computed])).toEqual([
			['bad', 'text', true],
			['blank', 'text', true]
		]);
	});

	// Mutation: the very database not answered when it holds no formula, so every view re-renders for nothing.
	it('answers the very database when it holds no formula', () => {
		const db = database([prop('n', 'number')]);
		expect(withResults(db, new Map())).toBe(db);
	});
});

describe('a formula read as its result', () => {
	const db0 = database([prop('n', 'number'), formula('fn', 'prop("#n") * 10'), formula('ft', 'if(prop("#n") > 1, "big", "small")'), formula('fc', 'prop("#n") > 1'), formula('fd', 'dateAdd(today(), prop("#n"), "days")')]);
	const rows0 = [row('a', { n: { number: 1 } }), row('b', { n: { number: 3 } }), row('c', { n: { number: 2 } })];
	const { db, rows } = seen(db0, rows0);
	const ids = (list: readonly Row[]): string[] => list.map((r) => r.id);

	// Mutation: a filter that reads a formula's raw `formula` type (no operator fits) or the row's stored value.
	it('filters each result type as a column of that type', () => {
		expect(ids(applyFilter(rows, { op: 'and', items: [{ prop: 'fn', is: 'gt', value: 10 }] }, db, words()))).toEqual(['b', 'c']);
		expect(ids(applyFilter(rows, { op: 'and', items: [{ prop: 'ft', is: 'is', value: 'small' }] }, db, words()))).toEqual(['a']);
		expect(ids(applyFilter(rows, { op: 'and', items: [{ prop: 'fc', is: 'checked' }] }, db, words()))).toEqual(['b', 'c']);
		expect(ids(applyFilter(rows, { op: 'and', items: [{ prop: 'fd', is: 'after', value: '2026-12-26' }] }, db, words()))).toEqual(['b', 'c']);
	});

	// Mutation: a sort that compares a formula's results as text (`30` before `4`) or not at all.
	it('sorts by a number result as numbers', () => {
		expect(ids(applySorts(rows, [{ prop: 'fn', desc: true }], db, words()))).toEqual(['b', 'c', 'a']);
		expect(ids(applySorts(rows, [{ prop: 'fd' }], db, words()))).toEqual(['a', 'c', 'b']);
	});

	// Mutation: a calculation that does not see a number result as a number (no sum) or a check as a checkbox.
	it('calculates over a result as over its type', () => {
		expect(calculate('sum', 'fn', rows, db, words())).toBe('60');
		expect(calculate('checked', 'fc', rows, db, words())).toBe('2');
	});

	// Mutation: a check result not grouped by ticked and not, or a date result not by month.
	it('groups by a check and a date result', () => {
		const byCheck = groupRows(rows, view(db, { group: 'fc' }), db, words());
		expect(byCheck.map((g) => [g.key, ids(g.rows)])).toEqual([
			['1', ['b', 'c']],
			['0', ['a']]
		]);
		const byDay = groupRows(rows, view(db, { group: 'fd' }), db, words());
		expect(byDay.map((g) => g.key)).toEqual(['2026-12']);
	});
});

describe('what a view sets on a formula', () => {
	/** A database whose view filters, sorts, calculates, groups and lays its calendar by formula `f`. */
	function stored(expr: string): Y.Doc {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const n = edit.addProperty({ type: 'number', name: 'N' }) as string;
		const f = edit.addProperty({ type: 'formula', name: 'F' }) as string;
		edit.setExpr(f, expr.replaceAll('#n', `#${n}`));
		const v = readDatabase(doc).views[0].id;
		edit.saveFilters(v, { op: 'and', items: [{ prop: f, is: 'gt', value: 10 }] }, [{ prop: f }]);
		edit.setCalc(v, f, 'sum');
		edit.setGroup(v, f);
		edit.setDate(v, f);
		return doc;
	}

	// Mutation: the read cleaning a formula's settings by its word `formula` (all of them dropped before any result
	// is known), the edits refusing them for it, or the read writing anything back.
	it('reads and writes settings on a formula whatever its result may be', () => {
		const doc = stored('prop("#n") * 2');
		let updates = 0;
		doc.on('update', () => updates++);
		const raw = readDatabase(doc);
		const f = raw.properties[1].id;
		const v = raw.views[0];
		expect(v.filter?.items).toEqual([{ prop: f, is: 'gt', value: 10 }]);
		expect(v.sorts).toEqual([{ prop: f }]);
		expect(v.columns.find((c) => c.prop === f)?.calc).toBe('sum');
		expect(v.group).toBe(f);
		expect(v.date).toBe(f);
		expect(updates).toBe(0);
	});

	// Mutation: a setting that no longer fits kept acting (a `>` over a text), or dropped from the document, so it
	// would not act again once the formula is a number again; or the sort, which fits any type, dropped.
	it('leaves out of what acts what no longer fits the result, and keeps it stored', () => {
		const doc = stored('format(prop("#n"))');
		const raw = readDatabase(doc);
		const f = raw.properties[1].id;
		const out = withResults(raw, withFormulas([], fieldsOf(raw), formulasOf(raw), words()).columns).views[0];
		expect(out.filter).toBeNull();
		expect(out.columns.find((c) => c.prop === f)?.calc).toBeUndefined();
		// a text is grouped by too (D-072): the group stands
		expect(out.group).toBe(f);
		expect(out.date).toBeUndefined();
		expect(out.sorts).toEqual([{ prop: f }]);
		const view = doc.getMap('views').get(raw.views[0].id) as Y.Map<unknown>;
		expect(view.get('filter')).toEqual({ op: 'and', items: [{ prop: f, is: 'gt', value: 10 }] });
		expect(view.get('group')).toBe(f);
		// a number again: everything acts again
		new DatabaseEdit(doc).setExpr(f, `toNumber(${raw.properties[1].expr ?? ''})`);
		const back = readDatabase(doc);
		const again = withResults(back, withFormulas([], fieldsOf(back), formulasOf(back), words()).columns).views[0];
		expect(again.filter?.items).toEqual([{ prop: f, is: 'gt', value: 10 }]);
		expect(again.columns.find((c) => c.prop === f)?.calc).toBe('sum');
	});

	// Mutation: a board whose worked-out group no longer fits (a rollup of files, D-072) left grouped by nothing instead
	// of its first status.
	it('falls a board back to its first status when its worked-out group no longer fits', () => {
		const db0 = database([prop('s', 'status'), prop('r', 'rollup', { relation: 'x', of: 'y', rollup: 'show' })]);
		const db = { ...db0, views: [view(db0, { kind: 'board', group: 'r' })] };
		expect(withResults(db, new Map([['r', { type: 'files' as const }]])).views[0].group).toBe('s');
	});
});

describe('a relation still being read', () => {
	const RELATED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
	const R1 = '00000000-0000-4000-8000-000000000001';

	// Mutation: a formula over a relation whose database is not read worked out as if it named nothing (a count of 0
	// shown as a value), or said as a fault.
	it('shows nothing until the related database is read, never a fault', () => {
		const db = database([prop('rel', 'relation', { target: RELATED }), formula('f', 'length(prop("#rel")) + 1'), formula('g', 'prop("#f") * 2')]);
		const rows = [row('a', { rel: { rows: [R1] } })];
		const reading = { ...words(), related: () => 'reading' as const };
		const done = withFormulas(rows, fieldsOf(db), formulasOf(db), reading);
		expect(done.columns.get('f')).toEqual({ type: 'number' });
		expect(done.rows[0].values.has('f')).toBe(false);
		expect(done.rows[0].values.has('g')).toBe(false);
		const ready = { ...words(), related: () => 'ready' as const, row: () => ({ title: 'Launch', icon: null }) };
		expect(withFormulas(rows, fieldsOf(db), formulasOf(db), ready).rows[0].values.get('g')).toEqual({ number: 4 });
	});
});

describe('FormulaMemo', () => {
	const db = database([prop('n', 'number'), formula('f', 'prop("#n") + 1')]);

	// Mutation: every row worked out again at each change (no memory), or a row changed served from the memory.
	it('works out only the rows that changed', () => {
		const memo = new FormulaMemo();
		const w = words();
		const rows = Array.from({ length: 50 }, (_, i) => row(`r${i}`, { n: { number: i } }));
		const first = memo.work(db, rows, w);
		const changed = { ...rows[7], values: new Map([['n', { number: 100 }]]) };
		const next = [...rows.slice(0, 7), changed, ...rows.slice(8)];
		const second = memo.work(db, next, w);
		expect(second.rows[7].values.get('f')).toEqual({ number: 101 });
		expect(second.rows[3]).toBe(first.rows[3]);
		expect(second.columns).toBe(first.columns);
	});

	// Mutation: the memory kept across words that changed (a renamed member, the clock moved), serving stale results.
	it('drops what it keeps when the words change', () => {
		const clockDb = database([formula('f', 'year(today())')]);
		const memo = new FormulaMemo();
		const rows = [row('a')];
		expect(memo.work(clockDb, rows, words(new Date(2026, 11, 31))).rows[0].values.get('f')).toEqual({ number: 2026 });
		expect(memo.work(clockDb, rows, words(new Date(2027, 0, 1))).rows[0].values.get('f')).toEqual({ number: 2027 });
	});

	// Mutation: the memory kept across a formula's new text.
	it('drops what it keeps when a formula changes', () => {
		const memo = new FormulaMemo();
		const w = words();
		const rows = [row('a', { n: { number: 1 } })];
		memo.work(db, rows, w);
		const db2 = database([prop('n', 'number'), formula('f', 'prop("#n") + 2')]);
		expect(memo.work(db2, rows, w).rows[0].values.get('f')).toEqual({ number: 3 });
	});
});

describe('clockOf', () => {
	// Mutation: `now` read as a day's need (worked out once a day), a bare `today` missed, or a clock asked for a
	// formula that names neither.
	it('asks each minute for `now`, each day for `today`, else nothing', () => {
		expect(clockOf([{ id: 'a', expr: 'dateAdd(now(), 1, "days")' }, { id: 'b', expr: 'today()' }])).toBe('minute');
		expect(clockOf([{ id: 'b', expr: 'TODAY' }])).toBe('day');
		expect(clockOf([{ id: 'c', expr: 'prop("#now") + 1' }, { id: 'd', expr: '"today"' }])).toBeNull();
	});
});
