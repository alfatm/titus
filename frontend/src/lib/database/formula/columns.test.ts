/**
 * Every formula of a database over its rows (D-057): results among the rows' values, the very rows where nothing
 * changes, each property's type beside its refused twin, chains, rings and those leaning on them. Each test names the
 * mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { ALICE, BOB, prop, row, words } from '../test-rows';
import { TITLE } from '../types';
import type { Field, Row, Words } from '../types';
import { withFormulas } from './columns';
import type { Formula } from './columns';

const RELATED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const R1 = '00000000-0000-4000-8000-000000000001';

const FIELDS: Field[] = [
	{ id: TITLE, name: 'Name', type: 'title', options: [] },
	prop('text', 'text'),
	prop('url', 'url'),
	prop('email', 'email'),
	prop('phone', 'phone'),
	prop('num', 'number'),
	prop('box', 'checkbox'),
	prop('sel', 'select', { options: [{ id: 'o1', name: 'Open' }] }),
	prop('st', 'status', { options: [{ id: 's1', name: 'Done', group: 'done' }] }),
	prop('multi', 'multi_select', {
		options: [
			{ id: 'm1', name: 'Red' },
			{ id: 'm2', name: 'Blue' }
		]
	}),
	prop('who', 'person'),
	prop('rel', 'relation', { target: RELATED }),
	prop('day', 'date'),
	prop('made', 'created_at'),
	prop('edit', 'edited_at'),
	prop('by', 'created_by'),
	prop('last', 'edited_by')
];

/** Words that know the related row `R1`. */
function known(): Words {
	return { ...words(), row: (target, id) => (target === RELATED && id === R1 ? { title: 'Launch', icon: null } : null) };
}

function full(): Row {
	return row(
		'r1',
		{
			text: { text: 'hello' },
			url: { text: 'https://x' },
			email: { text: 'a@b' },
			phone: { text: '+1' },
			num: { number: 4 },
			box: { check: true },
			sel: { options: ['o1'] },
			st: { options: ['s1'] },
			multi: { options: ['m2', 'm1'] },
			who: { people: [BOB, ALICE] },
			rel: { rows: [R1] },
			day: { date: '2026-12-25', end: '2026-12-31' }
		},
		{ title: 'Task', editedBy: BOB }
	);
}

/** The result of `expr` for `r` as a value, and its column. */
function one(expr: string, r: Row = full(), w: Words = known()) {
	const out = withFormulas([r], FIELDS, [{ id: 'f', expr }], w);
	return { value: out.rows[0].values.get('f'), column: out.columns.get('f') };
}

describe('results among the values', () => {
	// Mutation: a result stored in another shape, false stored, or a list not joined.
	it('puts each result as a value of its column', () => {
		expect(one('prop("#num") * 2')).toEqual({ value: { number: 8 }, column: { type: 'number' } });
		expect(one('upper(prop("#text"))')).toEqual({ value: { text: 'HELLO' }, column: { type: 'text' } });
		expect(one('prop("#box")')).toEqual({ value: { check: true }, column: { type: 'checkbox' } });
		expect(one('not prop("#box")')).toEqual({ value: undefined, column: { type: 'checkbox' } });
		expect(one('prop("#day")')).toEqual({ value: { date: '2026-12-25', end: '2026-12-31' }, column: { type: 'date' } });
		expect(one('prop("#multi")')).toEqual({ value: { text: 'Blue, Red' }, column: { type: 'text' } });
		expect(one('""')).toEqual({ value: undefined, column: { type: 'text' } });
		expect(one('  ')).toEqual({ value: undefined, column: { type: 'text' } });
	});

	// Mutation: new rows made where nothing changed, or a stale value under a formula's id kept.
	it('answers the very rows where nothing changes, and owns its id in every row', () => {
		const formulas: Formula[] = [{ id: 'f', expr: 'prop("#num") + 1' }];
		const same = row('a', { num: { number: 1 }, f: { number: 2 } });
		const rows = [same];
		const out = withFormulas(rows, FIELDS, formulas, words());
		expect(out.rows).toBe(rows);
		expect(withFormulas(rows, FIELDS, [], words()).rows).toBe(rows);
		const stale = row('b', { f: { text: 'typed once' } });
		const other = row('c', { num: { number: 5 } });
		const mixed = withFormulas([same, stale, other], FIELDS, formulas, words());
		expect(mixed.rows[0]).toBe(same);
		expect(mixed.rows[1].values.get('f')).toEqual({ number: 1 });
		expect(mixed.rows[2].values.get('f')).toEqual({ number: 6 });
		const broken = withFormulas([stale], FIELDS, [{ id: 'f', expr: '1 +' }], words());
		expect(broken.rows[0].values.has('f')).toBe(false);
		const empty = withFormulas([stale], FIELDS, [{ id: 'f', expr: '""' }], words());
		expect(empty.rows[0].values.has('f')).toBe(false);
	});
});

