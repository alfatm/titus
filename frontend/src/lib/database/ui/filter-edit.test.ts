// The steps of editing a filter and sorts, and the words of a chip. Each test names in a comment the mutation it catches.

import { describe, expect, it } from 'vitest';

import { FILTER_CONDITIONS_MAX, SORTS_MAX } from '../types';
import type { Database, Field, Filter } from '../types';
import {
	addCondition,
	addGroup,
	addSort,
	canNest,
	conditionText,
	countConditions,
	duplicateNode,
	filterIsAdvanced,
	moveSort,
	removeNode,
	retarget,
	setJoin
} from './filter-edit';
import { wordsOf } from './labels';

const ADA = '11111111-1111-4111-8111-111111111111';
const words = wordsOf([{ id: ADA, name: 'Ada' }], new Date(2026, 11, 25, 12), 'en');

const text: Field = { id: 'txt', name: 'Notes', type: 'text', options: [] };
const num: Field = { id: 'num', name: 'Cost', type: 'number', options: [] };
const sel: Field = { id: 'sel', name: 'Kind', type: 'select', options: [{ id: 'o1', name: 'Bug' }] };
const multi: Field = { id: 'mul', name: 'Tags', type: 'multi_select', options: [{ id: 'o1', name: 'Bug' }] };
const other: Field = { id: 'oth', name: 'Area', type: 'select', options: [{ id: 'o9', name: 'Web' }] };
const status: Field = { id: 'st', name: 'Status', type: 'status', options: [{ id: 's1', name: 'Open', group: 'todo' }] };
const person: Field = { id: 'who', name: 'Owner', type: 'person', options: [] };
const date: Field = { id: 'due', name: 'Due', type: 'date', options: [] };
const check: Field = { id: 'ok', name: 'Done', type: 'checkbox', options: [] };

const database: Database = { titleName: '', properties: [], views: [] };

describe('editing a filter', () => {
	it('adds conditions and groups three deep at most, a group joined the other way', () => {
		// Mutation caught: a group allowed below the third level (a filter the shape cuts away when stored), or a new group
		// joined the same way as its parent (offidia joins it the other way, which is what a group is for).
		let f = addCondition(null, [], database);
		expect(f).toEqual({ op: 'and', items: [{ prop: 'title', is: 'contains' }] });
		f = addGroup(f, [], database);
		expect(f.items[1]).toEqual({ op: 'or', items: [{ prop: 'title', is: 'contains' }] });
		expect(canNest([])).toBe(true);
		expect(canNest([1])).toBe(true);
		expect(canNest([1, 0])).toBe(false);
		f = addGroup(f, [1], database);
		expect((f.items[1] as Filter).items[1]).toEqual({ op: 'and', items: [{ prop: 'title', is: 'contains' }] });
		expect(addGroup(f, [1, 1], database)).toEqual(f);
	});

	it('stops at the limit of conditions', () => {
		// Mutation caught: the count of conditions not reaching into groups, so a filter past the limit is built and cut
		// when stored, losing the member's last conditions without a word.
		let f: Filter | null = null;
		for (let i = 0; i < FILTER_CONDITIONS_MAX - 1; i++) f = addCondition(f, [], database);
		f = addGroup(f, [], database);
		expect(countConditions(f)).toBe(FILTER_CONDITIONS_MAX);
		expect(addCondition(f, [], database)).toEqual(f);
		expect(duplicateNode(f, [0])).toEqual(f);
	});

	it('removes a node, a group it empties with it, and the filter once nothing is left', () => {
		// Mutation caught: an emptied nested group left behind (a box with nothing in it, counted as no condition), or an
		// empty top kept as a filter (the view saying it differs when it shows every row).
		let f = addCondition(null, [], database);
		f = addGroup(f, [], database);
		const once = removeNode(f, [1, 0]) as Filter;
		expect(once.items).toHaveLength(1);
		expect(removeNode(once, [0])).toBeNull();
	});

	it('duplicates a node right after it, a copy of its own', () => {
		// Mutation caught: the copy sharing the original's object (editing one changes both) or placed at the end.
		let f = addCondition(null, [], database);
		f = addCondition(f, [], database, num);
		const d = duplicateNode(f, [0]);
		expect(d.items.map((n) => ('prop' in n ? n.prop : 'group'))).toEqual(['title', 'title', 'num']);
		expect(d.items[1]).not.toBe(d.items[0]);
	});

	it('joins a group by and or or, the others untouched', () => {
		// Mutation caught: the join set on the top group whatever the path, or the other groups copied with it.
		let f = addCondition(null, [], database);
		f = addGroup(f, [], database);
		const j = setJoin(f, [1], 'and');
		expect(j.op).toBe('and');
		expect((j.items[1] as Filter).op).toBe('and');
		expect(j.items[0]).toBe(f.items[0]);
	});
});

