// The steps an editor of one cell takes: text typed into a value, options and members picked, a date's parts changed.
import { describe, expect, it } from 'vitest';

import { ALICE, BOB, prop, row, words } from '../test-rows';
import { ROWS_MAX } from '../types';
import type { Field } from '../types';
import {
	FOUND_SHOWN,
	dayPicked,
	endSet,
	nextOptionColor,
	optionPicked,
	optionRows,
	personPicked,
	relatedFound,
	rowPicked,
	timePicked,
	timeSet,
	todayPicked,
	typedCell
} from './cell-ask';

const title: Field = { id: 'title', name: '', type: 'title', options: [] };

describe('typedCell', () => {
	it('writes a title as typed, line breaks as spaces, and refuses one past the page limit', () => {
		// Mutation caught: a title trimmed or kept with its line break, blank written as a space, or a title of 501
		// characters handed to the server, which refuses the whole edit.
		expect(typedCell(title, ' Plan\nB ', words())).toEqual({ value: { text: ' Plan B ' } });
		expect(typedCell(title, '  ', words())).toEqual({ value: null });
		expect(typedCell(title, 'x'.repeat(501), words())).toEqual({ wrong: 'long' });
	});

	it('reads a number as typed and calls a word in it wrong, a text past its limit too long', () => {
		// Mutation caught: an unreadable number written as nothing (the member's text lost), or a long text cut.
		const n = prop('n', 'number') as Field;
		expect(typedCell(n, '1 250,5', words())).toEqual({ value: { number: 1250.5 } });
		expect(typedCell(n, 'ten', words())).toEqual({ wrong: 'number' });
		expect(typedCell(prop('t', 'text') as Field, 'x'.repeat(20_001), words())).toEqual({ wrong: 'long' });
	});
});

describe('options', () => {
	const status = prop('s', 'status', {
		options: [
			{ id: 'd', name: 'Done', group: 'done' },
			{ id: 'n', name: 'Not started', group: 'todo' },
			{ id: 'p', name: 'In progress', group: 'doing' },
			{ id: 'w', name: 'Waiting' }
		]
	}) as Field;

	it('lists a status under its groups in their order and offers Create only for a name no option bears exactly', () => {
		// Mutation caught: a status listed in its stored order, an option of no group not read as `todo`, or Create offered
		// for a name that exists (two options of one name) or refused for one differing only in case.
		const all = optionRows(status, '');
		expect(all.options.map((o) => o.id)).toEqual(['n', 'w', 'p', 'd']);
		expect(all.create).toBeNull();
		expect(optionRows(status, ' Done ').create).toBeNull();
		expect(optionRows(status, 'done')).toEqual({ options: [status.options[0]], create: 'done' });
	});

	it('toggles a multi-select, replaces a select, and clears one picked again', () => {
		// Mutation caught: a multi-select's pick replacing the others, a select keeping two, or picking the chosen one
		// writing it again instead of clearing.
		const tags = prop('t', 'multi_select', { options: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }) as Field;
		expect(optionPicked(tags, { options: ['a'] }, 'b')).toEqual({ options: ['a', 'b'] });
		expect(optionPicked(tags, { options: ['a', 'b'] }, 'a')).toEqual({ options: ['b'] });
		expect(optionPicked(tags, { options: ['a'] }, 'a')).toBeNull();
		expect(optionPicked(status, { options: ['n'] }, 'd')).toEqual({ options: ['d'] });
		expect(optionPicked(status, { options: ['d'] }, 'd')).toBeNull();
	});

	it("gives a new option offidia's next colour by how many there are", () => {
		// Mutation caught: every new option in one colour, or the count taken from deleted options too.
		expect(nextOptionColor(prop('t', 'select') as Field)).toBe('gray');
		expect(nextOptionColor(status)).toBe('green');
	});
});

describe('people', () => {
	it('adds and takes off a member, and clears with the last', () => {
		// Mutation caught: a second pick of a member adding them twice, or the last one taken off leaving an empty list.
		expect(personPicked(undefined, ALICE)).toEqual({ people: [ALICE] });
		expect(personPicked({ people: [ALICE] }, BOB)).toEqual({ people: [ALICE, BOB] });
		expect(personPicked({ people: [ALICE, BOB] }, ALICE)).toEqual({ people: [BOB] });
		expect(personPicked({ people: [BOB] }, BOB)).toBeNull();
	});
});

