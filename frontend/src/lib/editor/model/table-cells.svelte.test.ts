import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { sameBlocks } from './block-data';
import { CROSSING, LOCAL, PageModel } from './page';
import { TABLE_MAX_COLS, type TableData, type TableView } from './schema';
import { PageUndo } from './undo';

const REMOTE = Symbol('titus.test.remote');
function freshPage(): { doc: Y.Doc; model: PageModel } {
	const doc = new Y.Doc();
	return { doc, model: new PageModel(doc) };
}
function syncInto(from: Y.Doc, into: Y.Doc): void {
	Y.applyUpdate(into, Y.encodeStateAsUpdate(from, Y.encodeStateVector(into)), REMOTE);
}
function setup(data?: TableData) {
	const a = freshPage();
	const [id] = a.model.insert({}, [{ type: 'table', indent: 0, table: data }]);
	const b = freshPage();
	syncInto(a.doc, b.doc);
	return { a, b, id };
}
function grid(model: PageModel, id: string): TableView { return model.block(id)!.table!; }
function raw(doc: Y.Doc, id: string): Y.Map<unknown> {
	return doc.getMap<Y.Map<unknown>>('blocks').get(id)!;
}
function entries(doc: Y.Doc, id: string, which: 'rows' | 'cols'): Y.Map<Y.Map<unknown>> {
	return raw(doc, id).get(which) as Y.Map<Y.Map<unknown>>;
}
function cells(doc: Y.Doc, id: string, row: string): Y.Map<Y.Text> {
	return entries(doc, id, 'rows').get(row)!.get('cells') as Y.Map<Y.Text>;
}
function cell(doc: Y.Doc, id: string, row: string, col: string): Y.Text {
	return cells(doc, id, row).get(col)!;
}
function both(a: Y.Doc, b: Y.Doc): void { syncInto(a, b); syncInto(b, a); }
function crossing() {
	const peers = setup({ cols: [{}, {}], rows: [{ cells: [] }, { cells: [] }] });
	let row = '', col = '';
	peers.a.model.editTable(peers.id, (t) => { row = t.addRow({}); });
	peers.b.model.editTable(peers.id, (t) => { col = t.addCol({}); });
	both(peers.a.doc, peers.b.doc);
	return { ...peers, row, col };
}

type Peer = { doc: Y.Doc; model: PageModel };
/** `n` documents of one page holding one table. */
function many(n: number): Peer[] {
	const docs = Array.from({ length: n }, () => freshPage());
	docs[0].model.insert({}, [{ type: 'table', indent: 0, table: { cols: [{}, {}], rows: [{ cells: [] }, { cells: [] }] } }]);
	for (const peer of docs.slice(1)) syncInto(docs[0].doc, peer.doc);
	return docs;
}
/** The first adds a row while the second adds a column, and everyone hears of both: the crossing cell is missing. */
function crossingOf(docs: Peer[]): { id: string; row: string; col: string } {
	const id = docs[0].model.blocks()[0].id;
	let row = '', col = '';
	docs[0].model.editTable(id, (t) => { row = t.addRow({}); });
	docs[1].model.editTable(id, (t) => { col = t.addCol({}); });
	settle(docs);
	return { id, row, col };
}
/** Every document hears of every other until none has anything new (a repair is news of its own). */
function settle(docs: Peer[]): void {
	for (let round = 0; round < 20; round++) {
		for (const from of docs) for (const into of docs) if (from !== into) syncInto(from.doc, into.doc);
		const vectors = docs.map((peer) => Y.encodeStateVector(peer.doc).join(','));
		if (new Set(vectors).size === 1) return;
	}
	throw new Error('the documents never settled');
}

