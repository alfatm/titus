// The databases related to one (D-055) over fake pages and fake calls answered by hand: what is joined and left, what
// a related row reads as, and the other side written into the rows that hold the relation. Each test names the
// mutation it catches.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import * as Y from 'yjs';

import { RpcError } from '#lib/api/generated';
import type { ErrorCode } from '#lib/api/generated';
import { DatabaseEdit } from './edit';
import { readDatabase } from './read';
import { RelatedDatabases, cellsRouter, giveUpMirrors, mirrorFaults, mirrorUnstored, relationsOf, retryMirrors, setCells, undoOnce, withRows, writeMirror } from './related.svelte';
import { withRelated } from './related';
import { searchRows } from './search';
import { words } from './test-rows';
import type { RelatedPage, RelatedRows } from './related.svelte';
import { DatabaseRows } from './rows.svelte';
import { ROWS_MAX } from './types';
import type { Database, Field, Row, Value } from './types';
import { DatabaseUndo } from './undo';

const PROJECTS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TASKS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const [p1, p2] = ['1', '2'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const [t1, t2, t3] = ['4', '5', '6'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

interface Call {
	target: string;
	kind: string;
	args: unknown[];
	done: boolean;
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

type FakePage = RelatedPage & { dirty: boolean; destroyed: boolean; ready: boolean; status: RelatedPage['status']; look: RelatedPage['look'] };

function fakePage(): FakePage {
	return {
		doc: new Y.Doc(),
		ready: true,
		status: { kind: 'synced' },
		look: {},
		onRows: null,
		dirty: false,
		destroyed: false,
		unsaved() {
			return this.dirty;
		},
		reconnect() {},
		destroy() {
			this.destroyed = true;
		}
	};
}

function harness(own?: { page: RelatedPage; rows?: RelatedRows }) {
	const calls: Call[] = [];
	const pages = new Map<string, FakePage>();
	const joined: string[] = [];
	const rowsOf = (target: string): RelatedRows => {
		const call =
			(kind: string) =>
			(...args: unknown[]): Promise<never> =>
				new Promise((resolve, reject) => {
					const c: Call = {
						target,
						kind,
						args,
						done: false,
						resolve: (v) => {
							c.done = true;
							resolve(v as never);
						},
						reject: (e) => {
							c.done = true;
							reject(e);
						}
					};
					calls.push(c);
				});
		const store = new DatabaseRows({
			read: call('read'),
			setValues: call('setValues'),
			setTitle: call('setTitle'),
			create: call('create'),
			trash: call('trash'),
			restore: call('restore'),
			copy: call('copy'),
			place: call('place'),
			refused: () => {}
		});
		return { store, unsaved: () => store.unsaved(), destroy: () => store.destroy() };
	};
	const related = new RelatedDatabases(PROJECTS, {
		page: (target) => {
			joined.push(target);
			const page = fakePage();
			pages.set(target, page);
			return page;
		},
		rows: rowsOf,
		own
	});
	const take = (target: string, kind: string): Call => {
		const c = calls.find((one) => !one.done && one.target === target && one.kind === kind);
		if (c === undefined) throw new Error(`no ${kind} of ${target} on its way`);
		return c;
	};
	return { related, calls, pages, joined, take, rowsOf };
}

async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function answer(c: Call, value?: unknown): Promise<void> {
	c.resolve(value);
	await settle();
}

async function fail(c: Call, error: unknown): Promise<void> {
	c.reject(error);
	await settle();
}

const code = (c: ErrorCode): RpcError => new RpcError(200, [{ code: c }]);

function R(id: string, values: Record<string, Value> = {}, title = ''): Row {
	return {
		id,
		title,
		icon: null,
		position: `a${id.slice(-1)}`,
		createdBy: 'm',
		createdAt: '2026-12-01T10:00:00.000Z',
		editedBy: 'm',
		editedAt: '2026-12-01T10:00:00.000Z',
		number: null,
		values: new Map(Object.entries(values))
	};
}

/** Tasks hold `proj`, a relation to projects; projects show it backwards as `back`. */
function shape(tasksDoc: Y.Doc, projectsDoc: Y.Doc): { proj: string; back: Field; projects: Database } {
	const proj = new DatabaseEdit(tasksDoc).addRelation({ target: PROJECTS, name: 'Project' }) as string;
	new DatabaseEdit(projectsDoc).addRelation({ target: TASKS, name: 'Tasks', mirror: proj });
	const projects = readDatabase(projectsDoc);
	const back = projects.properties.find((p) => p.mirror === proj) as Field;
	return { proj, back, projects };
}

/** Projects' own rows, and the related databases of projects with tasks read. */
async function projectsWithTasks(taskRows: (proj: string) => Row[]) {
	const projectsDoc = new Y.Doc();
	const h = harness();
	const ownRows = h.rowsOf(PROJECTS);
	const own = ownRows.store;
	own.ask(null);
	await answer(h.take(PROJECTS, 'read'), [R(p1), R(p2)]);
	const tasksDoc = new Y.Doc();
	const first = shape(tasksDoc, projectsDoc);
	h.related.follow(first.projects);
	const page = h.pages.get(TASKS) as FakePage;
	Y.applyUpdate(page.doc, Y.encodeStateAsUpdate(tasksDoc));
	await answer(h.take(TASKS, 'read'), taskRows(first.proj));
	return { ...h, ...first, projectsDoc, own, tasks: h.related.store(TASKS) as DatabaseRows };
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('RelatedDatabases', () => {
	// Mutation: a database with no relation joining or reading something; a target named twice joined twice.
	it('joins nothing for a database with no relation, and each target once', () => {
		const h = harness();
		h.related.follow({ titleName: '', properties: [{ id: 'n', name: 'n', type: 'number', options: [] }], views: [] });
		expect(h.joined).toEqual([]);
		expect(h.calls).toEqual([]);
		h.related.follow({
			titleName: '',
			properties: [
				{ id: 'a', name: 'a', type: 'relation', options: [], target: TASKS },
				{ id: 'b', name: 'b', type: 'relation', options: [], target: TASKS, mirror: 'x' }
			],
			views: []
		});
		h.related.follow({ titleName: '', properties: [{ id: 'a', name: 'a', type: 'relation', options: [], target: TASKS }], views: [] });
		expect(h.joined).toEqual([TASKS]);
		expect(h.calls.filter((c) => c.kind === 'read')).toHaveLength(1);
	});

	// Mutation: a database further away joined though no rollup reads it, not joined once the related database's
	// properties say a rollup there reads it, or joined past three databases away (D-061).
	it('joins a database further away only when a rollup reads it', async () => {
		const THIRD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
		const h = harness();
		const tasksDoc = new Y.Doc();
		const tasksEdit = new DatabaseEdit(tasksDoc);
		const toThird = tasksEdit.addRelation({ target: THIRD, name: 'Third' }) as string;
		const counted = tasksEdit.addProperty({ type: 'rollup', name: 'Counted' }) as string;
		tasksEdit.setRollup(counted, { relation: toThird, of: 'title', rollup: 'count_all' });
		const projectsDoc = new Y.Doc();
		const projectsEdit = new DatabaseEdit(projectsDoc);
		const toTasks = projectsEdit.addRelation({ target: TASKS, name: 'Tasks' }) as string;
		h.related.follow(readDatabase(projectsDoc));
		Y.applyUpdate((h.pages.get(TASKS) as FakePage).doc, Y.encodeStateAsUpdate(tasksDoc));
		await settle();
		expect(h.joined).toEqual([TASKS]);
		const total = projectsEdit.addProperty({ type: 'rollup', name: 'Total' }) as string;
		projectsEdit.setRollup(total, { relation: toTasks, of: counted, rollup: 'sum' });
		h.related.follow(readDatabase(projectsDoc));
		expect(h.joined).toEqual([TASKS, THIRD]);
		// a rollup there named later is followed as the related databases' properties change: three away is read, four not
		const [FOURTH, FIFTH] = ['d', 'e'].map((k) => `${k.repeat(8)}-${k.repeat(4)}-4${k.repeat(3)}-8${k.repeat(3)}-${k.repeat(12)}`);
		const third = new DatabaseEdit((h.pages.get(THIRD) as FakePage).doc);
		const toFourth = third.addRelation({ target: FOURTH, name: 'Fourth' }) as string;
		const far = third.addProperty({ type: 'rollup', name: 'Far' }) as string;
		third.setRollup(far, { relation: toFourth, of: 'title', rollup: 'count_all' });
		tasksEdit.setRollup(counted, { of: far, rollup: 'sum' });
		Y.applyUpdate((h.pages.get(TASKS) as FakePage).doc, Y.encodeStateAsUpdate(tasksDoc));
		await settle();
		expect(h.joined).toEqual([TASKS, THIRD, FOURTH]);
		const fourth = new DatabaseEdit((h.pages.get(FOURTH) as FakePage).doc);
		const toFifth = fourth.addRelation({ target: FIFTH, name: 'Fifth' }) as string;
		const past = fourth.addProperty({ type: 'rollup', name: 'Past' }) as string;
		fourth.setRollup(past, { relation: toFifth, of: 'title', rollup: 'count_all' });
		third.setRollup(far, { of: past, rollup: 'sum' });
		await settle();
		expect(h.joined).toEqual([TASKS, THIRD, FOURTH]);
	});

	// Mutation: a related row answered before its database is read (it would be dropped as in the trash); a row the
	// rows do not hold answered as standing; a database in the trash, refused, or deleted read as still being read.
	it('reads a related database late, refused, deleted or in the trash', async () => {
		const h = harness();
		h.related.follow({
			titleName: '',
			properties: [
				{ id: 'a', name: 'a', type: 'relation', options: [], target: TASKS },
				{ id: 'b', name: 'b', type: 'relation', options: [], target: PROJECTS.replace('a', 'c') }
			],
			views: []
		});
		expect(h.related.state(TASKS)).toBe('reading');
		expect(h.related.row(TASKS, t1)).toBeUndefined();
		expect(h.related.source(TASKS)).toBeUndefined();
		await answer(h.take(TASKS, 'read'), [R(t1, {}, 'Write')]);
		expect(h.related.state(TASKS)).toBe('ready');
		expect(h.related.row(TASKS, t1)).toEqual({ title: 'Write', icon: null });
		expect(h.related.row(TASKS, t2)).toBeNull();
		const other = PROJECTS.replace('a', 'c');
		await fail(h.take(other, 'read'), code('page_trashed'));
		expect(h.related.state(other)).toBe('trashed');
		expect(h.related.row(other, t1)).toBeUndefined();
		const page = h.pages.get(other) as FakePage;
		await vi.advanceTimersByTimeAsync(2000);
		await fail(h.take(other, 'read'), code('internal_error'));
		expect(h.related.state(other)).toBe('refused');
		page.status = { kind: 'gone' };
		expect(h.related.state(other)).toBe('gone');
		page.status = { kind: 'synced' };
		page.look = { locked: true };
		expect(h.related.edit(other)).toBeNull();
	});

	// Mutation: a relation to the database itself joined as a second page and a second store, or its rows read again.
	it('reads a relation to the database itself from the page\'s own store and document', async () => {
		const ownPage = fakePage();
		const h0 = harness();
		const ownRows = h0.rowsOf(PROJECTS);
		const h = harness({ page: ownPage, rows: ownRows });
		ownRows.store.ask(null);
		await answer(h0.take(PROJECTS, 'read'), [R(p1, {}, 'Mine')]);
		h.related.follow({ titleName: '', properties: [{ id: 'parent', name: 'p', type: 'relation', options: [], target: PROJECTS }], views: [] });
		expect(h.joined).toEqual([]);
		expect(h.calls).toEqual([]);
		expect(h.related.store(PROJECTS)).toBe(ownRows.store);
		expect(h.related.row(PROJECTS, p1)).toEqual({ title: 'Mine', icon: null });
		h.related.destroy();
		expect(ownPage.destroyed).toBe(false);
		expect(ownRows.store.loaded).toBe(true);
	});

	// Mutation: a database no property names left at once though a write into it is not stored (the write lost with
	// its page), or never left once stored; the page not held meanwhile.
	it('leaves a target only once what was typed into it is stored, holding the page meanwhile', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p1] } })]);
		const set = writeMirror(s.related, p1, s.back, null);
		expect(set?.changes).toHaveLength(1);
		expect(s.related.unsaved()).toBe(true);
		expect(s.related.saving).toBe(true);
		s.related.follow({ titleName: '', properties: [], views: [] });
		expect(s.related.store(TASKS)).toBe(s.tasks);
		const page = s.pages.get(TASKS) as FakePage;
		expect(page.destroyed).toBe(false);
		await answer(s.take(TASKS, 'setValues'), R(t1));
		expect(s.related.unsaved()).toBe(false);
		await vi.advanceTimersByTimeAsync(2000);
		expect(s.related.store(TASKS)).toBeNull();
		expect(page.destroyed).toBe(true);
	});
});

