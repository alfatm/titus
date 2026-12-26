/**
 * Sub-items written and read (D-064): turned on with a new pair or a relation standing, off keeping or deleting the
 * pair, a view's way of showing them, *Progress*; each one step of the database's undo. Each test names the mutation it
 * catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit, databaseUndo } from './edit';
import { readDatabase, viewsOf } from './read';
import { childrenProperty, parentProperty, progressOf } from './sub-items';

const SELF = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
const NAMES = { parent: 'Parent item', children: 'Sub-items' };

function fresh(): { doc: Y.Doc; edit: DatabaseEdit; updates: () => number } {
	const doc = new Y.Doc();
	let n = 0;
	doc.on('update', () => n++);
	return { doc, edit: new DatabaseEdit(doc), updates: () => n };
}

function pair(doc: Y.Doc): { parent?: string; children?: string } {
	const database = readDatabase(doc);
	const parent = parentProperty(database, SELF);
	return { parent: parent?.id, children: parent === undefined ? undefined : childrenProperty(database, parent)?.id };
}

describe('read', () => {
	// Mutation: a role or a mode of no known shape read as one, or a role read on a property that is no relation.
	it('reads the role and the mode as stored, anything else as none', () => {
		const { doc, edit } = fresh();
		const rel = edit.addRelation({ target: SELF, name: 'R' }) ?? '';
		const text = edit.addProperty({ type: 'text', name: 'T' }) ?? '';
		const props = doc.getMap<Y.Map<unknown>>('props');
		props.get(rel)?.set('role', 'parent');
		props.get(text)?.set('role', 'parent');
		expect(readDatabase(doc).properties.map((p) => p.role)).toEqual(['parent', undefined]);
		props.get(rel)?.set('role', 'boss');
		expect(readDatabase(doc).properties[0].role).toBeUndefined();
		const view = edit.addView('table', 'V') ?? '';
		const views = doc.getMap<Y.Map<unknown>>('views');
		views.get(view)?.set('sub', 'parents');
		expect(readDatabase(doc).views.find((v) => v.id === view)?.sub).toBe('parents');
		views.get(view)?.set('sub', 'tree');
		expect(readDatabase(doc).views.find((v) => v.id === view)?.sub).toBeUndefined();
	});
});

describe('turned on and off', () => {
	// Mutation: the pair made in two steps, the other side not pointing back, the pair shown in a view, or the table
	// shown while no view stands left showing them.
	it('turns on with a new pair, hidden in every view, in one step that undo takes back', () => {
		const { doc, edit, updates } = fresh();
		const undo = databaseUndo(doc);
		const other = edit.addView('board', 'B') ?? '';
		const before = updates();
		const parent = edit.turnOnSubItems(SELF, NAMES);
		expect(updates() - before).toBe(1);
		const { parent: p, children: c } = pair(doc);
		expect(p).toBe(parent);
		expect(c).toBeDefined();
		for (const view of viewsOf(readDatabase(doc)).views) {
			expect(view.columns.filter((col) => col.prop === p || col.prop === c).map((col) => col.hidden)).toEqual([true, true]);
		}
		expect(viewsOf(readDatabase(doc)).views.some((v) => v.id === other)).toBe(true);
		expect(edit.turnOnSubItems(SELF, NAMES)).toBeNull();
		undo.undo();
		expect(pair(doc)).toEqual({ parent: undefined, children: undefined });
		expect(readDatabase(doc).properties).toEqual([]);
	});

	// Mutation: a relation to another database, or an other side, made the parent's; or the choice written in two steps.
	it('turns on over a relation to this database standing, one step', () => {
		const { doc, edit } = fresh();
		const undo = databaseUndo(doc);
		const away = edit.addRelation({ target: OTHER, name: 'Away' }) ?? '';
		const back = edit.addRelation({ target: SELF, name: 'Back', mirror: 'm' }) ?? '';
		const own = edit.addRelation({ target: SELF, name: 'Own' }) ?? '';
		expect(edit.useAsParent(SELF, away)).toBe(false);
		expect(edit.useAsParent(SELF, back)).toBe(false);
		expect(edit.useAsParent(SELF, own)).toBe(true);
		expect(pair(doc).parent).toBe(own);
		expect(edit.useAsParent(SELF, own)).toBe(false);
		undo.undo();
		expect(pair(doc).parent).toBeUndefined();
	});

	// Mutation: turning off deleting the properties, keeping the role (still on), or deleting the pair without the role
	// kept on it (its undo bringing back the properties but not sub-items).
	it('turns off keeping the pair, or deleting it with its role, each one step', () => {
		const { doc, edit, updates } = fresh();
		const undo = databaseUndo(doc);
		edit.turnOnSubItems(SELF, NAMES);
		const { parent, children } = pair(doc);
		let before = updates();
		expect(edit.turnOffSubItems(SELF, false)).toEqual([]);
		expect(updates() - before).toBe(1);
		expect(pair(doc).parent).toBeUndefined();
		expect(readDatabase(doc).properties.map((p) => p.id)).toEqual([parent, children]);
		undo.undo();
		expect(pair(doc)).toEqual({ parent, children });
		before = updates();
		expect(edit.turnOffSubItems(SELF, true)).toEqual(['Parent item', 'Sub-items']);
		expect(updates() - before).toBe(1);
		expect(readDatabase(doc).properties).toEqual([]);
		undo.undo();
		expect(pair(doc)).toEqual({ parent, children });
		expect(edit.turnOffSubItems(SELF, true)).not.toBeNull();
		expect(edit.turnOffSubItems(SELF, false)).toBeNull();
	});
});

describe('a view and progress', () => {
	// Mutation: the mode written for no change, or `null` not clearing it back to nested.
	it('sets how a view shows sub-items, null nested', () => {
		const { doc, edit } = fresh();
		const view = viewsOf(readDatabase(doc)).views[0]?.id ?? '';
		expect(edit.setSub(view, 'flat')).toBe(true);
		expect(edit.setSub(view, 'flat')).toBe(false);
		expect(viewsOf(readDatabase(doc)).views[0]?.sub).toBe('flat');
		expect(edit.setSub(view, null)).toBe(true);
		expect(viewsOf(readDatabase(doc)).views[0]?.sub).toBeUndefined();
	});

	// Mutation: progress made over the parent rather than the sub-items, its checkbox made in a second step, a second
	// rollup made when one stands, or one made while the other side is gone.
	it('adds progress over the sub-items, a checkbox made when nothing says done, once', () => {
		const { doc, edit, updates } = fresh();
		const undo = databaseUndo(doc);
		expect(edit.addProgress(SELF, { progress: 'Progress', done: 'Done' })).toBeNull();
		edit.turnOnSubItems(SELF, NAMES);
		const { children } = pair(doc);
		const before = updates();
		const made = edit.addProgress(SELF, { progress: 'Progress', done: 'Done' });
		expect(updates() - before).toBe(1);
		const database = readDatabase(doc);
		const rollup = progressOf(database, children ?? '');
		expect(rollup?.id).toBe(made);
		const done = database.properties.find((p) => p.id === rollup?.of);
		expect([done?.type, done?.name]).toEqual(['checkbox', 'Done']);
		expect(edit.addProgress(SELF, { progress: 'Progress', done: 'Done' })).toBeNull();
		undo.undo();
		expect(readDatabase(doc).properties.map((p) => p.type)).toEqual(['relation', 'relation']);
		edit.deleteProperty(children ?? '');
		expect(edit.addProgress(SELF, { progress: 'Progress', done: 'Done' })).toBeNull();
	});

	// Mutation: a status standing passed over and a new checkbox made.
	it('reads done from a status standing', () => {
		const { doc, edit } = fresh();
		const status = edit.addProperty({ type: 'status', name: 'Status', statusNames: { todo: 'a', doing: 'b', done: 'c' } });
		edit.turnOnSubItems(SELF, NAMES);
		edit.addProgress(SELF, { progress: 'Progress', done: 'Done' });
		const database = readDatabase(doc);
		expect(database.properties.find((p) => p.type === 'rollup')?.of).toBe(status);
		expect(database.properties.filter((p) => p.type === 'checkbox')).toEqual([]);
	});
});
