/**
 * A relation's other side (D-055): what it reads backwards from the rows that hold the relation, and the writes into
 * them that change it. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { mirrorWrites, mirrored, withRelated } from './related';
import { database, prop, row, unknownRows } from './test-rows';
import { ROWS_MAX } from './types';
import type { Database, Row, Words } from './types';

const PROJECTS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TASKS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const [p1, p2, p3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const [t1, t2, t3] = ['4', '5', '6'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

/** Tasks holding the relation `proj` to projects. */
const tasks: Database = database([prop('proj', 'relation', { target: PROJECTS }), prop('n', 'number')]);
/** Projects with the other side `back` of tasks' `proj`. */
const projects: Database = database([prop('back', 'relation', { target: TASKS, mirror: 'proj' })]);

function taskRows(): Row[] {
	return [
		row(t1, { proj: { rows: [p1, p2] } }),
		row(t2, { proj: { rows: [p2] }, n: { number: 1 } }),
		row(t3, { n: { number: 2 } })
	];
}

describe('mirrored', () => {
	// Mutation: the holders put in another order than their own, a holder named twice, a value of another kind read.
	it('names each row with its holders, in their order', () => {
		const holders = [...taskRows(), row('x', { proj: { people: [p1] } })];
		const named = mirrored(holders, 'proj');
		expect(named.get(p1)).toEqual([t1]);
		expect(named.get(p2)).toEqual([t1, t2]);
		expect(named.has(p3)).toBe(false);
		expect(named.size).toBe(2);
	});
});

