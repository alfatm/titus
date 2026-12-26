/**
 * A row's values in its own document (D-052): read as the server's copy reads them, a peer's change observed, written
 * as one local step of the row's page that its own undo takes back, refused where the server would refuse. Each test
 * names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { LOCAL } from '#lib/editor/model/page';
import { observeRowValues, readRowValues, writeRowValue } from './row-doc';
import { ALICE, BOB, prop, unknownRows } from './test-rows';
import { TEXT_MAX, VALUES_MAX, VALUE_OPTIONS_MAX } from './types';
import type { Field, Value } from './types';

/** A row's document holding `values` as a peer wrote them. */
function rowDoc(values: Record<string, unknown> = {}): Y.Doc {
	const doc = new Y.Doc();
	const root = doc.getMap<unknown>('values');
	doc.transact(() => {
		for (const [key, value] of Object.entries(values)) root.set(key, value);
	}, 'peer');
	return doc;
}

const raw = (doc: Y.Doc, key: string): unknown => doc.getMap<unknown>('values').get(key);

describe('readRowValues', () => {
	// Mutation: a value the shape does not allow read as one (a text past its limit, two kinds at once, an id that is
	// none, a value under the title's id), where the server's copy leaves it out.
	it('reads each kind and leaves out what the shape does not allow', () => {
		const doc = rowDoc({
			t: { text: 'a' },
			n: { number: 2.5 },
			c: { check: true },
			o: { options: ['x', 'y'] },
			d: { date: '2026-12-25', end: '2026-12-26T10:00' },
			p: { people: [ALICE] },
			long: { text: 'a'.repeat(TEXT_MAX + 1) },
			two: { text: 'a', number: 1 },
			'bad id': { text: 'a' },
			title: { text: 'a' },
			empty: { text: '' }
		});
		expect(Object.fromEntries(readRowValues(doc))).toEqual({
			t: { text: 'a' },
			n: { number: 2.5 },
			c: { check: true },
			o: { options: ['x', 'y'] },
			d: { date: '2026-12-25', end: '2026-12-26T10:00' },
			p: { people: [ALICE] }
		});
	});
});

describe('observeRowValues', () => {
	// Mutation: the observer deaf to a peer's change (a value set by another member never shown), or called for a change
	// of the row's text that touched no value.
	it("is called once for a peer's change of the values, never for the text", () => {
		const doc = rowDoc();
		let calls = 0;
		const stop = observeRowValues(doc, () => calls++);
		const peer = new Y.Doc();
		peer.getMap<unknown>('values').set('t', { text: 'from Bob' });
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');
		expect(calls).toBe(1);
		expect(readRowValues(doc).get('t')).toEqual({ text: 'from Bob' });
		doc.getText('title').insert(0, 'Title');
		expect(calls).toBe(1);
		stop();
		doc.getMap<unknown>('values').set('t', { text: 'later' });
		expect(calls).toBe(1);
	});
});

