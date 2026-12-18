/**
 * A version compared with the version before it: the merged document, the marks by id and the title's
 * diff. Blocks are matched by id, so a base and a version are two reads of one document — the base
 * encoded, the document changed, the version encoded again (documents built through `PageModel`,
 * encoded as `version-doc.svelte.test.ts` does; the client project, jsdom). Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PageModel } from '#lib/editor/model/page';
import { compareModel } from './compare';

/** The server's base64 (standard alphabet, padded) of `doc`'s state, as `version/get` sends it. */
function encodeDoc(doc: Y.Doc): string {
	const state = Y.encodeStateAsUpdate(doc);
	let raw = '';
	for (const byte of state) raw += String.fromCharCode(byte);
	return btoa(raw);
}

/** A page titled `title` with the given paragraphs; the ids by position. */
function startDoc(title: string, htmls: readonly string[]): { doc: Y.Doc; model: PageModel; ids: string[] } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	model.setTitle(title);
	const ids = model.insert(
		{},
		htmls.map((html) => ({ type: 'p' as const, html, indent: 0 }))
	);
	return { doc, model, ids };
}

describe('compareModel', () => {
	it('marks the version against the base, with each removed block written back where it stood', () => {
		// Catches: the removed block placed at the end; the marks read against the wrong side.
		const { doc, model, ids } = startDoc('Old', ['one', 'gone', 'two']);
		const baseUpdate = encodeDoc(doc);
		model.setTitle('New'); // the version: a new block after `one`, `two!` in place of `two`, `gone` removed
		model.insert({ after: ids[0] ?? '' }, [{ type: 'p', html: 'new', indent: 0 }]);
		model.setText(ids[2] ?? '', 'two!');
		model.remove([ids[1] ?? '']);
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);

		expect(compared.model.blocks().map((b) => b.html)).toEqual(['one', 'new', 'gone', 'two!']);
		const gone = compared.model.blocks()[2];
		expect(gone?.id).not.toBe(ids[1]); // written back under a fresh id
		expect(compared.marks.get(gone?.id ?? '')).toBe('del');
		expect(compared.marks.get(compared.model.blocks()[1]?.id ?? '')).toBe('add'); // `new`, after `one`
		expect(compared.marks.get(compared.model.blocks()[3]?.id ?? '')).toBe('chg'); // `two!`
		expect(compared.marks.has(compared.model.blocks()[0]?.id ?? '')).toBe(false); // `one` unchanged
		expect(compared.counts).toEqual({ add: 1, del: 1, chg: 1 });
		expect(compared.title).toEqual({ mark: 'chg', title: 'Old', icon: null });
		compared.model.doc.destroy();
	});

	it('reads the first version, an equal base, an icon-only change, and a removal at the very top', () => {
		// Catches: the first version unmarked; the icon ignored; the top anchor missing.
		const { doc, model, ids } = startDoc('New', ['one', 'two']);
		const update = encodeDoc(doc);
		const first = compareModel(update, null);
		expect(first.counts).toEqual({ add: 2, del: 0, chg: 0 });
		for (const block of first.model.blocks()) expect(first.marks.get(block.id)).toBe('add');
		expect(first.title).toEqual({ mark: 'add', title: '', icon: null });
		first.model.doc.destroy();

		const same = compareModel(update, update);
		expect(same.marks.size).toBe(0);
		expect(same.counts).toEqual({ add: 0, del: 0, chg: 0 });
		expect(same.title.mark).toBeNull();
		same.model.doc.destroy();

		model.setIcon('📄'); // the version's only change: the icon; the base had none
		const iconed = compareModel(encodeDoc(doc), update);
		expect(iconed.title).toEqual({ mark: 'chg', title: 'New', icon: null });
		expect(iconed.marks.size).toBe(0);
		iconed.model.doc.destroy();

		// The removed block stood before every block of the version: it lands first, not at the end.
		model.remove([ids[0] ?? '']);
		const top = compareModel(encodeDoc(doc), update);
		expect(top.model.blocks().map((b) => b.html)).toEqual(['one', 'two']);
		expect(top.marks.get(top.model.blocks()[0]?.id ?? '')).toBe('del');
		expect(top.marks.get(top.model.blocks()[1]?.id ?? '')).toBeUndefined();
		top.model.doc.destroy();
		doc.destroy();
	});

	it('keeps the base text of each changed block for the character marks', () => {
		// Catches: the entry missing (no characters marked); an entry for an unchanged text.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('New');
		const [a, b, todo] = model.insert({}, [
			{ type: 'p', html: 'one', indent: 0 },
			{ type: 'p', html: 'two', indent: 0 },
			{ type: 'todo', html: 'Task', checked: false, indent: 0 }
		]);
		const baseUpdate = encodeDoc(doc);
		model.setText(b ?? '', 'three'); // `b`'s text differs from the base's
		model.set(todo ?? '', { checked: true }); // only `checked`: the text stays equal
		model.insert({ after: a ?? '' }, [{ type: 'p', html: 'added', indent: 0 }]);
		model.remove([a ?? '']);
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.marks.get(b ?? '')).toBe('chg');
		expect(compared.before.get(b ?? '')).toBe('two'); // the base's text of the block whose text changed
		expect(compared.marks.get(todo ?? '')).toBe('chg');
		expect(compared.before.has(todo ?? '')).toBe(false); // the text equal: no characters to mark
		expect(compared.before.size).toBe(1); // the added and removed blocks hold no entry
		compared.model.doc.destroy();
	});
});