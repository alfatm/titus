/**
 * Applying a whole-string edit to a `Y.Text` as the smallest change that fits: the mutations these tests catch
 * are "rewrite the whole string" (which erases whatever a second person typed at another place) and an
 * equal-check running backwards (a no-op write per keystroke, or a missed update).
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { applyStringDiff } from './text-diff';

/** Sets a starting content in its own transaction. */
function starting(doc: Y.Doc, name: string, value: string): Y.Text {
	const ytext = doc.getText(name);
	doc.transact(() => ytext.insert(0, value));
	return ytext;
}

describe('applyStringDiff', () => {
	it('inserts in the middle without touching the rest', () => {
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'hello world');
		let transactions = 0;
		doc.on('afterTransaction', () => transactions++);
		doc.transact(() => applyStringDiff(ytext, 'hello bright world'));
		expect(ytext.toString()).toBe('hello bright world');
		expect(transactions).toBe(1);
	});

	it('deletes the middle when the new string drops it', () => {
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'hello bright world');
		doc.transact(() => applyStringDiff(ytext, 'hello world'));
		expect(ytext.toString()).toBe('hello world');
	});

	it('replaces when nothing is common', () => {
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'abc');
		doc.transact(() => applyStringDiff(ytext, 'xyz'));
		expect(ytext.toString()).toBe('xyz');
	});

	it('opens no transaction when the string is equal', () => {
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'same');
		let transactions = 0;
		doc.on('afterTransaction', () => transactions++);
		doc.transact(() => applyStringDiff(ytext, 'same'));
		expect(transactions).toBe(1); // the caller's empty transaction only
		applyStringDiff(ytext, 'same'); // and outside a transaction: still no work
		expect(transactions).toBe(1);
	});

	it('keeps two people typing at different places of one block', () => {
		const a = new Y.Doc();
		const b = new Y.Doc();
		starting(a, 'html', 'hello world');
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

		// each side edits its own copy, then they exchange updates both ways
		docDiff(a, 'html', 'hello big world');
		docDiff(b, 'html', 'hello world!');
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
		Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));

		expect(a.getText('html').toString()).toBe('hello big world!');
		expect(b.getText('html').toString()).toBe('hello big world!');
	});

	it('applies a string edit around an embed a peer put into the same text', () => {
		// a `Y.Text` counts an embed in its indexes while `toString()` skips it: the mutation is applying
		// the string-indexed diff unmapped, which gives 'hell!o' here
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'hello');
		doc.transact(() => ytext.insertEmbed(2, { x: 1 }));
		doc.transact(() => applyStringDiff(ytext, 'hello!'));
		expect(ytext.toString()).toBe('hello!');
	});

	it('deletes text around an embed without cutting it or misplacing the insert', () => {
		// here the change is at the very end, so the mapped insert must land after the embed too — an
		// unmapped string index of 11 in a 12-long `Y.Text` puts it before the last character
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'hello world');
		doc.transact(() => ytext.insertEmbed(2, { x: 1 }));
		doc.transact(() => applyStringDiff(ytext, 'hello world!'));
		expect(ytext.toString()).toBe('hello world!');
		const ops = ytext.toDelta() as Array<{ insert?: unknown }>;
		expect(ops.some((op) => typeof op.insert === 'object')).toBe(true); // the embed is intact
	});

	it('keeps an embed that sits exactly where the edit starts', () => {
		// the mutation: mapping the start of the change to the position *before* an embed standing at
		// that boundary — the delete then starts at the embed and cuts it out of the block
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', 'abcd');
		doc.transact(() => ytext.insertEmbed(2, { x: 1 })); // string 'abcd', the embed after 'b'
		doc.transact(() => applyStringDiff(ytext, 'abXd')); // the 'c' becomes an 'X'
		expect(ytext.toString()).toBe('abXd');
		const ops = ytext.toDelta() as Array<{ insert?: unknown }>;
		expect(ops.filter((op) => typeof op.insert === 'object')).toHaveLength(1);
	});
});

/** One person's keystroke: the whole-string edit their editor would send. */
function docDiff(doc: Y.Doc, name: string, next: string): void {
	doc.transact(() => applyStringDiff(doc.getText(name), next));
}

