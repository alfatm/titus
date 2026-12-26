/**
 * Grouping (D-053, D-072): the keys of each kind at its bounds, the groups' order, hidden groups, and what a row moved
 * into a group or made there comes to hold. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { allGroups, groupRows, levelFor, levelKeys } from './group';
import type { GroupSettings, Level } from './group';
import { movedValue, presetValues } from './group-move';
import { ALICE, BOB, database, prop, row, words } from './test-rows';
import type { Field, Filter, Row, View } from './types';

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

/** `field` read with `settings` by the test's reader (today 2026-12-25, English: weeks from Sunday). */
function level(field: Field, settings?: GroupSettings, locale = 'en'): Level {
	return levelFor(field, settings, { ...words(), locale });
}

/** Group `key` of property `id` of the test's database, by default. */
function at(id: string, key: string): Array<{ level: Level; key: string }> {
	return [{ level: level(db.properties.find((p) => p.id === id) as Field), key }];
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

	// Mutation: a view grouped by nothing, by the title or by files answering groups.
	it('answers no group when the view groups by nothing it may', () => {
		const withFiles = database([...db.properties, prop('f', 'files')]);
		expect(groupRows([row('a')], view({}), db, words())).toEqual([]);
		expect(groupRows([row('a')], view({ group: 'title' }), withFiles, words())).toEqual([]);
		expect(groupRows([row('a')], view({ group: 'f' }), withFiles, words())).toEqual([]);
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
		expect(Object.fromEntries(presetValues(filter, [], db))).toEqual({
			st: { options: ['o2'] },
			c: { check: true },
			tg: { options: ['x'] },
			d: { date: '2026-12-25' }
		});
		expect(Object.fromEntries(presetValues(filter, at('tg', 'y'), db)).tg).toEqual({ options: ['x', 'y'] });
		expect(Object.fromEntries(presetValues(filter, at('st', 'o3'), db)).st).toEqual({ options: ['o3'] });
		expect(presetValues(filter, at('c', '0'), db).has('c')).toBe(false);
		expect(Object.fromEntries(presetValues(null, at('d', '2027-03'), db))).toEqual({ d: { date: '2027-03-01' } });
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
		expect(presetValues(filter, [], shown).size).toBe(0);
		expect(presetValues(null, [{ level: level(shown.properties[1]), key: '1' }], shown).size).toBe(0);
		expect(movedValue(level(shown.properties[1]), row('r', {}), '0', '1')).toBeUndefined();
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
		expect(Object.fromEntries(presetValues(filter, [], withRel))).toEqual({ rl: { rows: [r1, r2] } });
		expect(presetValues({ op: 'and', items: [{ prop: 'rl', is: 'has', value: 'nope' }] }, [], withRel).size).toBe(0);
	});

	// Mutation: a not-equal or a relative date written as a preset, or the row's own facts preset.
	it('says nothing a condition does not pin down', () => {
		const filter: Filter = { op: 'and', items: [{ prop: 'n', is: 'ne', value: 1 }, { prop: 'd', is: 'is', value: 'today' }] };
		expect(presetValues(filter, at('at', '2026-12'), db).size).toBe(0);
	});
});

describe('movedValue', () => {
	const field = (id: string): Level => level(db.properties.find((p) => p.id === id) as Field);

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

	// Mutation: a row's own facts written, or a date dropped in the group of no value left as it was.
	it('says nothing of a row of its own facts, but clears a date', () => {
		const r = row('a', { d: { date: '2026-12-25' } });
		expect(movedValue(field('d'), r, '2026-12', '')).toBeNull();
		expect(movedValue(field('at'), r, '2026-12', '2027-01')).toBeUndefined();
		expect(movedValue(field('at'), r, '2026-12', '')).toBeUndefined();
		expect(movedValue(level({ id: 'by', name: 'By', type: 'created_by', options: [] }), r, ALICE, BOB)).toBeUndefined();
	});
});

