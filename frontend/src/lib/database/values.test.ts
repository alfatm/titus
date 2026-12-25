/**
 * A row's values (D-052): the stored shape, what a type reads after its type changed, the cell as text, and typed text
 * read back. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { ALICE, BOB, prop, row, words } from './test-rows';
import { parseValue, readValue, rowValue, sameValue, shown, toStore, valueFor } from './values';
import type { Property } from './types';

const status: Property = prop('st', 'status', {
	options: [
		{ id: 'o1', name: 'Todo', group: 'todo' },
		{ id: 'o2', name: 'Done', group: 'done' }
	]
});
const tags: Property = prop('tg', 'multi_select', {
	options: [
		{ id: 't1', name: 'red' },
		{ id: 't2', name: 'Blue' }
	]
});

describe('readValue', () => {
	// Mutation: a check of the shape dropped (an empty text, two kinds, a NaN, an unticked box, a twin option, a day
	// that does not exist, a member who is no uuid, a text past its limit read as a value).
	it('takes each kind as the shape allows it and nothing else', () => {
		expect(readValue({ text: 'a' })).toEqual({ text: 'a' });
		expect(readValue({ number: 0 })).toEqual({ number: 0 });
		expect(readValue({ check: true })).toEqual({ check: true });
		expect(readValue({ options: ['a', 'b'] })).toEqual({ options: ['a', 'b'] });
		expect(readValue({ date: '2026-12-25', end: '2026-12-26T10:00' })).toEqual({ date: '2026-12-25', end: '2026-12-26T10:00' });
		expect(readValue({ people: [ALICE] })).toEqual({ people: [ALICE] });
		for (const bad of [
			{ text: '' },
			{ text: 'a', number: 1 },
			{ number: Number.NaN },
			{ check: false },
			{ options: ['a', 'a'] },
			{ options: ['bad id'] },
			{ options: [] },
			{ date: '2026-02-30' },
			{ date: '2026-12-25', end: 'soon' },
			{ people: ['alice'] },
			{ people: ['ABCDEF00-0000-4000-8000-000000000001'] },
			{ text: 'x'.repeat(20_001) },
			null,
			'text'
		]) {
			expect(readValue(bad)).toBeUndefined();
		}
	});

	// Mutation: the limit counted in UTF-16 units, so a text the server took shows as an empty cell.
	it('counts a text in characters, as the server does', () => {
		expect(readValue({ text: '😀'.repeat(20_000) })).toBeDefined();
		expect(readValue({ text: '😀'.repeat(20_001) })).toBeUndefined();
	});

	// Mutation: a range's end left out of the comparison, so a changed end reads as no change.
	it('tells two ranges apart by their end', () => {
		expect(sameValue({ date: '2026-12-25' }, { date: '2026-12-25' })).toBe(true);
		expect(sameValue({ date: '2026-12-25', end: '2026-12-26' }, { date: '2026-12-25' })).toBe(false);
		expect(sameValue(undefined, { check: true })).toBe(false);
	});
});

describe('valueFor', () => {
	// Mutation: a type reading a kind it cannot, or a value it can read shown as empty (the kinship of text, url and
	// e-mail; a whole number in a text; a number read as text).
	it('reads what the new type can after a change of type', () => {
		expect(valueFor(prop('u', 'url'), { text: 'x.org' })).toEqual({ text: 'x.org' });
		expect(valueFor(prop('n', 'number'), { text: ' 42 ' })).toEqual({ number: 42 });
		expect(valueFor(prop('n', 'number'), { text: '42 apples' })).toBeUndefined();
		expect(valueFor(prop('n', 'number'), { text: '0x10' })).toBeUndefined();
		expect(valueFor(prop('t', 'text'), { number: 3.5 })).toEqual({ text: '3.5' });
		expect(valueFor(prop('d', 'date'), { text: '2026-12-25' })).toBeUndefined();
		expect(valueFor(prop('c', 'checkbox'), { text: 'yes' })).toBeUndefined();
	});

	// Mutation: options read without checking the property still has them, or a select reading every id of a
	// multi-select's value.
	it('reads options by id, those still standing, a select the first of them', () => {
		const select = prop('s', 'select', { options: tags.options });
		expect(valueFor(select, { options: ['gone', 't2', 't1'] })).toEqual({ options: ['t2'] });
		expect(valueFor(tags, { options: ['gone', 't2', 't1'] })).toEqual({ options: ['t2', 't1'] });
		expect(valueFor(tags, { options: ['gone'] })).toBeUndefined();
	});

	// Mutation: the title or the creator read from `values` instead of the row's own fields.
	it('reads the title and the creator from the row', () => {
		const r = row('r', {}, { title: 'Hello', createdBy: BOB });
		expect(rowValue({ id: 'title', name: '', type: 'title', options: [] }, r)).toEqual({ text: 'Hello' });
		expect(rowValue(prop('cb', 'created_by'), r)).toEqual({ people: [BOB] });
	});
});

describe('toStore', () => {
	// Mutation: the ids of deleted options dropped by a pick or a clearing, so undoing the deletion brings nothing back;
	// a live option taken off put back; the value past its limit.
	it('keeps the deleted options a row holds unseen', () => {
		const stored = { options: ['gone', 't1', 't2'] };
		expect(toStore(tags, stored, { options: ['t2'] })).toEqual({ options: ['t2', 'gone'] });
		expect(toStore(tags, stored, null)).toEqual({ options: ['gone'] });
		expect(toStore(tags, { options: ['t1'] }, null)).toBeNull();
		expect(toStore(tags, undefined, { options: ['t1'] })).toEqual({ options: ['t1'] });
		expect(toStore(status, { options: ['gone'] }, { options: ['o1'] })).toEqual({ options: ['o1'] });
		const full = Array.from({ length: 99 }, (_, i) => `gone${i}`);
		expect(toStore(tags, { options: full }, { options: ['t1', 't2'] })).toEqual({ options: ['t1', 't2', ...full.slice(0, 98)] });
	});
});

describe('shown', () => {
	// Mutation: a format ignored, option ids shown instead of names, members by id, a date not in the reader's words.
	it("says each cell as plain text in the reader's language", () => {
		const w = words();
		const r = row('r', {
			n: { number: 1234.5 },
			p: { number: 12 },
			st: { options: ['o2'] },
			tg: { options: ['t1', 't2'] },
			who: { people: [ALICE, BOB] },
			d: { date: '2026-12-25', end: '2027-01-02' },
			c: { check: true }
		});
		expect(shown(prop('n', 'number', { format: 'comma' }), r, w)).toBe('1,234.5');
		expect(shown(prop('n', 'number'), r, w)).toBe('1234.5');
		// Mutation: the language's own three digits after the point, so a cell shows another number than it holds.
		expect(shown(prop('n', 'number', { format: 'comma' }), row('s', { n: { number: 1234.56789 } }), w)).toBe('1,234.56789');
		expect(shown(prop('p', 'number', { format: 'percent' }), r, w)).toBe('12%');
		expect(shown(status, r, w)).toBe('Done');
		expect(shown(tags, r, w)).toBe('red, Blue');
		expect(shown(prop('who', 'person'), r, w)).toBe('Alice, Bob');
		expect(shown(prop('d', 'date'), r, w)).toBe('Today → January 2, 2027');
		expect(shown(prop('c', 'checkbox'), r, w)).toBe('✓');
		expect(shown(prop('none', 'text'), r, w)).toBe('');
	});
});

describe('parseValue', () => {
	const w = words();

	// Mutation: thousands marks, a decimal comma or a trailing percent misread, or a word taken as a number.
	it('reads numbers as people type them', () => {
		expect(parseValue(prop('n', 'number'), '1,234.5', w)).toEqual({ value: { number: 1234.5 }, newOptions: [] });
		expect(parseValue(prop('n', 'number'), '1,5', w)).toEqual({ value: { number: 1.5 }, newOptions: [] });
		expect(parseValue(prop('n', 'number'), '12 %', w)).toEqual({ value: { number: 12 }, newOptions: [] });
		expect(parseValue(prop('n', 'number'), 'twelve', w)).toBe('unreadable');
	});

	// Mutation: blank text kept as a value, or an unknown word in a checkbox taken as unticked.
	it('clears on blank text and refuses what is no tick', () => {
		expect(parseValue(prop('t', 'text'), '   ', w)).toEqual({ value: null, newOptions: [] });
		expect(parseValue(prop('c', 'checkbox'), 'Yes', w)).toEqual({ value: { check: true }, newOptions: [] });
		expect(parseValue(prop('c', 'checkbox'), 'no', w)).toEqual({ value: null, newOptions: [] });
		expect(parseValue(prop('c', 'checkbox'), 'maybe', w)).toBe('unreadable');
	});

	// Mutation: a time dropped, a dotted day read month first, a range kept backwards, words not read, a day that does
	// not exist accepted.
	it('reads dates, ranges and words as wall clocks', () => {
		const d = prop('d', 'date');
		expect(parseValue(d, '2026-12-25 9:05', w)).toEqual({ value: { date: '2026-12-25T09:05' }, newOptions: [] });
		expect(parseValue(d, '25.12.2026', w)).toEqual({ value: { date: '2026-12-25' }, newOptions: [] });
		expect(parseValue(d, '2026-12-30 → 2026-12-25', w)).toEqual({ value: { date: '2026-12-25', end: '2026-12-30' }, newOptions: [] });
		expect(parseValue(d, 'tomorrow', w)).toEqual({ value: { date: '2026-12-26' }, newOptions: [] });
		expect(parseValue(d, '2026-02-30', w)).toBe('unreadable');
	});

	// Mutation: options matched only by exact case, a new name dropped instead of handed back, or a repeated name made
	// twice.
	it('finds options by name and hands back the names no option bears', () => {
		expect(parseValue(status, 'done', w)).toEqual({ value: { options: ['o2'] }, newOptions: [] });
		expect(parseValue(status, 'Blocked', w)).toEqual({ value: null, newOptions: ['Blocked'] });
		expect(parseValue(tags, 'RED, green, green, Blue', w)).toEqual({ value: { options: ['t1', 't2'] }, newOptions: ['green'] });
	});

	// Mutation: an unknown name skipped silently, or a computed property written.
	it("refuses a name of nobody and the row's own facts", () => {
		expect(parseValue(prop('p', 'person'), 'alice, Bob', w)).toEqual({ value: { people: [ALICE, BOB] }, newOptions: [] });
		expect(parseValue(prop('p', 'person'), 'Carol', w)).toBe('unreadable');
		expect(parseValue(prop('c', 'created_at'), '2026-12-25', w)).toBe('unreadable');
		expect(parseValue(prop('t', 'text'), 'x'.repeat(20_001), w)).toBe('unreadable');
	});
});