describe('setCells', () => {
	// Mutation: `toStore` not told which related rows stand, so a row taken off a relation is put back as unseen; a
	// row in the trash dropped by the pick.
	it('takes a row off a relation, and keeps one in the trash', async () => {
		const h = harness();
		const own = h.rowsOf(PROJECTS).store;
		own.ask(null);
		await answer(h.take(PROJECTS, 'read'), [R(p1, { rel: { rows: [t1, t2, t3] } })]);
		const rel: Field = { id: 'rel', name: 'rel', type: 'relation', options: [], target: TASKS };
		h.related.follow({ titleName: '', properties: [rel as Database['properties'][number]], views: [] });
		await answer(h.take(TASKS, 'read'), [R(t1), R(t2)]);
		const { changes } = setCells(own, h.related, [{ row: p1, field: rel, value: { rows: [t1] } }]);
		expect(changes).toEqual([{ row: p1, prop: 'rel', was: { rows: [t1, t2, t3] }, now: { rows: [t1, t3] } }]);
		expect([...(h.take(PROJECTS, 'setValues').args[1] as Map<string, Value>)]).toEqual([['rel', { rows: [t1, t3] }]]);
	});

	// Mutation: the other side written into its own row, a holder untouched written, a holder's list rebuilt; the undo
	// of the step reaching one store only, so half of it stays.
	it('writes the other side into the holders alone, and one undo takes both back', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p1, p2] } }), R(t2), R(t3, { [proj]: { rows: [p2] } })]);
		const undo = new DatabaseUndo(s.projectsDoc, cellsRouter(s.own, s.related));
		const set = setCells(s.own, s.related, [
			{ row: p1, field: s.back, value: { rows: [t2] } },
			{ row: p2, field: { id: 'title', name: '', type: 'title', options: [] }, value: { text: 'Second' } }
		]);
		undo.record(set.changes);
		expect(s.tasks.stored(t1, s.proj)).toEqual({ rows: [p2] });
		expect(s.tasks.stored(t2, s.proj)).toEqual({ rows: [p1] });
		expect(s.tasks.stored(t3, s.proj)).toEqual({ rows: [p2] });
		expect(s.own.stored(p1, s.back.id)).toBeUndefined();
		expect(s.calls.filter((c) => c.target === PROJECTS && c.kind === 'setValues')).toEqual([]);
		expect(s.calls.filter((c) => c.target === TASKS && c.kind === 'setValues').map((c) => c.args[0])).toEqual([t1, t2]);
		expect(undo.undo()).toBe(true);
		expect(s.tasks.stored(t1, s.proj)).toEqual({ rows: [p1, p2] });
		expect(s.tasks.stored(t2, s.proj)).toBeUndefined();
		expect(s.own.stored(p2, 'title')).toBeUndefined();
	});

	// Mutation: a holder already at 500 rows written (the server refuses the whole write) or passed over unsaid.
	it('names a holder that is full instead of writing it', async () => {
		const many = Array.from({ length: ROWS_MAX }, (_, i) => `30000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: many } }), R(t2)]);
		const set = setCells(s.own, s.related, [{ row: p1, field: s.back, value: { rows: [t1, t2] } }]);
		expect(set.full).toEqual([{ target: TASKS, row: t1 }]);
		expect(set.changes.map((c) => c.row)).toEqual([t2]);
	});

	// Mutation: a holder's refusal (locked) not shown at the other side's cell, shown at a row it does not change, or
	// not cleared once tried again and stored.
	it('shows a refusal of the holder at the other side, and tries it again', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p2] } }), R(t2)]);
		writeMirror(s.related, p1, s.back, { rows: [t1] });
		expect(mirrorUnstored(s.related, s.back).get(p1)).toEqual({ holders: [t1], fault: null });
		await fail(s.take(TASKS, 'setValues'), code('page_locked'));
		const kept = mirrorUnstored(s.related, s.back);
		expect(kept.get(p1)).toEqual({ holders: [t1], fault: 'locked' });
		expect(kept.has(p2)).toBe(false);
		s.tasks.retry(t1, s.proj);
		await answer(s.take(TASKS, 'setValues'), R(t1, { [s.proj]: { rows: [p2, p1] } }));
		expect(mirrorUnstored(s.related, s.back).size).toBe(0);
	});

	// Mutation: the toast's *Undo* of a change made on a row's page taking back a cell another member changed since,
	// or taking back twice.
	it('takes a change back once from a toast, while it still stands', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p1] } }), R(t2)]);
		const set = writeMirror(s.related, p1, s.back, { rows: [t2] });
		const back = undoOnce(cellsRouter(null, s.related), set?.changes ?? []);
		s.tasks.write([{ row: t2, prop: s.proj, was: { rows: [p1] }, now: { rows: [p2] } }]);
		expect(back()).toBe(true);
		expect(s.tasks.stored(t1, s.proj)).toEqual({ rows: [p1] });
		expect(s.tasks.stored(t2, s.proj)).toEqual({ rows: [p2] });
		expect(back()).toBe(false);
	});

	// Mutation: each change of one holder kept apart, so only the last of them is still held and taken back.
	it('takes back every row a step took off, or put into, one holder', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p1, p2] } }), R(t2), R(t3)]);
		const undo = new DatabaseUndo(s.projectsDoc, cellsRouter(s.own, s.related));
		const both = (value: Value | null) => [p1, p2].map((row) => ({ row, field: s.back, value }));
		undo.record(setCells(s.own, s.related, both(null)).changes);
		expect(s.tasks.stored(t1, s.proj)).toBeUndefined();
		undo.record(setCells(s.own, s.related, both({ rows: [t2] })).changes);
		expect(s.tasks.stored(t2, s.proj)).toEqual({ rows: [p1, p2] });
		expect(undo.undo()).toBe(true);
		expect(s.tasks.stored(t2, s.proj)).toBeUndefined();
		expect(undo.undo()).toBe(true);
		expect(s.tasks.stored(t1, s.proj)).toEqual({ rows: [p1, p2] });
		expect(undo.redo()).toBe(true);
		expect(s.tasks.stored(t1, s.proj)).toBeUndefined();
	});

	// Mutation: the step passed over (and lost) because no store knows its row yet.
	it('keeps a step over a related database still being read for the next Ctrl+Z', async () => {
		const s = await projectsWithTasks(() => [R(t1), R(t2), R(t3)]);
		const undo = new DatabaseUndo(s.projectsDoc, cellsRouter(s.own, s.related));
		undo.record(setCells(s.own, s.related, [{ row: p1, field: s.back, value: { rows: [t2] } }]).changes);
		const stored = R(t2, { [s.proj]: { rows: [p1] } });
		await answer(s.take(TASKS, 'setValues'), stored);
		s.related.follow({ titleName: '', properties: [], views: [] });
		s.related.follow(s.projects);
		expect(undo.undo()).toBe(false);
		await answer(s.take(TASKS, 'read'), [R(t1), stored, R(t3)]);
		expect(undo.undo()).toBe(true);
		expect((s.related.store(TASKS) as DatabaseRows).stored(t2, s.proj)).toBeUndefined();
	});
	// Mutation: a row's page left saying nothing of a refused holder (the fault not answered for the row and its other
	// side, or answered at another holder than the refused one); *Try again* not sending the holder's cell again or
	// sending a cell of another other side; *Give up* leaving the typed list shown, or taking it off another one.
	it('says a holder\'s refusal at the row, tries it again and gives it up', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p2] } }), R(t2), R(t3)]);
		const mirrors = [s.back];
		writeMirror(s.related, p1, s.back, { rows: [t1, t2] });
		expect(mirrorFaults(s.related, mirrors).get(p1)?.get(s.back.id)).toEqual({ fault: null, target: TASKS, holder: t1 });
		await fail(s.take(TASKS, 'setValues'), code('page_locked'));
		await answer(s.take(TASKS, 'setValues'), R(t2, { [s.proj]: { rows: [p1] } }));
		expect(mirrorFaults(s.related, mirrors).get(p1)?.get(s.back.id)).toEqual({ fault: 'locked', target: TASKS, holder: t1 });
		expect(mirrorFaults(s.related, mirrors).has(p2)).toBe(false);
		expect(retryMirrors(s.related, [], p1)).toBe(false);
		expect(s.calls.filter((c) => !c.done)).toEqual([]);
		expect(retryMirrors(s.related, mirrors, p1, s.back.id)).toBe(false);
		expect(mirrorFaults(s.related, mirrors).get(p1)?.get(s.back.id)?.fault).toBeNull();
		await fail(s.take(TASKS, 'setValues'), code('page_locked'));
		giveUpMirrors(s.related, mirrors, p1, 'another');
		expect(s.tasks.stored(t1, s.proj)).toEqual({ rows: [p2, p1] });
		giveUpMirrors(s.related, mirrors, p1, s.back.id);
		expect(mirrorFaults(s.related, mirrors).size).toBe(0);
		expect(s.tasks.stored(t1, s.proj)).toEqual({ rows: [p2] });
		expect(s.tasks.stored(t2, s.proj)).toEqual({ rows: [p1] });
	});
});

describe('the related rows read and made', () => {
	// Mutation: a title found only as typed, a title two rows bear taken for one of them, a title found before the
	// database is read; an other side whose relation is deleted not said as such, or a relation of a database being
	// read said as ready.
	it('finds a related row by its title whole, case aside, and says where a relation stands', async () => {
		const s = await projectsWithTasks(() => [R(t1, {}, 'Write'), R(t2, {}, 'Twin'), R(t3, {}, ' twin ')]);
		const w = withRows(words(), s.related, new Map([[s.back.id, 'gone' as const]]));
		expect(w.rowNamed(TASKS, ' WRITE ')).toBe(t1);
		expect(w.rowNamed(TASKS, 'twin')).toBeUndefined();
		expect(w.rowNamed(TASKS, 'Read')).toBeUndefined();
		expect(w.rowNamed(PROJECTS, 'anything')).toBeUndefined();
		expect(w.related?.(s.back)).toBe('unlinked');
		expect(withRows(words(), s.related).related?.(s.back)).toBe('ready');
		expect(w.related?.({ ...s.back, mirror: undefined, target: 'elsewhere' })).toBe('reading');
	});

	// Mutation: a row not found by the title of a related row it names (search reading ids, or what the store holds
	// instead of what the other side reads).
	it('finds a row by the titles of its related rows', async () => {
		const s = await projectsWithTasks((proj) => [R(t1, { [proj]: { rows: [p2] } }, 'Write the brief')]);
		const seen = withRelated(s.own.rows, PROJECTS, s.projects, (t) => s.related.source(t), (t, id) => s.related.row(t, id));
		const found = searchRows(seen.rows, 'brief', s.projects, withRows(words(), s.related));
		expect(found.map((row) => row.id)).toEqual([p2]);
	});

	// Mutation: a row made in a related database before its rows are read, not shown at once, or made first instead of
	// last.
	it('makes a row last in a related database once its rows are read', async () => {
		const s = await projectsWithTasks(() => [R(t1)]);
		expect(s.related.create('not-joined', 'x')).toBeNull();
		const made = s.related.create(TASKS, 'Fresh') as string;
		expect(s.tasks.rows.map((row) => [row.id, row.title])).toEqual([
			[t1, ''],
			[made, 'Fresh']
		]);
		expect(s.take(TASKS, 'create').args[0]).toBe(t1);
	});

	// Mutation: the other side made twice, made on a locked database, not said refused when the document is gone, or
	// its deletion not brought back by the function handed for *Undo*.
	it('shows a relation on the other database, hides it, and brings it back', async () => {
		const s = await projectsWithTasks(() => [R(t1)]);
		const rel = new DatabaseEdit(s.projectsDoc).addRelation({ target: TASKS, name: 'Owner' }) as string;
		const relations = relationsOf(s.related, (row, prop) => s.own.stored(row, prop), () => []);
		expect(relations.otherSide(TASKS, rel)).toBeNull();
		expect(relations.otherSide('elsewhere', rel)).toBeUndefined();
		await expect(relations.showOther(TASKS, rel, 'Projects')).resolves.toBe('made');
		await expect(relations.showOther(TASKS, rel, 'Again')).resolves.toBe('made');
		const tasksDoc = (s.pages.get(TASKS) as FakePage).doc;
		const sides = readDatabase(tasksDoc).properties.filter((p) => p.mirror === rel);
		expect(sides.map((p) => [p.name, p.target])).toEqual([['Projects', PROJECTS]]);
		expect(relations.otherSide(TASKS, rel)?.id).toBe(sides[0].id);
		expect(relations.sideOf(sides[0])).toBeUndefined();
		const back = relations.hideOther(TASKS, sides[0].id);
		expect(relations.otherSide(TASKS, rel)).toBeNull();
		back?.();
		expect(relations.otherSide(TASKS, rel)?.id).toBe(sides[0].id);
		const page = s.pages.get(TASKS) as FakePage;
		page.look = { locked: true };
		const rel2 = new DatabaseEdit(s.projectsDoc).addRelation({ target: TASKS, name: 'Reviewer' }) as string;
		await expect(relations.showOther(TASKS, rel2, 'x')).resolves.toBe('locked');
		expect(relations.hideOther(TASKS, sides[0].id)).toBeNull();
		page.look = {};
		page.status = { kind: 'gone' } as FakePage['status'];
		await expect(relations.showOther(TASKS, rel2, 'x')).resolves.toBe('refused');
	});

	// Mutation: making the other side given up at once when the related database is not joined yet (a relation just
	// made, which the page follows a moment later), or waiting for ever when it never comes.
	it('waits for a related database the page is about to follow', async () => {
		const s = await projectsWithTasks(() => [R(t1)]);
		const other = '99999999-9999-4999-8999-999999999999';
		const waiting = s.related.whenRead(other);
		const projects = readDatabase(s.projectsDoc);
		s.related.follow({ ...projects, properties: [...projects.properties, { id: 'z', name: 'Z', type: 'relation', options: [], target: other }] });
		flushSync();
		await expect(waiting).resolves.toEqual({ edit: expect.any(DatabaseEdit) });
		const never = s.related.whenRead('88888888-8888-4888-8888-888888888888', 50);
		vi.advanceTimersByTime(60);
		await expect(never).resolves.toEqual({ why: 'refused' });
	});
});
