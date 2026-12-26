/**
 * Sorts (D-053): offidia's keys, no value last whichever way, ties and no sort in the rows' own order, and the bound
 * of 10 000 rows filtered, sorted and grouped together. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { applyFilter } from './filter';
import { groupRows } from './group';
import { applySorts } from './sort';
import { ALICE, BOB, database, prop, row, words } from './test-rows';
import type { Row, Value, View } from './types';

const status = prop('st', 'status', {
	options: [
		{ id: 'done', name: 'Done', group: 'done' },
		{ id: 'todo', name: 'Todo', group: 'todo' },
		{ id: 'doing', name: 'Doing', group: 'doing' }
	]
});
const db = database([prop('n', 'number'), status, prop('t', 'text'), prop('d', 'date'), prop('c', 'checkbox'), prop('who', 'person')]);

function ids(rows: Row[]): string[] {
	return rows.map((r) => r.id);
}

describe('applySorts', () => {
	// Mutation: rows with no value put first when descending, or the sort not stable.
	it('puts rows with no value last whichever way, ties in their own order', () => {
		const rows = [row('a', { n: { number: 2 } }), row('b'), row('c', { n: { number: 1 } }), row('d', { n: { number: 2 } })];
		expect(ids(applySorts(rows, [{ prop: 'n' }], db, words()))).toEqual(['c', 'a', 'd', 'b']);
		expect(ids(applySorts(rows, [{ prop: 'n', desc: true }], db, words()))).toEqual(['a', 'd', 'c', 'b']);
	});

	// Mutation: the rows handed back in the order given instead of their own when nothing sorts.
	it("answers the rows' own order without sorts", () => {
		const [x, y] = [row('x'), row('y')];
		expect(ids(applySorts([y, x], [], db, words()))).toEqual(['x', 'y']);
	});

	// Mutation: a status sorted by its options' order alone, not its group first.
	it("sorts a status by group, then by its options' order", () => {
		const rows = (['done', 'doing', 'todo'] as const).map((s) => row(s, { st: { options: [s] } }));
		expect(ids(applySorts(rows, [{ prop: 'st' }], db, words()))).toEqual(['todo', 'doing', 'done']);
	});

	// Mutation: text sorted by code point (`B` before `a`, `10` before `9`), the second sort ignored, a date with a time
	// placed before the same day without one.
	it('sorts text as the language does, then by the next sort', () => {
		const rows = [row('1', { t: { text: 'item 10' }, d: { date: '2026-12-25T09:00' } }), row('2', { t: { text: 'Item 9' } }), row('3', { t: { text: 'item 10' }, d: { date: '2026-12-25' } })];
		expect(ids(applySorts(rows, [{ prop: 't' }, { prop: 'd' }], db, words()))).toEqual(['2', '3', '1']);
	});

	// Mutation: people sorted by id instead of by name, or a checkbox's unticked rows put last as no value.
	it('sorts people by name and boxes unticked first', () => {
		const rows = [row('b', { who: { people: [BOB] }, c: { check: true } }), row('a', { who: { people: [ALICE] } })];
		expect(ids(applySorts(rows, [{ prop: 'who', desc: true }], db, words()))).toEqual(['b', 'a']);
		expect(ids(applySorts(rows, [{ prop: 'c' }], db, words()))).toEqual(['a', 'b']);
	});
});

describe('10 000 rows', () => {
	// Mutation: a key worked out again at every comparison, or a filter recompiled per row, taking the run past its
	// bound (100 ms is the aim on a plain node run; the bound is generous).
	it('filter, sort and group ten properties together within a second', () => {
		const props = [
			status,
			prop('n', 'number'),
			prop('t', 'text'),
			prop('d', 'date'),
			prop('c', 'checkbox'),
			prop('who', 'person'),
			prop('tg', 'multi_select', { options: [{ id: 'x', name: 'x' }, { id: 'y', name: 'y' }] }),
			prop('u', 'url'),
			prop('e', 'email'),
			prop('p', 'phone')
		];
		const big = database(props);
		const options = ['todo', 'doing', 'done'];
		const rows = Array.from({ length: 10_000 }, (_, i) => {
			const values: Record<string, Value> = {
				st: { options: [options[i % 3]] },
				n: { number: (i * 7919) % 1000 },
				t: { text: `row ${i}` },
				d: { date: `2026-${String((i % 12) + 1).padStart(2, '0')}-15` },
				who: { people: [i % 2 === 0 ? ALICE : BOB] },
				tg: { options: i % 2 === 0 ? ['x'] : ['x', 'y'] },
				u: { text: `https://x.org/${i}` },
				e: { text: `r${i}@x.org` },
				p: { text: `+1 555 ${i}` }
			};
			if (i % 4 === 0) values.c = { check: true };
			return row(`r${i}`, values);
		});
		const view: View = { id: 'v', name: '', kind: 'board', columns: [], group: 'st', hideEmpty: false, filter: null, sorts: [] };
		const w = words();
		const started = performance.now();
		const kept = applyFilter(rows, { op: 'and', items: [{ prop: 'n', is: 'ge', value: 100 }, { prop: 't', is: 'contains', value: 'row' }] }, big, w);
		const sorted = applySorts(kept, [{ prop: 'd', desc: true }, { prop: 'n' }, { prop: 't' }], big, w);
		const groups = groupRows(sorted, view, big, w);
		const took = performance.now() - started;
		expect(groups.reduce((n, g) => n + g.rows.length, 0)).toBe(kept.length);
		expect(took).toBeLessThan(1000);
	});
});

describe('a relation', () => {
	const TARGET = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
	const [r1, r2, r3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
	const titles = new Map([
		[r1, 'Beta'],
		[r2, 'Alpha']
	]);
	const w = { ...words(), row: (_t: string, id: string) => (titles.has(id) ? { title: titles.get(id) ?? '', icon: null } : null) };
	const rdb = database([prop('rl', 'relation', { target: TARGET })]);

	// Mutation: a relation sorted by its ids, by its last title, or by a row in the trash it names first.
	it('sorts by the first title it shows, no title last', () => {
		const rows = [row('b', { rl: { rows: [r3, r1, r2] } }), row('a', { rl: { rows: [r2] } }), row('none', { rl: { rows: [r3] } })];
		expect(ids(applySorts(rows, [{ prop: 'rl' }], rdb, w))).toEqual(['a', 'b', 'none']);
		expect(ids(applySorts(rows, [{ prop: 'rl', desc: true }], rdb, w))).toEqual(['b', 'a', 'none']);
	});
});
