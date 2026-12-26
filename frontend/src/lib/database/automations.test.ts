/**
 * Automations (D-069): read against the properties with each fault said and nothing dropped, what a member's act sets
 * off and adds to itself, the values a new row is made with, a copy, and two members at once. Each test names the
 * mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { AUTOMATIONS, AUTOMATIONS_MAX, SETS_MAX, acting, addedValues, readAutomations, withAutomations } from './automations';
import type { Acting } from './automations';
import { DatabaseEdit, databaseUndo } from './edit';
import { readDatabase } from './read';
import type { CellSet } from './rows.svelte';
import { fieldOf } from './types';
import type { Database, Field, Value } from './types';

const NAMES = { todo: 'Not started', doing: 'In progress', done: 'Done' };
const ACTED: Acting = { actor: '00000000-0000-4000-8000-000000000001', today: '2026-12-26' };

/** A database with a status, a checkbox, a date, a person, a text, a select and a multi-select. */
function fresh(): { doc: Y.Doc; edit: DatabaseEdit; ids: Record<string, string>; done: string; doing: string; todo: string } {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const ids: Record<string, string> = {};
	ids.status = edit.addProperty({ type: 'status', name: 'Status', statusNames: NAMES }) ?? '';
	for (const [key, type] of [
		['check', 'checkbox'],
		['date', 'date'],
		['person', 'person'],
		['text', 'text'],
		['select', 'select'],
		['tags', 'multi_select']
	] as const)
		ids[key] = edit.addProperty({ type, name: key }) ?? '';
	const options = readDatabase(doc).properties[0].options;
	return { doc, edit, ids, todo: options[0].id, doing: options[1].id, done: options[2].id };
}

function read(doc: Y.Doc): { database: Database; autos: ReturnType<typeof readAutomations> } {
	const database = readDatabase(doc);
	return { database, autos: readAutomations(doc, database) };
}

function field(database: Database, id: string): Field {
	const f = fieldOf(database, id);
	if (f === undefined) throw new Error(`no field ${id}`);
	return f;
}

/** The act `cells` on rows holding `held`, as the automations leave it. */
function act(doc: Y.Doc, cells: Array<[string, string, Value | null]>, held: Record<string, Record<string, Value>> = {}): Array<[string, string, Value | null]> {
	const { database, autos } = read(doc);
	const sets: CellSet[] = cells.map(([row, prop, value]) => ({ row, field: field(database, prop), value }));
	return withAutomations(autos, database, sets, (row, prop) => held[row]?.[prop], ACTED).map((c) => [c.row, c.field.id, c.value]);
}

