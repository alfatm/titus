/**
 * Buttons (D-071): the shape read, each fault in words' place, every kind of set worked out, `{{…}}`, a formula's
 * result, the rows a filter names, a question between two steps, two members editing at once, a copy. Each test names
 * the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { ButtonEdit, PRESS_ASK, STEPS, STEPS_MAX, buttonDatabases, buttonFault, planPress, templateToStored, templateToTyped } from './buttons';
import type { Press, PressRefused, PressWorld } from './buttons';
import { DatabaseEdit } from './edit';
import { readDatabase } from './read';
import { ALICE, BOB, row, words } from './test-rows';
import type { Database, RelatedState, Row, Value } from './types';

const OWN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LOG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GONE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const R1 = '11111111-0000-4000-8000-000000000001';
const R2 = '11111111-0000-4000-8000-000000000002';
const L1 = '22222222-0000-4000-8000-000000000001';
const L2 = '22222222-0000-4000-8000-000000000002';
const MADE = '33333333-0000-4000-8000-000000000001';
const NAMES = { todo: 'Not started', doing: 'In progress', done: 'Done' };

interface Fixture {
	doc: Y.Doc;
	log: Y.Doc;
	edit: DatabaseEdit;
	buttons: ButtonEdit;
	ids: Record<string, string>;
	logIds: Record<string, string>;
	done: string;
	todo: string;
	button: string;
}

/** A database of tasks with a button, related to a database of log entries. */
function fresh(): Fixture {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const ids: Record<string, string> = {};
	ids.status = edit.addProperty({ type: 'status', name: 'Status', statusNames: NAMES }) ?? '';
	for (const [key, type] of [
		['check', 'checkbox'],
		['num', 'number'],
		['tags', 'multi_select'],
		['who', 'person'],
		['text', 'text'],
		['date', 'date'],
		['other', 'text']
	] as const)
		ids[key] = edit.addProperty({ type, name: key }) ?? '';
	ids.log = edit.addRelation({ target: LOG, name: 'Log' }) ?? '';
	ids.self = edit.addRelation({ target: OWN, name: 'Self' }) ?? '';
	ids.urgent = edit.addOption(ids.tags, 'Urgent') ?? '';
	ids.later = edit.addOption(ids.tags, 'Later') ?? '';
	const button = edit.addProperty({ type: 'button', name: 'Close' }) ?? '';
	const log = new Y.Doc();
	const logEdit = new DatabaseEdit(log);
	const logIds: Record<string, string> = {};
	logIds.note = logEdit.addProperty({ type: 'text', name: 'Note' }) ?? '';
	logIds.task = logEdit.addRelation({ target: OWN, name: 'Task' }) ?? '';
	logIds.kind = logEdit.addProperty({ type: 'select', name: 'Kind' }) ?? '';
	logIds.closed = logEdit.addOption(logIds.kind, 'Closed') ?? '';
	const options = readDatabase(doc).properties[0].options;
	return { doc, log, edit, buttons: new ButtonEdit(doc), ids, logIds, todo: options[0].id, done: options[2].id, button };
}

function own(f: Fixture): Database {
	return readDatabase(f.doc);
}

function buttonOf(f: Fixture): NonNullable<Database['properties'][number]['button']> {
	const b = own(f).properties.find((p) => p.id === f.button)?.button;
	if (b === undefined) throw new Error('no button');
	return b;
}

/** The world of a press of the row `pressed`, the log's rows `logRows`, the log standing as `logState`. */
function world(f: Fixture, pressed: Row, more: { rows?: Row[]; logRows?: Row[]; logState?: RelatedState | 'ready' } = {}): PressWorld {
	const database = own(f);
	const log = readDatabase(f.log);
	const state = more.logState ?? 'ready';
	let n = 0;
	return {
		id: OWN,
		database,
		seen: database,
		other: (db) => (db === LOG ? (state === 'ready' ? log : state) : db === OWN ? database : 'gone'),
		row: pressed,
		rows: (db) => (db === OWN ? (more.rows ?? [pressed]) : db === LOG && state === 'ready' ? (more.logRows ?? []) : undefined),
		automations: [],
		acted: { actor: ALICE, today: '2026-12-26', now: '2026-12-26T14:30' },
		words: words(),
		newRow: () => (n++ === 0 ? MADE : `33333333-0000-4000-8000-00000000000${n}`)
	};
}