describe('the types of properties', () => {
	// Mutation: a property typed other than the list says, so a text function takes a list or the reverse.
	it('reads title, text, url, e-mail, phone, select and status as texts', () => {
		for (const id of [TITLE, 'text', 'url', 'email', 'phone', 'sel', 'st']) {
			expect(one(`upper(prop("#${id}"))`).column).toEqual({ type: 'text' });
			expect(one(`prop("#${id}") * 1`).column).toMatchObject({ fault: { code: 'type', found: 'text' } });
		}
		expect(one(`prop("#${TITLE}") + "/" + prop("#sel") + "/" + prop("#st")`).value).toEqual({ text: 'Task/Open/Done' });
	});

	// Mutation: a number, a checkbox or a date read as a text.
	it('reads a number as a number, a checkbox as a check, a date as a date', () => {
		expect(one('prop("#num") + 1').value).toEqual({ number: 5 });
		expect(one('upper(prop("#num"))').column).toMatchObject({ fault: { code: 'type', found: 'number' } });
		expect(one('prop("#box") and true').value).toEqual({ check: true });
		expect(one('prop("#box") + 1').column).toMatchObject({ fault: { code: 'type', found: 'check' } });
		expect(one('empty(prop("#box"))', row('x')).value).toBe(undefined);
		expect(one('not prop("#box")', row('x')).value).toEqual({ check: true });
		expect(one('year(prop("#day"))').value).toEqual({ number: 2026 });
		expect(one('upper(prop("#day"))').column).toMatchObject({ fault: { code: 'type', found: 'date' } });
	});

	// Mutation: a multi-select, people, a relation or a creator read as one text.
	it('reads multi-select, people, relation, created by and edited by as lists of names', () => {
		expect(one('join(prop("#multi"), "+")').value).toEqual({ text: 'Blue+Red' });
		expect(one('join(prop("#who"), "+")').value).toEqual({ text: 'Bob+Alice' });
		expect(one('join(prop("#rel"), "+")').value).toEqual({ text: 'Launch' });
		expect(one('first(prop("#by")) + last(prop("#last"))').value).toEqual({ text: 'AliceBob' });
		for (const id of ['multi', 'who', 'rel', 'by', 'last']) {
			expect(one(`upper(prop("#${id}"))`).column).toMatchObject({ fault: { code: 'type', found: 'list' } });
		}
	});

	// Mutation: a created or edited moment read in UTC instead of the reader's zone, or as a text.
	it('reads created and edited moments as dates with their time in the reader zone', () => {
		const at = new Date('2026-12-01T10:00:00Z');
		const pad = (n: number) => String(n).padStart(2, '0');
		const wall = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
		expect(one('prop("#made")').value).toEqual({ date: wall });
		expect(one('hour(prop("#edit"))').value).toEqual({ number: at.getHours() });
		expect(one('prop("#made")', row('x', {}, { createdAt: '' })).value).toBe(undefined);
	});

	// Mutation: an option's deleted or nameless value read as an empty name in the list.
	it('leaves out options that do not stand', () => {
		const r = row('x', { multi: { options: ['gone', 'm1'] }, sel: { options: ['gone'] } });
		expect(one('length(prop("#multi"))', r).value).toEqual({ number: 1 });
		expect(one('empty(prop("#sel"))', r).value).toEqual({ check: true });
	});
});