describe('the keys of each kind', () => {
	const keys = (lv: Level, r: Row): string[] => levelKeys(lv, r, words());

	// Mutation: a week counted from the wrong first day, or keyed by its own year rather than its first day's.
	it('keys a week across a year by its first day, as the reader’s calendar starts it', () => {
		const due = prop('d', 'date');
		const eve = row('eve', { d: { date: '2026-12-31' } });
		const after = row('after', { d: { date: '2027-01-02T08:00' } });
		expect([...keys(level(due, { by: 'week' }), eve), ...keys(level(due, { by: 'week' }), after)]).toEqual(['2026-12-27', '2026-12-27']);
		expect(levelKeys(level(due, { by: 'week' }, 'ru'), after, { ...words(), locale: 'ru' })).toEqual(['2026-12-28']);
		expect(keys(level(due, { by: 'year' }), after)).toEqual(['2027']);
		expect(keys(level(due, { by: 'day' }), after)).toEqual(['2027-01-02']);
	});

	// Mutation: a bound of *Relative* moved by a day either side, or a day past thirty days not keyed by its month.
	it('keys *Relative* at each bound from today', () => {
		const due = prop('d', 'date');
		const lv = level(due, { by: 'relative' });
		const on = (day: string): string => keys(lv, row(day, { d: { date: day } }))[0];
		const days: Array<[string, string]> = [
			['2026-11-24', '2026-11'],
			['2026-11-25', 'last30'],
			['2026-12-17', 'last30'],
			['2026-12-18', 'last7'],
			['2026-12-23', 'last7'],
			['2026-12-24', 'yesterday'],
			['2026-12-25', 'today'],
			['2026-12-26', 'tomorrow'],
			['2026-12-27', 'next7'],
			['2027-01-01', 'next7'],
			['2027-01-02', 'next30'],
			['2027-01-24', 'next30'],
			['2027-01-25', '2027-01']
		];
		expect(days.map(([day]) => on(day))).toEqual(days.map(([, key]) => key));
	});

	// Mutation: a range keyed by truncation toward zero (a negative number in the range above it), a float's noise in
	// the key, or the step applied to a value grouped by value.
	it('keys a number by its range, a negative one in the range below zero', () => {
		const n = prop('n', 'number');
		const of = (x: number, step?: 1 | 10): string => keys(level(n, step === undefined ? undefined : { step }), row('r', { n: { number: x } }))[0];
		expect([of(-5, 10), of(-10, 10), of(0, 10), of(9.5, 10), of(-0.5, 1), of(0.1 + 0.2, 1), of(-5)]).toEqual(['-10', '-10', '0', '0', '-1', '0', '-5']);
	});

	// Mutation: the first code unit taken (half an emoji, a letter without its mark), upper case by another language,
	// or a text's blanks keyed as its value.
	it('keys a text by its first character as a reader sees one, upper case in the language', () => {
		const t = prop('t', 'text');
		const of = (text: string, locale = 'en'): string[] => levelKeys(level(t, { by: 'alpha' }, locale), row('r', { t: { text } }), { ...words(), locale });
		expect([of('👍🏽 great'), of('éte'), of('ёлка', 'ru'), of('istanbul', 'tr'), of('  b')]).toEqual([['👍🏽'], ['É'], ['Ё'], ['İ'], ['B']]);
		expect(keys(level(t), row('r', { t: { text: ' as is ' } }))).toEqual(['as is']);
		expect(keys(level(t), row('r', { t: { text: '   ' } }))).toEqual([]);
	});

	// Mutation: a status by its group keyed by its option, or an option no longer standing made a group of its own.
	it('keys a status by its group, and an option gone as no value', () => {
		expect(keys(level(status, { by: 'group' }), row('a', { st: { options: ['o2'] } }))).toEqual(['g:doing']);
		expect(keys(level(status), row('b', { st: { options: ['gone'] } }))).toEqual([]);
		const groups = allGroups([row('a', { st: { options: ['o3'] } })], level(status, { by: 'group' }), words());
		expect(groups.map((g) => [g.key, g.label, g.rows.length])).toEqual([
			['g:todo', 'Not started', 0],
			['g:doing', 'In progress', 0],
			['g:done', 'Done', 1]
		]);
	});

	// Mutation: a related row in the trash or not read made a group, or a related row's group named by its id.
	it('keys a relation by each related row that stands, named by its title', () => {
		const target = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
		const [r1, r2, r3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
		const rel = prop('rl', 'relation', { target });
		const seen = { ...words(), row: (_t: string, id: string) => (id === r1 ? { title: 'Alpha', icon: null } : id === r2 ? { title: '', icon: null } : null) };
		const groups = allGroups([row('a', { rl: { rows: [r1, r2, r3] } })], level(rel), seen);
		expect(groups.map((g) => [g.key, g.label])).toEqual([
			[r1, 'Alpha'],
			[r2, 'Untitled']
		]);
	});
});

describe('the order of groups', () => {
	const order = (lv: Level, rows: Row[]): string[] => allGroups(rows, lv, words()).map((g) => g.key);

	// Mutation: options ordered by name by default, or ascending not by their names, or descending not reversed.
	it('orders options as they stand by default, by name ascending or descending', () => {
		const pick = prop('p', 'select', { options: [{ id: 'b', name: 'Beta' }, { id: 'a', name: 'alpha' }, { id: 'c', name: 'Gamma' }] });
		expect(order(level(pick), [])).toEqual(['b', 'a', 'c']);
		expect(order(level(pick, { sort: 'asc' }), [])).toEqual(['a', 'b', 'c']);
		expect(order(level(pick, { sort: 'desc' }), [])).toEqual(['c', 'b', 'a']);
	});

	// Mutation: numbers ordered as text (10 before 9), or no value moved from first.
	it('orders numbers by value, no value first whatever the order', () => {
		const n = prop('n', 'number');
		const rows = [row('a', { n: { number: 10 } }), row('b', { n: { number: 9 } }), row('c'), row('d', { n: { number: -1 } })];
		expect(order(level(n), rows)).toEqual(['', '-1', '9', '10']);
		expect(order(level(n, { sort: 'desc' }), rows)).toEqual(['', '10', '9', '-1']);
	});

	// Mutation: *Relative*'s words ordered by name, or a month beyond them keyed as `YYYY-MM` ordered before the thirty
	// days that end in it.
	it('orders *Relative* from the past to what comes, the months beyond at either end', () => {
		const due = prop('d', 'date');
		const days = ['2027-01-30', '2026-12-26', '2026-11-01', '2026-12-25', '2027-01-03', '2026-12-01', '2026-12-20', '2026-12-24', '2026-12-30'];
		const rows = days.map((day) => row(day, { d: { date: day } }));
		expect(order(level(due, { by: 'relative' }), rows)).toEqual(['2026-11', 'last30', 'last7', 'yesterday', 'today', 'tomorrow', 'next7', 'next30', '2027-01']);
	});

	// Mutation: texts compared by code unit rather than the language, or with case deciding first.
	it('orders texts by the language', () => {
		const t = prop('t', 'text');
		const rows = ['b', 'Á', 'a', 'C'].map((text) => row(text, { t: { text } }));
		expect(order(level(t), rows)).toEqual(['a', 'Á', 'b', 'C']);
	});
});

describe('hidden groups', () => {
	// Mutation: a hidden group's rows still shown, the hidden left out of every group the settings list, or the group of
	// no value never hidden.
	it('leaves a hidden group out of what shows, never out of every group', () => {
		const rows = [row('a', { st: { options: ['o1'] } }), row('b')];
		const v = view({ group: 'st', grouping: { hidden: ['o1', ''] } });
		expect(shape(groupRows(rows, v, db, words()))).toEqual([
			['o2', []],
			['o3', []]
		]);
		expect(allGroups(rows, level(status, { hidden: ['o1', ''] }), words()).map((g) => g.key)).toEqual(['', 'o1', 'o2', 'o3']);
	});

	// Mutation: a setting that fits no family read as one (a unit on a text, a step on a date, a first letter on a
	// status), so a row's keys come out of a reading its property cannot have.
	it('reads a setting that does not fit the property as the default', () => {
		expect(level(prop('t', 'text'), { by: 'week' }).by).toBeUndefined();
		const date = level(prop('d', 'date'), { step: 10, by: 'alpha' });
		expect([date.by, date.step]).toEqual([undefined, undefined]);
		expect(level(status, { by: 'alpha' }).by).toBeUndefined();
		expect(level(prop('d', 'date'), { by: 'relative' }).by).toBe('relative');
	});
});

describe('a move into each kind of group', () => {
	const due = prop('d', 'date');

	// Mutation: a moved date losing its time or its day of the month, a day past the month's end written, or a range
	// moved by its start alone.
	it('moves a date into a month keeping its time, its day cut to the month, a range its length', () => {
		expect(movedValue(level(due), row('a', { d: { date: '2026-01-31T09:30' } }), '2026-01', '2026-02')).toEqual({ date: '2026-02-28T09:30' });
		expect(movedValue(level(due), row('b', { d: { date: '2026-01-30', end: '2026-02-02' } }), '2026-01', '2026-02')).toEqual({ date: '2026-02-28', end: '2026-03-03' });
		expect(movedValue(level(due, { by: 'year' }), row('c', { d: { date: '2024-02-29' } }), '2024', '2025')).toEqual({ date: '2025-02-28' });
		expect(movedValue(level(due), row('d'), '', '2027-03')).toEqual({ date: '2027-03-01' });
	});

	// Mutation: a week's move landing on the week's first day, a day's move keeping the old day, or *Relative* taking
	// the day its group is ordered by rather than offidia's.
	it('moves a date into a week keeping its weekday, a day as itself, *Relative* to offidia’s day', () => {
		const wed = row('w', { d: { date: '2026-12-23T18:00' } });
		expect(movedValue(level(due, { by: 'week' }), wed, '2026-12-20', '2027-01-03')).toEqual({ date: '2027-01-06T18:00' });
		expect(movedValue(level(due, { by: 'day' }), wed, '2026-12-23', '2026-12-30')).toEqual({ date: '2026-12-30T18:00' });
		const rel = level(due, { by: 'relative' });
		expect(movedValue(rel, wed, 'last7', 'next7')).toEqual({ date: '2027-01-01T18:00' });
		expect(movedValue(rel, wed, 'last7', 'last30')).toEqual({ date: '2026-11-25T18:00' });
		expect(movedValue(rel, wed, 'last7', '2027-03')).toEqual({ date: '2027-03-23T18:00' });
	});

	// Mutation: a number moved into a range written as the range's start, a text moved into a first letter written as
	// the letter, or the value of a number or a text not written whole.
	it('moves a number and a text by value, never by a range or a first letter', () => {
		const n = prop('n', 'number');
		const t = prop('t', 'url');
		expect(movedValue(level(n), row('a'), '', '5')).toEqual({ number: 5 });
		expect(movedValue(level(n, { step: 10 }), row('a'), '0', '10')).toBeUndefined();
		expect(movedValue(level(t), row('b'), '', 'https://a.example')).toEqual({ text: 'https://a.example' });
		expect(movedValue(level(t, { by: 'alpha' }), row('b'), 'A', 'B')).toBeUndefined();
	});

	// Mutation: a status by its group given the group's word, its last option, or rewritten while already in it.
	it('moves a status by its group to the group’s first option', () => {
		const lv = level(status, { by: 'group' });
		expect(movedValue(lv, row('a', { st: { options: ['o1'] } }), 'g:todo', 'g:done')).toEqual({ options: ['o3'] });
		expect(movedValue(lv, row('b', { st: { options: ['o3'] } }), 'g:todo', 'g:done')).toBeUndefined();
	});

	// Mutation: a relation replaced whole, an id that names no page written, or the other side (which holds nothing)
	// written.
	it('moves a relation from one row to another, never its other side', () => {
		const target = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
		const [r1, r2, r3] = ['1', '2', '3'].map((x) => `00000000-0000-4000-8000-00000000000${x}`);
		const r = row('a', { rl: { rows: [r1, r3] } });
		expect(movedValue(level(prop('rl', 'relation', { target })), r, r1, r2)).toEqual({ rows: [r3, r2] });
		expect(movedValue(level(prop('rl', 'relation', { target })), r, r1, 'nope')).toBeUndefined();
		expect(movedValue(level(prop('rl', 'relation', { target, mirror: 'x' })), r, r1, r2)).toBeUndefined();
	});

	// Mutation: a row made in a range given nothing (it would show nowhere), in a first letter given the letter, or in
	// *Relative*'s group given the day it is ordered by.
	it('starts a row made in a group with the same value', () => {
		const n = prop('n', 'number');
		const t = prop('t', 'text');
		const rel = level(due, { by: 'relative' });
		expect(Object.fromEntries(presetValues(null, [{ level: level(n, { step: 100 }), key: '-100' }], db))).toEqual({ n: { number: -100 } });
		expect(presetValues(null, [{ level: level(t, { by: 'alpha' }), key: 'A' }], db).size).toBe(0);
		expect(Object.fromEntries(presetValues(null, [{ level: rel, key: 'next30' }], db))).toEqual({ d: { date: '2027-01-24' } });
		expect(Object.fromEntries(presetValues(null, [{ level: level(status, { by: 'group' }), key: 'g:doing' }], db))).toEqual({ st: { options: ['o2'] } });
	});
});
