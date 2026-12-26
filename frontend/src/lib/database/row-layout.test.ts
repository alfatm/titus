/**
 * The layout of a row's page (D-070): read from the database's document, malformed or gone read as the default; a row's
 * plan; a property moved within and between its groups; a section moved, and one deleted and brought back; two members
 * at once; a copy.
 * Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit, databaseUndo } from './edit';
import { readDatabase } from './read';
import { FIRST, NO_LAYOUT, PIN, PINS_MAX, SECTIONS_MAX, groupsOf, layoutStep, planRow, readRowLayout } from './row-layout';
import { row } from './test-rows';

function fresh(): { doc: Y.Doc; edit: DatabaseEdit; ids: string[] } {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const ids = ['A', 'B', 'C', 'D'].map((name) => edit.addProperty({ type: 'text', name }) as string);
	return { doc, edit, ids };
}

function sync(a: Y.Doc, b: Y.Doc): void {
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote');
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote');
}

/** The groups as names: `pin`, `` and each section's name, its properties' names. */
function groups(doc: Y.Doc): Array<[string, string[]]> {
	const layout = readRowLayout(doc);
	return groupsOf(layout, readDatabase(doc).properties).map((g) => [g.section?.name ?? g.id, g.fields.map((f) => f.name)]);
}

describe('reading a layout', () => {
	// Mutation: a stored place, order or hide read without checking its shape (a number, an unknown word), a section
	// marked deleted still read, a switch read as on for anything but its stored value, the title's entry read as a
	// property's.
	it('reads what is malformed as the default, and a section gone lets its properties stand in the first group', () => {
		const { doc, edit, ids } = fresh();
		const [a, b, c, d] = ids;
		const section = edit.addSection('Later') as string;
		const props = doc.getMap<Y.Map<unknown>>('props');
		doc.transact(() => {
			props.get(a)?.set('place', 42);
			props.get(a)?.set('hide', 'sometimes');
			props.get(b)?.set('rowPos', 'not a key!');
			props.get(c)?.set('place', section);
			props.get(d)?.set('place', 'gone-section');
			doc.getMap('page').set('row_side', 'yes');
			doc.getMap('page').set('pin_names', 0);
		});
		const layout = readRowLayout(doc);
		expect(layout.props.get(a)).toBeUndefined();
		expect(layout.props.get(b)).toBeUndefined();
		expect(layout.side).toBe(false);
		expect(layout.pinNames).toBe(true);
		expect(groups(doc)).toEqual([
			[PIN, []],
			[FIRST, ['A', 'B', 'D']],
			['Later', ['C']]
		]);
		edit.deleteSection(section);
		expect(readRowLayout(doc).sections).toEqual([]);
		expect(groups(doc)).toEqual([
			[PIN, []],
			[FIRST, ['A', 'B', 'C', 'D']]
		]);
		expect(readRowLayout(new Y.Doc())).toEqual(NO_LAYOUT);
	});

	// Mutation: sections not capped at `SECTIONS_MAX`, or more than `PINS_MAX` pinned shown pinned.
	it('reads at most 30 sections and 15 pinned, the rest of the pinned last in the first group', () => {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const props = Array.from({ length: PINS_MAX + 2 }, (_, i) => edit.addProperty({ type: 'text', name: `P${i}` }) as string);
		doc.transact(() => {
			for (const id of props) doc.getMap<Y.Map<unknown>>('props').get(id)?.set('place', PIN);
			for (let i = 0; i < SECTIONS_MAX + 3; i++) {
				const s = new Y.Map<unknown>();
				doc.getMap('sections').set(`s${String(i).padStart(2, '0')}`, s);
				s.set('name', `S${i}`);
				s.set('pos', 'a0');
			}
		});
		const layout = readRowLayout(doc);
		expect(layout.sections).toHaveLength(SECTIONS_MAX);
		const [pins, first] = groupsOf(layout, readDatabase(doc).properties);
		expect(pins.fields).toHaveLength(PINS_MAX);
		expect(first.fields.map((f) => f.name)).toEqual([`P${PINS_MAX}`, `P${PINS_MAX + 1}`]);
	});
});

