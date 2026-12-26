/**
 * Dependencies (D-065): the property and its settings read and written, the links as a graph, loops found and refused,
 * what a row still waits for, the dates the plan moves, the shift of an act into the writes that move what follows, an
 * arrow's path, and an act with its shift undone as one step. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { CellChange } from './changes';
import {
	arrowPath,
	blockedByCandidates,
	blockedByProperty,
	blockersOf,
	blockingProperty,
	closesLoop,
	depDates,
	depGraph,
	depRule,
	depSettings,
	follow
} from './dependencies';
import type { DepDates, DepSettings } from './dependencies';
import { DatabaseEdit, databaseUndo } from './edit';
import { readDatabase } from './read';
import { parentCandidates } from './sub-items';
import { database, prop, row } from './test-rows';
import type { Property, Row, Value, View } from './types';
import { DatabaseUndo } from './undo';
import { keepRules } from './ui/paste';

const SELF = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';

const W = prop('w', 'relation', { target: SELF, role: 'blocked_by' });
const DUE = prop('due', 'date');
const END = prop('end', 'date');
const DONE = prop('done', 'checkbox');

/** A row dated `due` (a day, or `[start, end]`), waiting for `waits`. */
function task(id: string, due?: string | [string, string] | Value, waits: string[] = [], more: Record<string, Value> = {}): Row {
	const values: Record<string, Value> = { ...more };
	if (typeof due === 'string') values.due = { date: due };
	else if (Array.isArray(due)) values.due = { date: due[0], end: due[1] };
	else if (due !== undefined) values.due = due;
	if (waits.length > 0) values.w = { rows: waits };
	return row(id, values, { title: id.toUpperCase() });
}

const byId = (rows: Row[]): Map<string, Row> => new Map(rows.map((r) => [r.id, r]));
const OVERLAP: DepSettings = { shift: 'overlap', weekends: false };
const BY_DUE: DepDates = { field: DUE, end: undefined };

/** The act moving `id` to `due`, as the store would answer it. */
const moved = (id: string, due: Value): CellChange[] => [{ row: id, prop: 'due', was: undefined, now: due }];

/** The shift of `changes` over `rows`, each write said as `row:prop=value`. */
function shift(rows: Row[], changes: CellChange[], settings: DepSettings = OVERLAP, dates: DepDates = BY_DUE): { said: string[]; moved: number } {
	const out = follow({ rows: byId(rows), changes, blockedBy: W, settings, dates });
	return { said: out.cells.map((c) => `${c.row}:${c.field.id}=${JSON.stringify(c.value)}`), moved: out.moved };
}

