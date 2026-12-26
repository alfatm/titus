// Cells on the clipboard and a paste read whole before it is written: tab-separated text both ways, and what a paste
// of many cells writes, makes and refuses.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import type { Field } from '../types';
import { wordsOf } from './labels';
import { clipGrid, pasteSaid, readPaste, readTsv, writePaste, writeTsv } from './paste';

const words = wordsOf([], new Date(2026, 11, 25, 12), 'en');

function setup() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const due = edit.addProperty({ type: 'date', name: 'Due' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const made = edit.addProperty({ type: 'created_at', name: 'Made' }) as string;
	const field = (id: string): Field => readDatabase(doc).properties.find((p) => p.id === id) as Field;
	return { doc, edit, ids: { due, kind, made }, field };
}

describe('tab-separated cells', () => {
	// Mutation: a cell holding a tab or a line break written bare (read back as two cells or two rows), a quote inside
	// left single, or a quoted cell read with its quotes.
	it('quotes a tab, a line break and a leading quote as spreadsheets do, and reads them back', () => {
		const grid = [
			['plain', 'two\tparts', 'two\nlines'],
			['"quoted" word', 'say "hi"', '']
		];
		const text = writeTsv(grid);
		expect(text).toBe('plain\t"two\tparts"\t"two\nlines"\n"""quoted"" word"\tsay "hi"\t');
		expect(readTsv(text)).toEqual(grid);
		expect(readTsv('a\tb\r\nc\td\r\n')).toEqual([
			['a', 'b'],
			['c', 'd']
		]);
	});

	// Mutation: text without a tab split at its line breaks (a multi-line value pasted as rows), or text with one read
	// as a single cell.
	it('reads text as one value unless it holds a tab', () => {
		expect(clipGrid('', 'first\nsecond')).toEqual([['first\nsecond']]);
		expect(clipGrid('', 'a\tb\nc\td')).toEqual([
			['a', 'b'],
			['c', 'd']
		]);
	});
});

describe('a paste read whole', () => {
	// Mutation: a cell written though another of the paste cannot be read being enough to stop it (nothing written), an
	// unreadable or computed cell written, the same new option made twice for two cells, or a cell of a row to make
	// written into a standing row.
	it('writes what it can read, makes each new option once, and refuses the rest by name', () => {
		const s = setup();
		const cells = [
			{ row: 'r1', field: s.field(s.ids.due), text: '2026-12-31', now: undefined },
			{ row: 'r2', field: s.field(s.ids.due), text: 'soon', now: undefined },
			{ row: 'r1', field: s.field(s.ids.kind), text: 'Feature', now: undefined },
			{ row: 'r2', field: s.field(s.ids.kind), text: 'feature', now: undefined },
			{ row: 0, field: s.field(s.ids.kind), text: 'Feature', now: undefined },
			{ row: 'r1', field: s.field(s.ids.made), text: 'today', now: undefined }
		];
		const read = readPaste(cells, words, false);
		expect(read.refused.map((r) => r.why)).toEqual(['unreadable', 'computed']);
		const out = writePaste(read, s.edit);
		const options = s.field(s.ids.kind).options;
		expect(options.map((o) => o.name)).toEqual(['Feature']);
		expect(out.sets).toEqual([
			{ row: 'r1', field: s.field(s.ids.due), value: { date: '2026-12-31' } },
			{ row: 'r1', field: expect.objectContaining({ id: s.ids.kind }), value: { options: [options[0].id] } },
			{ row: 'r2', field: expect.objectContaining({ id: s.ids.kind }), value: { options: [options[0].id] } }
		]);
		expect(out.made.get(0)?.values.get(s.ids.kind)).toEqual({ options: [options[0].id] });
		expect(out.pasted).toBe(4);
		expect(pasteSaid(out.pasted, out.refused, { cells: 2, columns: 1 })).toBe(
			'Cells pasted: 4, not pasted: 4. Due is no date in “soon”; Made fills itself in; columns past the last left out: 1'
		);
	});

	// Mutation: a cell of a worked-out column written because its result type reads the text (`computed` not asked,
	// only the type), or the formula's own word not taken for computed.
	it('refuses a cell of a formula, as it shows and as stored', () => {
		const s = setup();
		const f = s.edit.addProperty({ type: 'formula', name: 'Sum' }) as string;
		const shown: Field = { ...s.field(f), type: 'number', computed: true };
		const cells = [
			{ row: 'r1', field: shown, text: '12', now: undefined },
			{ row: 0, field: s.field(f), text: '12', now: undefined }
		];
		const read = readPaste(cells, words, false);
		expect(read.refused.map((r) => r.why)).toEqual(['computed', 'computed']);
		expect(writePaste(read, s.edit).pasted).toBe(0);
	});

	// Mutation: a locked database making the option a cell names, or its other cells refused with it.
	it('refuses a new option on a locked database, the cells naming options that stand still written', () => {
		const s = setup();
		const bug = s.edit.addOption(s.ids.kind, 'Bug') as string;
		const kind = s.field(s.ids.kind);
		const read = readPaste(
			[
				{ row: 'r1', field: kind, text: 'Feature', now: undefined },
				{ row: 'r2', field: kind, text: 'bug', now: undefined }
			],
			words,
			true
		);
		const out = writePaste(read, null);
		expect(out.refused).toEqual([{ field: kind, why: 'locked', text: 'Feature' }]);
		expect(out.sets).toEqual([{ row: 'r2', field: kind, value: { options: [bug] } }]);
		expect(s.field(s.ids.kind).options).toHaveLength(1);
	});

	// Mutation: a related row named by a title no row bears made, dropped in silence, or the cell's other titles written
	// without it; the missing titles not named in what the paste says.
	it('pastes related rows by title, and names the titles no row bears', () => {
		const s = setup();
		const target = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
		const alpha = '00000000-0000-4000-8000-000000000001';
		const rel = s.edit.addRelation({ target, name: 'Parent' }) as string;
		const field = s.field(rel);
		const w = { ...words, rowNamed: (t: string, title: string) => (t === target && title.toLowerCase() === 'alpha' ? alpha : undefined) };
		const read = readPaste(
			[
				{ row: 'r1', field, text: 'alpha', now: undefined },
				{ row: 'r2', field, text: 'Alpha, Delta', now: undefined }
			],
			w,
			false
		);
		const out = writePaste(read, s.edit);
		expect(out.sets).toEqual([{ row: 'r1', field, value: { rows: [alpha] } }]);
		expect(out.refused).toEqual([{ field, why: 'missing', text: 'Delta' }]);
		expect(pasteSaid(out.pasted, out.refused, { cells: 0, columns: 0 })).toBe('Cells pasted: 1, not pasted: 1. Parent: no row titled Delta');
	});
});
