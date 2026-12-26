// Where a row moved by a drag or the keys lands, and what it writes. Each test names in a comment the mutation it
// catches.
import { describe, expect, it } from 'vitest';

import { levelFor } from '../group';
import type { Group } from '../group';
import { prop, row, words } from '../test-rows';
import type { Property } from '../types';
import { placeAfter, refusal, rowMove, rowStep } from './view-rows';
import type { MoveScope } from './view-rows';

const KIND: Property = prop('k', 'select', { name: 'Kind', options: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }] });

describe('placeAfter', () => {
	it('answers the row it lands behind, and before the first the row standing before that one among all', () => {
		// Mutation caught: the row after the slot answered, or a drop before the first placed first among all although a
		// shown row stands before it.
		const [a, b, c, d] = [row('a'), row('b'), row('c'), row('d')];
		expect(placeAfter([a, b, c, d], 'a', [b, c, d], 2)).toBe('c');
		expect(placeAfter([a, b, c, d], 'd', [c], 0)).toBe('b');
		expect(placeAfter([a, b, c, d], 'c', [a, b, d], 0)).toBeNull();
	});

	it('leaves the moved row out of what stands before, and answers nothing among no rows', () => {
		// Mutation caught: a row placed after itself, or a place made up in an empty group.
		const [a, b] = [row('a'), row('b')];
		expect(placeAfter([a, b], 'a', [b], 0)).toBeNull();
		expect(placeAfter([a, b], 'a', [], 0)).toBeUndefined();
	});
});

describe('rowMove', () => {
	const [a, b, c] = [row('a', { k: { options: ['x'] } }), row('b', { k: { options: ['x'] } }), row('c')];
	const groups: Group[] = [
		{ key: '', of: { kind: 'none' }, label: '', path: [''], rows: [c] },
		{ key: 'x', of: { kind: 'option', option: KIND.options[0] }, label: KIND.options[0].name, path: ['x'], rows: [a, b] },
		{ key: 'y', of: { kind: 'option', option: KIND.options[1] }, label: KIND.options[1].name, path: ['y'], rows: [] }
	];
	const plain: MoveScope = { rows: [a, b, c], groups: [], levels: [], sorted: false };
	const grouped: MoveScope = { rows: [a, b, c], groups, levels: [levelFor(KIND, undefined, words())], sorted: false };

	it('places a row of a table not grouped, and writes nothing where it stood or where a sort stands', () => {
		// Mutation caught: a drop on its own slot handed on, or a sorted view placing a row.
		expect(rowMove(plain, a, null, null, 2)).toEqual({ after: 'c' });
		expect(rowMove(plain, b, null, null, 1)).toBeNull();
		expect(rowMove({ ...plain, sorted: true }, a, null, null, 2)).toBeNull();
	});

	it('writes the group’s value and the place in another group; the group alone on a heading or where a sort stands', () => {
		// Mutation caught: the value not written, the place lost, or a place made up for a folded heading or a sort.
		expect(rowMove(grouped, c, '', 'x', 1)).toEqual({ cells: [{ field: KIND, value: { options: ['x'] } }], after: 'a' });
		expect(rowMove(grouped, c, '', 'x', null)).toEqual({ cells: [{ field: KIND, value: { options: ['x'] } }] });
		expect(rowMove({ ...grouped, sorted: true }, c, '', 'x', 0)).toEqual({ cells: [{ field: KIND, value: { options: ['x'] } }] });
		expect(rowMove(grouped, a, 'x', 'y', 0)).toEqual({ cells: [{ field: KIND, value: { options: ['y'] } }] });
	});

	it('moves within a group by its place alone, and refuses a group whose value cannot be said', () => {
		// Mutation caught: a move within a group writing the value again, or a range taking a made-up number, or the
		// refusal of a range or a first letter worded as another's.
		expect(rowMove(grouped, b, 'x', 'x', 0)).toEqual({ after: null });
		expect(rowMove(grouped, b, 'x', 'x', 1)).toBeNull();
		const size = prop('n', 'number', { name: 'Size' });
		const ranges: Group[] = [
			{ key: '0', of: { kind: 'value' }, label: '0 – 10', path: ['0'], rows: [a] },
			{ key: '10', of: { kind: 'value' }, label: '10 – 20', path: ['10'], rows: [b] }
		];
		const byRange = levelFor(size, { step: 10 }, words());
		expect(rowMove({ ...grouped, groups: ranges, levels: [byRange] }, a, '0', '10', 0)).toBe('refused');
		expect(refusal(byRange, 'row')).toBe('Rows do not move between ranges: change the number in the row');
		expect(refusal(byRange, 'card')).toBe('Cards do not move between ranges: change the number on the card');
		const byLetter = levelFor(prop('t', 'text', { name: 'Note' }), { by: 'alpha' }, words());
		expect(refusal(byLetter, 'row')).toBe('Rows do not move between first letters: change the text in the row');
	});
});

describe('rowStep', () => {
	const [a, b, c] = [row('a', { k: { options: ['x'] } }), row('b', { k: { options: ['x'] } }), row('c')];
	const groups: Group[] = [
		{ key: '', of: { kind: 'none' }, label: '', path: [''], rows: [c] },
		{ key: 'x', of: { kind: 'option', option: KIND.options[0] }, label: KIND.options[0].name, path: ['x'], rows: [a, b] }
	];
	const scope: MoveScope = { rows: [a, b, c], groups, levels: [levelFor(KIND, undefined, words())], sorted: false };

	it('goes one place within the group, past its edge into the next group at its end or its start', () => {
		// Mutation caught: a step of two places, a row at the edge going nowhere, or landing at the far end of the next group.
		expect(rowStep(scope, a, 'x', 1)).toEqual({ to: 'x', index: 1 });
		expect(rowStep(scope, a, 'x', -1)).toEqual({ to: '', index: 1 });
		expect(rowStep(scope, c, '', 1)).toEqual({ to: 'x', index: 0 });
		expect(rowStep(scope, b, 'x', 1)).toBeNull();
	});

	it('crosses groups alone where a sort stands, and goes nowhere in a sorted view not grouped', () => {
		// Mutation caught: a place chosen where a sort stands, or a sorted table moving its rows.
		expect(rowStep({ ...scope, sorted: true }, a, 'x', 1)).toBeNull();
		expect(rowStep({ ...scope, sorted: true }, a, 'x', -1)).toEqual({ to: '', index: null });
		expect(rowStep({ rows: [a, b, c], groups: [], levels: [], sorted: true }, a, null, 1)).toBeNull();
		expect(rowStep({ rows: [a, b, c], groups: [], levels: [], sorted: false }, c, null, 1)).toBeNull();
		expect(rowStep({ rows: [a, b, c], groups: [], levels: [], sorted: false }, b, null, -1)).toEqual({ to: null, index: 0 });
	});
});