describe('the property and its settings', () => {
	// Mutation: the role read off another database's relation or an other side, the last of two taken, or a relation
	// holding the role `parent` offered for dependencies (one relation holding both roles), or a rollup showing a
	// relation's rows offered as a relation.
	it('is the first relation to this database holding its value and carrying the role', () => {
		const side = prop('s', 'relation', { target: SELF, mirror: 'w' });
		const other = prop('o', 'relation', { target: OTHER, role: 'blocked_by' });
		const second = prop('w2', 'relation', { target: SELF, role: 'blocked_by' });
		const parent = prop('p', 'relation', { target: SELF, role: 'parent' });
		const plain = prop('n', 'relation', { target: SELF });
		const rolled: Property = { ...prop('r', 'relation', { target: SELF }), computed: true };
		const db = database([other, side, W, second, parent, plain, rolled]);
		expect(blockedByProperty(db, SELF)?.id).toBe('w');
		expect(blockingProperty(db, W)?.id).toBe('s');
		expect(blockedByProperty(database([other, side]), SELF)).toBeUndefined();
		expect(blockedByCandidates(db, SELF).map((p) => p.id)).toEqual(['n']);
		expect(parentCandidates(db, SELF).map((p) => p.id)).toEqual(['p', 'n']);
	});

	// Mutation: a shift, weekends or a date property of no known shape read as one, the settings read on a relation that
	// says the parent, or a shift absent read as anything but `overlap`.
	it('reads the role and its settings as stored, anything malformed as none', () => {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const a = edit.addRelation({ target: SELF, name: 'A' }) ?? '';
		const b = edit.addRelation({ target: SELF, name: 'B' }) ?? '';
		const props = doc.getMap<Y.Map<unknown>>('props');
		const set = (id: string, entries: Record<string, unknown>): void => {
			for (const [k, v] of Object.entries(entries)) props.get(id)?.set(k, v);
		};
		set(a, { role: 'blocked_by', shift: 'gap', weekends: true, dates: 'due' });
		set(b, { role: 'parent', shift: 'gap', weekends: true });
		let [pa, pb] = readDatabase(doc).properties;
		expect(depSettings(pa as Property)).toEqual({ shift: 'gap', weekends: true, dates: 'due' });
		expect([pb?.role, pb?.shift, pb?.weekends]).toEqual(['parent', undefined, undefined]);
		set(a, { shift: 'sideways', weekends: 'yes', dates: 5 });
		[pa] = readDatabase(doc).properties;
		expect(depSettings(pa as Property)).toEqual({ shift: 'overlap', weekends: false });
		set(a, { role: 'blocks' });
		expect(readDatabase(doc).properties[0]?.role).toBeUndefined();
	});

	// Mutation: turning on, a setting or the arrows written as more than one step, a setting written when it changes
	// nothing, turning off without the role going, or a pair deleted whose undo does not bring dependencies back.
	it('turns on, sets, and turns off as one step each', () => {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		edit.addProperty({ type: 'date', name: 'Due' });
		const undo = databaseUndo(doc);
		const held = edit.turnOnDependencies(SELF, { blockedBy: 'Blocked by', blocking: 'Blocking' }) ?? '';
		let db = readDatabase(doc);
		const on = blockedByProperty(db, SELF);
		expect(on?.id).toBe(held);
		expect(blockingProperty(db, on as Property)?.name).toBe('Blocking');
		expect(db.views[0]?.columns.filter((c) => c.hidden).length).toBe(2);
		expect(edit.turnOnDependencies(SELF, { blockedBy: 'x', blocking: 'y' })).toBeNull();
		expect(edit.setDependencies(SELF, { shift: 'gap', weekends: true })).toBe(true);
		expect(edit.setDependencies(SELF, { shift: 'gap' })).toBe(false);
		expect(edit.setDependencies(SELF, { shift: 'sideways' as never })).toBe(false);
		expect(depSettings(blockedByProperty(readDatabase(doc), SELF) as Property)).toEqual({ shift: 'gap', weekends: true });
		const view = readDatabase(doc).views[0]?.id ?? '';
		edit.setKind(view, 'timeline');
		expect(edit.setArrows(view, false)).toBe(true);
		expect(readDatabase(doc).views[0]?.noDeps).toBe(true);
		expect(undo.undoStack.length).toBe(4);
		undo.undo();
		expect(readDatabase(doc).views[0]?.noDeps).toBeUndefined();
		expect(edit.turnOffDependencies(SELF, true)).toEqual(['Blocked by', 'Blocking']);
		db = readDatabase(doc);
		expect(blockedByProperty(db, SELF)).toBeUndefined();
		expect(db.properties.some((p) => p.id === held)).toBe(false);
		undo.undo();
		expect(depSettings(blockedByProperty(readDatabase(doc), SELF) as Property)).toEqual({ shift: 'gap', weekends: true });
		expect(edit.turnOffDependencies(SELF, false)).toEqual([]);
		db = readDatabase(doc);
		expect([blockedByProperty(db, SELF), db.properties.find((p) => p.id === held)?.shift]).toEqual([undefined, undefined]);
		expect(edit.useAsBlockedBy(SELF, held)).toBe(true);
		expect(blockedByProperty(readDatabase(doc), SELF)?.id).toBe(held);
	});
});