describe("a row's plan", () => {
	// Mutation: *Hide when empty* hiding a property that holds a value (or an unticked checkbox kept), *Always hide*
	// showing one, what hides left out of `hidden` or listed out of the groups' order, a pinned one shown in the first group.
	it('shows each group without what hides, and lists what hides in the groups\' order', () => {
		const { doc, edit, ids } = fresh();
		const [a, b, c, d] = ids;
		const check = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
		const section = edit.addSection('More') as string;
		edit.placeOnRowPage(a, PIN, 0);
		edit.placeOnRowPage(d, section, 0);
		edit.setRowHide(b, 'empty');
		edit.setRowHide(c, 'always');
		edit.setRowHide(check, 'empty');
		edit.setRowHide(d, 'empty');
		const fields = readDatabase(doc).properties;
		const names = (list: readonly { name: string }[]): string[] => list.map((f) => f.name);

		const empty = planRow(readRowLayout(doc), fields, row('r1'));
		expect(names(empty.pins)).toEqual(['A']);
		expect(names(empty.first)).toEqual([]);
		expect(empty.sections.map((s) => [s.section.name, names(s.fields)])).toEqual([['More', []]]);
		expect(names(empty.hidden)).toEqual(['B', 'C', 'Done', 'D']);

		const full = planRow(readRowLayout(doc), fields, row('r2', { [b]: { text: 'x' }, [d]: { text: 'y' }, [check]: { check: true } }));
		expect(names(full.first)).toEqual(['B', 'Done']);
		expect(names(full.sections[0].fields)).toEqual(['D']);
		expect(names(full.hidden)).toEqual(['C']);
	});

	// Mutation: a button, which holds no value, read as empty and hidden by *Hide when empty*.
	it('never hides a button when empty', () => {
		const { doc, edit } = fresh();
		const button = edit.addProperty({ type: 'button', name: 'Close' }) as string;
		edit.setRowHide(button, 'empty');
		const plan = planRow(readRowLayout(doc), readDatabase(doc).properties, row('r1'));
		expect(plan.first.map((f) => f.name)).toContain('Close');
		expect(plan.hidden.map((f) => f.name)).not.toContain('Close');
	});
});

