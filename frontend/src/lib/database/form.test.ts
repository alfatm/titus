/**
 * A form (D-067): what a view stores of it read tolerantly, what it asks by default and once stored, two members
 * changing it at once, each change one step of Ctrl+Z, answers read into values and refused, and the draft kept over a
 * reload and dropped. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit, databaseUndo } from './edit';
import { FormFill } from './form-fill.svelte';
import type { DraftStore } from './form-fill.svelte';
import { formOf, notAsked, readForm } from './form';
import { answerValue, checkAnswers, readDraft, writeDraft } from './form-answers';
import type { Answer } from './form-answers';
import { readDatabase, viewsOf } from './read';
import { ALICE, words } from './test-rows';
import { TITLE, TEXT_MAX } from './types';
import type { Field } from './types';

const OTHER_DB = '33333333-3333-4333-8333-333333333333';

/** A database with a text, a number, a formula, a relation and its other side, and a form view; its editor. */
function database(): { doc: Y.Doc; edit: DatabaseEdit; view: string; ids: Record<string, string> } {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const text = edit.addProperty({ type: 'text', name: 'Notes' }) ?? '';
	const number = edit.addProperty({ type: 'number', name: 'Hours' }) ?? '';
	const formula = edit.addProperty({ type: 'formula', name: 'Double' }) ?? '';
	const created = edit.addProperty({ type: 'created_at', name: 'Created' }) ?? '';
	const relation = edit.addRelation({ target: OTHER_DB, name: 'Projects' }) ?? '';
	const side = edit.addRelation({ target: OTHER_DB, name: 'Tasks', mirror: 'abc' }) ?? '';
	const view = edit.addView('form', 'Intake') ?? '';
	return { doc, edit, view, ids: { text, number, formula, created, relation, side } };
}

function shapeOf(doc: Y.Doc, view: string): ReturnType<typeof formOf> {
	const db = viewsOf(readDatabase(doc));
	return formOf(db.views.find((v) => v.id === view)?.form, readDatabase(doc));
}

const asked = (doc: Y.Doc, view: string): string[] => shapeOf(doc, view).questions.map((q) => q.field.id);

function sync(a: Y.Doc, b: Y.Doc): void {
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote');
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote');
}

describe('a form read', () => {
	// Mutation: a form with nothing stored asking nothing, a formula, a time or the other side of a relation asked, or
	// the title not required by default.
	it('asks every property a member writes, the title first and required, when none is stored', () => {
		const { doc, view, ids } = database();
		const shape = shapeOf(doc, view);
		expect(shape.stored).toBe(false);
		expect(shape.questions.map((q) => [q.field.id, q.required])).toEqual([
			[TITLE, true],
			[ids.text, false],
			[ids.number, false],
			[ids.relation, false]
		]);
	});

	// Mutation: a `form` that is no map read as a form, a question under an id in no shape or that is no map read, or a
	// question taken off still asked.
	it('reads a malformed form tolerantly', () => {
		expect(readForm('nope')).toBeUndefined();
		expect(readForm(undefined)).toBeUndefined();
		const doc = new Y.Doc();
		const form = doc.getMap<unknown>('form');
		form.set('title', 42);
		const qs = new Y.Map<unknown>();
		form.set('qs', qs);
		qs.set('bad id!', new Y.Map());
		qs.set('plain', 'not a map');
		expect(readForm(form)).toEqual({ title: '', desc: '', questions: null });
		const off = new Y.Map<unknown>();
		qs.set('gone', off);
		off.set('deleted', true);
		expect(readForm(form)?.questions).toEqual([]);
	});

	// Mutation: a question whose property is gone or now worked out still asked, or its stored words dropped, so it is
	// not asked again as it was once the property is back.
	it('does not ask a property gone or worked out, and keeps its question', () => {
		const { doc, edit, view, ids } = database();
		edit.setQuestion(view, ids.text, { label: 'What happened?' });
		edit.deleteProperty(ids.text);
		edit.setType(ids.number, 'formula');
		expect(asked(doc, view)).toEqual([TITLE, ids.relation]);
		edit.restoreProperty(ids.text);
		expect(shapeOf(doc, view).questions.find((q) => q.field.id === ids.text)?.label).toBe('What happened?');
	});

	// Mutation: the properties offered to add listing one asked already, or one no member writes.
	it('offers what it does not ask', () => {
		const { doc, edit, view, ids } = database();
		edit.removeQuestion(view, ids.number);
		expect(notAsked(shapeOf(doc, view), readDatabase(doc)).map((f) => f.id)).toEqual([ids.number]);
	});
});

