/**
 * Grouping (D-053) and what a row made in a view starts with. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { groupRows, movedValue, presetValues } from './group';
import { ALICE, BOB, database, prop, row, words } from './test-rows';
import type { Filter, Row, View } from './types';

const status = prop('st', 'status', {
	options: [
		{ id: 'o1', name: 'Todo', group: 'todo' },
		{ id: 'o2', name: 'Doing', group: 'doing' },
		{ id: 'o3', name: 'Done', group: 'done' }
	]
});
const tags = prop('tg', 'multi_select', { options: [{ id: 'x', name: 'x' }, { id: 'y', name: 'y' }] });
const db = database([status, tags, prop('d', 'date'), prop('c', 'checkbox'), prop('who', 'person'), prop('at', 'created_at'), prop('n', 'number')]);

function view(over: Partial<View>): View {
	return { id: 'v', name: '', kind: 'table', columns: [], hideEmpty: false, filter: null, sorts: [], ...over };
}

function shape(groups: ReturnType<typeof groupRows>): Array<[string, string[]]> {
	return groups.map((g) => [g.key, g.rows.map((r: Row) => r.id)]);
}

describe('groupRows', () => {
	// Mutation: the group of no value put last, options with no row left out, or groups out of the options' order.
	it('groups by option, no value first, every option a group', () => {
		const rows = [row('a', { st: { options: ['o3'] } }), row('b'), row('c', { st: { options: ['o1'] } })];
		expect(shape(groupRows(rows, view({ group: 'st' }), db, words()))).toEqual([
			['', ['b']],
			['o1', ['c']],
			['o2', []],
			['o3', ['a']]
		]);
	});

	// Mutation: a row with several options shown in the first one's group only.
	it('stands a row with several options in each', () => {
		const rows = [row('a', { tg: { options: ['x', 'y'] } }), row('b', { tg: { options: ['y'] } })];
		expect(shape(groupRows(rows, view({ group: 'tg' }), db, words()))).toEqual([
			['x', ['a']],
			['y', ['a', 'b']]
		]);
	});

	// Mutation: `hideEmpty` ignored, or the no-value group dropped from a board where cards are dragged to it.
	it('keeps no value on a board and hides empty groups when asked', () => {
		const rows = [row('a', { st: { options: ['o1'] } })];
		expect(shape(groupRows(rows, view({ group: 'st', kind: 'board' }), db, words())).map(([k]) => k)).toEqual(['', 'o1', 'o2', 'o3']);
		expect(shape(groupRows(rows, view({ group: 'st', kind: 'board', hideEmpty: true }), db, words()))).toEqual([['o1', ['a']]]);
	});

	// Mutation: dates grouped by day, months out of order, a moment's month read in UTC (caught under any time zone
	// but UTC: one moment stands each side of a new year's midnight).
	it('groups dates and moments by month, ascending', () => {
		const rows = [row('a', { d: { date: '2026-12-31T23:00' } }), row('b', { d: { date: '2026-02-01' } }), row('c', { d: { date: '2026-12-01' } })];
		expect(shape(groupRows(rows, view({ group: 'd' }), db, words()))).toEqual([
			['2026-02', ['b']],
			['2026-12', ['a', 'c']]
		]);
		const late = row('late', {}, { createdAt: new Date(2026, 11, 31, 23, 30).toISOString() });
		const early = row('early', {}, { createdAt: new Date(2027, 0, 1, 0, 30).toISOString() });
		expect(shape(groupRows([early, late], view({ group: 'at' }), db, words()))).toEqual([
			['2026-12', ['late']],
			['2027-01', ['early']]
		]);
	});

	// Mutation: unticked rows read as no value, people grouped by id order instead of name.
	it('groups boxes ticked then not, people by name', () => {
		const rows = [row('a', { c: { check: true }, who: { people: [BOB] } }), row('b', { who: { people: [ALICE, BOB] } })];
		expect(shape(groupRows(rows, view({ group: 'c' }), db, words()))).toEqual([
			['1', ['a']],
			['0', ['b']]
		]);
		expect(shape(groupRows(rows, view({ group: 'who' }), db, words()))).toEqual([
			[ALICE, ['b']],
			[BOB, ['a', 'b']]
		]);
	});

	// Mutation: a view grouped by nothing, or by a number, answering groups.
	it('answers no group when the view groups by nothing it may', () => {
		expect(groupRows([row('a')], view({}), db, words())).toEqual([]);
		expect(groupRows([row('a')], view({ group: 'n' }), db, words())).toEqual([]);
	});
});

describe('presetValues', () => {
	// Mutation: a condition under an `or` taken as required, a status group not turned into its first option, the
	// group's value not winning over a condition, or multi-select values not joined.
	it('starts a row with what its conditions and group say', () => {
		const filter: Filter = {
			op: 'and',
			items: [
				{ prop: 'st', is: 'is', value: 'g:doing' },
				{ prop: 'c', is: 'checked' },
				{ prop: 'tg', is: 'has', value: 'x' },
				{ op: 'or', items: [{ prop: 'n', is: 'eq', value: 1 }, { prop: 'n', is: 'eq', value: 2 }] },
				{ op: 'or', items: [{ prop: 'd', is: 'is', value: '2026-12-25' }] }
			]
		};
		expect(Object.fromEntries(presetValues(filter, null, db))).toEqual({
			st: { options: ['o2'] },
			c: { check: true },
			tg: { options: ['x'] },
			d: { date: '2026-12-25' }
		});
		expect(Object.fromEntries(presetValues(filter, { prop: 'tg', key: 'y' }, db)).tg).toEqual({ options: ['x', 'y'] });
		expect(Object.fromEntries(presetValues(filter, { prop: 'st', key: 'o3' }, db)).st).toEqual({ options: ['o3'] });
		expect(presetValues(filter, { prop: 'c', key: '0' }, db).has('c')).toBe(false);
		expect(Object.fromEntries(presetValues(null, { prop: 'd', key: '2027-03' }, db))).toEqual({ d: { date: '2027-03-01' } });
	});

	// Mutation: a row made under a condition or in a group of a formula given the value its result type would take
	// (written into what is worked out), the formula seen by its type alone rather than as computed.
	it('starts a row with nothing for a formula', () => {
		const shown = database([prop('f', 'number', { computed: true, expr: '1' }), prop('t', 'checkbox', { computed: true, expr: 'true' })]);
		const filter: Filter = {
			op: 'and',
			items: [
				{ prop: 'f', is: 'eq', value: 10 },
				{ prop: 't', is: 'checked' }
			]
		};
		expect(presetValues(filter, null, shown).size).toBe(0);
		expect(presetValues(null, { prop: 't', key: '1' }, shown).size).toBe(0);
		expect(movedValue(shown.properties[1], row('r', {}), '0', '1')).toBeUndefined();
	});

	// Mutation: a relation's `has` not starting the row naming that row, two of them not joined, the other side of a
	// relation (which holds nothing) given one, or an id that names no page written.
	it('starts a row naming the related row a filter has', () => {
		const target = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
		const [r1, r2] = ['1', '2'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
		const withRel = database([prop('rl', 'relation', { target }), prop('mr', 'relation', { target, mirror: 'x' })]);
		const filter: Filter = {
			op: 'and',
			items: [
				{ prop: 'rl', is: 'has', value: r1 },
				{ prop: 'rl', is: 'has', value: r2 },
				{ prop: 'mr', is: 'has', value: r1 }
			]
		};
		expect(Object.fromEntries(presetValues(filter, null, withRel))).toEqual({ rl: { rows: [r1, r2] } });
		expect(presetValues({ op: 'and', items: [{ prop: 'rl', is: 'has', value: 'nope' }] }, null, withRel).size).toBe(0);
	});

	// Mutation: a not-equal or a relative date written as a preset, or the row's own facts preset.
	it('says nothing a condition does not pin down', () => {
		const filter: Filter = { op: 'and', items: [{ prop: 'n', is: 'ne', value: 1 }, { prop: 'd', is: 'is', value: 'today' }] };
		expect(presetValues(filter, { prop: 'at', key: '2026-12' }, db).size).toBe(0);
	});
});

describe('movedValue', () => {
	const field = (id: string) => db.properties.find((p) => p.id === id) as (typeof db.properties)[number];

	// Mutation: a select or a status kept or joined instead of replaced, an option that is gone written, or the group
	// of no value written as an empty list instead of cleared.
	it('makes a select or a status the column it goes to', () => {
		const r = row('a', { st: { options: ['o1'] } });
		expect(movedValue(field('st'), r, 'o1', 'o3')).toEqual({ options: ['o3'] });
		expect(movedValue(field('st'), r, 'o1', '')).toBeNull();
		expect(movedValue(field('st'), r, 'o1', 'gone')).toBeUndefined();
		expect(movedValue(field('st'), r, 'o1', 'o1')).toBeUndefined();
	});

	// Mutation: a multi-select replaced whole instead of losing `from` and gaining `to`, a doubled option when the row
	// already stands in the column, or the group of no value leaving the other options in place.
	it('moves a multi-select from one option to another, one of each', () => {
		const r = row('a', { tg: { options: ['x', 'y'] } });
		expect(movedValue(field('tg'), row('b', { tg: { options: ['x'] } }), 'x', 'y')).toEqual({ options: ['y'] });
		expect(movedValue(field('tg'), r, 'x', 'y')).toEqual({ options: ['y'] });
		expect(movedValue(field('tg'), row('c'), '', 'x')).toEqual({ options: ['x'] });
		expect(movedValue(field('tg'), r, 'x', '')).toBeNull();
	});

	// Mutation: a person replaced whole, or a member doubled.
	it('moves a person from one member to another, one of each', () => {
		const r = row('a', { who: { people: [ALICE, BOB] } });
		expect(movedValue(field('who'), r, ALICE, BOB)).toEqual({ people: [BOB] });
		expect(movedValue(field('who'), row('b', { who: { people: [ALICE] } }), ALICE, BOB)).toEqual({ people: [BOB] });
		expect(movedValue(field('who'), row('c'), '', ALICE)).toEqual({ people: [ALICE] });
	});

	// Mutation: the unticked column written as `{ check: false }` or left alone.
	it('ticks a box in its ticked column and clears it in the other', () => {
		expect(movedValue(field('c'), row('a'), '0', '1')).toEqual({ check: true });
		expect(movedValue(field('c'), row('b', { c: { check: true } }), '1', '0')).toBeNull();
	});

	// Mutation: a date moved to the first of a month, or a row's own facts written.
	it('says nothing of a date by month or of a row of its own facts, but clears a date', () => {
		const r = row('a', { d: { date: '2026-12-25' } });
		expect(movedValue(field('d'), r, '2026-12', '2027-01')).toBeUndefined();
		expect(movedValue(field('d'), r, '2026-12', '')).toBeNull();
		expect(movedValue(field('at'), r, '2026-12', '2027-01')).toBeUndefined();
		expect(movedValue(field('at'), r, '2026-12', '')).toBeUndefined();
		expect(movedValue({ id: 'by', name: 'By', type: 'created_by', options: [] }, r, ALICE, BOB)).toBeUndefined();
		expect(movedValue(field('n'), r, '', '1')).toBeUndefined();
	});
});