function press(f: Fixture, pressed: Row, more: Parameters<typeof world>[2] = {}): Press {
	const out = planPress(buttonOf(f), world(f, pressed, more));
	if ('fault' in out) throw new Error(`refused at ${out.step}: ${JSON.stringify(out.fault)}`);
	return out;
}

function refused(f: Fixture, pressed: Row, more: Parameters<typeof world>[2] = {}): PressRefused {
	const out = planPress(buttonOf(f), world(f, pressed, more));
	if (!('fault' in out)) throw new Error('pressed');
	return out;
}

/** The writes of part `i` as `[row, prop, value]`. */
function writes(p: Press, i = 0): Array<[string, string, Value | null]> {
	return (p.parts[i]?.writes ?? []).map((w) => [w.row, w.field.id, w.value]);
}

function edit(f: Fixture): string {
	return f.buttons.addStep(f.button, { kind: 'edit' }) ?? '';
}

describe('reading', () => {
	// Mutation: the steps read in the order written rather than by `pos`, the label or colour dropped, a step of no kind kept.
	it('reads the label, the colour and the steps in their order, skipping a step of no kind', () => {
		const f = fresh();
		f.buttons.setLabel(f.button, '  Close it ');
		f.buttons.setColor(f.button, 'green');
		const ask = f.buttons.addStep(f.button, { kind: 'ask', text: 'Sure?' }) ?? '';
		const first = edit(f);
		f.buttons.moveStep(f.button, first, null);
		const entry = f.doc.getMap<Y.Map<unknown>>('props').get(f.button);
		const steps = entry?.get(STEPS) as Y.Map<unknown>;
		f.doc.transact(() => {
			const odd = new Y.Map<unknown>();
			steps.set('odd', odd);
			odd.set('kind', 'explode');
			odd.set('pos', 'zz');
		});
		const b = buttonOf(f);
		expect(b.label).toBe('Close it');
		expect(b.color).toBe('green');
		expect(b.steps.map((s) => s.id)).toEqual([first, ask]);
		expect(b.steps[1]).toMatchObject({ kind: 'ask', text: 'Sure?', ok: '', cancel: '' });
	});

	// Mutation: `STEPS_MAX` not kept by the edit, or a deleted step still read.
	it('keeps at most twenty steps, and a deleted step reads as gone', () => {
		const f = fresh();
		for (let i = 0; i < STEPS_MAX; i++) f.buttons.addStep(f.button, { kind: 'ask' });
		expect(f.buttons.addStep(f.button, { kind: 'ask' })).toBeNull();
		const first = buttonOf(f).steps[0].id;
		f.buttons.deleteStep(f.button, first);
		expect(buttonOf(f).steps.map((s) => s.id)).not.toContain(first);
		expect(buttonOf(f).steps).toHaveLength(STEPS_MAX - 1);
	});

	// Mutation: a set in no shape dropped (it would then do nothing unsaid) rather than read as at fault.
	it('reads a set in no shape as at fault, naming its property', () => {
		const f = fresh();
		const step = edit(f);
		const sets = (f.doc.getMap<Y.Map<unknown>>('props').get(f.button)?.get(STEPS) as Y.Map<Y.Map<unknown>>).get(step)?.get('sets') as Y.Map<unknown>;
		f.doc.transact(() => sets.set(f.ids.num, { plus: 'a lot' }));
		expect(buttonFault(buttonOf(f), world(f, row(R1)), words())).toEqual({ step: 0, fault: { why: 'retyped', prop: f.ids.num } });
	});
});

