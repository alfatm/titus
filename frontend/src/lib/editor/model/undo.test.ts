/**
 * Undo of one's own work only (D-006), grouped offidia's way (core-state.js:52-91). The mutations these catch:
 * a capture window that swallows a structural change into the typing run or splits the run apart, a step that
 * carries the caret of its last keystroke instead of the moment before the first, an undo that also reverts a
 * remote transaction, and redo stacks that survive a new change. Plain node: every string here is plain text,
 * so the sanitiser never needs a DOM.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PageModel } from './page';
import type { NewBlock } from './schema';
import { PageUndo } from './undo';
import type { Restore } from './undo';

const REMOTE = Symbol('titus.test.remote');

function freshPage(): { doc: Y.Doc; model: PageModel } {
	const doc = new Y.Doc();
	return { doc, model: new PageModel(doc) };
}

const p = (html = ''): NewBlock => ({ type: 'p', indent: 0, html });
const caret = (id: string, offset = 0): Restore => ({ caret: { id, offset } });

function syncInto(from: Y.Doc, into: Y.Doc): void {
	Y.applyUpdate(into, Y.encodeStateAsUpdate(from, Y.encodeStateVector(into)), REMOTE);
}

describe('PageUndo', () => {
	it('keeps only the newest 200 undo steps', () => {
		// Mutation caught: removing the depth cap or evicting the newest step.
		const { model } = freshPage();
		const undo = new PageUndo(model);
		for (let i = 1; i <= 201; i++) undo.structural(null, () => model.setTitle(String(i)));
		for (let i = 0; i < 200; i++) expect(undo.undo()).toBeNull();
		expect(model.title()).toBe('1');
		expect(undo.undo()).toBeUndefined();
		for (let i = 0; i < 200; i++) expect(undo.redo()).toBeNull();
		expect(model.title()).toBe('201');
		undo.destroy();
	});

	it('reports nothing to undo or redo when new', () => {
		const { model } = freshPage();
		const undo = new PageUndo(model);
		expect(undo.canUndo()).toBe(false);
		expect(undo.canRedo()).toBe(false);
		expect(undo.undo()).toBeUndefined();
		expect(undo.redo()).toBeUndefined();
	});

	it('makes a typing run one step and restores the caret from before its first keystroke', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]); // before the undo manager exists: nobody to tell
		const undo = new PageUndo(model);
		undo.typing(id, 'h', caret(id, 0));
		undo.typing(id, 'he', caret(id, 1));
		undo.typing(id, 'hel', caret(id, 2)); // all within the capture window
		expect(undo.canUndo()).toBe(true);
		expect(undo.undo()).toEqual({ caret: { id, offset: 0 } }); // the first `before`, not the last
		expect(model.block(id)?.html).toBe(''); // one step reverted the whole run
	});

	it('counts a structural change between two typings as its own step', () => {
		const { model } = freshPage();
		const [a, b] = model.insert({}, [p(''), p('')]);
		const undo = new PageUndo(model);
		undo.typing(a, 'ab', caret(a, 0));
		undo.structural(caret(b, 1), () => model.move([b], { before: a }));
		expect(undo.undo()).toEqual({ caret: { id: b, offset: 1 } });
		expect(model.blocks().map((x) => x.id)).toEqual([a, b]); // the move is undone
		expect(model.block(a)?.html).toBe('ab'); // the typing is not
		expect(undo.undo()).toEqual({ caret: { id: a, offset: 0 } });
		expect(model.block(a)?.html).toBe(''); // and now the typing is
	});

	it('leaves another person\'s edit in place when undoing one\'s own', () => {
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('')]);
		syncInto(a.doc, b.doc);
		const undoA = new PageUndo(a.model);

		undoA.typing(id, 'hello', caret(id, 0)); // A types
		syncInto(a.doc, b.doc); // it reaches B
		b.model.setText(id, 'hello world'); // B appends
		syncInto(b.doc, a.doc); // it lands in A under a remote origin

		expect(undoA.undo()).toEqual({ caret: { id, offset: 0 } });
		expect(a.model.block(id)?.html).toBe(' world'); // only A's own typing is taken back
		syncInto(a.doc, b.doc);
		expect(b.model.block(id)?.html).toBe(' world'); // and the two docs still agree
	});

	it('returns the same restore on redo and puts the edit back', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]);
		const undo = new PageUndo(model);
		undo.typing(id, 'h', caret(id, 0));
		expect(undo.undo()).toEqual({ caret: { id, offset: 0 } });
		expect(undo.canRedo()).toBe(true);
		expect(undo.redo()).toEqual({ caret: { id, offset: 0 } });
		expect(model.block(id)?.html).toBe('h');
	});

	it('clears the redo stack when anything new happens', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]);
		const undo = new PageUndo(model);
		undo.typing(id, 'one', caret(id, 0));
		undo.undo();
		expect(undo.canRedo()).toBe(true);
		undo.typing(id, 'two', caret(id, 0));
		expect(undo.canRedo()).toBe(false);
	});

	it('undoes a block selection step, restoring the selection it carries', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p('gone?')]);
		const undo = new PageUndo(model);
		undo.structural({ selection: [id] }, () => model.remove([id]));
		expect(model.block(id)).toBeUndefined();
		expect(undo.undo()).toEqual({ selection: [id] });
		expect(model.block(id)?.html).toBe('gone?');
	});

	it('undoes title edits too, carrying no caret for a step made outside it', () => {
		const { model } = freshPage();
		const undo = new PageUndo(model);
		model.setTitle('Hello'); // a direct model call: tracked as local, but it names no caret
		expect(undo.undo()).toBeNull();
		expect(model.title()).toBe('');
	});

	it('stops tracking once destroyed', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]);
		const undo = new PageUndo(model);
		undo.destroy();
		undo.typing(id, 'x', null);
		expect(undo.canUndo()).toBe(false);
	});
});

describe('PageUndo steps and carets', () => {
	it('hands back the same caret on undo, redo and undo again', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]);
		const undo = new PageUndo(model);
		undo.typing(id, 'abc', caret(id, 0));
		expect(undo.undo()).toEqual(caret(id, 0));
		expect(undo.redo()).toEqual(caret(id, 0));
		expect(undo.undo()).toEqual(caret(id, 0));
		expect(undo.redo()).toEqual(caret(id, 0));
		expect(model.block(id)?.html).toBe('abc');
	});

	it('starts a new step for typing right after a change made straight through the model', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]);
		const undo = new PageUndo(model);
		model.set(id, { checked: true }); // local, outside PageUndo, inside the capture window
		undo.typing(id, 'x', caret(id, 0));
		expect(undo.undo()).toEqual(caret(id, 0));
		expect(model.block(id)?.html).toBe('');
		expect(model.block(id)?.checked).toBe(true); // the earlier change is a step of its own
	});

	it('counts a change made straight through the model as a step of its own', () => {
		// the mutation: no `beforeTransaction` listener — the move merges into the typing run before it and
		// the typing after it merges too, leaving one giant step
		const { model } = freshPage();
		const [a, b] = model.insert({}, [p(''), p('')]);
		const undo = new PageUndo(model);
		undo.typing(a, 'ab', caret(a, 0));
		model.move([b], { before: a }); // direct, not through PageUndo, inside the capture window
		undo.typing(a, 'abc', caret(a, 2));

		expect(undo.undo()).toEqual(caret(a, 2)); // the second typing, a step of its own
		expect(model.block(a)?.html).toBe('ab');
		expect(undo.undo()).toBeNull(); // the direct move: a step, carrying no caret
		expect(model.blocks().map((x) => x.id)).toEqual([a, b]);
		expect(undo.undo()).toEqual(caret(a, 0)); // the first typing at last
		expect(model.block(a)?.html).toBe('');
		expect(undo.canUndo()).toBe(false); // exactly three steps
	});

	it('makes title typing a run of its own, apart from a block\'s', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p()]);
		const undo = new PageUndo(model);
		undo.typingTitle('T', null);
		undo.typingTitle('Ti', null);
		undo.typing(id, 'x', caret(id, 0));
		expect(undo.undo()).toEqual(caret(id, 0));
		expect(model.title()).toBe('Ti');
		expect(undo.undo()).toBeNull();
		expect(model.title()).toBe('');
	});

	it('tracks an icon set made outside any structural step', () => {
		// the mutation: `setIcon` writing with no `LOCAL` origin — the undo would never see it
		const { model } = freshPage();
		const undo = new PageUndo(model);
		model.setIcon('🔥');
		expect(undo.canUndo()).toBe(true);
		undo.undo();
		expect(model.icon()).toBeNull();
	});

	it('undoes an icon set as one step and never takes back a peer\'s icon', () => {
		// the mutation: the `page` map left out of the undo scope (there is nothing to undo) or remote
		// changes tracked (the undo would take the peer's icon back too)
		const { doc, model } = freshPage();
		const undo = new PageUndo(model);
		doc.transact(() => doc.getMap('page').set('icon', '🌿'), REMOTE); // a peer's icon, not ours
		undo.structural(null, () => {
			model.setIcon('🔥');
		});
		expect(model.icon()).toBe('🔥');
		expect(undo.undo()).toBeNull(); // the step named no caret, so it hands back none
		expect(model.icon()).toBe('🌿'); // undo brings the old icon back
		expect(undo.redo()).toBeNull();
		expect(model.icon()).toBe('🔥'); // redo sets it again
		expect(undo.undo()).toBeNull();
		expect(model.icon()).toBe('🌿');
		expect(undo.canUndo()).toBe(false); // exactly one step: the peer's set was never tracked
	});

	it('removes a picture whole on the first undo: the upload filling it is no step of its own', () => {
		// the mutation: the upload written with `LOCAL` — it becomes its own step, and the first undo
		// only empties the block instead of taking it away
		const { model } = freshPage();
		const undo = new PageUndo(model);
		let id = '';
		undo.structural(null, () => {
			[id] = model.insert({}, [{ type: 'image', indent: 0 }]);
		});
		const src = 'asset:' + 'a'.repeat(64);
		expect(model.attachAsset(id, 'image', { src })).toBe('written');
		expect(undo.undo()).toBeNull();
		expect(model.block(id)).toBeUndefined(); // gone whole, not emptied
		expect(undo.redo()).toBeNull();
		expect(model.block(id)?.src).toBe(src); // and back with its upload
	});
});
