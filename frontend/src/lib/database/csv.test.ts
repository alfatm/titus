/**
 * CSV export and import (D-053, D-051) and a member's own undo of cells (D-052). Each test names the mutation it
 * catches.
 */

import { describe, expect, it } from 'vitest';

import { CellChanges } from './changes';
import { csvFileName, fromCsv, groupedOnce, guessType, toCsv } from './csv';
import { ALICE, database, prop, row, words } from './test-rows';
import type { Value, View } from './types';

const status = prop('st', 'status', { options: [{ id: 'o1', name: 'Todo', group: 'todo' }] });
const db = database([prop('n', 'number'), prop('c', 'checkbox'), prop('d', 'date'), status, prop('who', 'person'), prop('t', 'text'), prop('at', 'created_at')]);

function tableView(hidden: string[] = []): View {
	return {
		id: 'v',
		name: '',
		kind: 'table',
		columns: ['title', 'n', 'c', 'd', 'st', 'who', 't'].map((p) => ({ prop: p, hidden: hidden.includes(p), wrap: false })),
		hideEmpty: false,
		filter: null,
		sorts: []
	};
}

describe('toCsv', () => {
	// Mutation: the BOM or CRLF left out, a quote not doubled, a formula not defused, a negative number defused, a
	// hidden column written.
	it('writes RFC 4180 with a BOM, CRLF, and formulas defused', () => {
		const rows = [
			row('a', { n: { number: -5 }, c: { check: true }, d: { date: '2026-12-25T10:00', end: '2026-12-26' }, st: { options: ['o1'] }, who: { people: [ALICE] }, t: { text: 'say "hi", now' } }, { title: '=SUM(A1)' }),
			row('b', { t: { text: 'line\nbreak' } }, { title: '@me' })
		];
		const csv = toCsv(rows, tableView(['who']), db, words());
		expect(csv).toBe(
			'﻿Name,n,c,d,st,t\r\n' +
				`'=SUM(A1),-5,Yes,2026-12-25 10:00 → 2026-12-26,Todo,"say ""hi"", now"\r\n` +
				`'@me,,No,,,"line\nbreak"`
		);
	});
});

describe('a view as a file', () => {
	it('writes a grouped view group after group, each row once, where it first shows', () => {
		// Mutation: a row of two options written twice, or the groups' order lost (rows written in their own order).
		const [a, b, c] = [row('a'), row('b'), row('c')];
		expect(groupedOnce([{ rows: [c, a] }, { rows: [a, b] }, { rows: [] }]).map((r) => r.id)).toEqual(['c', 'a', 'b']);
	});

	it('names the file by the database and the view, each made safe, an untitled database by its word', () => {
		// Mutation: the view's name left out, a slash kept in the name (a folder on save), the untitled word unused.
		expect(csvFileName('Plans 2027', 'Board', 'Untitled')).toBe('Plans 2027 – Board.csv');
		expect(csvFileName('a/b', 'x:y', 'Untitled')).toBe('a-b – x-y.csv');
		expect(csvFileName('', 'Table', 'Untitled')).toBe('Untitled – Table.csv');
	});
});

