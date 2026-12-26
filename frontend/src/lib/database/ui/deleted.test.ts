/**
 * A deletion's *Undo* (D-052): it brings back exactly what this member's last change marked deleted, never a peer's
 * deletion nor an earlier one of their own. Plain node over a real database document; the toast is a stand-in whose
 * action the test presses. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { Deletions } from './deleted';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** The *Undo* of the last toast. */
function pressUndo(): void {
	const options = toastStub.mock.calls.at(-1)?.[1] as { action: { run: () => void } } | undefined;
	options?.action.run();
}

const names = (doc: Y.Doc): string[] => readDatabase(doc).properties.map((p) => p.name);

afterEach(() => {
	toastStub.mockReset();
});

describe('Deletions', () => {
	it('says what was deleted, and its Undo brings back that property alone', () => {
		// Mutation caught: the toast's *Undo* bringing back every deleted entry (an earlier deletion too), nothing, or
		// a deletion not said.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const deletions = new Deletions(doc);
		const a = edit.addProperty({ type: 'text', name: 'A' }) as string;
		const b = edit.addProperty({ type: 'text', name: 'B' }) as string;
		edit.deleteProperty(a);
		edit.deleteProperty(b);
		deletions.say('B');
		expect(toastStub).toHaveBeenCalledWith('Deleted “B”', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }));
		pressUndo();
		expect(names(doc)).toEqual(['B']);
		deletions.destroy();
	});

	it("never brings back a peer's deletion", () => {
		// Mutation caught: remote transactions counted as this member's last change — *Undo* would bring back what a
		// peer deleted after it.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const deletions = new Deletions(doc);
		const a = edit.addProperty({ type: 'text', name: 'A' }) as string;
		const b = edit.addProperty({ type: 'text', name: 'B' }) as string;
		edit.deleteProperty(a);
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
		new DatabaseEdit(peer).deleteProperty(b);
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), 'remote');
		deletions.say('A');
		pressUndo();
		expect(names(doc)).toEqual(['A']);
		deletions.destroy();
	});
});