describe('a form changed', () => {
	// Mutation: the first change writing only its own question, so the others are no longer asked.
	it('writes every question on its first change', () => {
		const { doc, edit, view, ids } = database();
		edit.setQuestion(view, ids.number, { required: true });
		const shape = shapeOf(doc, view);
		expect(shape.stored).toBe(true);
		expect(shape.questions.map((q) => [q.field.id, q.required])).toEqual([
			[TITLE, true],
			[ids.text, false],
			[ids.number, true],
			[ids.relation, false]
		]);
	});

	// Mutation: a question kept as one value (two members' changes replacing each other), or moving rewriting the words.
	it('keeps a question worded by one and moved by another at once', () => {
		const { doc, edit, view, ids } = database();
		edit.setQuestion(view, ids.relation, { required: true });
		const peer = new Y.Doc();
		sync(doc, peer);
		new DatabaseEdit(peer).moveQuestion(view, ids.number, null);
		edit.setQuestion(view, ids.number, { label: 'How long?' });
		edit.setQuestion(view, ids.text, { desc: 'A sentence or two' });
		sync(doc, peer);
		for (const one of [doc, peer]) {
			const shape = shapeOf(one, view);
			expect(shape.questions.map((q) => q.field.id)).toEqual([ids.number, TITLE, ids.text, ids.relation]);
			expect(shape.questions[0].label).toBe('How long?');
			expect(shape.questions[2].desc).toBe('A sentence or two');
		}
	});

	// Mutation: a change of the form written in several transactions (several undo steps), or none written to undo.
	it('takes each change back as one step', () => {
		const { doc, edit, view, ids } = database();
		const undo = databaseUndo(doc);
		edit.setFormText(view, 'title', 'Intake');
		edit.setQuestion(view, ids.text, { label: 'Notes?', required: true });
		edit.moveQuestion(view, ids.relation, null);
		edit.removeQuestion(view, ids.number);
		const made = edit.newQuestion(view, 'text', 'Why?') ?? '';
		expect(asked(doc, view)).toEqual([ids.relation, TITLE, ids.text, made]);
		undo.undo();
		expect(asked(doc, view)).toEqual([ids.relation, TITLE, ids.text]);
		expect(readDatabase(doc).properties.some((p) => p.id === made)).toBe(false);
		undo.undo();
		expect(asked(doc, view)).toEqual([ids.relation, TITLE, ids.text, ids.number]);
		undo.undo();
		expect(asked(doc, view)).toEqual([TITLE, ids.text, ids.number, ids.relation]);
		undo.undo();
		expect(shapeOf(doc, view).questions[1]).toMatchObject({ label: '', required: false });
		undo.undo();
		expect(shapeOf(doc, view).title).toBe('');
	});

	// Mutation: a question taken off and added again losing its words, or added in place instead of last.
	it('adds a question back last with its words', () => {
		const { doc, edit, view, ids } = database();
		edit.setQuestion(view, ids.text, { label: 'Notes?' });
		edit.removeQuestion(view, ids.text);
		expect(edit.addQuestion(view, ids.text)).toBe(true);
		expect(asked(doc, view).at(-1)).toBe(ids.text);
		expect(shapeOf(doc, view).questions.at(-1)?.label).toBe('Notes?');
		expect(edit.addQuestion(view, ids.formula)).toBe(false);
		expect(edit.addQuestion(view, ids.text)).toBe(false);
	});

	// Mutation: a view duplicated sharing its form's map with the source (Yjs refuses it), or the copy losing it.
	it('duplicates a view with its form', () => {
		const { doc, edit, view, ids } = database();
		edit.setQuestion(view, ids.text, { label: 'Notes?' });
		const copy = edit.duplicateView(view, 'Copy') ?? '';
		edit.setQuestion(copy, ids.text, { label: 'Changed' });
		expect(shapeOf(doc, view).questions.find((q) => q.field.id === ids.text)?.label).toBe('Notes?');
		expect(shapeOf(doc, copy).questions.find((q) => q.field.id === ids.text)?.label).toBe('Changed');
	});
});