describe('loops', () => {
	// a ← b ← c: b waits for a, c for b.
	const chain = [task('a'), task('b', undefined, ['a']), task('c', undefined, ['b'])];
	const graph = depGraph(chain, 'w');

	// Mutation: a link to itself allowed, the walk stopping at the first step, or a link that closes no loop refused.
	it('finds a link that would close one', () => {
		expect(closesLoop(graph, 'c', 'a')).toBe(true);
		expect(closesLoop(graph, 'b', 'b')).toBe(true);
		expect(closesLoop(graph, 'a', 'c')).toBe(false);
		expect(closesLoop(depGraph([...chain, task('d')], 'w'), 'd', 'a')).toBe(false);
	});

	// Mutation: the picker of either side offering a row that would close a loop, the sides swapped, a relation that is
	// neither given a rule, or a value held to one row.
	it('keeps the pickers of both sides from offering one', () => {
		const side = prop('s', 'relation', { target: SELF, mirror: 'w' });
		expect(depRule(graph, W, W, ['a'])).toEqual({ never: new Set(['a', 'b', 'c']), one: false, cycle: true });
		expect([...(depRule(graph, W, side, ['b'])?.never ?? [])].sort()).toEqual(['a', 'b']);
		expect(depRule(graph, W, prop('x', 'relation', { target: SELF }), ['a'])).toBeUndefined();
		expect(depRule(graph, undefined, W, ['a'])).toBeUndefined();
	});

	// Mutation: a pasted value closing a loop written, refused as a row under itself (the sub-items' words), or a value
	// that closes none refused.
	it('refuses a paste that would close one, in words of its own', () => {
		const cell = (r: string, rows: string[]) => ({ row: r, field: W, value: { rows }, fresh: [], now: undefined });
		const read = keepRules({ cells: [cell('a', ['c']), cell('c', ['a'])], fresh: new Map(), refused: [] }, (field, r) => depRule(graph, W, field, [r]));
		expect(read.cells.map((c) => c.row)).toEqual(['c']);
		expect(read.refused.map((r) => r.why)).toEqual(['cycle']);
	});

	// Mutation: a value naming a row in the trash, itself or a row twice counted as a link.
	it('reads only links between rows standing', () => {
		const g = depGraph([task('a', undefined, ['a', 'gone', 'b', 'b']), task('b')], 'w');
		expect(g.preds.get('a')).toEqual(['b']);
		expect(g.follows.get('b')).toEqual(['a']);
	});
});

describe('what a row waits for', () => {
	const rows = [task('a', undefined, [], { done: { check: true } }), task('b'), task('c', undefined, ['a', 'b'])];
	const graph = depGraph(rows, 'w');

	// Mutation: a done row counted as waited for, a done row marked as waiting, or a mark where nothing says done.
	it('is what it names that is not done, while it is not done itself', () => {
		expect(blockersOf(graph, byId(rows), DONE, rows[2] as Row).map((r) => r.id)).toEqual(['b']);
		const finished = { ...(rows[2] as Row), values: new Map([...(rows[2] as Row).values, ['done', { check: true }]]) };
		expect(blockersOf(graph, byId(rows), DONE, finished)).toEqual([]);
		expect(blockersOf(graph, byId(rows), undefined, rows[2] as Row)).toEqual([]);
	});
});

describe('the dates the plan moves', () => {
	const due2 = prop('due2', 'date');
	const calc = prop('calc', 'date', { computed: true });
	const tl = (date: string, dateEnd?: string): View => ({
		id: `v-${date}`,
		name: '',
		kind: 'timeline',
		columns: [],
		hideEmpty: false,
		filter: null,
		sorts: [],
		date,
		...(dateEnd === undefined ? {} : { dateEnd })
	});

	// Mutation: the chosen property ignored, a block's timeline read as the database's own, the end not taken from the
	// timeline laid by that date, a worked-out date moving rows, or no first date property as the last resort.
	it('are the chosen ones, else the first timeline of its own, else the first date property', () => {
		const db = database([calc, DUE, due2, END]);
		const views = [{ ...tl('due', 'end'), set: 'blk' }, tl('due2'), tl('due', 'end')];
		expect(depDates(db, { ...OVERLAP, dates: 'due' }, views)).toEqual({ field: DUE, end: END });
		expect(depDates(db, OVERLAP, views)).toEqual({ field: due2, end: undefined });
		expect(depDates(db, { ...OVERLAP, dates: 'gone' }, [])).toEqual({ field: DUE, end: undefined });
		expect(depDates(db, OVERLAP, [tl('calc')])).toBeUndefined();
		expect(depDates(database([calc]), OVERLAP, [])).toBeUndefined();
	});
});

