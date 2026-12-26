// The rows of a column's calculation and of *Add a view*. Each test names in a comment the mutation it catches.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import type { Calc, Field } from '../types';
import type { MenuItemData } from '#lib/ui/menu';
import { calcEntries, newViewEntries } from './menus';

const rowsOf = (entries: ReturnType<typeof calcEntries>): string[] =>
	entries.map((e) => ('section' in e ? `# ${e.section}` : 'label' in e ? `${e.label}${e.checked ? ' ✓' : ''}` : ''));

describe('the calculations of a column', () => {
	it('lists those its type takes under offidia\'s sections, the current one ticked', () => {
		// Mutation caught: a calculation the type cannot take offered (a sum of a text, stored and then read as none), the
		// sections not cut where offidia cuts them, or the tick on the wrong row.
		const number: Field = { id: 'n', name: 'Cost', type: 'number', options: [] };
		expect(rowsOf(calcEntries(number, 'sum', () => {}))).toEqual([
			'None',
			'# Count',
			'Count all',
			'Count values',
			'Count unique values',
			'Count empty',
			'Count not empty',
			'# Percent',
			'Percent empty',
			'Percent not empty',
			'# Number',
			'Sum ✓',
			'Average',
			'Median',
			'Min',
			'Max',
			'Range'
		]);
		const check: Field = { id: 'c', name: 'Done', type: 'checkbox', options: [] };
		expect(rowsOf(calcEntries(check, undefined, () => {}))).toEqual([
			'None ✓',
			'# Count',
			'Count all',
			'# Checkbox',
			'Count checked',
			'Count unchecked',
			'Percent checked',
			'Percent unchecked'
		]);
	});

	it('hands the one picked to the owner, null for none', () => {
		// Mutation caught: every row calling back with the same calculation, or *None* with nothing.
		const picked: Array<Calc | null> = [];
		const entries = calcEntries({ id: 'd', name: 'Due', type: 'date', options: [] }, 'earliest', (c) => picked.push(c));
		const items = entries.filter((e): e is MenuItemData => 'label' in e);
		items[0].action?.();
		items.find((e) => e.label === 'Date range')?.action?.();
		expect(picked).toEqual([null, 'date_range']);
	});
});

describe('adding a view', () => {
	it('adds a view of the kind picked, named by its kind, and tells its id; nothing on a locked database', () => {
		// Mutation caught: the view named by the English word (shown so to a member reading Russian) instead of left to the
		// kind's word, the id not told (the owner cannot switch to it), rows offered on a locked database, or a kind left
		// out of the menu.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const made: string[] = [];
		const entries = newViewEntries(edit, (id) => made.push(id));
		expect(entries.map((e) => ('section' in e ? `# ${e.section}` : (e as MenuItemData).label))).toEqual(['# Add a view', 'Table', 'Board', 'List', 'Calendar', 'Gallery', 'Timeline', 'Chart', 'Form', 'Feed']);
		(entries[2] as MenuItemData).action?.();
		const views = readDatabase(doc).views;
		const board = views.find((v) => v.id === made[0]);
		expect(board).toMatchObject({ kind: 'board', name: '' });
		expect(views).toHaveLength(2);
		expect(newViewEntries(null, () => {})).toEqual([]);
	});
});