describe('table cells', () => {
	// Mutation: replace the cell text on each write rather than applying a diff.
	it('two people typing in one cell merge by character', () => {
		const { a, b, id } = setup({ cols: [{}, {}], rows: [{ cells: [{ html: 'abcd' }] }, { cells: [] }] });
		const view = grid(a.model, id), row = view.rows[0].id, col = view.cols[0].id;
		a.model.setCell(id, row, col, 'abXcd');
		b.model.setCell(id, row, col, 'abcdY');
		both(a.doc, b.doc);
		for (const peer of [a, b]) expect(cell(peer.doc, id, row, col).toString()).toBe('abXcdY');
	});

	// Mutation: do nothing for a missing cell, or track its creation in undo.
	it('the first input into a crossing cell makes it, and its undo takes the typing, not the cell', () => {
		const { a, b, id, row, col } = crossing();
		const origins: unknown[] = [];
		a.doc.on('afterTransaction', (tr) => origins.push(tr.origin));
		const undo = new PageUndo(a.model);
		undo.typingCell(id, row, col, 'aa', null);
		expect(origins).toContain(CROSSING);
		expect(origins).toContain(LOCAL);
		both(a.doc, b.doc);
		expect(cell(b.doc, id, row, col).toString()).toBe('aa');
		undo.undo();
		expect(cell(a.doc, id, row, col)).toBeInstanceOf(Y.Text);
		expect(cell(a.doc, id, row, col).toString()).toBe('');
		expect(undo.canUndo()).toBe(false);
		undo.destroy();
	});

	// Mutation: omit the repair, read the lost characters too late (after Yjs collected them), track the making in
	// undo, or leave the re-added copy out of its typist's step (each undo would then leave the loser's text standing).
	it("two first inputs into one crossing cell both stay, the dropped one after the winner's", () => {
		const { a, b, id, row, col } = crossing();
		const ua = new PageUndo(a.model), ub = new PageUndo(b.model);
		ua.typingCell(id, row, col, 'aa', null);
		ub.typingCell(id, row, col, 'bb', null);
		const at = cell(a.doc, id, row, col), bt = cell(b.doc, id, row, col);
		both(a.doc, b.doc);
		both(a.doc, b.doc);
		const result = cell(a.doc, id, row, col).toString();
		expect(['aabb', 'bbaa']).toContain(result);
		expect(cell(b.doc, id, row, col).toString()).toBe(result);
		expect(at._item?.deleted !== bt._item?.deleted).toBe(true);
		both(a.doc, b.doc);
		expect(cell(a.doc, id, row, col).toString()).toBe(result);
		expect(cell(b.doc, id, row, col).toString()).toBe(result);
		ua.undo();
		ub.undo();
		both(a.doc, b.doc);
		for (const peer of [a, b]) {
			expect(cell(peer.doc, id, row, col)).toBeInstanceOf(Y.Text);
			expect(cell(peer.doc, id, row, col).toString()).toBe('');
		}
		ua.destroy();
		ub.destroy();
	});

	// Mutation: re-add the whole lost text instead of this tab's own characters (a character would stand twice), watch
	// only the texts this tab made (a third typist's characters, or a repaired copy that loses again, would be lost),
	// or re-add characters deleted before the loss.
	it('three and four people making one crossing cell at once keep every character once, in any order of delivery', () => {
		const POOL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
		let seed = 7;
		const random = (n: number): number => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed % n;
		};
		const scenarios: Array<(docs: Peer[], type: (i: number) => void, give: (from: number, to: number) => void) => void> = [
			// the one in the middle: A learns of B's making, B of C's, and only then A's repair reaches B
			(_docs, _type, give) => { give(1, 0); give(2, 1); give(0, 1); },
			// a third typing into the text that loses: C hears of A's cell alone and types into it
			(_docs, type, give) => { give(0, 2); type(2); give(1, 2); type(2); give(1, 0); type(0); }
		];
		for (let k = 0; k < 40; k++) {
			scenarios.push((docs, type, give) => {
				for (let step = 0; step < 14; step++) {
					if (random(3) === 0) type(random(docs.length));
					else give(random(docs.length), random(docs.length));
				}
			});
		}
		for (const size of [3, 4]) {
			for (const scenario of scenarios) {
				const docs = many(size);
				const { id, row, col } = crossingOf(docs);
				let next = 0;
				const typed: string[] = [];
				const type = (i: number): void => {
					const ch = POOL.charAt(next++);
					typed.push(ch);
					docs[i].model.setCell(id, row, col, (docs[i].model.cell(id, row, col) ?? '') + ch);
				};
				docs.forEach((_doc, i) => type(i)); // every one makes the cell before hearing of the others
				scenario(docs, type, (from, to) => { if (from !== to) syncInto(docs[from].doc, docs[to].doc); });
				settle(docs);
				const texts = docs.map((peer) => peer.model.cell(id, row, col) ?? '');
				expect(new Set(texts).size).toBe(1);
				expect([...texts[0]].sort().join('')).toBe([...typed].sort().join(''));
			}
		}
	});

	// Mutation: the repair left to `CROSSING` alone (the loser's Ctrl+Z skips their dead typing and takes the row away),
	// or credited to the wrong step.
	it("the losing typist's Ctrl+Z takes back their own typing first, and the next one the row they added", () => {
		const peers = setup({ cols: [{}, {}], rows: [{ cells: [] }, { cells: [] }] });
		const loser = peers.a.doc.clientID < peers.b.doc.clientID ? peers.a : peers.b;
		const winner = loser === peers.a ? peers.b : peers.a;
		const ul = new PageUndo(loser.model);
		let row = '', col = '';
		ul.structural(null, () => loser.model.editTable(peers.id, (t) => { row = t.addRow({}); }));
		winner.model.editTable(peers.id, (t) => { col = t.addCol({}); });
		both(loser.doc, winner.doc);
		const typed = { caret: { id: peers.id, offset: 0, cell: [row, col] as [string, string] } };
		ul.typingCell(peers.id, row, col, 'LL', typed);
		winner.model.setCell(peers.id, row, col, 'WW');
		both(loser.doc, winner.doc);
		both(loser.doc, winner.doc);
		expect(loser.model.cell(peers.id, row, col)).toBe('WWLL');
		expect(ul.undo()).toEqual(typed);
		expect(loser.model.cell(peers.id, row, col)).toBe('WW');
		expect(grid(loser.model, peers.id).rows.map((r) => r.id)).toContain(row);
		ul.undo();
		expect(grid(loser.model, peers.id).rows.map((r) => r.id)).not.toContain(row);
		ul.destroy();
	});

	// Mutation: put back this tab's characters as they are, half tags and half entities among them (`C<>i>hi</i`).
	it('a lost text two people wrote into comes back with every letter and no broken tag or entity', () => {
		for (const [first, second, letters] of [
			['<b>hi</b>', '<i>hi</i>', 'Chi'],
			['a&amp;b', 'a&lt;b', 'Ca&lt;b'],
			['<b>hi</b>', '<b>hi you</b>', 'C<b>hi</b> you']
		] as const) {
			const docs = many(3);
			docs.forEach((peer, i) => { peer.doc.clientID = i + 1; }); // the highest id wins the cell
			const { id, row, col } = crossingOf(docs);
			const [a, b, c] = docs;
			a.model.setCell(id, row, col, first);
			c.model.setCell(id, row, col, 'C');
			syncInto(a.doc, b.doc);
			b.model.setCell(id, row, col, second);
			settle(docs);
			const texts = docs.map((peer) => peer.model.cell(id, row, col) ?? '');
			expect(new Set(texts).size).toBe(1);
			expect(texts[0]).toBe(letters);
		}
	});

	// Mutation: repair a cell whose column's adding was undone (its text, put under the gone column, blocks the redo).
	it('undoing a duplicated column and redoing it brings back what was typed in it', () => {
		const { a, id } = setup({ cols: [{}], rows: [{ cells: [{ html: 'abc' }] }] });
		const view = grid(a.model, id), row = view.rows[0].id;
		const undo = new PageUndo(a.model);
		let copy = '';
		undo.structural(null, () => a.model.editTable(id, (t) => { copy = t.duplicateCol(view.cols[0].id); }));
		undo.typingCell(id, row, copy, 'abcX', { caret: { id, offset: 3, cell: [row, copy] } });
		undo.undo();
		undo.undo();
		expect(cells(a.doc, id, row).has(copy)).toBe(false);
		undo.redo();
		expect(a.model.cell(id, row, copy)).toBe('abc');
		undo.redo();
		expect(a.model.cell(id, row, copy)).toBe('abcX');
		undo.destroy();
	});

	// Mutation: the same repair in the tab of a peer who typed in the column, which would block its maker's redo.
	it("a peer who typed in a column writes nothing under it once its maker undoes the adding", () => {
		const { a, b, id } = setup({ cols: [{}], rows: [{ cells: [{ html: 'one' }] }] });
		const row = grid(a.model, id).rows[0].id;
		const undo = new PageUndo(a.model);
		let col = '';
		undo.structural(null, () => a.model.editTable(id, (t) => { col = t.addCol({}); }));
		undo.typingCell(id, row, col, 'A', { caret: { id, offset: 0, cell: [row, col] } });
		both(a.doc, b.doc);
		b.model.setCell(id, row, col, 'AB');
		both(a.doc, b.doc);
		undo.undo();
		undo.undo();
		both(a.doc, b.doc);
		for (const peer of [a, b]) expect(cells(peer.doc, id, row).has(col)).toBe(false);
		undo.redo();
		undo.redo();
		both(a.doc, b.doc);
		expect(a.model.cell(id, row, col)).toContain('A');
		expect(b.model.cell(id, row, col)).toBe(a.model.cell(id, row, col));
		undo.destroy();
	});

	// Mutation: allow typing into hidden rows or columns.
	it('a cell of a deleted row or column takes no typing', () => {
		for (const kind of ['row', 'col'] as const) {
			const { a, id } = setup();
			const view = grid(a.model, id), row = view.rows[0].id, col = view.cols[0].id;
			a.model.setCell(id, row, col, 'kept');
			a.model.editTable(id, (t) => { if (kind === 'row') t.removeRow(row); else t.removeCol(col); });
			expect(a.model.makeCell(id, row, col)).toBe(false);
			a.model.setCell(id, row, col, 'lost');
			expect(cell(a.doc, id, row, col).toString()).toBe('kept');
		}
	});

	// Mutation: key all cell typing runs by block rather than cell.
	it('typing runs are per cell, and an undo restores the caret in its cell', () => {
		const { a, id } = setup();
		const view = grid(a.model, id), row = view.rows[0].id, c1 = view.cols[0].id, c2 = view.cols[1].id;
		const undo = new PageUndo(a.model);
		const before = { caret: { id, offset: 0, cell: [row, c2] as [string, string] } };
		undo.typingCell(id, row, c1, 'a', null);
		undo.typingCell(id, row, c1, 'ab', null);
		undo.typingCell(id, row, c2, 'x', before);
		expect(undo.undo()).toEqual(before);
		expect(cell(a.doc, id, row, c1).toString()).toBe('ab');
		expect(cell(a.doc, id, row, c2).toString()).toBe('');
		expect(undo.undo()).toBeNull();
		expect(cell(a.doc, id, row, c1).toString()).toBe('');
		expect(undo.undo()).toBeUndefined();
		undo.destroy();
	});

	// Mutation: share a cell text, omit colours or width, or place the copy at the end.
	it("duplicating a row or a column copies its cells' text and colours, each cell a text of its own", () => {
		const { a, id } = setup({
			cols: [{ width: 240, color: 'blue' }, {}],
			rows: [{ color: 'red', cells: [{ html: 'one', color: 'green' }, { html: 'two' }] }, { cells: [] }]
		});
		const view = grid(a.model, id), row = view.rows[0].id, col = view.cols[0].id;
		let copiedRow = '', copiedCol = '';
		a.model.editTable(id, (t) => { copiedRow = t.duplicateRow(row); copiedCol = t.duplicateCol(col); });
		const now = grid(a.model, id);
		expect(now.rows.map((r) => r.id)).toEqual([row, copiedRow, view.rows[1].id]);
		expect(now.cols.map((c) => c.id)).toEqual([col, copiedCol, view.cols[1].id]);
		expect(now.cols[1]).toMatchObject({ width: 240, color: 'blue' });
		expect(now.rows[1]).toMatchObject({ color: 'red', cells: [{ html: 'one', color: 'green' }, { html: 'one', color: 'green' }, { html: 'two' }] });
		expect(cell(a.doc, id, row, col)).not.toBe(cell(a.doc, id, copiedRow, col));
		expect(cell(a.doc, id, row, col)).not.toBe(cell(a.doc, id, row, copiedCol));
		a.model.setCell(id, copiedRow, col, 'row copy');
		a.model.setCell(id, row, copiedCol, 'col copy');
		expect(cell(a.doc, id, row, col).toString()).toBe('one');
	});

	// Mutation: copy the raw `width` or `color` value (a peer's shared type would be set under a second key: Yjs refuses a
	// type integrated twice, and the duplicate fails), or drop a plain colour or width with the broken ones.
	it("duplicating a row or a column leaves a peer's shared type out of its width and colours, and still stands", () => {
		const { a, b, id } = setup({ cols: [{ width: 300 }, {}], rows: [{ cells: [{ html: 'one' }, { html: 'two' }] }, { cells: [] }] });
		const view = grid(a.model, id), row = view.rows[0].id, col = view.cols[0].id, plain = view.cols[1].id;
		a.doc.transact(() => {
			entries(a.doc, id, 'rows').get(row)!.set('color', new Y.Map());
			entries(a.doc, id, 'cols').get(col)!.set('color', new Y.Map());
			entries(a.doc, id, 'cols').get(plain)!.set('width', new Y.Array());
			(entries(a.doc, id, 'rows').get(row)!.get('colors') as Y.Map<unknown>).set(col, new Y.Map());
			(entries(a.doc, id, 'rows').get(row)!.get('colors') as Y.Map<unknown>).set(plain, 'blue');
		}, REMOTE);
		let copiedRow = '', copiedCol = '', copiedPlain = '';
		a.model.editTable(id, (t) => { copiedRow = t.duplicateRow(row); copiedCol = t.duplicateCol(col); copiedPlain = t.duplicateCol(plain); });
		expect([copiedRow, copiedCol, copiedPlain]).not.toContain('');
		both(a.doc, b.doc);
		for (const peer of [a, b]) {
			const now = grid(peer.model, id);
			const copy = now.rows.find((r) => r.id === copiedRow)!;
			expect(copy.color).toBeUndefined();
			expect(copy.cells.map((c) => [c.html, c.color])).toEqual([['one', undefined], ['one', undefined], ['two', 'blue'], ['two', 'blue']]);
			expect(now.cols.find((c) => c.id === copiedCol)).toEqual({ id: copiedCol, width: 300 });
			expect(now.cols.find((c) => c.id === copiedPlain)).toEqual({ id: copiedPlain });
		}
	});

	// Mutation: copy only the live columns' cells (a deleted column brought back shows an empty cell in the copy), or
	// drop the column limit from `duplicateCol` (a 61st column stands).
	it("a duplicated row keeps a deleted column's text for its return, and a duplicate at the limit adds nothing", () => {
		const { a, id } = setup({ cols: [{}, {}], rows: [{ cells: [{ html: 'kept' }, { html: 'two' }] }] });
		const view = grid(a.model, id), row = view.rows[0].id, gone = view.cols[0].id;
		let copy = '';
		a.model.editTable(id, (t) => { t.removeCol(gone); copy = t.duplicateRow(row); });
		a.model.editTable(id, (t) => { t.revive('cols', gone); });
		expect(a.model.cell(id, copy, gone)).toBe('kept');
		a.model.editTable(id, (t) => { for (let i = 2; i < TABLE_MAX_COLS; i++) t.addCol({}); });
		let over = 'unset';
		a.model.editTable(id, (t) => { over = t.duplicateCol(gone); });
		expect(over).toBe('');
		expect(grid(a.model, id).cols).toHaveLength(TABLE_MAX_COLS);
	});

	// Mutation: clear by replacing the text, discarding a concurrent insertion.
	it("clearing cells deletes their characters and keeps a peer's typing made at once", () => {
		const { a, b, id } = setup({ cols: [{}], rows: [{ cells: [{ html: 'abc' }] }] });
		const view = grid(a.model, id), row = view.rows[0].id, col = view.cols[0].id;
		a.model.editTable(id, (t) => t.clearCells([[row, col]]));
		b.model.setCell(id, row, col, 'abcz');
		both(a.doc, b.doc);
		for (const peer of [a, b]) expect(cell(peer.doc, id, row, col).toString()).toBe('z');
	});

	// Mutation: omit the table grid from blockData or ignore it in sameBlocks.
	it("blockData carries a table's live grid, and sameBlocks tells a changed cell", () => {
		const { a, id } = setup({
			hrow: true, hcol: true, cols: [{ width: 200, color: 'blue' }, {}],
			rows: [{ color: 'red', cells: [{ html: 'safe', color: 'green' }, { html: 'x' }] }, { cells: [] }]
		});
		const view = grid(a.model, id), row = view.rows[0].id, col = view.cols[0].id;
		a.doc.transact(() => {
			const text = cell(a.doc, id, row, col);
			text.delete(0, text.length);
			text.insert(0, '<script>raw</script>');
		}, REMOTE);
		a.model.editTable(id, (t) => t.removeRow(view.rows[1].id));
		const before = a.model.blockData([id]);
		expect(before).toEqual([{ type: 'table', indent: 0, html: '', table: {
			hrow: true, hcol: true, cols: [{ width: 200, color: 'blue' }, {}],
			rows: [{ color: 'red', cells: [{ html: '<script>raw</script>', color: 'green' }, { html: 'x' }] }]
		} }]);
		expect(sameBlocks(before, a.model.blockData([id]))).toBe(true);
		a.model.setCell(id, row, col, 'changed');
		expect(sameBlocks(before, a.model.blockData([id]))).toBe(false);
	});
});