describe('the shift', () => {
	// Mutation: a row that does not overlap moved under `overlap`, an overlapping one left, or moved to the day it waits
	// for ends instead of the day after.
	it('starts a row the day after what it waits for ends, only when it would overlap', () => {
		const rows = [task('a', ['2026-12-21', '2026-12-23']), task('b', ['2026-12-24', '2026-12-25'], ['a'])];
		expect(shift(rows, moved('a', { date: '2026-12-23', end: '2026-12-25' }))).toEqual({ said: ['b:due={"date":"2026-12-26","end":"2026-12-27"}'], moved: 1 });
		expect(shift(rows, moved('a', { date: '2026-12-20', end: '2026-12-22' })).said).toEqual([]);
	});

	// Mutation: `gap` moving by the start's change instead of the end's, not pulling earlier, or `none` moving anything.
	it('keeps the gap both ways under `gap`, and moves nothing under `none`', () => {
		const rows = [task('a', ['2026-12-21', '2026-12-22']), task('b', ['2026-12-25', '2026-12-26'], ['a'])];
		const gap: DepSettings = { shift: 'gap', weekends: false };
		expect(shift(rows, moved('a', { date: '2026-12-21', end: '2026-12-24' }), gap).said).toEqual(['b:due={"date":"2026-12-27","end":"2026-12-28"}']);
		expect(shift(rows, moved('a', { date: '2026-12-19', end: '2026-12-20' }), gap).said).toEqual(['b:due={"date":"2026-12-23","end":"2026-12-24"}']);
		expect(shift(rows, moved('a', { date: '2026-12-25', end: '2026-12-26' }), { shift: 'none', weekends: false }).said).toEqual([]);
	});

	// Mutation: a row waiting for two checked against one it waits for that did not move, or against neither.
	it('checks a row waiting for two against what moved', () => {
		const rows = [task('a', '2026-12-21'), task('b', ['2026-12-21', '2026-12-28']), task('c', '2026-12-29', ['a', 'b'])];
		expect(shift(rows, moved('a', { date: '2026-12-26' })).said).toEqual([]);
		expect(shift(rows, moved('a', { date: '2026-12-29', end: '2026-12-30' })).said).toEqual(['c:due={"date":"2026-12-31"}']);
	});

	// Mutation: the shift stopping after the first row, a chain counted short, or a diamond's last row moved before both
	// rows it waits for have moved.
	it('runs down a chain and through a diamond in the order of the links', () => {
		const chain = [task('a', '2026-12-21'), task('b', '2026-12-22', ['a']), task('c', '2026-12-23', ['b'])];
		expect(shift(chain, moved('a', { date: '2026-12-22' }))).toEqual({ said: ['b:due={"date":"2026-12-23"}', 'c:due={"date":"2026-12-24"}'], moved: 2 });
		const diamond = [
			task('a', '2026-12-21'),
			task('b', '2026-12-22', ['a']),
			task('c', ['2026-12-22', '2026-12-24'], ['a']),
			task('d', '2026-12-25', ['b', 'c'])
		];
		const out = shift(diamond, moved('a', { date: '2026-12-22' }));
		expect(out.said).toContain('d:due={"date":"2026-12-26"}');
		expect(out.said.filter((s) => s.startsWith('d:'))).toHaveLength(1);
		expect(out.moved).toBe(3);
	});

	// Mutation: a loop that stands walked without end, or the row the act moved moved again by the loop.
	it('ends on a loop that stands', () => {
		const rows = [task('a', '2026-12-21', ['b']), task('b', '2026-12-22', ['a'])];
		expect(shift(rows, moved('a', { date: '2026-12-22' })).said).toEqual(['b:due={"date":"2026-12-23"}']);
	});

	// Mutation: a new link not moving the row newly linked, moving the rows that already waited, or the rows made by
	// the act counted as linked.
	it('moves the row newly linked and what waits for it, never the others', () => {
		const rows = [task('a', ['2026-12-21', '2026-12-23']), task('b', '2026-12-22'), task('c', '2026-12-23', ['b']), task('d', '2026-12-22', ['a'])];
		const link: CellChange[] = [
			{ row: 'b', prop: 'w', was: undefined, now: { rows: ['a'] } },
			{ row: 'made', prop: 'w', was: undefined, now: { rows: ['a'] } }
		];
		expect(shift(rows, link)).toEqual({ said: ['b:due={"date":"2026-12-24"}', 'c:due={"date":"2026-12-25"}'], moved: 2 });
	});

	// Mutation: a row started on a Saturday or a Sunday, its working days not kept (its length in days kept instead), or
	// weekends skipped when not asked.
	it('skips weekends when asked, keeping the working days', () => {
		const rows = [task('a', '2026-12-21'), task('b', ['2026-12-24', '2026-12-28'], ['a'])];
		const week: DepSettings = { shift: 'overlap', weekends: true };
		// a ends on Friday the 25th: b starts on Monday the 28th, its two working days after the first kept
		expect(shift(rows, moved('a', { date: '2026-12-25' }), week).said).toEqual(['b:due={"date":"2026-12-28","end":"2026-12-30"}']);
		expect(shift(rows, moved('a', { date: '2026-12-25' })).said).toEqual(['b:due={"date":"2026-12-26","end":"2026-12-30"}']);
	});

	// Mutation: a follower's times dropped, or its end property not written beside its date.
	it("keeps a row's times, and writes its end property", () => {
		const timed = [task('a', '2026-12-21'), task('b', { date: '2026-12-21T09:00', end: '2026-12-22T17:00' }, ['a'])];
		expect(shift(timed, moved('a', { date: '2026-12-22' })).said).toEqual(['b:due={"date":"2026-12-23T09:00","end":"2026-12-24T17:00"}']);
		const ended = [task('a', '2026-12-21'), task('b', '2026-12-22', ['a'], { end: { date: '2026-12-24' } })];
		expect(shift(ended, moved('a', { date: '2026-12-22' }), OVERLAP, { field: DUE, end: END }).said).toEqual(['b:due={"date":"2026-12-23"}', 'b:end={"date":"2026-12-25"}']);
	});

	// Mutation: a row whose days the act wrote moved again, or the shift passing through a row without a date.
	it('leaves the rows the act wrote, and stops at a row without a date', () => {
		const rows = [task('a', '2026-12-21'), task('b', '2026-12-22', ['a'])];
		const both: CellChange[] = [...moved('a', { date: '2026-12-24' }), ...moved('b', { date: '2026-12-23' })];
		expect(shift(rows, both).said).toEqual([]);
		const gap = [task('a', '2026-12-21'), task('b', undefined, ['a']), task('c', '2026-12-22', ['b'])];
		expect(shift(gap, moved('a', { date: '2026-12-25' })).said).toEqual([]);
	});
});