describe('reading', () => {
	// Mutation: sets read in the order written rather than the properties', `off` or the name dropped, `to` lost.
	it('reads an automation: its name, off, its when, its sets in the properties order', () => {
		const { doc, edit, ids, done } = fresh();
		const a = edit.addAutomation('Close', ids.date, { today: true }) ?? '';
		edit.setAutomationSet(a, ids.check, { value: { check: true } });
		edit.setTrigger(a, { prop: ids.status, to: done });
		edit.setAutomationOff(a, true);
		const [one] = read(doc).autos;
		expect(one).toMatchObject({ id: a, name: 'Close', off: true, on: { prop: ids.status, to: done }, fault: null });
		expect(one.sets.map((s) => s.prop)).toEqual([ids.check, ids.date]);
		expect(acting(read(doc).autos)).toBe(0);
	});

	// Mutation: a fault dropping the automation (offidia's way) or its sets, a fault not found, or the wrong one said.
	it('says each fault in its place and keeps the automation whole', () => {
		const { doc, edit, ids, done } = fresh();
		const gone = edit.addAutomation('gone', ids.check, { value: { check: true } }) ?? '';
		edit.setTrigger(gone, { prop: ids.text });
		const option = edit.addAutomation('option', ids.check, { value: { check: true } }) ?? '';
		edit.setTrigger(option, { prop: ids.status, to: done });
		const retyped = edit.addAutomation('retyped', ids.select, { clear: true }) ?? '';
		edit.setTrigger(retyped, { prop: ids.check, to: true });
		const computed = edit.addAutomation('computed', ids.date, { today: true }) ?? '';
		const setGone = edit.addAutomation('set gone', ids.person, { actor: true }) ?? '';
		const fine = edit.addAutomation('fine', ids.status, { value: { options: [done] } }) ?? '';
		edit.deleteProperty(ids.text);
		edit.deleteOption(ids.status, done);
		edit.setType(ids.check, 'text');
		edit.setType(ids.date, 'formula');
		edit.deleteProperty(ids.person);
		const by = new Map(read(doc).autos.map((a) => [a.id, a]));
		expect(by.get(gone)?.fault).toEqual({ where: 'when', prop: ids.text, why: 'gone' });
		expect(by.get(option)?.fault).toEqual({ where: 'when', prop: ids.status, why: 'option' });
		expect(by.get(retyped)?.fault).toEqual({ where: 'when', prop: ids.check, why: 'retyped' });
		expect(by.get(computed)?.fault).toEqual({ where: 'set', prop: ids.date, why: 'computed' });
		expect(by.get(setGone)?.fault).toEqual({ where: 'set', prop: ids.person, why: 'gone' });
		expect(by.get(fine)?.fault).toEqual({ where: 'set', prop: ids.status, why: 'option' });
		expect(by.get(gone)?.sets).toEqual([{ prop: ids.check, to: { value: { check: true } } }]);
		expect(by.size).toBe(6);
		expect(acting(read(doc).autos)).toBe(0);
	});

	// Mutation: a `to` of no known shape read as absent, so the automation acts on every change.
	it('is at fault for a `to` it cannot read, rather than acting on any value', () => {
		const { doc, edit, ids, done } = fresh();
		const a = edit.addAutomation('', ids.date, { today: true }) ?? '';
		edit.setTrigger(a, { prop: ids.status, to: done });
		(doc.getMap<Y.Map<unknown>>(AUTOMATIONS).get(a) as Y.Map<unknown>).set('to', 7);
		expect(read(doc).autos[0].fault).toEqual({ where: 'when', prop: ids.status, why: 'option' });
		expect(act(doc, [['r', ids.status, { options: [done] }]])).toHaveLength(1);
	});

	// Mutation: a value of another kind than the property's type taken as fitting, or *Today* allowed on a text.
	it('says a set of a value its property no longer takes', () => {
		const { doc, edit, ids } = fresh();
		const a = edit.addAutomation('a', ids.text, { value: { text: 'x' } }) ?? '';
		const b = edit.addAutomation('b', ids.text, { today: true }) ?? '';
		edit.setType(ids.text, 'number');
		const by = new Map(read(doc).autos.map((one) => [one.id, one]));
		expect(by.get(a)?.fault?.why).toBe('retyped');
		expect(by.get(b)?.fault?.why).toBe('retyped');
	});

	// Mutation: a deleted automation still read, or the limits not kept.
	it('leaves out a deleted one and keeps the limits', () => {
		const { doc, edit, ids } = fresh();
		const a = edit.addAutomation('a', ids.check, { clear: true }) ?? '';
		expect(edit.deleteAutomation(a)).toBe(true);
		expect(read(doc).autos).toEqual([]);
		for (let i = 0; i < AUTOMATIONS_MAX; i++) expect(edit.addAutomation(`n${i}`, ids.check, { clear: true })).not.toBeNull();
		expect(edit.addAutomation('past', ids.check, { clear: true })).toBeNull();
		const first = read(doc).autos[0].id;
		const extra = new DatabaseEdit(doc);
		for (let i = 1; i < SETS_MAX; i++) expect(extra.addProperty({ type: 'text', name: `t${i}` })).not.toBeNull();
		const texts = readDatabase(doc).properties.filter((p) => p.type === 'text').map((p) => p.id);
		let added = 0;
		for (const t of texts) if (edit.setAutomationSet(first, t, { clear: true })) added++;
		expect(read(doc).autos[0].sets.length).toBe(SETS_MAX);
		expect(added).toBe(SETS_MAX - 1);
	});
});