describe('formulas leaning on formulas', () => {
	// Mutation: formulas worked out in the order given, so one leaning on a later one reads it empty.
	it('works a chain out in the order its formulas lean on one another', () => {
		const formulas: Formula[] = [
			{ id: 'c', expr: 'prop("#b") + 1' },
			{ id: 'b', expr: 'prop("#a") * 10' },
			{ id: 'a', expr: 'prop("#num")' }
		];
		const fields = [...FIELDS, prop('a', 'text'), prop('b', 'text'), prop('c', 'text')];
		const out = withFormulas([full()], fields, formulas, words());
		expect(out.rows[0].values.get('c')).toEqual({ number: 41 });
		expect(out.columns.get('c')).toEqual({ type: 'number' });
	});

	// Mutation: a formula's type taken from its column, so a list formula reads as one text.
	it('gives a formula its own type when another reads it', () => {
		const formulas: Formula[] = [
			{ id: 'tags', expr: 'prop("#multi")' },
			{ id: 'count', expr: 'length(prop("#tags"))' }
		];
		const out = withFormulas([full()], FIELDS, formulas, words());
		expect(out.rows[0].values.get('count')).toEqual({ number: 2 });
	});

	// Mutation: only the formula that closes a ring marked, or those leaning on it left to run.
	it('marks every formula on a ring, and those leaning on it, as a cycle', () => {
		const formulas: Formula[] = [
			{ id: 'a', expr: '1 + prop("#b")' },
			{ id: 'b', expr: 'prop("#num") + prop("#a")' },
			{ id: 'c', expr: 'prop("#a") * 2' },
			{ id: 'd', expr: 'prop("#c")' },
			{ id: 's', expr: 'prop("#s")' },
			{ id: 'ok', expr: 'prop("#num")' }
		];
		const out = withFormulas([full()], FIELDS, formulas, words());
		expect(out.columns.get('a')).toEqual({ fault: { code: 'cycle', id: 'b', at: 4, end: 14 } });
		expect(out.columns.get('b')).toEqual({ fault: { code: 'cycle', id: 'a', at: 15, end: 25 } });
		expect(out.columns.get('c')).toEqual({ fault: { code: 'cycle', id: 'a', at: 0, end: 10 } });
		expect(out.columns.get('d')).toEqual({ fault: { code: 'cycle', id: 'c', at: 0, end: 10 } });
		expect(out.columns.get('s')).toEqual({ fault: { code: 'cycle', id: 's', at: 0, end: 10 } });
		expect(out.columns.get('ok')).toEqual({ type: 'number' });
		expect([...out.rows[0].values.keys()].filter((k) => ['a', 'b', 'c', 'd', 's'].includes(k))).toEqual([]);
	});

	// Mutation: a formula leaning on a broken one run on its emptiness, or naming the wrong one.
	it('marks a formula leaning on a broken one as broken, naming it', () => {
		const formulas: Formula[] = [
			{ id: 'g', expr: 'prop("#e") + 1' },
			{ id: 'h', expr: 'prop("#num") + prop("#g")' },
			{ id: 'e', expr: 'prop("#text") * 2' },
			{ id: 'm', expr: 'prop("#nope")' }
		];
		const out = withFormulas([full()], FIELDS, formulas, words());
		expect(out.columns.get('e')).toMatchObject({ fault: { code: 'type', use: 'toNumber' } });
		expect(out.columns.get('g')).toEqual({ fault: { code: 'broken', id: 'e', at: 0, end: 10 } });
		expect(out.columns.get('h')).toEqual({ fault: { code: 'broken', id: 'g', at: 15, end: 25 } });
		expect(out.columns.get('m')).toEqual({ fault: { code: 'missing', ref: '#nope', at: 0, end: 13 } });
	});
});
