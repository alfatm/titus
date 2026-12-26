// One undo over a database's cells and its properties and views (D-006, D-052), in the order the steps were made.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { STEPS_MAX } from './changes';
import type { CellChange } from './changes';
import { DatabaseEdit } from './edit';
import { readDatabase } from './read';
import type { Value } from './types';
import { DatabaseUndo } from './undo';

/** A stand-in for the rows' store: cells by `row/prop`, written at once. */
function fakeRows() {
	const cells = new Map<string, Value>();
	const writes: CellChange[][] = [];
	return {
		cells,
		writes,
		stored: (row: string, prop: string): Value | undefined => cells.get(`${row}/${prop}`),
		write(changes: readonly CellChange[]): void {
			writes.push([...changes]);
			for (const c of changes) {
				if (c.now === undefined) cells.delete(`${c.row}/${c.prop}`);
				else cells.set(`${c.row}/${c.prop}`, c.now);
			}
		}
	};
}

function setup() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const rows = fakeRows();
	const undo = new DatabaseUndo(doc, rows);
	/** A member types `text` into a cell: the store's answer recorded. */
	const type = (row: string, prop: string, text: string): void => {
		const was = rows.stored(row, prop);
		const now = { text };
		rows.cells.set(`${row}/${prop}`, now);
		undo.record([{ row, prop, was, now }]);
	};
	const name = (id: string): string | undefined => readDatabase(doc).properties.find((p) => p.id === id)?.name;
	return { doc, edit, rows, undo, type, name };
}

const cellText = (s: ReturnType<typeof setup>, key: string): string | undefined => {
	const v = s.rows.cells.get(key);
	return v !== undefined && 'text' in v ? v.text : undefined;
};