describe('moving a property', () => {
	// Mutation: a move within a group placed one off, a group whose members hold no key keyed so that the moved one lands
	// elsewhere, a move that writes when it stands already, or more than one step of undo for a move.
	it('moves within the first group, one step of undo each, and writes nothing where it stands', () => {
		const { doc, edit, ids } = fresh();
		const [a, , c] = ids;
		const undo = databaseUndo(doc);
		expect(edit.placeOnRowPage(c, FIRST, 0)).toBe(true);
		expect(groups(doc)[1][1]).toEqual(['C', 'A', 'B', 'D']);
		expect(edit.placeOnRowPage(a, FIRST, 3)).toBe(true);
		expect(groups(doc)[1][1]).toEqual(['C', 'B', 'D', 'A']);
		expect(edit.placeOnRowPage(a, FIRST, 3)).toBe(false);
		undo.undo();
		expect(groups(doc)[1][1]).toEqual(['C', 'A', 'B', 'D']);
		undo.undo();
		expect(groups(doc)[1][1]).toEqual(['A', 'B', 'C', 'D']);
	});

	// Mutation: a move into another group that keeps the old `place`, lands at the wrong index, or pins past the limit.
	it('moves between the pinned, the first group and a section, and refuses a sixteenth pin', () => {
		const { doc, edit, ids } = fresh();
		const [a, b, c, d] = ids;
		const section = edit.addSection('Side') as string;
		edit.placeOnRowPage(b, PIN, 0);
		edit.placeOnRowPage(d, PIN, 0);
		edit.placeOnRowPage(a, section, 0);
		edit.placeOnRowPage(c, section, 0);
		expect(groups(doc)).toEqual([
			[PIN, ['D', 'B']],
			[FIRST, []],
			['Side', ['C', 'A']]
		]);
		edit.placeOnRowPage(d, FIRST, 0);
		expect(groups(doc)[1][1]).toEqual(['D']);
		expect(doc.getMap<Y.Map<unknown>>('props').get(d)?.has('place')).toBe(false);

		const more = Array.from({ length: PINS_MAX }, (_, i) => edit.addProperty({ type: 'text', name: `P${i}` }) as string);
		for (const id of more.slice(0, PINS_MAX - 1)) edit.placeOnRowPage(id, PIN, PINS_MAX);
		expect(groups(doc)[0][1]).toHaveLength(PINS_MAX);
		expect(edit.placeOnRowPage(more[PINS_MAX - 1], PIN, 0)).toBe(false);
		expect(edit.placeOnRowPage(b, PIN, 3)).toBe(true);
	});

	// Mutation: a step that does not cross a group's edge, crosses into the wrong end of the next group, or steps into
	// the pinned while they are full.
	it('steps by one, past a group\'s edge into the next', () => {
		const { doc, edit, ids } = fresh();
		const [a, b, , d] = ids;
		const section = edit.addSection('S') as string;
		edit.placeOnRowPage(d, section, 0);
		const fields = readDatabase(doc).properties;
		const layout = readRowLayout(doc);
		expect(layoutStep(layout, fields, b, -1)).toEqual({ group: FIRST, to: 0 });
		expect(layoutStep(layout, fields, a, -1)).toEqual({ group: PIN, to: 0 });
		expect(layoutStep(layout, fields, ids[2], 1)).toEqual({ group: section, to: 0 });
		expect(layoutStep(layout, fields, d, -1)).toEqual({ group: FIRST, to: 3 });
		expect(layoutStep(layout, fields, d, 1)).toBeNull();
		const fullPins = { ...layout, props: new Map(Array.from({ length: PINS_MAX }, (_, i) => [`p${i}`, { place: PIN }])) };
		const many = [...Array.from({ length: PINS_MAX }, (_, i) => ({ id: `p${i}` })), { id: 'x' }];
		expect(layoutStep(fullPins, many, 'x', -1)).toBeNull();
	});
});

describe('sections', () => {
	// Mutation: a section deleted by removing its entry (an undo then brings back nothing), its properties' `place`
	// cleared (they stay in the first group after the undo), or a switch written under an origin the database's undo
	// does not take.
	it('a section deleted lets its properties go to the first group, and its undo brings both back', () => {
		const { doc, edit, ids } = fresh();
		const section = edit.addSection('Later') as string;
		edit.placeOnRowPage(ids[1], section, 0);
		const undo = databaseUndo(doc);
		edit.deleteSection(section);
		// its order key stands it before those that hold none
		expect(groups(doc)).toEqual([
			[PIN, []],
			[FIRST, ['B', 'A', 'C', 'D']]
		]);
		undo.undo();
		expect(groups(doc)[2]).toEqual(['Later', ['B']]);
		expect(edit.setRowSwitch('side', true)).toBe(true);
		expect(edit.setRowSwitch('side', true)).toBe(false);
		expect(edit.setRowSwitch('pinNames', false)).toBe(true);
		expect(readRowLayout(doc)).toMatchObject({ side: true, pinNames: false });
		undo.undo();
		undo.undo();
		expect(readRowLayout(doc)).toMatchObject({ side: false, pinNames: true });
		expect(doc.getMap('page').toJSON()).toEqual({});
	});

	// Mutation: a section moved by rewriting its properties' places (two writes, and a property placed meanwhile by a
	// peer lost), by an order key that does not stand it between its neighbours, a move where it stands written, or
	// more than one step of undo.
	it('a section moves among the sections with its properties, one step of undo, and nothing where it stands', () => {
		const { doc, edit, ids } = fresh();
		const first = edit.addSection('First') as string;
		const second = edit.addSection('Second') as string;
		const third = edit.addSection('Third') as string;
		edit.placeOnRowPage(ids[0], third, 0);
		edit.placeOnRowPage(ids[1], first, 0);
		const undo = databaseUndo(doc);
		expect(edit.moveSection(third, null)).toBe(true);
		expect(groups(doc).slice(2)).toEqual([
			['Third', ['A']],
			['First', ['B']],
			['Second', []]
		]);
		expect(edit.moveSection(third, null)).toBe(false);
		expect(edit.moveSection(first, second)).toBe(true);
		expect(groups(doc).slice(2).map(([name]) => name)).toEqual(['Third', 'Second', 'First']);
		expect(edit.moveSection(first, 'gone')).toBe(false);
		undo.undo();
		expect(groups(doc).slice(2).map(([name]) => name)).toEqual(['Third', 'First', 'Second']);
		undo.undo();
		expect(groups(doc).slice(2).map(([name]) => name)).toEqual(['First', 'Second', 'Third']);
	});
});