describe('faults', () => {
	// Mutation: any one of the faults not found, or a fault found where none is.
	it('says each fault: a property, an option, a database gone, in the trash, a step gone, a relation gone', () => {
		const f = fresh();
		const step = edit(f);
		f.buttons.setStepSet(f.button, step, f.ids.status, { value: { options: [f.done] } });
		const w = (): ReturnType<typeof buttonFault> => buttonFault(buttonOf(f), world(f, row(R1)), words());
		expect(w()).toBeNull();
		f.edit.deleteOption(f.ids.status, f.done);
		expect(w()).toEqual({ step: 0, fault: { why: 'option', prop: f.ids.status } });
		f.edit.deleteProperty(f.ids.status);
		expect(w()).toEqual({ step: 0, fault: { why: 'gone', prop: f.ids.status } });
		f.buttons.setStepSet(f.button, step, f.ids.status, null);
		const add = f.buttons.addStep(f.button, { kind: 'add', db: GONE }) ?? '';
		expect(w()).toEqual({ step: 1, fault: { why: 'database' } });
		f.buttons.setStep(f.button, add, { kind: 'add', db: LOG });
		expect(buttonFault(buttonOf(f), world(f, row(R1), { logState: 'trashed' }), words())).toEqual({ step: 1, fault: { why: 'trashed' } });
		const open = f.buttons.addStep(f.button, { kind: 'open', target: { of: 'made', step: add } }) ?? '';
		expect(w()).toBeNull();
		f.buttons.moveStep(f.button, open, null);
		expect(w()).toEqual({ step: 0, fault: { why: 'step' } });
		f.buttons.deleteStep(f.button, open);
		f.buttons.setStep(f.button, step, { kind: 'edit', target: { of: 'rel', prop: f.ids.log } });
		expect(w()).toBeNull();
		f.edit.deleteProperty(f.ids.log);
		expect(w()).toEqual({ step: 0, fault: { why: 'relation' } });
	});

	// Mutation: a set allowed that its type does not take (the title of the other side, `+n` on a text, `mode` on a select).
	it('refuses what a type does not take', () => {
		const f = fresh();
		const step = edit(f);
		const fault = (): ReturnType<typeof buttonFault> => buttonFault(buttonOf(f), world(f, row(R1)), words());
		f.buttons.setStepSet(f.button, step, f.ids.text, { plus: 1 });
		expect(fault()?.fault).toEqual({ why: 'retyped', prop: f.ids.text });
		f.buttons.setStepSet(f.button, step, f.ids.text, null);
		f.buttons.setStepSet(f.button, step, f.ids.status, { value: { options: [f.done] }, mode: 'add' });
		expect(fault()?.fault).toEqual({ why: 'retyped', prop: f.ids.status });
		f.buttons.setStepSet(f.button, step, f.ids.status, null);
		f.buttons.setStepSet(f.button, step, f.ids.log, { self: true });
		expect(fault()?.fault).toEqual({ why: 'retyped', prop: f.ids.log });
		f.buttons.setStepSet(f.button, step, f.ids.log, null);
		f.buttons.setStepSet(f.button, step, f.ids.self, { self: true });
		f.buttons.setStepSet(f.button, step, f.ids.text, { value: { text: 'by {{#nothing}}' } });
		expect(fault()?.fault).toEqual({ why: 'gone', prop: 'nothing' });
	});

	// Mutation: a formula that does not read, or whose result does not fit, taken as acting.
	it('says a formula that does not read, and one whose result does not fit', () => {
		const f = fresh();
		const step = edit(f);
		const fault = (): ReturnType<typeof buttonFault> => buttonFault(buttonOf(f), world(f, row(R1)), words());
		f.buttons.setStepSet(f.button, step, f.ids.num, { formula: '1 +' });
		expect(fault()?.fault).toEqual({ why: 'formula' });
		f.buttons.setStepSet(f.button, step, f.ids.num, { formula: '"text"' });
		expect(fault()?.fault).toEqual({ why: 'retyped', prop: f.ids.num });
		f.buttons.setStepSet(f.button, step, f.ids.num, { formula: `prop("#${f.ids.num}") * 2` });
		expect(fault()).toBeNull();
	});

	// Mutation: an address of another scheme (`javascript:`) let through.
	it('opens http(s) and mailto alone', () => {
		const f = fresh();
		f.buttons.addStep(f.button, { kind: 'open', target: { of: 'url', url: 'javascript:alert(1)' } });
		expect(buttonFault(buttonOf(f), world(f, row(R1)), words())?.fault).toEqual({ why: 'url' });
	});
});

