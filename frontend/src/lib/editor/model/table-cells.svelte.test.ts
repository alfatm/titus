import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { sameBlocks } from './block-data';
import { CROSSING, LOCAL, PageModel } from './page';
import type { TableData, TableView } from './schema';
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

	// Mutation: omit the repair, snapshot too late, or track creation/repair in undo.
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
		const loser = at._item?.deleted ? 'aa' : 'bb';
		expect(at._item?.deleted !== bt._item?.deleted).toBe(true);
		both(a.doc, b.doc);
		expect(cell(a.doc, id, row, col).toString()).toBe(result);
		expect(cell(b.doc, id, row, col).toString()).toBe(result);
		ua.undo();
		ub.undo();
		both(a.doc, b.doc);
		for (const peer of [a, b]) {
			expect(cell(peer.doc, id, row, col)).toBeInstanceOf(Y.Text);
			expect(cell(peer.doc, id, row, col).toString()).toBe(loser);
		}
		ua.destroy();
		ub.destroy();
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
