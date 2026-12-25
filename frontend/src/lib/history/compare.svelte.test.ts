/**
 * A version compared with the version before it: the merged document, the marks by id and the title's
 * diff. Blocks are matched by id, so a base and a version are two reads of one document — the base
 * encoded, the document changed, the version encoded again (documents built through `PageModel`,
 * encoded as `version-doc.svelte.test.ts` does; the client project, jsdom). Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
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
	it('frees the base and the version on a throw while comparing', () => {
		// Mutation caught: the base's document left alive (observed, unfreed) when the walk throws, or the version's.
		const { doc, model } = startDoc('Plan', ['one']);
		const base = encodeDoc(doc);
		model.setTitle('Plan two');
		const update = encodeDoc(doc);
		const destroy = vi.spyOn(Y.Doc.prototype, 'destroy');
		let reads = 0;
		const original = PageModel.prototype.blocks;
		const blocks = vi.spyOn(PageModel.prototype, 'blocks').mockImplementation(function (this: PageModel) {
			reads += 1;
			if (reads === 2) throw new Error('broken walk');
			return original.call(this);
		});
		try {
			expect(() => compareModel(update, base)).toThrow('broken walk');
			expect(destroy).toHaveBeenCalledTimes(2);
		} finally {
			blocks.mockRestore();
			destroy.mockRestore();
		}
	});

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

	it('writes a removed block back in the column it stood in, not in its neighbour’s', () => {
		// Catches: the removed block written back with no column, taking the column of the block before it (a block
		// removed from the second column shown in the first).
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [, , b2] = model.insert({}, [
			{ type: 'p', html: 'a1', indent: 0, col: 'r/a' },
			{ type: 'p', html: 'b1', indent: 0, col: 'r/b' },
			{ type: 'p', html: 'b2', indent: 0, col: 'r/b' }
		]);
		model.move([b2 ?? ''], { after: model.blocks()[0]?.id ?? '', col: model.blocks()[1]?.col ?? null });
		const baseUpdate = encodeDoc(doc);
		model.remove([b2 ?? '']);
		const versionUpdate = encodeDoc(doc);
		doc.destroy();
		const compared = compareModel(versionUpdate, baseUpdate);
		const [a1, gone, b1] = compared.model.blocks();
		expect([a1?.html, gone?.html, b1?.html]).toEqual(['a1', 'b2', 'b1']);
		expect(gone?.col).toBe(b1?.col);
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

	it("keeps the base text of a picture whose caption alone changed", () => {
		// Catches: a caption left out of the compared text — the picture marked changed, nothing marked in it.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [img = ''] = model.insert({}, [{ type: 'image', html: 'old words', src: 'asset:x', indent: 0 }]);
		const baseUpdate = encodeDoc(doc);
		model.setText(img, 'new words');
		const versionUpdate = encodeDoc(doc);
		doc.destroy();
		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.marks.get(img)).toBe('chg');
		expect(compared.before.get(img)).toBe('old words');
		compared.model.doc.destroy();
	});

	it('a changed table is compared cell by cell, its removed row written back with its text', () => {
		// Catches: the removed row left out of the preview; the cell's HTML kept instead of its text.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [id = ''] = model.insert({}, [{ type: 'table', indent: 0 }]); // 3 × 2
		const grid = model.block(id)?.table;
		const [r0 = '', r1 = '', r2 = ''] = grid?.rows.map((r) => r.id) ?? [];
		const [c0 = '', c1 = ''] = grid?.cols.map((c) => c.id) ?? [];
		model.setCell(id, r0, c0, '<b>ab</b>');
		model.setCell(id, r1, c0, 'x');
		model.setCell(id, r1, c1, 'y');
		const baseUpdate = encodeDoc(doc);
		let added = '';
		model.editTable(id, (t) => {
			t.removeRow(r1);
			added = t.addCol({});
		});
		model.setCell(id, r0, c0, '<b>aXb</b>');
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.marks.get(id)).toBe('chg');
		const diff = compared.tables.get(id);
		expect(diff === undefined ? null : [...diff.rows]).toEqual([[r1, 'del']]);
		expect(diff === undefined ? null : [...diff.cols]).toEqual([[added, 'add']]);
		expect(diff === undefined ? null : [...diff.cells]).toEqual([[`${r0}:${c0}`, 'ab']]);
		const shown = compared.model.block(id)?.table;
		expect(shown?.rows.map((r) => r.id)).toEqual([r0, r1, r2]);
		expect(shown?.rows[1]?.cells.map((c) => c.html)).toEqual(['x', 'y', '']);
		expect(compared.tables.size).toBe(1);
		compared.model.doc.destroy();
	});

	it('a cell the version emptied and one whose words only changed their marks both read as changed', () => {
		// Catches: a cell compared by its plain text alone (the marks-only change would show no bar), or an emptied cell
		// left out because it has no characters to mark — either change would be invisible in the preview.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [id = ''] = model.insert({}, [{ type: 'table', indent: 0 }]); // 3 × 2
		const grid = model.block(id)?.table;
		const [r0 = ''] = grid?.rows.map((r) => r.id) ?? [];
		const [c0 = '', c1 = ''] = grid?.cols.map((c) => c.id) ?? [];
		model.setCell(id, r0, c0, 'gone');
		model.setCell(id, r0, c1, 'same');
		const baseUpdate = encodeDoc(doc);
		model.setCell(id, r0, c0, '');
		model.setCell(id, r0, c1, '<b>same</b>');
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		const diff = compared.tables.get(id);
		expect(diff === undefined ? null : [...diff.cells.keys()].sort()).toEqual([`${r0}:${c0}`, `${r0}:${c1}`].sort());
		compared.model.doc.destroy();
	});

	it('a table whose only change is its header toggle has no table diff, and an unchanged table none either', () => {
		// Catches: an empty diff stored (marks drawn for nothing).
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [toggled = '', still = ''] = model.insert({}, [
			{ type: 'table', indent: 0 },
			{ type: 'table', indent: 0 }
		]);
		const baseUpdate = encodeDoc(doc);
		model.editTable(toggled, (t) => t.setHeader({ hrow: true }));
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.marks.get(toggled)).toBe('chg'); // the block still reads as changed
		expect(compared.marks.has(still)).toBe(false);
		expect(compared.tables.size).toBe(0);
		compared.model.doc.destroy();
	});
});

describe('comment marks', () => {
	it('a version that only holds a new comment marks nothing', () => {
		// Catches: marks compared through the real path, so a comment reads as an edit of its block or cell.
		const U = '11111111-1111-4111-8111-111111111111';
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [para = '', table = ''] = model.insert({}, [
			{ type: 'p', html: 'abcd', indent: 0 },
			{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: 'cell' }] }] } }
		]);
		const baseUpdate = encodeDoc(doc);
		model.setText(para, `a<span data-comment="${U}">bc</span>d`);
		const grid = model.block(table)?.table;
		model.setCell(table, grid?.rows[0]?.id ?? '', grid?.cols[0]?.id ?? '', `<span data-comment="${U}">cell</span>`);
		expect(model.block(para)?.html).toContain('data-comment');
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.counts).toEqual({ add: 0, del: 0, chg: 0 });
		expect(compared.marks.size).toBe(0);
		expect(compared.tables.size).toBe(0);
		compared.model.doc.destroy();
	});

	it("a changed cell's base text keeps its equation as one unit", () => {
		// Catches: the base cell read as bare text (`x^2`), so the marks diff inside the equation of the version shown.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [id = ''] = model.insert({}, [{ type: 'table', indent: 0 }]);
		const grid = model.block(id)?.table;
		const [r0 = ''] = grid?.rows.map((r) => r.id) ?? [];
		const [c0 = ''] = grid?.cols.map((c) => c.id) ?? [];
		model.setCell(id, r0, c0, 'a <span data-tex="">x^2</span>');
		const baseUpdate = encodeDoc(doc);
		model.setCell(id, r0, c0, 'a <span data-tex="">x^3</span>');
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.tables.get(id)?.cells.get(`${r0}:${c0}`)).toBe('a \ue000x^2\ue001');
		compared.model.doc.destroy();
	});

	it("a changed equation block's base text is its TeX, for the preview to strike whole", () => {
		// Catches: an equation block's text read as nothing (only a code block's plain text counted), so a changed
		// equation shows no mark of what it was.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [id = ''] = model.insert({}, [{ type: 'equation', indent: 0, text: 'x^2' }]);
		const baseUpdate = encodeDoc(doc);
		model.setText(id, 'x^3');
		const versionUpdate = encodeDoc(doc);
		doc.destroy();

		const compared = compareModel(versionUpdate, baseUpdate);
		expect(compared.marks.get(id)).toBe('chg');
		expect(compared.before.get(id)).toBe('x^2');
		compared.model.doc.destroy();
	});
});