describe('a press worked out', () => {
	// Mutation: any kind of set worked out wrong: options, a list's modes, `+n`, a flip, *Now*, *Today*, whoever pressed, a copy, clearing.
	it('works out each kind of set over the pressed row', () => {
		const f = fresh();
		const step = edit(f);
		const set = (prop: string, to: Parameters<ButtonEdit['setStepSet']>[3]): void => void f.buttons.setStepSet(f.button, step, prop, to);
		set(f.ids.status, { value: { options: [f.done] } });
		set(f.ids.num, { plus: -2 });
		set(f.ids.check, { flip: true });
		set(f.ids.date, { now: true });
		set(f.ids.who, { actor: true });
		set(f.ids.tags, { value: { options: [f.ids.urgent, f.ids.later] }, mode: 'toggle' });
		set(f.ids.other, { copy: f.ids.text });
		set(f.ids.self, { self: true, mode: 'add' });
		const pressed = row(R1, { [f.ids.num]: { number: 5 }, [f.ids.check]: { check: true }, [f.ids.tags]: { options: [f.ids.urgent] }, [f.ids.text]: { text: 'hello' } });
		const p = press(f, pressed);
		expect(new Map(writes(p).map(([, prop, v]) => [prop, v]))).toEqual(
			new Map<string, Value | null>([
				[f.ids.status, { options: [f.done] }],
				[f.ids.check, null],
				[f.ids.num, { number: 3 }],
				[f.ids.tags, { options: [f.ids.later] }],
				[f.ids.who, { people: [ALICE] }],
				[f.ids.date, { date: '2026-12-26T14:30' }],
				[f.ids.other, { text: 'hello' }],
				[f.ids.self, { rows: [R1] }]
			])
		);
		expect(p.changes).toBe(1);
	});

	// Mutation: `{{…}}` not replaced, replaced by the name rather than the row's value, or stored by name.
	it('fills `{{Property}}` with the pressed row’s value, stored by id', () => {
		const f = fresh();
		const fields = own(f).properties;
		const stored = templateToStored('Closed: {{text}} ({{Status}})', [{ id: 'title', name: 'Name', type: 'title', options: [] }, ...fields]);
		expect(stored).toEqual({ text: `Closed: {{#${f.ids.text}}} ({{#${f.ids.status}}})` });
		if (!('text' in stored)) return;
		expect(templateToTyped(stored.text, fields)).toBe('Closed: {{text}} ({{Status}})');
		expect(templateToStored('{{nobody}}', fields)).toEqual({ fault: 'nobody' });
		const step = edit(f);
		f.buttons.setStepSet(f.button, step, f.ids.other, { value: { text: stored.text } });
		const p = press(f, row(R1, { [f.ids.text]: { text: 'fix' }, [f.ids.status]: { options: [f.todo] } }));
		expect(writes(p)).toEqual([[R1, f.ids.other, { text: 'Closed: fix (Not started)' }]]);
	});

	// Mutation: a formula's result not written, written over the wrong row, or worked out over no row.
	it('writes a formula’s result over the pressed row', () => {
		const f = fresh();
		const step = edit(f);
		f.buttons.setStepSet(f.button, step, f.ids.num, { formula: `prop("#${f.ids.num}") * 10` });
		expect(writes(press(f, row(R1, { [f.ids.num]: { number: 4 } })))).toEqual([[R1, f.ids.num, { number: 40 }]]);
	});

	// Mutation: the filter ignored (every row changed), applied to the wrong database, or the rows a relation names mixed up.
	it('changes the rows a filter passes, and the rows a relation names', () => {
		const f = fresh();
		const step = edit(f);
		f.buttons.setStep(f.button, step, { kind: 'edit', target: { of: 'db', db: null, filter: { op: 'and', items: [{ prop: f.ids.check, is: 'checked' }] } } });
		f.buttons.setStepSet(f.button, step, f.ids.num, { value: { number: 1 } });
		const rows = [row(R1, { [f.ids.check]: { check: true } }), row(R2)];
		expect(writes(press(f, rows[1], { rows }))).toEqual([[R1, f.ids.num, { number: 1 }]]);
		const rel = edit(f);
		f.buttons.setStep(f.button, rel, { kind: 'edit', target: { of: 'rel', prop: f.ids.log } });
		f.buttons.setStepSet(f.button, rel, f.logIds.note, { value: { text: 'seen' } });
		const logRows = [row(L1), row(L2)];
		const pressed = row(R2, { [f.ids.log]: { rows: [L2] } });
		expect(writes(press(f, pressed, { rows: [rows[0], pressed], logRows }))).toEqual([
			[R1, f.ids.num, { number: 1 }],
			[L2, f.logIds.note, { text: 'seen' }]
		]);
	});

	// Mutation: a made row's values written as cells after it, the row a step made not named in a relation, or rows made counted as changed.
	it('makes a row with its values, and names it in a relation of the pressed row', () => {
		const f = fresh();
		const add = f.buttons.addStep(f.button, { kind: 'add', db: LOG }) ?? '';
		f.buttons.setStepSet(f.button, add, 'title', { value: { text: 'Closed {{#' + f.ids.text + '}}' } });
		f.buttons.setStepSet(f.button, add, f.logIds.task, { self: true });
		f.buttons.setStepSet(f.button, add, f.logIds.kind, { value: { options: [f.logIds.closed] } });
		const link = edit(f);
		f.buttons.setStepSet(f.button, link, f.ids.log, { made: add, mode: 'add' });
		f.buttons.addStep(f.button, { kind: 'open', target: { of: 'made', step: add } });
		const p = press(f, row(R1, { [f.ids.text]: { text: 'bug' } }));
		expect(p.parts[0].made).toEqual([
			{ step: add, db: LOG, id: MADE, title: 'Closed bug', values: new Map<string, Value>([[f.logIds.task, { rows: [R1] }], [f.logIds.kind, { options: [f.logIds.closed] }]]) }
		]);
		expect(writes(p)).toEqual([[R1, f.ids.log, { rows: [MADE] }]]);
		expect(p.parts[0].opens).toEqual([{ row: MADE, db: LOG, page: false }]);
		expect(p.changes).toBe(1);
	});

	// Mutation: the steps after a question in the same part as those before it (one undo step for both), or the question's `{{…}}` not filled.
	it('splits the press at each question', () => {
		const f = fresh();
		const first = edit(f);
		f.buttons.setStepSet(f.button, first, f.ids.check, { value: { check: true } });
		f.buttons.addStep(f.button, { kind: 'ask', text: 'Close {{#' + f.ids.text + '}}?', ok: 'Close' });
		const second = edit(f);
		f.buttons.setStepSet(f.button, second, f.ids.num, { plus: 1 });
		const p = press(f, row(R1, { [f.ids.text]: { text: 'bug' } }));
		expect(p.asks).toEqual([{ step: 1, text: 'Close bug?', ok: 'Close', cancel: '' }]);
		expect(writes(p, 0)).toEqual([[R1, f.ids.check, { check: true }]]);
		expect(writes(p, 1)).toEqual([[R1, f.ids.num, { number: 1 }]]);
	});

	// Mutation: a step's later write not standing over an earlier one's, or each step reading the row as read rather than as left.
	it('works each step over what the steps before it left', () => {
		const f = fresh();
		for (let i = 0; i < 2; i++) f.buttons.setStepSet(f.button, edit(f), f.ids.num, { plus: 1 });
		expect(writes(press(f, row(R1, { [f.ids.num]: { number: 1 } })))).toEqual([[R1, f.ids.num, { number: 3 }]]);
	});

	// Mutation: a database that cannot be read pressed over (half the steps done) rather than the press refused whole.
	it('refuses the whole press when a database it needs cannot be read', () => {
		const f = fresh();
		f.buttons.setStepSet(f.button, edit(f), f.ids.check, { value: { check: true } });
		f.buttons.addStep(f.button, { kind: 'add', db: LOG });
		expect(refused(f, row(R1), { logState: 'reading' })).toEqual({ step: 1, fault: { why: 'unread' } });
	});

	// Mutation: changes not counted by distinct rows, so the question past fifty would not be asked.
	it('counts the rows it changes', () => {
		const f = fresh();
		const step = edit(f);
		f.buttons.setStep(f.button, step, { kind: 'edit', target: { of: 'db', db: null, filter: null } });
		f.buttons.setStepSet(f.button, step, f.ids.check, { flip: true });
		const rows = Array.from({ length: PRESS_ASK + 1 }, (_, i) => row(`44444444-0000-4000-8000-${String(i).padStart(12, '0')}`));
		expect(press(f, rows[0], { rows }).changes).toBe(PRESS_ASK + 1);
	});
});