describe('answers', () => {
	const field = (over: Partial<Field>): Field => ({ id: 'p', name: 'P', type: 'text', options: [], ...over });
	const typed = (text: string): Answer => ({ typed: text });

	// Mutation: a line read without the cell's rules (a word taken as a number, a text past its limit written), or a
	// value of a kind the type cannot read taken.
	it('reads each kind into a value and refuses what cannot be one', () => {
		const w = words();
		expect(answerValue(field({ type: 'number' }), typed('12.5'), w)).toEqual({ value: { number: 12.5 } });
		expect(answerValue(field({ type: 'number' }), typed('twelve'), w)).toEqual({ wrong: 'number' });
		expect(answerValue(field({}), typed('x'.repeat(TEXT_MAX + 1)), w)).toEqual({ wrong: 'long' });
		expect(answerValue(field({ id: TITLE, type: 'title' }), typed('  a\nb '), w)).toEqual({ value: { text: '  a b ' } });
		expect(answerValue(field({ type: 'email' }), typed('   '), w)).toEqual({ value: null });
		const select = field({ type: 'select', options: [{ id: 'o1', name: 'One' }] });
		expect(answerValue(select, { value: { options: ['gone', 'o1'] } }, w)).toEqual({ value: { options: ['o1'] } });
		expect(answerValue(select, { value: { options: ['gone'] } }, w)).toEqual({ value: null });
		expect(answerValue(field({ type: 'checkbox' }), { value: { check: true } }, w)).toEqual({ value: { check: true } });
		expect(answerValue(field({ type: 'date' }), { value: { date: '2026-12-26', end: '2026-12-28' } }, w)).toEqual({ value: { date: '2026-12-26', end: '2026-12-28' } });
		expect(answerValue(field({ type: 'person' }), { value: { people: [ALICE] } }, w)).toEqual({ value: { people: [ALICE] } });
		expect(answerValue(field({ type: 'date' }), { value: { text: 'tomorrow' } }, w)).toEqual({ value: null });
		expect(answerValue(field({ type: 'number' }), { value: { number: 3 } }, w)).toEqual({ value: null });
	});

	// Mutation: a required question left empty taken, a required checkbox unticked said as any missing answer, files
	// held not counting as an answer, or the title written among the values.
	it('checks every answer at once', () => {
		const { doc, edit, view, ids } = database();
		const check = edit.newQuestion(view, 'checkbox', 'Agree') ?? '';
		const files = edit.newQuestion(view, 'files', 'Scans') ?? '';
		edit.setQuestion(view, check, { required: true });
		edit.setQuestion(view, files, { required: true });
		edit.setQuestion(view, ids.number, { required: true });
		const shape = shapeOf(doc, view);
		const none = checkAnswers(shape, new Map(), new Map(), words());
		expect([...none.faults]).toEqual([
			[TITLE, 'required'],
			[ids.number, 'required'],
			[check, 'tick'],
			[files, 'required']
		]);
		const answers = new Map<string, Answer>([
			[TITLE, typed('A bug')],
			[ids.number, typed('3')],
			[check, { value: { check: true } }]
		]);
		const ok = checkAnswers(shape, answers, new Map([[files, 1]]), words());
		expect(ok.faults.size).toBe(0);
		expect(ok.title).toBe('A bug');
		expect([...ok.values]).toEqual([
			[ids.number, { number: 3 }],
			[check, { check: true }]
		]);
	});
});

describe('the draft', () => {
	/** A browser's storage as a map. */
	function store(): DraftStore & { map: Map<string, string> } {
		const map = new Map<string, string>();
		return { map, get: (key) => map.get(key) ?? null, set: (key, text) => void (text === null ? map.delete(key) : map.set(key, text)) };
	}

	// Mutation: a draft in no shape thrown on, or an answer of no shape kept.
	it('reads a malformed draft as what it can', () => {
		expect(readDraft('{not json').answers.size).toBe(0);
		const read = readDraft(JSON.stringify({ a: { ok: { t: 'hi' }, bad: { v: { number: 'x' } }, 'no id!': { t: 'x' } }, f: { p: 2, q: -1 } }));
		expect([...read.answers]).toEqual([['ok', { typed: 'hi' }]]);
		expect([...read.files]).toEqual([['p', 2]]);
		expect(writeDraft({ answers: new Map(), files: new Map() })).toBeNull();
	});

	// Mutation: answers not kept over a reload, files claimed kept, a reload's dropped files not said, *Clear* or a row
	// taken leaving the draft behind.
	it('keeps the answers over a reload, drops the files and says so, and goes once cleared or taken', () => {
		const kept = store();
		const one = new FormFill('k', kept);
		one.answer('a', { typed: 'Hello' });
		one.answer('b', { value: { check: true } });
		one.addFiles('f', [new File(['x'], 'scan.png'), new File(['y'], 'two.png')]);
		const two = new FormFill('k', kept);
		expect([...two.draft.answers]).toEqual([
			['a', { typed: 'Hello' }],
			['b', { value: { check: true } }]
		]);
		expect(two.held.size).toBe(0);
		expect([...two.dropped]).toEqual([['f', 2]]);
		two.clear();
		expect(kept.map.has('k')).toBe(false);
		two.answer('a', { typed: 'Again' });
		two.send('row-1');
		expect(kept.map.has('k')).toBe(true);
		two.taken();
		expect(kept.map.has('k')).toBe(false);
		expect(two.done).toBe('row-1');
	});

	// Mutation: answers changed after a refusal still read as unchanged, so *Try again* would send the old ones.
	it('tells answers changed since they were sent', () => {
		const fill = new FormFill('k', store());
		fill.answer('a', { typed: 'One' });
		fill.send('row-1');
		expect(fill.unchanged()).toBe(true);
		fill.answer('a', { typed: 'Two' });
		expect(fill.unchanged()).toBe(false);
	});
});