describe('DatabaseUndo', () => {
	// Mutation: one kind undone before the other whatever the order (cells first, or properties first), redo out of order.
	it('takes back cells and properties in the order they were made, and makes them again in order', () => {
		const s = setup();
		const p = s.edit.addProperty({ type: 'text', name: 'A' }) as string;
		s.type('r', 'x', '1');
		s.edit.renameProperty(p, 'B');
		s.type('r', 'x', '2');
		expect(s.undo.undo()).toBe(true);
		expect([cellText(s, 'r/x'), s.name(p)]).toEqual(['1', 'B']);
		expect(s.undo.undo()).toBe(true);
		expect([cellText(s, 'r/x'), s.name(p)]).toEqual(['1', 'A']);
		expect(s.undo.undo()).toBe(true);
		expect([cellText(s, 'r/x'), s.name(p)]).toEqual([undefined, 'A']);
		expect(s.undo.undo()).toBe(true);
		expect(s.name(p)).toBeUndefined();
		expect(s.undo.undo()).toBe(false);
		expect(s.undo.redo()).toBe(true);
		expect(s.name(p)).toBe('A');
		expect(s.undo.redo()).toBe(true);
		expect(cellText(s, 'r/x')).toBe('1');
		expect(s.undo.redo()).toBe(true);
		expect(s.name(p)).toBe('B');
		expect(s.undo.redo()).toBe(true);
		expect(cellText(s, 'r/x')).toBe('2');
		expect(s.undo.redo()).toBe(false);
	});

	// Mutation: a new step of one kind leaving the other kind's redo standing.
	it('clears what could be redone of both kinds with a new step of either', () => {
		const s = setup();
		const p = s.edit.addProperty({ type: 'text', name: 'A' }) as string;
		s.type('r', 'x', '1');
		s.undo.undo();
		s.edit.renameProperty(p, 'B');
		expect(s.undo.redo()).toBe(false);
		expect(cellText(s, 'r/x')).toBeUndefined();
		s.undo.undo();
		expect(s.name(p)).toBe('A');
		s.type('r', 'y', '1');
		expect(s.undo.redo()).toBe(false);
		expect(s.name(p)).toBe('A');
	});

	// Mutation: a step that changes nothing any more taken as done (Ctrl+Z doing nothing), or Yjs reaching past a cell step
	// for an older step of its own.
	it('passes over a step that would change nothing for the one before, keeping the order of the two kinds', () => {
		const s = setup();
		const p = s.edit.addProperty({ type: 'text', name: 'A' }) as string;
		s.edit.renameProperty(p, 'B');
		s.type('r', 'x', 'mine');
		const q = s.edit.addProperty({ type: 'text', name: 'Q' }) as string;
		s.type('r', 'y', 'mine');
		// Another member deletes the property Q outright and changes the cell y.
		const other = new Y.Doc();
		Y.applyUpdate(other, Y.encodeStateAsUpdate(s.doc));
		other.getMap('props').delete(q);
		Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(s.doc)), 'remote');
		s.rows.cells.set('r/y', { text: 'theirs' });
		expect(s.undo.undo()).toBe(true);
		expect(cellText(s, 'r/x')).toBeUndefined();
		expect(s.name(p)).toBe('B');
		expect(cellText(s, 'r/y')).toBe('theirs');
		expect(s.undo.undo()).toBe(true);
		expect(s.name(p)).toBe('A');
	});

	// Mutation: an undo's own writes or Yjs's redo item recorded as a new step (clearing the redo, or undoing the undo).
	it('records no step for an undo of its own', () => {
		const s = setup();
		const p = s.edit.addProperty({ type: 'text', name: 'A' }) as string;
		s.type('r', 'x', '1');
		s.undo.undo();
		s.undo.undo();
		expect(s.undo.undo()).toBe(false);
		expect(s.name(p)).toBeUndefined();
		expect(s.undo.redo()).toBe(true);
		expect(s.undo.redo()).toBe(true);
		expect([cellText(s, 'r/x'), s.name(p)]).toEqual(['1', 'A']);
	});

	// Mutation: more than STEPS_MAX steps kept over both, or a dropped step taken from the wrong kind (the order of the two
	// put out: a cell undone where a property step stood, or one undo too many).
	it('keeps STEPS_MAX steps over both kinds, dropping the oldest of whichever kind it was', () => {
		const s = setup();
		const p = s.edit.addProperty({ type: 'text', name: 'start' }) as string;
		const made = STEPS_MAX + 5;
		for (let i = 0; i < made; i++) {
			if (i % 2 === 0) s.edit.renameProperty(p, `n${i}`);
			else s.type('r', 'x', `v${i}`);
		}
		let undone = 0;
		while (s.undo.undo()) undone++;
		expect(undone).toBe(STEPS_MAX);
		// The last STEPS_MAX steps are i = 5 … made - 1: what stands is step 4's name and step 3's value.
		expect(s.name(p)).toBe('n4');
		expect(cellText(s, 'r/x')).toBe('v3');
	});

	// Mutation: the listener left on Yjs's undo after destroy (a later change recorded, or a throw).
	it('stops listening once destroyed', () => {
		const s = setup();
		s.undo.destroy();
		s.edit.addProperty({ type: 'text', name: 'A' });
		expect(s.undo.undo()).toBe(false);
	});

	// Mutation: `together` leaving each option made as a step of its own (three undos, not one), the cells taken back
	// without their options or the options without their cells, or a redo writing the cells before their options exist.
	it('takes back and makes again options made with the cells that name them as one step', () => {
		const s = setup();
		const p = s.edit.addProperty({ type: 'select', name: 'Kind' }) as string;
		const options = (): string[] => readDatabase(s.doc).properties.find((one) => one.id === p)?.options.map((o) => o.name) ?? [];
		s.type('r', 'x', 'before');
		s.undo.together(() => {
			s.edit.addOption(p, 'One');
			s.edit.addOption(p, 'Two');
			s.rows.cells.set('r/x', { text: 'pasted' });
			s.undo.record([{ row: 'r', prop: 'x', was: { text: 'before' }, now: { text: 'pasted' } }]);
		});
		expect(options()).toEqual(['One', 'Two']);
		expect(s.undo.undo()).toBe(true);
		expect([cellText(s, 'r/x'), options()]).toEqual(['before', []]);
		expect(s.undo.redo()).toBe(true);
		expect([cellText(s, 'r/x'), options()]).toEqual(['pasted', ['One', 'Two']]);
		expect(s.undo.undo()).toBe(true);
		expect(s.undo.undo()).toBe(true);
		expect(cellText(s, 'r/x')).toBeUndefined();
	});
});