describe('applyStringDiff over surrogate pairs', () => {
	/** Edits `a` from `before` to `after`, sends it to a second doc and reads it back there. */
	function overTheWire(before: string, after: string): string {
		const a = new Y.Doc();
		const b = new Y.Doc();
		const text = starting(a, 't', before);
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		a.transact(() => applyStringDiff(text, after));
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
		return b.getText('t').toString();
	}

	it('replaces a whole emoji that shares its high half with the old one', () => {
		// 😃 and 😄 share the high surrogate; a cut between the halves arrives as U+FFFD
		expect(overTheWire('a😀😃', 'a😀😄')).toBe('a😀😄');
	});

	it('replaces a whole emoji that shares its low half with the old one', () => {
		// 😀 (U+1F600) and 🈀 (U+1F200) share the low surrogate
		expect(overTheWire('x😀y', 'x🈀y')).toBe('x🈀y');
	});
});

describe('applyStringDiff next to an embed', () => {
	it('keeps an embed when the character just before it is deleted', () => {
		// Mutation: the delete's end mapped to the next character's index, which sits after the embed.
		const doc = new Y.Doc();
		const text = starting(doc, 't', 'abcd');
		doc.transact(() => text.insertEmbed(2, { x: 1 }));
		doc.transact(() => applyStringDiff(text, 'acd'));
		expect(text.toString()).toBe('acd');
		expect(text.toDelta().some((op: { insert: unknown }) => typeof op.insert !== 'string')).toBe(true);
	});
});

describe('applyStringDiff over a date (D-044)', () => {
	const date = (d: string): string => `<span data-date="${d}">${d.replace('T', ' ')}</span>`;

	it('writes a changed date as its old span out whole and the new one in whole', () => {
		// Mutation caught: the widening dropped (only the differing digits of the attribute and the text written).
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', `a ${date('2026-12-26')} b`);
		let delta: unknown[] = [];
		ytext.observe((event) => (delta = event.delta));
		doc.transact(() => applyStringDiff(ytext, `a ${date('2026-12-27')} b`));
		expect(ytext.toString()).toBe(`a ${date('2026-12-27')} b`);
		expect(delta).toEqual([{ retain: 2 }, { delete: date('2026-12-26').length }, { insert: date('2026-12-27') }]);
	});

	it('two members changing one date at once leave two whole dates and the text around them', () => {
		// Mutation caught: the widening dropped (the two digit edits mix into `2026-12-278`, no date at all), or widened
		// past the span (the text typed beside it by a third edit lost).
		const one = new Y.Doc();
		const two = new Y.Doc();
		const a = starting(one, 'html', `x ${date('2026-12-26')} y`);
		Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
		const b = two.getText('html');
		one.transact(() => applyStringDiff(a, `x ${date('2026-12-27')} y!`));
		two.transact(() => applyStringDiff(b, `x ${date('2026-12-28T09:00')} y`));
		Y.applyUpdate(two, Y.encodeStateAsUpdate(one, Y.encodeStateVector(two)));
		Y.applyUpdate(one, Y.encodeStateAsUpdate(two, Y.encodeStateVector(one)));
		expect(a.toString()).toBe(b.toString());
		const merged = a.toString();
		expect([`x ${date('2026-12-27')}${date('2026-12-28T09:00')} y!`, `x ${date('2026-12-28T09:00')}${date('2026-12-27')} y!`]).toContain(merged);
	});

	it('leaves a date alone when the change stops right before or starts right after it', () => {
		// Mutation caught: a span touched at its edge read as inside it (a keystroke beside a date rewriting the date).
		const doc = new Y.Doc();
		const ytext = starting(doc, 'html', `a${date('2026-12-26')}b`);
		let delta: unknown[] = [];
		ytext.observe((event) => (delta = event.delta));
		doc.transact(() => applyStringDiff(ytext, `a${date('2026-12-26')}bc`));
		expect(delta).toEqual([{ retain: `a${date('2026-12-26')}b`.length }, { insert: 'c' }]);
	});
});