describe('editing', () => {
	// Mutation: sets kept as one value, so a second member's set of another property replaces the first's.
	it('keeps both members’ sets of one step, and both members’ steps', () => {
		const a = fresh();
		const b = new Y.Doc();
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
		const step = edit(a);
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
		const theirs = new ButtonEdit(b);
		a.buttons.setStepSet(a.button, step, a.ids.check, { value: { check: true } });
		theirs.setStepSet(a.button, step, a.ids.num, { plus: 1 });
		theirs.addStep(a.button, { kind: 'ask' });
		a.buttons.addStep(a.button, { kind: 'ask' });
		Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b));
		const read = buttonOf(a);
		expect(read.steps).toHaveLength(3);
		const first = read.steps[0];
		expect(first.kind === 'edit' ? first.sets.map((s) => s.prop).sort() : []).toEqual([a.ids.check, a.ids.num].sort());
	});

	// Mutation: a step's settings written when unchanged (an empty undo step), or a type changed to or from a button.
	it('writes nothing for no change, and changes no type to or from a button', () => {
		const f = fresh();
		const step = f.buttons.addStep(f.button, { kind: 'ask', text: 'Sure?' }) ?? '';
		expect(f.buttons.setStep(f.button, step, { kind: 'ask', text: 'Sure?' })).toBe(false);
		expect(f.edit.setType(f.button, 'text')).toBe(false);
		expect(f.edit.setType(f.ids.text, 'button')).toBe(false);
	});

	// Mutation: a duplicate sharing the original's steps map (a write into one showing in both) or losing its steps.
	it('copies the steps with the property, apart from the original', () => {
		const f = fresh();
		f.buttons.setLabel(f.button, 'Go');
		f.buttons.setStepSet(f.button, edit(f), f.ids.check, { flip: true });
		const copy = f.edit.duplicateProperty(f.button, 'Close 2') ?? '';
		const read = own(f).properties.find((p) => p.id === copy)?.button;
		expect(read?.label).toBe('Go');
		expect(read?.steps).toHaveLength(1);
		f.buttons.addStep(copy, { kind: 'ask' });
		expect(buttonOf(f).steps).toHaveLength(1);
	});

	// Mutation: a copy of the database naming the original rather than itself, where a step names this database.
	it('names this database by no id, so a copy of it names its own', () => {
		const f = fresh();
		f.buttons.addStep(f.button, { kind: 'add' });
		f.buttons.addStep(f.button, { kind: 'add', db: LOG });
		const b = buttonOf(f);
		expect(b.steps.map((s) => (s.kind === 'add' ? s.db : undefined))).toEqual([null, LOG]);
		expect(buttonDatabases(own(f), OWN)).toEqual([LOG]);
	});

	// Mutation: whoever pressed written for nobody (an empty member id) rather than nothing written.
	it('writes whoever pressed only when someone is known', () => {
		const f = fresh();
		f.buttons.setStepSet(f.button, edit(f), f.ids.who, { actor: true });
		const w = world(f, row(R1));
		const out = planPress(buttonOf(f), { ...w, acted: { ...w.acted, actor: '' } });
		expect('parts' in out ? out.parts[0].writes : null).toEqual([]);
		expect(BOB).not.toBe(ALICE);
	});
});
