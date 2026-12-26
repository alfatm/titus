/**
 * How a view's groups are made as the database's document stores it (D-072): each setting its own key, two members
 * changing two settings at once, a malformed setting, the hidden groups going with what the groups were by, and the
 * groups within groups going with the first level. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit } from './edit';
import { readDatabase } from './read';

/** A database with a date, a text and a number, its board grouped by the date. */
function made(): { doc: Y.Doc; edit: DatabaseEdit; view: string; date: string; text: string; num: string } {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const date = edit.addProperty({ type: 'date', name: 'Due' }) ?? '';
	const text = edit.addProperty({ type: 'text', name: 'Note' }) ?? '';
	const num = edit.addProperty({ type: 'number', name: 'Size' }) ?? '';
	const view = readDatabase(doc).views[0].id;
	edit.setGroup(view, date);
	return { doc, edit, view, date, text, num };
}

function sync(a: Y.Doc, b: Y.Doc): void {
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote');
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote');
}

describe('the stored settings of a view’s groups', () => {
	// Mutation: the settings kept as one value (the later write taking the other member's setting with it), or the
	// hidden groups as one list (one member's hidden group lost).
	it('keeps both of two settings two members change at once', () => {
		const { doc, edit, view } = made();
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
		const theirs = new DatabaseEdit(peer);
		expect(edit.setGroupBy(view, 'week')).toBe(true);
		expect(theirs.setGroupSort(view, 'desc')).toBe(true);
		edit.setGroupHidden(view, '2026-12-20', true);
		theirs.setGroupHidden(view, '2027-01-03', true);
		sync(doc, peer);
		for (const one of [doc, peer]) {
			expect(readDatabase(one).views[0].grouping).toEqual({ by: 'week', sort: 'desc', hidden: ['2026-12-20', '2027-01-03'] });
		}
	});

	// Mutation: a malformed word read as a setting, a step of any number taken, or a hidden group read from a value
	// other than `true`.
	it('reads a malformed setting as the default', () => {
		const { doc, view } = made();
		const entry = doc.getMap('views').get(view) as Y.Map<unknown>;
		doc.transact(() => {
			entry.set('groupBy', 'weekly');
			entry.set('groupStep', 7);
			entry.set('groupSort', 'up');
			entry.set('groupHide:a', 'yes');
			entry.set('groupHide:b', true);
		});
		expect(readDatabase(doc).views[0].grouping).toEqual({ hidden: ['b'] });
		doc.transact(() => entry.delete('groupHide:b'));
		expect(readDatabase(doc).views[0].grouping).toBeUndefined();
	});

	// Mutation: the groups hidden the old way kept when what the groups are by changes (they would hide new groups
	// that share a key), dropped in a second step (two steps of Ctrl+Z), or the unit kept for another property.
	it('drops the hidden groups with a change of what the groups are by, in the same step', () => {
		const { doc, edit, view, text } = made();
		edit.setGroupBy(view, 'year');
		edit.setGroupHidden(view, '2026', true);
		let updates = 0;
		doc.on('update', () => updates++);
		expect(edit.setGroupBy(view, 'day')).toBe(true);
		expect(updates).toBe(1);
		expect(readDatabase(doc).views[0].grouping).toEqual({ by: 'day' });
		edit.setGroupHidden(view, '2026-12-25', true);
		edit.setGroupSort(view, 'asc');
		edit.setGroup(view, text);
		expect(readDatabase(doc).views[0].grouping).toEqual({ sort: 'asc' });
	});

	// Mutation: a setting written that fits no type the property may be, or a step written for a text.
	it('refuses a setting that does not fit the property', () => {
		const { edit, view, num } = made();
		expect(edit.setGroupBy(view, 'alpha')).toBe(false);
		expect(edit.setGroupStep(view, 10)).toBe(false);
		edit.setGroup(view, num);
		expect(edit.setGroupStep(view, 10)).toBe(true);
		expect(edit.setGroupBy(view, 'week')).toBe(false);
	});
});

describe('the stored groups within groups', () => {
	// Mutation: the same property taken at both levels, or a second level written while the view groups by nothing.
	it('refuses the first level’s property and a second level without a first', () => {
		const { doc, edit, view, date, text } = made();
		expect(edit.setSubgroup(view, date)).toBe(false);
		expect(edit.setSubgroup(view, text)).toBe(true);
		expect(readDatabase(doc).views[0].subgroup).toBe(text);
		const table = edit.addView('table', 'Plain') ?? '';
		expect(edit.setSubgroup(table, text)).toBe(false);
	});

	// Mutation: the second level kept when the first goes (a stray level drawn once a first is chosen again), kept on a
	// change of the first to its property (both levels by one property), or dropped in a second step.
	it('goes whole with the first level, and with a change of the first to its property, in the same step', () => {
		const { doc, edit, view, date, text, num } = made();
		edit.setSubgroup(view, text);
		edit.setGroupBy(view, 'alpha', 'subgroup');
		edit.setGroupHidden(view, 'a', true, 'subgroup');
		edit.setGroup(view, num);
		expect(readDatabase(doc).views[0]).toMatchObject({ subgroup: text, subgrouping: { by: 'alpha', hidden: ['a'] } });
		let updates = 0;
		doc.on('update', () => updates++);
		expect(edit.setGroup(view, text)).toBe(true);
		expect(updates).toBe(1);
		const entry = doc.getMap('views').get(view) as Y.Map<unknown>;
		expect([...entry.keys()].filter((k) => k.startsWith('subgroup'))).toEqual([]);
		edit.setSubgroup(view, date);
		edit.setGroupSort(view, 'desc', 'subgroup');
		edit.setGroup(view, null);
		expect([...entry.keys()].filter((k) => k.startsWith('subgroup'))).toEqual([]);
	});

	// Mutation: the second level's settings written under the first's keys, or its unit kept for another property.
	it('keeps the second level’s settings under keys of their own', () => {
		const { doc, edit, view, text } = made();
		edit.setGroupBy(view, 'week');
		edit.setSubgroup(view, text);
		expect(edit.setGroupBy(view, 'alpha', 'subgroup')).toBe(true);
		expect(edit.setGroupBy(view, 'week', 'subgroup')).toBe(false);
		expect(readDatabase(doc).views[0]).toMatchObject({ grouping: { by: 'week' }, subgrouping: { by: 'alpha' } });
		edit.setSubgroup(view, null);
		expect(readDatabase(doc).views[0].subgrouping).toBeUndefined();
	});

	// Mutation: a second level read with no first, or read by the first's property.
	it('reads no second level beside no first, nor one by the first’s property', () => {
		const { doc, view, date, text } = made();
		const entry = doc.getMap('views').get(view) as Y.Map<unknown>;
		doc.transact(() => entry.set('subgroup', date));
		expect(readDatabase(doc).views[0].subgroup).toBeUndefined();
		doc.transact(() => {
			entry.set('subgroup', text);
			entry.set('kind', 'table');
			entry.delete('group');
		});
		expect(readDatabase(doc).views[0].subgroup).toBeUndefined();
	});
});