describe('an arrow', () => {
	// Mutation: the arrow drawn straight when there is no room, bent through the wrong line, or not bent at all.
	it('bends across and down with room, around through the gap between the lines without', () => {
		expect(arrowPath(0, 17, 100, 51, 34)).toBe('M0,17H10V51H100');
		expect(arrowPath(100, 51, 50, 17, 34)).toBe('M100,51H110V34H40V17H50');
	});
});

describe('one step', () => {
	// Mutation: the shift recorded as a step of its own, the undo leaving the row it moved, or the undo shifting again.
	it('is undone whole, and the undo shifts nothing', () => {
		const held = new Map<string, Value | undefined>([
			['a/due', { date: '2026-12-21' }],
			['b/due', { date: '2026-12-22' }]
		]);
		const writes: CellChange[][] = [];
		const undo = new DatabaseUndo(new Y.Doc(), {
			stored: (r, p) => held.get(`${r}/${p}`),
			write: (changes) => {
				writes.push([...changes]);
				for (const c of changes) held.set(`${c.row}/${c.prop}`, c.now);
			}
		});
		const rows = [task('a', '2026-12-21'), task('b', '2026-12-22', ['a'])];
		const act: CellChange[] = [{ row: 'a', prop: 'due', was: { date: '2026-12-21' }, now: { date: '2026-12-22' } }];
		const out = follow({ rows: byId(rows), changes: act, blockedBy: W, settings: OVERLAP, dates: BY_DUE });
		const more = out.cells.map((c) => ({ row: c.row, prop: c.field.id, was: held.get(`${c.row}/${c.field.id}`), now: c.value ?? undefined }));
		for (const c of [...act, ...more]) held.set(`${c.row}/${c.prop}`, c.now);
		undo.record([...act, ...more]);
		expect(undo.undo()).toBe(true);
		expect([held.get('a/due'), held.get('b/due')]).toEqual([{ date: '2026-12-21' }, { date: '2026-12-22' }]);
		expect(writes).toHaveLength(1);
		expect(undo.undo()).toBe(false);
		undo.destroy();
	});
});