describe('two members and a copy', () => {
	// Mutation: the layout kept as one value (two members arranging at once would lose one's), or a property's place
	// written over another's.
	it('keeps both of two members arranging at once', () => {
		const { doc: one, ids } = fresh();
		const two = new Y.Doc();
		sync(one, two);
		const editOne = new DatabaseEdit(one);
		const editTwo = new DatabaseEdit(two);
		editOne.placeOnRowPage(ids[3], PIN, 0);
		editTwo.setRowHide(ids[0], 'always');
		editTwo.placeOnRowPage(ids[2], FIRST, 0);
		sync(one, two);
		for (const doc of [one, two]) {
			expect(groups(doc)[0][1]).toEqual(['D']);
			expect(groups(doc)[1][1]).toEqual(['C', 'A', 'B']);
			expect(readRowLayout(doc).props.get(ids[0])?.hide).toBe('always');
		}
	});

	// Mutation: the sections' order kept as one value, or a move re-keying every section, so a section another member
	// adds, or a property another member places, while one moves a section is lost or moved with it.
	it('keeps a section another member adds while one moves a section, and the property placed meanwhile', () => {
		const { doc: one, edit, ids } = fresh();
		const first = edit.addSection('First') as string;
		const second = edit.addSection('Second') as string;
		const two = new Y.Doc();
		sync(one, two);
		new DatabaseEdit(one).moveSection(second, null);
		const editTwo = new DatabaseEdit(two);
		editTwo.addSection('Third');
		editTwo.placeOnRowPage(ids[2], first, 0);
		sync(one, two);
		for (const doc of [one, two]) {
			expect(groups(doc).slice(2)).toEqual([
				['Second', []],
				['First', ['C']],
				['Third', []]
			]);
		}
	});

	// Mutation: a property's copy put in the first group, at its group's end, or without its way of hiding; a database's
	// copy (its document copied whole) losing its sections or switches.
	it('a property copied stands right after it in its group, hiding as it does; a database copied keeps the layout', () => {
		const { doc, edit, ids } = fresh();
		const section = edit.addSection('S') as string;
		edit.placeOnRowPage(ids[0], section, 0);
		edit.placeOnRowPage(ids[1], section, 1);
		edit.setRowHide(ids[0], 'empty');
		edit.setRowSwitch('wide', true);
		const copy = edit.duplicateProperty(ids[0], 'A copy') as string;
		expect(groups(doc)[2]).toEqual(['S', ['A', 'A copy', 'B']]);
		expect(readRowLayout(doc).props.get(copy)?.hide).toBe('empty');

		const copied = new Y.Doc();
		Y.applyUpdate(copied, Y.encodeStateAsUpdate(doc));
		expect(readRowLayout(copied)).toEqual(readRowLayout(doc));
	});
});