describe('withRelated', () => {
	const projectRows = (): Row[] => [row(p1), row(p2), row(p3)];

	// Mutation: a related row in the trash left in the value every reader sees (an empty cell counted by *count values*,
	// left out by *is empty*); a row of a database not read yet taken out; a value left with no row kept as an empty
	// list; rows rebuilt where every related row stands.
	it('leaves out the related rows that do not stand, and keeps those not read yet', () => {
		const rows = taskRows();
		const trashedP2: Words['row'] = (target, id) => (target !== PROJECTS ? undefined : id === p2 ? null : { title: id, icon: null });
		const out = withRelated(rows, TASKS, tasks, () => undefined, trashedP2);
		expect(out.rows[0].values.get('proj')).toEqual({ rows: [p1] });
		expect(out.rows[1].values.has('proj')).toBe(false);
		expect(out.rows[1].values.get('n')).toEqual({ number: 1 });
		expect(out.rows[2]).toBe(rows[2]);
		expect(rows[1].values.get('proj')).toEqual({ rows: [p2] });
		const standing = withRelated(rows, TASKS, tasks, () => undefined, (_t, id) => ({ title: id, icon: null }));
		expect(standing.rows).toBe(rows);
	});

	// Mutation: a mirror left unread, its holders in the wrong order, a row nothing names rebuilt, the rows rebuilt
	// when the database has no mirror.
	it('puts in what each mirror reads, and keeps the very rows where nothing is put in', () => {
		const rows = projectRows();
		const held = taskRows();
		const out = withRelated(rows, PROJECTS, projects, (target) => (target === TASKS ? { database: tasks, rows: held } : undefined), unknownRows);
		expect(out.faults.size).toBe(0);
		expect(out.rows[0].values.get('back')).toEqual({ rows: [t1] });
		expect(out.rows[1].values.get('back')).toEqual({ rows: [t1, t2] });
		expect(out.rows[2]).toBe(rows[2]);
		expect(rows[0].values.has('back')).toBe(false);
		const plain = withRelated(held, TASKS, tasks, () => undefined, unknownRows);
		expect(plain.rows).toBe(held);
		expect(plain.faults.size).toBe(0);
	});

	// Mutation: rows rebuilt though no mirror reads anything for them.
	it('answers the very rows when nothing is put in', () => {
		const rows = [row(p3)];
		const out = withRelated(rows, PROJECTS, projects, () => ({ database: tasks, rows: taskRows() }), unknownRows);
		expect(out.rows).toBe(rows);
	});

	// Mutation: a mirror whose relation is deleted, is no relation, is itself a mirror, or points at another database
	// read as if it stood; a related database not read yet taken for one that is gone; a value a row holds under a
	// mirror's id shown as the mirror's.
	it('reads nothing, and names why, where its relation is gone or not read yet', () => {
		const stale = row(p1, { back: { rows: [t3] } });
		const cases: Array<[Database, 'gone']> = [
			[database([prop('n', 'number')]), 'gone'],
			[database([prop('proj', 'text')]), 'gone'],
			[database([prop('proj', 'relation', { target: PROJECTS, mirror: 'x' })]), 'gone'],
			[database([prop('proj', 'relation', { target: TASKS })]), 'gone']
		];
		for (const [held, why] of cases) {
			const out = withRelated([stale], PROJECTS, projects, () => ({ database: held, rows: taskRows() }), unknownRows);
			expect(out.faults.get('back')).toBe(why);
			expect(out.rows[0].values.has('back')).toBe(false);
		}
		const waiting = withRelated([stale], PROJECTS, projects, () => undefined, unknownRows);
		expect(waiting.faults.get('back')).toBe('reading');
		expect(waiting.rows[0].values.has('back')).toBe(false);
	});

	// Mutation: a relation of a database to itself read from somewhere else than its own rows.
	it('reads a relation of a database to itself from its own rows', () => {
		const self: Database = database([
			prop('parent', 'relation', { target: TASKS }),
			prop('children', 'relation', { target: TASKS, mirror: 'parent' })
		]);
		const rows = [row(t1), row(t2, { parent: { rows: [t1] } }), row(t3, { parent: { rows: [t1] } })];
		const out = withRelated(rows, TASKS, self, (target) => (target === TASKS ? { database: self, rows } : undefined), unknownRows);
		expect(out.rows[0].values.get('children')).toEqual({ rows: [t2, t3] });
		expect(out.rows[1]).toBe(rows[1]);
	});

	// Mutation: the other side's reading not linear (a holder scanned for every row): ten thousand rows each way
	// take seconds instead of a blink.
	it('reads ten thousand rows each way at once', () => {
		const many = 10_000;
		const id = (n: number, k: string): string => `${k}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
		const held = Array.from({ length: many }, (_, i) => row(id(i, 'c'), { proj: { rows: [id(i, 'd')] } }));
		const rows = Array.from({ length: many }, (_, i) => row(id(i, 'd')));
		const started = performance.now();
		const out = withRelated(rows, PROJECTS, projects, () => ({ database: tasks, rows: held }), unknownRows);
		expect(performance.now() - started).toBeLessThan(1000);
		expect(out.rows[many - 1].values.get('back')).toEqual({ rows: [id(many - 1, 'c')] });
	});
});

describe('mirrorWrites', () => {
	// Mutation: a holder untouched written anyway, a holder's other rows dropped or reordered, a holder left naming the
	// row once taken off, a value emptied written as an empty list instead of cleared.
	it('writes only the holders that change, each list otherwise as it was', () => {
		const holders = taskRows();
		const { writes, full } = mirrorWrites(p2, 'proj', [t2, t3], holders);
		expect(full).toEqual([]);
		expect(writes).toEqual([
			{ row: t1, prop: 'proj', value: { rows: [p1] } },
			{ row: t3, prop: 'proj', value: { rows: [p2] } }
		]);
		const cleared = mirrorWrites(p2, 'proj', [t1], holders).writes;
		expect(cleared).toEqual([{ row: t2, prop: 'proj', value: null }]);
		expect(mirrorWrites(p2, 'proj', [t1, t2], holders).writes).toEqual([]);
	});

	// Mutation: a holder already naming 500 rows given a 501st (the server refuses the whole write), or passed over in
	// silence so the row drops out of the other side unsaid.
	it('names a holder already full instead of writing it', () => {
		const at = Array.from({ length: ROWS_MAX }, (_, i) => `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const holders = [row(t1, { proj: { rows: at } }), row(t2)];
		const { writes, full } = mirrorWrites(p3, 'proj', [t1, t2], holders);
		expect(full).toEqual([t1]);
		expect(writes).toEqual([{ row: t2, prop: 'proj', value: { rows: [p3] } }]);
	});
});