describe('writeRowValue', () => {
	const text: Field = prop('t', 'text');

	// Mutation: a kind written in another form than the shape's (an extra key kept, a date's `end: undefined` stored),
	// or a clear leaving an empty entry behind.
	it('writes each kind as the shape stores it, and a clear removes the entry', () => {
		const doc = rowDoc();
		const cases: Array<[Field, Value]> = [
			[text, { text: 'hello' }],
			[prop('n', 'number'), { number: 3 }],
			[prop('c', 'checkbox'), { check: true }],
			[prop('s', 'select', { options: [{ id: 'x', name: 'X' }] }), { options: ['x'] }],
			[prop('d', 'date'), { date: '2026-12-25' }],
			[prop('p', 'person'), { people: [ALICE, BOB] }],
			[prop('r', 'relation', { target: ALICE }), { rows: [ALICE, BOB] }],
			[prop('u', 'url'), { text: 'example.com' }]
		];
		for (const [field, value] of cases) {
			expect(writeRowValue(doc, field, value, LOCAL, unknownRows)).toBe(true);
			expect(raw(doc, field.id)).toEqual(value);
		}
		expect(writeRowValue(doc, text, null, LOCAL, unknownRows)).toBe(true);
		expect(doc.getMap<unknown>('values').has('t')).toBe(false);
	});

	// Mutation: the write not under the origin handed (the page's undo would not see it), split into two transactions,
	// or a value already so written again (a step in the history that changes nothing).
	it('is one transaction under its origin, and a value already so writes nothing', () => {
		const doc = rowDoc({ t: { text: 'same' } });
		const origins: unknown[] = [];
		doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
		expect(writeRowValue(doc, text, { text: 'same' }, LOCAL, unknownRows)).toBe(true);
		expect(writeRowValue(doc, prop('x', 'text'), null, LOCAL, unknownRows)).toBe(true);
		expect(origins).toEqual([]);
		expect(writeRowValue(doc, text, { text: 'new' }, LOCAL, unknownRows)).toBe(true);
		expect(origins).toEqual([LOCAL]);
	});

	// Mutation: the deleted options a multi-select keeps unseen dropped by a write (an undo of the option's deletion
	// would find them gone), i.e. `toStore` skipped.
	it("keeps a multi-select's options the property no longer shows", () => {
		const tags = prop('m', 'multi_select', { options: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
		const doc = rowDoc({ m: { options: ['a', 'gone'] } });
		expect(writeRowValue(doc, tags, { options: ['b'] }, LOCAL, unknownRows)).toBe(true);
		expect(raw(doc, 'm')).toEqual({ options: ['b', 'gone'] });
		expect(writeRowValue(doc, tags, null, LOCAL, unknownRows)).toBe(true);
		expect(raw(doc, 'm')).toEqual({ options: ['gone'] });
	});

	// Mutation: a value past a limit of the shape written (the server's copy would leave it out), the title or a
	// computed type written as a value, or a refusal that writes anyway.
	it('refuses what the shape does not allow, writing nothing', () => {
		const doc = rowDoc({ t: { text: 'kept' } });
		let writes = 0;
		doc.on('update', () => writes++);
		expect(writeRowValue(doc, text, { text: 'a'.repeat(TEXT_MAX + 1) }, LOCAL, unknownRows)).toBe(false);
		const many = Array.from({ length: VALUE_OPTIONS_MAX + 1 }, (_, i) => `o${i}`);
		expect(writeRowValue(doc, prop('m', 'multi_select'), { options: many }, LOCAL, unknownRows)).toBe(false);
		expect(writeRowValue(doc, prop('d', 'date'), { date: '2026-02-30' }, LOCAL, unknownRows)).toBe(false);
		expect(writeRowValue(doc, { id: 'title', name: '', type: 'title', options: [] }, { text: 'T' }, LOCAL, unknownRows)).toBe(false);
		expect(writeRowValue(doc, prop('ca', 'created_at'), { text: 'x' }, LOCAL, unknownRows)).toBe(false);
		expect(writes).toBe(0);
		expect(raw(doc, 't')).toEqual({ text: 'kept' });
	});

	// Mutation: the limit of values counted wrong (a row taken past `VALUES_MAX`, or one at the limit refused a change
	// of a value it holds or a clear), or entries the copy does not carry counted.
	it(`refuses a value added past ${VALUES_MAX} in the row, and still takes a change or a clear`, () => {
		const full: Record<string, unknown> = { junk: { text: '' } };
		for (let i = 0; i < VALUES_MAX; i++) full[`p${i}`] = { number: i };
		const doc = rowDoc(full);
		expect(writeRowValue(doc, prop('new', 'number'), { number: 1 }, LOCAL, unknownRows)).toBe(false);
		expect(raw(doc, 'new')).toBeUndefined();
		expect(writeRowValue(doc, prop('p0', 'number'), { number: 9 }, LOCAL, unknownRows)).toBe(true);
		expect(writeRowValue(doc, prop('p1', 'number'), null, LOCAL, unknownRows)).toBe(true);
		expect(writeRowValue(doc, prop('new', 'number'), { number: 1 }, LOCAL, unknownRows)).toBe(true);
		expect(readRowValues(doc).size).toBe(VALUES_MAX);
	});

	// Mutation: the write made under no origin or another's, so the document's own undo of this member's steps cannot
	// take it back, or takes back a peer's value with it.
	it("is taken back by the document's own undo, a peer's value left", () => {
		const doc = rowDoc();
		const undo = new Y.UndoManager([doc.getMap('values')], { trackedOrigins: new Set<unknown>([LOCAL]), captureTimeout: 0 });
		writeRowValue(doc, text, { text: 'mine' }, LOCAL, unknownRows);
		doc.transact(() => doc.getMap<unknown>('values').set('b', { text: 'peer' }), 'remote');
		writeRowValue(doc, text, { text: 'mine again' }, LOCAL, unknownRows);
		undo.undo();
		expect(raw(doc, 't')).toEqual({ text: 'mine' });
		undo.undo();
		expect(raw(doc, 't')).toBeUndefined();
		expect(raw(doc, 'b')).toEqual({ text: 'peer' });
	});
});

describe('the other side of a relation', () => {
	// Mutation: a value written under the other side of a relation, which holds none (D-055): it would read as its
	// value nowhere and stay in the row unseen.
	it('is never written', () => {
		const doc = rowDoc();
		const mirror = prop('m', 'relation', { target: ALICE, mirror: 'rel' });
		expect(writeRowValue(doc, mirror, { rows: [BOB] }, LOCAL, unknownRows)).toBe(false);
		expect(doc.getMap<unknown>('values').has('m')).toBe(false);
	});
});

describe('a relation', () => {
	// Mutation: the related rows not passed on to `toStore`, so a row taken off a relation on a row's page is put back
	// as unseen; a related row in the trash dropped by the pick.
	it('takes a row off, and keeps one in the trash', () => {
		const doc = rowDoc({ rel: { rows: [ALICE, BOB] } });
		const rel = prop('rel', 'relation', { target: 'db' });
		const related = (_target: string, id: string) => (id === ALICE ? { title: 'A', icon: null } : null);
		expect(writeRowValue(doc, rel, null, LOCAL, related)).toBe(true);
		expect(raw(doc, 'rel')).toEqual({ rows: [BOB] });
		const both = rowDoc({ rel: { rows: [ALICE, BOB] } });
		const known = (_target: string, id: string) => ({ title: id, icon: null });
		expect(writeRowValue(both, rel, { rows: [BOB] }, LOCAL, known)).toBe(true);
		expect(raw(both, 'rel')).toEqual({ rows: [BOB] });
	});
});