describe('what an act sets off', () => {
	// Mutation: an automation of a row added set off by an edit, or one of an edit not set off by a change of its
	// property, or set off when nothing changed.
	it('acts on a change of its property alone, and only when the value changes', () => {
		const { doc, edit, ids, done } = fresh();
		edit.addAutomation('added', ids.text, { value: { text: 'new' } });
		const a = edit.addAutomation('edited', ids.date, { today: true }) ?? '';
		edit.setTrigger(a, { prop: ids.status });
		expect(act(doc, [['r', ids.status, { options: [done] }]])).toEqual([
			['r', ids.status, { options: [done] }],
			['r', ids.date, { date: ACTED.today }]
		]);
		expect(act(doc, [['r', ids.status, { options: [done] }]], { r: { [ids.status]: { options: [done] } } })).toEqual([['r', ids.status, { options: [done] }]]);
		expect(act(doc, [['r', ids.check, { check: true }]])).toEqual([['r', ids.check, { check: true }]]);
	});

	// Mutation: `to` read as any value, or an option already so set off again.
	it('acts on `to` only when the value becomes it', () => {
		const { doc, edit, ids, done, doing } = fresh();
		const a = edit.addAutomation('done', ids.check, { value: { check: true } }) ?? '';
		edit.setTrigger(a, { prop: ids.status, to: done });
		expect(act(doc, [['r', ids.status, { options: [doing] }]])).toHaveLength(1);
		expect(act(doc, [['r', ids.status, { options: [done] }]], { r: { [ids.status]: { options: [doing] } } })).toHaveLength(2);
		expect(act(doc, [['r', ids.status, { options: [done] }]], { r: { [ids.status]: { options: [done] } } })).toHaveLength(1);
	});

	// Mutation: a checkbox's `to: false` read as ticked, or as any change.
	it('acts on a checkbox ticked or unticked as asked', () => {
		const { doc, edit, ids } = fresh();
		const on = edit.addAutomation('on', ids.text, { value: { text: 'ticked' } }) ?? '';
		edit.setTrigger(on, { prop: ids.check, to: true });
		const off = edit.addAutomation('off', ids.text, { value: { text: 'unticked' } }) ?? '';
		edit.setTrigger(off, { prop: ids.check, to: false });
		expect(act(doc, [['r', ids.check, { check: true }]])).toEqual([
			['r', ids.check, { check: true }],
			['r', ids.text, { text: 'ticked' }]
		]);
		expect(act(doc, [['r', ids.check, null]], { r: { [ids.check]: { check: true } } })).toEqual([
			['r', ids.check, null],
			['r', ids.text, { text: 'unticked' }]
		]);
	});

	// Mutation: automations run out of order (the first's write standing), or what one wrote setting off another.
	it('runs several in their order, a later write standing, none setting off another', () => {
		const { doc, edit, ids, done } = fresh();
		const a = edit.addAutomation('first', ids.text, { value: { text: 'first' } }) ?? '';
		edit.setAutomationSet(a, ids.status, { value: { options: [done] } });
		edit.setTrigger(a, { prop: ids.check });
		const b = edit.addAutomation('second', ids.text, { value: { text: 'second' } }) ?? '';
		edit.setTrigger(b, { prop: ids.check });
		const c = edit.addAutomation('fed', ids.person, { actor: true }) ?? '';
		edit.setTrigger(c, { prop: ids.status });
		expect(act(doc, [['r', ids.check, { check: true }]])).toEqual([
			['r', ids.check, { check: true }],
			['r', ids.status, { options: [done] }],
			['r', ids.text, { text: 'second' }]
		]);
	});

	// Mutation: the member's own cell and the automation's write of the same property both kept (two writes), or the
	// member's standing; or an automation turned off or at fault still acting; or the title not setting one off.
	it('writes over the act where they meet, acts from the title, and not when off or at fault', () => {
		const { doc, edit, ids } = fresh();
		const a = edit.addAutomation('title', ids.text, { value: { text: 'named' } }) ?? '';
		edit.setTrigger(a, { prop: 'title' });
		expect(act(doc, [['r', 'title', { text: 'Hi' }], ['r', ids.text, { text: 'typed' }]])).toEqual([
			['r', 'title', { text: 'Hi' }],
			['r', ids.text, { text: 'named' }]
		]);
		edit.setAutomationOff(a, true);
		expect(act(doc, [['r', 'title', { text: 'Hi' }]])).toHaveLength(1);
		edit.setAutomationOff(a, false);
		edit.setType(ids.text, 'formula');
		expect(act(doc, [['r', 'title', { text: 'Hi' }]])).toHaveLength(1);
	});

	// Mutation: rows of one act mixed, a row's change setting off another row's automation.
	it('acts on each row of a step by its own change', () => {
		const { doc, edit, ids, done } = fresh();
		const a = edit.addAutomation('done', ids.check, { value: { check: true } }) ?? '';
		edit.setTrigger(a, { prop: ids.status, to: done });
		expect(act(doc, [['r', ids.status, { options: [done] }], ['s', ids.text, { text: 'x' }]])).toEqual([
			['r', ids.status, { options: [done] }],
			['s', ids.text, { text: 'x' }],
			['r', ids.check, { check: true }]
		]);
	});
});