describe('fromCsv', () => {
	// Mutation: the apostrophe of an exported cell kept, so a phone or a title comes back changed.
	it('takes back the apostrophe an export put before a cell', () => {
		const phones = database([prop('p', 'phone')]);
		const out = fromCsv([['Name', 'p'], ["'@me", "'+7 900 000"], ["'tis", "'quoted'"]], phones, words());
		expect(out.rows.map((r) => [r.title, r.values.get('p')])).toEqual([
			['@me', { text: '+7 900 000' }],
			["'tis", { text: "'quoted'" }]
		]);
	});

	// Mutation: a guess out of offidia's order (a column of 1 and 0 read as ticks), a day with no year guessed as a
	// date, a comma list missed.
	it("guesses offidia's types", () => {
		expect(guessType(['1', '0', '12.5'])).toBe('number');
		expect(guessType(['yes', 'No'])).toBe('checkbox');
		expect(guessType(['2026-12-25', '25.12.2026 10:00'])).toBe('date');
		expect(guessType(['Monday'])).toBe('text');
		expect(guessType(['https://a.org', 'http://b.org'])).toBe('url');
		expect(guessType(['a, b', 'b, c'])).toBe('multi_select');
		expect(guessType(['high', 'low', 'high', 'low'])).toBe('select');
	});

	// Mutation: a date with its month's name left as text or taken for a comma list, a word that is no month or a day that
	// does not exist guessed as a date (its cells would be left empty).
	it('guesses the dates Notion exports', () => {
		expect(guessType(['December 25, 2026', 'May 3, 2026 3:00 PM'])).toBe('date');
		expect(guessType(['December 25, 2026 → January 2, 2027'])).toBe('date');
		expect(guessType(['25 декабря 2026 г.', '5 мая 2026'])).toBe('date');
		expect(guessType(['Room 12, 2026'])).not.toBe('date');
		expect(guessType(['2026-12-25', '2026-02-31'])).not.toBe('date');
		expect(guessType(['December 25'])).toBe('text');
		const out = fromCsv([['Name', 'When'], ['Trip', 'December 25, 2026 3:00 PM → January 2, 2027 9:30 AM']], null, words());
		expect([...out.rows[0].values.values()]).toEqual([{ date: '2026-12-25T15:00', end: '2027-01-02T09:30' }]);
	});

	// Mutation: a code's leading zeros, a phone's plus or the digits past a number's precision lost to a number.
	it('guesses a number only where a number says the cells whole', () => {
		expect(guessType(['007', '012'])).toBe('text');
		expect(guessType(['+79001234567'])).toBe('text');
		expect(guessType(['8 900 123 45 67'])).toBe('text');
		expect(guessType(['12345678901234567'])).toBe('text');
		expect(guessType(['1 234,5', '-0.5', '1,234', '0'])).toBe('number');
		const out = fromCsv([['Name', 'Share'], ['a', '50%'], ['b', '']], null, words());
		expect(out.properties.map((p) => [p.type, p.format])).toEqual([['number', 'percent']]);
	});

	// Mutation: the title column not found by name, a column not matched to its property, a new option made twice, a
	// cell that fits nowhere dropped unsaid.
	it('fills the properties it names, makes the others, and lists what fits nowhere', () => {
		const table = [
			['N', 'Title', 'st', 'AT', 'Kind'],
			['5', 'First', 'todo', '2026', 'a'],
			['five', 'Second', 'Blocked', '', 'b'],
			['', 'Third', 'blocked', '', 'a']
		];
		const out = fromCsv(table, db, words());
		expect(out.titleName).toBeNull();
		expect(out.properties.map((p) => [p.name, p.type])).toEqual([['Kind', 'select']]);
		const [kind] = out.properties;
		expect(out.options.map((o) => [o.prop, o.option.name, o.option.group])).toEqual([['st', 'Blocked', 'todo']]);
		const blocked = out.options[0].option.id;
		expect(out.rows.map((r) => r.title)).toEqual(['First', 'Second', 'Third']);
		expect(Object.fromEntries(out.rows[0].values)).toEqual<Record<string, Value>>({ n: { number: 5 }, st: { options: ['o1'] }, [kind.id]: { options: [kind.options[0].id] } });
		expect(out.rows[2].values.get('st')).toEqual({ options: [blocked] });
		expect(out.left).toEqual([
			{ row: 1, column: 3, text: '2026', why: 'computed' },
			{ row: 2, column: 0, text: 'five', why: 'unreadable' }
		]);
	});

	// Mutation: a column named like a formula filled, its cells written into what is worked out (as stored, or as it
	// shows with its result type), or a column of formula texts guessed into a formula.
	it('fills no formula and guesses none', () => {
		const shown = database([prop('f', 'number', { computed: true, expr: '1' }), prop('g', 'formula', { expr: '' })]);
		const out = fromCsv([['Name', 'f', 'g', 'Sums'], ['a', '5', 'x', '=1+1'], ['b', '6', 'y', '=A1*2']], shown, words());
		expect(out.left.map((l) => [l.column, l.why])).toEqual([
			[1, 'computed'],
			[2, 'computed'],
			[1, 'computed'],
			[2, 'computed']
		]);
		expect(out.properties.map((p) => [p.name, p.type])).toEqual([['Sums', 'text']]);
		expect(out.rows.map((r) => [...r.values.keys()].filter((k) => k === 'f' || k === 'g'))).toEqual([[], []]);
	});

	// Mutation: a text past 20 000 characters left out (or sent whole, refused) instead of cut and named; a column past
	// 100 properties whose cells are all blank left out unsaid.
	it('cuts a text past its limit, naming it, and names a column past the properties by its name', () => {
		const head = ['Name', 'Note', ...Array.from({ length: 100 }, (_, i) => `c${i}`)];
		const out = fromCsv([head, ['a', 'é'.repeat(20_001), ...Array.from({ length: 100 }, () => '')]], null, words());
		expect(out.properties.length).toBe(100);
		expect(out.rows[0].values.get(out.properties[0].id)).toEqual({ text: 'é'.repeat(20_000) });
		expect(out.left).toEqual([
			{ row: 0, column: 101, text: 'c99', why: 'too_many_properties' },
			{ row: 1, column: 1, text: 'é'.repeat(20_001), why: 'cut' }
		]);
	});

	// Mutation: a new database's title column left unnamed, or the first column not taken when none is named so.
	it('takes the first column as titles for a new database when none is named so', () => {
		const out = fromCsv([['Thing', 'When'], ['Pen', '2026-12-25']], null, words());
		expect(out.titleName).toBe('Thing');
		expect(out.properties.map((p) => p.type)).toEqual(['date']);
		expect(out.rows).toEqual([{ title: 'Pen', values: new Map([[out.properties[0].id, { date: '2026-12-25' }]]) }]);
	});
});