describe('dates', () => {
	const now = new Date(2026, 11, 25, 12);

	it('swaps an end picked before the start, each end keeping its time', () => {
		// Mutation caught: an end before its start stored as such, or a day picked dropping the time it had.
		expect(dayPicked({ date: '2026-12-10', end: '2026-12-20' }, 'end', '2026-12-05')).toEqual({ date: '2026-12-05', end: '2026-12-10' });
		expect(dayPicked({ date: '2026-12-10T09:30' }, 'start', '2026-12-11')).toEqual({ date: '2026-12-11T09:30' });
		expect(dayPicked(undefined, 'end', '2026-12-11')).toEqual({ date: '2026-12-11' });
		expect(timePicked({ date: '2026-12-10T09:00', end: '2026-12-10T10:00' }, 'end', '08:00')).toEqual({
			date: '2026-12-10T08:00',
			end: '2026-12-10T09:00'
		});
	});

	it('adds a time to both ends of a range and takes it from both', () => {
		// Mutation caught: a time added to the start alone (a range of a moment and a day), or kept on the end when taken off.
		expect(timeSet({ date: '2026-12-10', end: '2026-12-10' }, true, now)).toEqual({ date: '2026-12-10T09:00', end: '2026-12-10T10:00' });
		expect(timeSet({ date: '2026-12-10', end: '2026-12-12' }, true, now)).toEqual({ date: '2026-12-10T09:00', end: '2026-12-12T09:00' });
		expect(timeSet({ date: '2026-12-10T09:00', end: '2026-12-12T18:00' }, false, now)).toEqual({ date: '2026-12-10', end: '2026-12-12' });
		expect(timeSet(undefined, true, now)).toEqual({ date: '2026-12-25T09:00' });
	});

	it('starts an end on the start day, an hour on with a time, and Today drops an end now before the start', () => {
		// Mutation caught: an end an hour on not carried past midnight, a date with none not started today, or Today
		// leaving an end before its new start.
		expect(endSet({ date: '2026-12-10T23:30' }, true, now)).toEqual({ date: '2026-12-10T23:30', end: '2026-12-11T00:30' });
		expect(endSet(undefined, true, now)).toEqual({ date: '2026-12-25', end: '2026-12-25' });
		expect(endSet({ date: '2026-12-10', end: '2026-12-11' }, false, now)).toEqual({ date: '2026-12-10' });
		expect(todayPicked({ date: '2026-12-01T08:00', end: '2026-12-03' }, now)).toEqual({ date: '2026-12-25T08:00' });
		expect(todayPicked({ date: '2026-12-01', end: '2026-12-31' }, now)).toEqual({ date: '2026-12-25', end: '2026-12-31' });
	});
});

describe('a relation picked', () => {
	const target = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
	const related = prop('rl', 'relation', { target });
	const mirror = prop('mr', 'relation', { target, mirror: 'rl' });
	const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

	// Mutation: a row put first, a chosen row picked again kept twice instead of taken off, the last one taken off
	// leaving an empty list, the limit not lowered by the rows kept unseen (a row in the trash cut off by the store),
	// or the other side (which holds nothing) limited.
	it('puts a row last or takes it off, within 500 less the rows kept unseen', () => {
		const [a, b] = ids(2);
		expect(rowPicked(related, { rows: [a] }, b, 0)).toEqual({ rows: [a, b] });
		expect(rowPicked(related, { rows: [a, b] }, a, 0)).toEqual({ rows: [b] });
		expect(rowPicked(related, { rows: [a] }, a, 0)).toBeNull();
		expect(rowPicked(related, undefined, a, 0)).toEqual({ rows: [a] });
		const many = ids(ROWS_MAX - 3);
		const fresh = '20000000-0000-4000-8000-000000000000';
		expect(rowPicked(related, { rows: many }, fresh, 2)).toEqual({ rows: [...many, fresh] });
		expect(rowPicked(related, { rows: many }, 'x', 3)).toBe('full');
		expect(rowPicked(related, { rows: many }, many[0], 3)).toEqual({ rows: many.slice(1) });
		expect(rowPicked(mirror, { rows: ids(ROWS_MAX) }, 'x', 0)).toEqual({ rows: [...ids(ROWS_MAX), 'x'] });
	});

	// Mutation: rows found by case, an untitled row not found by the untitled word, more than 100 listed or the rest not
	// counted, *Create* offered for a title a row bears whole (in another case), or not offered for a part of one.
	it('finds rows by title, the first 100 with how many more, and offers Create for a title none bears', () => {
		const rows = [row('a', {}, { title: 'Alpha' }), row('b', {}, { title: '' }), row('c', {}, { title: 'alphabet' })];
		const w = words();
		expect(relatedFound(rows, 'ALPHA', w)).toEqual({ rows: [rows[0], rows[2]], more: 0, create: null });
		expect(relatedFound(rows, 'untit', w).rows).toEqual([rows[1]]);
		expect(relatedFound(rows, 'alp', w).create).toBe('alp');
		expect(relatedFound(rows, '  ', w)).toEqual({ rows, more: 0, create: null });
		const lots = ids(FOUND_SHOWN + 7).map((id) => row(id, {}, { title: 'Same' }));
		const found = relatedFound(lots, 'same', w);
		expect(found.rows.length).toBe(FOUND_SHOWN);
		expect(found.more).toBe(7);
	});
});
