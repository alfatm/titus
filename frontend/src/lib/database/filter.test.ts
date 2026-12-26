/**
 * Filters (D-053): offidia's operators per family, and/or groups, conditions still waiting for a value, relative days,
 * moments by the reader's day, and the cleaning of a stored filter. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { applyFilter, cleanFilter, cleanSorts } from './filter';
import { ALICE, BOB, database, prop, row, words } from './test-rows';
import { fieldMap } from './types';
import type { Condition, Filter, Row } from './types';

const status = prop('st', 'status', {
	options: [
		{ id: 'o1', name: 'Todo', group: 'todo' },
		{ id: 'o2', name: 'Doing', group: 'doing' },
		{ id: 'o3', name: 'Shipped', group: 'done' }
	]
});
const db = database([prop('t', 'text'), prop('n', 'number'), status, prop('tg', 'multi_select', { options: [{ id: 'x', name: 'x' }] }), prop('who', 'person'), prop('d', 'date'), prop('c', 'checkbox'), prop('at', 'created_at')]);

const a = row('a', { t: { text: 'Apple pie' }, n: { number: 5 }, st: { options: ['o1'] }, tg: { options: ['x'] }, who: { people: [ALICE] }, d: { date: '2026-12-20', end: '2026-12-28' }, c: { check: true } }, { title: 'First' });
const b = row('b', { t: { text: 'banana' }, n: { number: 10 }, st: { options: ['o3'] }, who: { people: [BOB] }, d: { date: '2026-12-26T10:00' } }, { title: 'Second' });
const c = row('c', {}, { title: '' });
const all = [a, b, c];

function ids(rows: Row[]): string[] {
	return rows.map((r) => r.id);
}

function only(cond: Condition, rows: Row[] = all, w = words()): string[] {
	return ids(applyFilter(rows, { op: 'and', items: [cond] }, db, w));
}

describe('operators', () => {
	// Mutation: text compared with case, `starts` as `contains`, `is_not` failing an empty cell, or the title not read.
	it('compares text case aside', () => {
		expect(only({ prop: 't', is: 'contains', value: 'PIE' })).toEqual(['a']);
		expect(only({ prop: 't', is: 'not_contains', value: 'pie' })).toEqual(['b', 'c']);
		expect(only({ prop: 't', is: 'starts', value: 'ban' })).toEqual(['b']);
		expect(only({ prop: 't', is: 'is_not', value: 'banana' })).toEqual(['a', 'c']);
		expect(only({ prop: 'title', is: 'is', value: 'second' })).toEqual(['b']);
		expect(only({ prop: 't', is: 'empty' })).toEqual(['c']);
	});

	// Mutation: a comparison swapped, or a row with no number passing `lt`.
	it('compares numbers, a row without one failing', () => {
		expect(only({ prop: 'n', is: 'gt', value: 5 })).toEqual(['b']);
		expect(only({ prop: 'n', is: 'le', value: '5' })).toEqual(['a']);
		expect(only({ prop: 'n', is: 'ne', value: 5 })).toEqual(['b']);
		expect(only({ prop: 'n', is: 'not_empty' })).toEqual(['a', 'b']);
	});

	// Mutation: a status group compared as an option id, `is_not` failing a row without a status, `has` on people
	// failing.
	it('compares options, status groups and people', () => {
		expect(only({ prop: 'st', is: 'is', value: 'g:done' })).toEqual(['b']);
		expect(only({ prop: 'st', is: 'is_not', value: 'o1' })).toEqual(['b', 'c']);
		expect(only({ prop: 'tg', is: 'has_not', value: 'x' })).toEqual(['b', 'c']);
		expect(only({ prop: 'who', is: 'has', value: BOB })).toEqual(['b']);
		expect(only({ prop: 'c', is: 'unchecked' })).toEqual(['b', 'c']);
	});

	// Mutation: a range's end ignored by `is` or `after`, a date with a time compared with its time, or relative words
	// not resolved from the reader's today.
	it('compares dates as wall clocks, ranges by both ends', () => {
		expect(only({ prop: 'd', is: 'is', value: '2026-12-26' })).toEqual(['a', 'b']);
		expect(only({ prop: 'd', is: 'after', value: '2026-12-27' })).toEqual(['a']);
		expect(only({ prop: 'd', is: 'before', value: '2026-12-21' })).toEqual(['a']);
		expect(only({ prop: 'd', is: 'on_after', value: '2026-12-26' })).toEqual(['a', 'b']);
		expect(only({ prop: 'd', is: 'is', value: 'tomorrow' })).toEqual(['a', 'b']);
		expect(only({ prop: 'd', is: 'on_before', value: 'one_week_ago' })).toEqual([]);
	});

	// Mutation: a month back from the 31st not clamped to the month's last day.
	it('takes a month back to the last day the month has', () => {
		const end = row('e', { d: { date: '2026-02-28' } });
		const w = words(new Date(2026, 2, 31, 12));
		expect(only({ prop: 'd', is: 'is', value: 'one_month_ago' }, [end], w)).toEqual(['e']);
	});

	// Mutation: a moment compared by its UTC day instead of the reader's (caught under any time zone but UTC).
	it("compares a row's moments by the reader's day", () => {
		const early = row('early', {}, { createdAt: new Date(2026, 11, 25, 0, 30).toISOString() });
		const late = row('late', {}, { createdAt: new Date(2026, 11, 25, 23, 30).toISOString() });
		expect(only({ prop: 'at', is: 'is', value: '2026-12-25' }, [early, late])).toEqual(['early', 'late']);
	});
});

describe('groups', () => {
	// Mutation: `or` treated as `and`, a nested group's own join ignored.
	it('joins by and and or, nested', () => {
		const f: Filter = {
			op: 'or',
			items: [
				{ prop: 'n', is: 'eq', value: 10 },
				{ op: 'and', items: [{ prop: 'c', is: 'checked' }, { prop: 't', is: 'contains', value: 'apple' }] }
			]
		};
		expect(ids(applyFilter(all, f, db, words()))).toEqual(['a', 'b']);
	});

	// Mutation: a condition still waiting for its value counted as passing, so an `or` lets every row through.
	it('counts a condition with no value yet as none', () => {
		const f: Filter = { op: 'or', items: [{ prop: 't', is: 'contains', value: '' }, { prop: 'n', is: 'eq', value: 10 }] };
		expect(ids(applyFilter(all, f, db, words()))).toEqual(['b']);
		expect(ids(applyFilter(all, { op: 'and', items: [{ prop: 't', is: 'contains' }] }, db, words()))).toEqual(['a', 'b', 'c']);
	});
});

describe('cleanFilter', () => {
	// Mutation: conditions on a deleted property, a wrong operator or a deleted option kept; a group they emptied kept.
	it('leaves out what points at nothing', () => {
		const raw = {
			op: 'and',
			items: [
				{ prop: 'gone', is: 'contains', value: 'a' },
				{ prop: 'n', is: 'contains', value: 'a' },
				{ prop: 'st', is: 'is', value: 'deleted-option' },
				{ prop: 'st', is: 'is', value: 'g:doing' },
				{ op: 'or', items: [{ prop: 'gone', is: 'empty' }] }
			]
		};
		expect(cleanFilter(raw, fieldMap(db))).toEqual({ op: 'and', items: [{ prop: 'st', is: 'is', value: 'g:doing' }] });
		expect(cleanFilter({ op: 'and', items: [{ prop: 'gone', is: 'empty' }] }, fieldMap(db))).toBeNull();
	});

	// Mutation: the depth or the count of conditions not limited.
	it('keeps three levels and fifty conditions', () => {
		const deep = { op: 'and', items: [{ op: 'or', items: [{ op: 'and', items: [{ op: 'or', items: [{ prop: 'n', is: 'empty' }] }, { prop: 't', is: 'empty' }] }] }] };
		expect(cleanFilter(deep, null)).toEqual({ op: 'and', items: [{ op: 'or', items: [{ op: 'and', items: [{ prop: 't', is: 'empty' }] }] }] });
		const many = { op: 'and', items: Array.from({ length: 60 }, () => ({ prop: 'n', is: 'empty' })) };
		expect(cleanFilter(many, null)?.items).toHaveLength(50);
	});

	// Mutation: sorts past ten, twice on one property, or on a deleted property kept.
	it('keeps ten sorts, one a property, on what stands', () => {
		const raw = [{ prop: 'n', desc: true }, { prop: 'n' }, { prop: 'gone' }, ...Array.from({ length: 12 }, (_, i) => ({ prop: `p${i}` }))];
		expect(cleanSorts(raw, fieldMap(db))).toEqual([{ prop: 'n', desc: true }]);
		expect(cleanSorts(raw, null)).toHaveLength(10);
	});
});

describe('a relation', () => {
	const TARGET = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
	const [r1, r2] = ['1', '2'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
	const rel = prop('rl', 'relation', { target: TARGET });
	const rdb = database([rel]);
	const one = row('one', { rl: { rows: [r1, r2] } });
	const two = row('two', { rl: { rows: [r2] } });
	const none = row('none');
	const rows = [one, two, none];
	const only = (c: Condition): string[] => ids(applyFilter(rows, { op: 'and', items: [c] }, rdb, words()));

	// Mutation: a relation compared by its text (titles) instead of the related row's id, `has_not` letting a holder
	// through, an empty relation not empty.
	it('filters by the related row, and by being empty', () => {
		expect(only({ prop: 'rl', is: 'has', value: r1 })).toEqual(['one']);
		expect(only({ prop: 'rl', is: 'has', value: r2 })).toEqual(['one', 'two']);
		expect(only({ prop: 'rl', is: 'has_not', value: r1 })).toEqual(['two', 'none']);
		expect(only({ prop: 'rl', is: 'empty' })).toEqual(['none']);
		expect(only({ prop: 'rl', is: 'not_empty' })).toEqual(['one', 'two']);
	});

	// Mutation: a text operator kept on a relation, or a value that is no page's id kept, so a stored filter matches
	// nothing for a reason the member cannot see.
	it('keeps only conditions a relation takes', () => {
		const stored = {
			op: 'and',
			items: [
				{ prop: 'rl', is: 'has', value: r1 },
				{ prop: 'rl', is: 'contains', value: 'Alpha' },
				{ prop: 'rl', is: 'has', value: 'Alpha' }
			]
		};
		expect(cleanFilter(stored, fieldMap(rdb))).toEqual({ op: 'and', items: [{ prop: 'rl', is: 'has', value: r1 }] });
	});
});