describe('a property chosen anew', () => {
	it('keeps the operator and the value where they still fit', () => {
		// Mutation caught: the condition started afresh on every change (offidia's: what the member typed is lost), or a
		// value kept that the new field cannot read (an option of another property, a member as an option).
		expect(retarget({ prop: 'txt', is: 'is_not', value: 'x' }, text, sel)).toEqual({ prop: 'sel', is: 'is_not' });
		expect(retarget({ prop: 'txt', is: 'contains', value: '12,5' }, text, num)).toEqual({ prop: 'num', is: 'eq', value: 12.5 });
		expect(retarget({ prop: 'num', is: 'gt', value: 3 }, num, text)).toEqual({ prop: 'txt', is: 'contains', value: '3' });
		expect(retarget({ prop: 'sel', is: 'is', value: 'o1' }, sel, multi)).toEqual({ prop: 'mul', is: 'has', value: 'o1' });
		expect(retarget({ prop: 'sel', is: 'is', value: 'o1' }, sel, other)).toEqual({ prop: 'oth', is: 'is' });
		expect(retarget({ prop: 'who', is: 'has', value: ADA }, person, multi)).toEqual({ prop: 'mul', is: 'has' });
		expect(retarget({ prop: 'due', is: 'before', value: 'today' }, date, date)).toEqual({ prop: 'due', is: 'before', value: 'today' });
		expect(retarget({ prop: 'txt', is: 'empty' }, text, check)).toEqual({ prop: 'ok', is: 'checked' });
		expect(retarget({ prop: 'txt', is: 'empty' }, text, date)).toEqual({ prop: 'due', is: 'empty' });
	});
});

describe('the words of a chip', () => {
	it('says the property, the operator and the value by name', () => {
		// Mutation caught: an option, a member or a status's group shown by its id, or a relative day by its key.
		expect(conditionText({ prop: 'sel', is: 'is', value: 'o1' }, sel, words)).toBe('Kind: Is Bug');
		expect(conditionText({ prop: 'who', is: 'has', value: ADA }, person, words)).toBe('Owner: Contains Ada');
		expect(conditionText({ prop: 'st', is: 'is', value: 'g:done' }, status, words)).toBe('Status: Is Done');
		expect(conditionText({ prop: 'due', is: 'after', value: 'one_week_ago' }, date, words)).toBe('Due: Is after 1 week ago');
		expect(conditionText({ prop: 'num', is: 'ge', value: 5 }, num, words)).toBe('Cost: ≥ 5');
		expect(conditionText({ prop: 'txt', is: 'empty', value: 'x' }, text, words)).toBe('Notes: Is empty');
	});

	it('shows groups and or as one chip', () => {
		// Mutation caught: a filter joined by `or` drawn as separate chips, read as if each narrowed the rows.
		expect(filterIsAdvanced({ op: 'and', items: [{ prop: 'a', is: 'is' }, { prop: 'b', is: 'is' }] })).toBe(false);
		expect(filterIsAdvanced({ op: 'or', items: [{ prop: 'a', is: 'is' }, { prop: 'b', is: 'is' }] })).toBe(true);
		expect(filterIsAdvanced({ op: 'and', items: [{ op: 'or', items: [] }] })).toBe(true);
	});
});

describe('editing sorts', () => {
	it('adds on the first field without a sort, at most ten, and moves one', () => {
		// Mutation caught: a second sort on a field already sorted by (the shape keeps one), the limit not kept, or a move
		// counted with the moved sort still among the others.
		const fields = [text, num, sel];
		expect(addSort([{ prop: 'txt' }], fields)).toEqual([{ prop: 'txt' }, { prop: 'num' }]);
		const many = Array.from({ length: SORTS_MAX }, (_, i) => ({ prop: `p${i}` }));
		expect(addSort(many, fields)).toHaveLength(SORTS_MAX);
		expect(moveSort([{ prop: 'a' }, { prop: 'b' }, { prop: 'c' }], 0, 2)).toEqual([{ prop: 'b' }, { prop: 'c' }, { prop: 'a' }]);
		expect(moveSort([{ prop: 'a' }, { prop: 'b' }, { prop: 'c' }], 2, 0)).toEqual([{ prop: 'c' }, { prop: 'a' }, { prop: 'b' }]);
	});
});