describe('a new row', () => {
	// Mutation: the automation's value under the filter's rather than over it, a clear leaving the filter's value, an
	// automation of an edit acting on a row added, *Whoever acted* or *Today* not filled.
	it('is made with what the automations of a row added set, over the values it was given', () => {
		const { doc, edit, ids, done, todo } = fresh();
		const a = edit.addAutomation('new', ids.status, { value: { options: [done] } }) ?? '';
		edit.setAutomationSet(a, ids.person, { actor: true });
		edit.setAutomationSet(a, ids.date, { today: true });
		edit.setAutomationSet(a, ids.text, { clear: true });
		const b = edit.addAutomation('edit', ids.check, { value: { check: true } }) ?? '';
		edit.setTrigger(b, { prop: ids.status });
		const { database, autos } = read(doc);
		const given = new Map<string, Value>([
			[ids.status, { options: [todo] }],
			[ids.text, { text: 'filter' }]
		]);
		expect(Object.fromEntries(addedValues(autos, database, given, ACTED))).toEqual({
			[ids.status]: { options: [done] },
			[ids.person]: { people: [ACTED.actor] },
			[ids.date]: { date: ACTED.today }
		});
	});
});

describe('the document', () => {
	// Mutation: the automations' root left out of a copy's reading, or ids of a copy no longer matching its properties.
	it('goes with a copy of the database and keeps acting there', () => {
		const { doc, edit, ids, done } = fresh();
		const a = edit.addAutomation('done', ids.check, { value: { check: true } }) ?? '';
		edit.setTrigger(a, { prop: ids.status, to: done });
		const copy = new Y.Doc();
		Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
		expect(acting(read(copy).autos)).toBe(1);
		expect(act(copy, [['r', ids.status, { options: [done] }]])).toHaveLength(2);
	});

	// Mutation: the sets kept as one value (one member's set lost), or the map of sets made lazily by each member.
	it('keeps both of two members setting two properties of one automation at once', () => {
		const { doc, edit, ids } = fresh();
		const a = edit.addAutomation('a', ids.check, { value: { check: true } }) ?? '';
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
		edit.setAutomationSet(a, ids.text, { value: { text: 'mine' } });
		new DatabaseEdit(peer).setAutomationSet(a, ids.date, { today: true });
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc), 'remote');
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');
		expect(read(doc).autos[0].sets.map((s) => s.prop).sort()).toEqual([ids.check, ids.date, ids.text].sort());
		expect(read(peer).autos[0].sets).toEqual(read(doc).autos[0].sets);
	});

	// Mutation: the automations' root left out of the database's undo, or a change written in several steps.
	it('takes a change back as one step of the database undo', () => {
		const { doc, edit, ids } = fresh();
		const undo = databaseUndo(doc);
		const a = edit.addAutomation('a', ids.check, { clear: true }) ?? '';
		edit.deleteAutomation(a);
		expect(read(doc).autos).toEqual([]);
		undo.undo();
		expect(read(doc).autos.map((one) => one.id)).toEqual([a]);
		undo.undo();
		expect(read(doc).autos).toEqual([]);
	});
});