describe('a column of money', () => {
	// Mutation: a column whose cells all bear one sign left plain, its sign kept in the values, `¥` taken for the yuan,
	// a column of mixed signs given the first cell's currency, or a percent column no longer guessed.
	it('takes the currency every cell bears, and none from mixed signs', () => {
		const out = fromCsv(
			[
				['Name', 'Price', 'Yen', 'Mixed', 'Share'],
				['a', '$1,200.50', '¥300', '$5', '10%'],
				['b', '-$3', '¥1,000', '€5', '20%'],
				['c', '', '', '5', '']
			],
			null,
			words()
		);
		expect(out.properties.map((p) => [p.name, p.type, p.format])).toEqual([
			['Price', 'number', 'usd'],
			['Yen', 'number', 'jpy'],
			['Mixed', 'number', undefined],
			['Share', 'number', 'percent']
		]);
		const [price] = out.properties;
		expect(out.rows.map((r) => r.values.get(price.id))).toEqual([{ number: 1200.5 }, { number: -3 }, undefined]);
		expect(out.left).toEqual([]);
	});

	// Mutation: the export writing the amount with its sign or the language's grouping, which does not read back as
	// the bare number.
	it('goes out as the bare number', () => {
		const money = database([prop('n', 'number', { format: 'eur' })]);
		const view: View = { ...tableView(), columns: [{ prop: 'title', hidden: false, wrap: false }, { prop: 'n', hidden: false, wrap: false }] };
		expect(toCsv([row('a', { n: { number: 1234.5 } }, { title: 'A' })], view, money, words())).toBe('﻿Name,n\r\nA,1234.5');
	});
});

describe('CellChanges', () => {
	// Mutation: a cell another member changed since taken back over their value, or a stale step kept for redo.
	it('takes back only the cells that still hold what this member wrote', () => {
		const changes = new CellChanges();
		changes.record([
			{ row: 'r1', prop: 'n', was: undefined, now: { number: 1 } },
			{ row: 'r2', prop: 'n', was: { number: 7 }, now: { number: 2 } }
		]);
		const cells = new Map<string, Value | undefined>([
			['r1', { number: 1 }],
			['r2', { number: 99 }]
		]);
		const writes = changes.undo((r) => cells.get(r));
		expect(writes).toEqual([{ row: 'r1', prop: 'n', was: { number: 1 }, now: undefined }]);
		cells.set('r1', undefined);
		expect(changes.redo((r) => cells.get(r))).toEqual([{ row: 'r1', prop: 'n', was: undefined, now: { number: 1 } }]);
		expect(changes.undo(() => ({ number: 5 }))).toEqual([]);
		expect(changes.canRedo()).toBe(false);
		expect(changes.undo(() => undefined)).toBeNull();
	});

	// Mutation: a change that changed nothing kept as a step, or a new step leaving the redo stack.
	it('keeps no empty step and clears redo on a new one', () => {
		const changes = new CellChanges();
		changes.record([{ row: 'r', prop: 'c', was: { check: true }, now: { check: true } }]);
		expect(changes.canUndo()).toBe(false);
		changes.record([{ row: 'r', prop: 'c', was: undefined, now: { check: true } }]);
		changes.undo(() => ({ check: true }));
		changes.record([{ row: 'r', prop: 't', was: undefined, now: { text: 'x' } }]);
		expect(changes.canRedo()).toBe(false);
	});
});

describe('a relation', () => {
	const TARGET = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
	const [r1, r2, r3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
	const rdb = database([prop('rl', 'relation', { target: TARGET }), prop('back', 'relation', { target: TARGET, mirror: 'x' })]);
	const view: View = {
		id: 'v',
		name: '',
		kind: 'table',
		columns: ['title', 'rl'].map((p) => ({ prop: p, hidden: false, wrap: false })),
		hideEmpty: false,
		filter: null,
		sorts: []
	};

	// Mutation: a relation written as its ids, or with a row in the trash, or an untitled one as nothing.
	it('is written by the titles of the rows that stand', () => {
		const w = { ...words(), row: (_t: string, id: string) => (id === r1 ? { title: 'Alpha', icon: null } : id === r2 ? { title: '', icon: null } : null) };
		const csv = toCsv([row('a', { rl: { rows: [r1, r3, r2] } }, { title: 'One' })], view, rdb, w);
		expect(csv.split('\r\n')[1]).toBe('One,"Alpha, Untitled"');
	});

	// Mutation: a column of the other side of a relation written into (it holds nothing), or a relation's titles read
	// as some other value; either dropped unsaid.
	it('is not read back in yet, and its other side never', () => {
		const out = fromCsv([['Name', 'rl', 'back'], ['One', 'Alpha', 'Beta']], rdb, words());
		expect(out.rows[0].values.size).toBe(0);
		expect(out.left).toEqual([
			{ row: 1, column: 1, text: 'Alpha', why: 'unreadable' },
			{ row: 1, column: 2, text: 'Beta', why: 'computed' }
		]);
	});
});
