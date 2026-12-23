import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { LOCAL, PageModel } from './page';
import { sanitizeInline } from './sanitize';
import type { TableData, TableView } from './schema';
import { cellColor } from './table';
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
function cell(doc: Y.Doc, id: string, row: string, col: string): Y.Text {
	return (entries(doc, id, 'rows').get(row)!.get('cells') as Y.Map<Y.Text>).get(col)!;
}
function both(a: Y.Doc, b: Y.Doc): void { syncInto(a, b); syncInto(b, a); }

describe('table structure', () => {
	// Mutation: cells deferred until typing or input HTML not sanitised.
	it('a new table is 3 × 2 with every cell a text of its own, and a given grid is kept', () => {
		const { a, id } = setup();
		const view = grid(a.model, id);
		expect([view.rows.length, view.cols.length]).toEqual([3, 2]);
		expect(view.hrow).toBeUndefined();
		const texts = view.rows.flatMap((r) => view.cols.map((c) => cell(a.doc, id, r.id, c.id)));
		expect(new Set(texts).size).toBe(6);
		expect(texts.every((t) => t instanceof Y.Text && t.toString() === '')).toBe(true);
		const [next] = a.model.insert({}, [{ type: 'table', indent: 0, table: {
			hrow: true, cols: [{ width: 200 }, {}],
			rows: [{ color: 'red', cells: [{ html: '<b>x</b><script>bad</script>', color: 'blue' }] }, { cells: [] }]
		} }]);
		const v = grid(a.model, next);
		expect(v.hrow).toBe(true);
		expect(v.cols[0].width).toBe(200);
		expect(v.rows[0].color).toBe('red');
		expect(v.rows[0].cells[0]).toMatchObject({ html: '<b>x</b>', color: 'blue' });
		expect(v.rows[1].cells.map((c) => c.html)).toEqual(['', '']);
	});

	// Mutation: concurrent positions lack random tails.
	it('two people adding a row at one place both keep it, in one order', () => {
		const { a, b, id } = setup();
		const g = grid(a.model, id);
		let ar = '', br = '', ac = '', bc = '';
		a.model.editTable(id, (t) => { ar = t.addRow({ after: g.rows[0].id }); ac = t.addCol({ after: g.cols[0].id }); });
		b.model.editTable(id, (t) => { br = t.addRow({ after: g.rows[0].id }); bc = t.addCol({ after: g.cols[0].id }); });
		both(a.doc, b.doc);
		const x = grid(a.model, id), y = grid(b.model, id);
		expect(x).toEqual(y);
		expect(x.rows).toHaveLength(5);
		expect(x.cols).toHaveLength(4);
		expect(x.rows.slice(1, 3).map((r) => r.id)).toEqual(expect.arrayContaining([ar, br]));
		expect(x.cols.slice(1, 3).map((c) => c.id)).toEqual(expect.arrayContaining([ac, bc]));
		const rows = entries(a.doc, id, 'rows'), cols = entries(a.doc, id, 'cols');
		expect(rows.get(ar)!.get('pos')).not.toBe(rows.get(br)!.get('pos'));
		expect(cols.get(ac)!.get('pos')).not.toBe(cols.get(bc)!.get('pos'));
	});

	// Mutation: addRow / addCol skip the cells or the colours map (a missing cell reads '', so only the raw maps show it).
	it('a new row has a cell under every column, deleted ones too, and its colours map; a new column a cell in every row', () => {
		const { a, id } = setup();
		const v = grid(a.model, id);
		let row = '', col = '';
		a.model.editTable(id, (t) => {
			t.removeCol(v.cols[0].id);
			t.removeRow(v.rows[0].id);
			row = t.addRow({});
			col = t.addCol({});
		});
		const rows = entries(a.doc, id, 'rows');
		const cells = rows.get(row)!.get('cells') as Y.Map<Y.Text>;
		for (const c of v.cols) expect(cells.get(c.id)).toBeInstanceOf(Y.Text);
		expect(rows.get(row)!.get('colors')).toBeInstanceOf(Y.Map);
		for (const r of v.rows) expect((rows.get(r.id)!.get('cells') as Y.Map<Y.Text>).get(col)).toBeInstanceOf(Y.Text);
		a.model.editTable(id, (t) => t.setCellColor(row, v.cols[1].id, 'green'));
		expect(grid(a.model, id).rows.find((r) => r.id === row)!.cells.find((c) => c.col === v.cols[1].id)!.color).toBe('green');
	});

	// Mutation: missing crossing cell causes a row to disappear or is invented.
	it('a row and a column added at once leave the crossing cell missing, read as empty', () => {
		const { a, b, id } = setup();
		let row = '', col = '';
		a.model.editTable(id, (t) => { row = t.addRow({}); });
		b.model.editTable(id, (t) => { col = t.addCol({}); });
		both(a.doc, b.doc);
		for (const peer of [a, b]) {
			const v = grid(peer.model, id);
			expect([v.rows.length, v.cols.length]).toEqual([4, 3]);
			expect(v.rows.find((r) => r.id === row)!.cells.find((c) => c.col === col)!.html).toBe('');
			expect((entries(peer.doc, id, 'rows').get(row)!.get('cells') as Y.Map<Y.Text>).has(col)).toBe(false);
		}
	});

	// Mutation: deletion removes entries instead of marking them.
	it("a column deleted while someone types in it hides the typing, and the deleter's undo brings it back", () => {
		for (const kind of ['cols', 'rows'] as const) {
			const { a, b, id } = setup();
			const v = grid(a.model, id), row = v.rows[1].id, col = v.cols[1].id;
			const undo = new PageUndo(a.model);
			undo.structural(null, () => a.model.editTable(id, (t) => {
				if (kind === 'cols') t.removeCol(col); else t.removeRow(row);
			}));
			b.doc.transact(() => cell(b.doc, id, row, col).insert(0, 'zz'), LOCAL);
			both(a.doc, b.doc);
			for (const peer of [a, b]) expect(grid(peer.model, id)[kind].some((e) => e.id === (kind === 'cols' ? col : row))).toBe(false);
			undo.undo();
			both(a.doc, b.doc);
			for (const peer of [a, b]) expect(grid(peer.model, id).rows.find((r) => r.id === row)!.cells.find((c) => c.col === col)!.html).toBe('zz');
			undo.destroy();
		}
	});

	// Mutation: a move replaces the entry and loses concurrent typing.
	it('a row moved while someone types in it keeps the typing', () => {
		for (const kind of ['rows', 'cols'] as const) {
			const { a, b, id } = setup();
			const v = grid(a.model, id), row = v.rows[2].id, col = v.cols[1].id;
			a.model.editTable(id, (t) => {
				if (kind === 'rows') t.moveRow(row, { before: v.rows[0].id });
				else t.moveCol(col, { before: v.cols[0].id });
			});
			b.doc.transact(() => cell(b.doc, id, row, col).insert(0, 'typed'), LOCAL);
			both(a.doc, b.doc);
			for (const peer of [a, b]) {
				const now = grid(peer.model, id);
				expect(now[kind][0].id).toBe(kind === 'rows' ? row : col);
				expect(now.rows.find((r) => r.id === row)!.cells.find((c) => c.col === col)!.html).toBe('typed');
			}
		}
	});

	// Mutation: omit the last-live-entry guard or count deleted entries.
	it('the last live row and the last live column are never removed', () => {
		const { a, id } = setup({ cols: [{}], rows: [{ cells: [] }, { cells: [] }] });
		const v = grid(a.model, id);
		a.model.editTable(id, (t) => {
			expect(t.removeRow(v.rows[0].id)).toBe(true);
			expect(t.removeRow(v.rows[1].id)).toBe(false);
			expect(t.removeCol(v.cols[0].id)).toBe(false);
		});
		expect(grid(a.model, id).rows).toHaveLength(1);
	});

	// Mutation: an off-by-one maximum or silent truncation.
	it('limits: 60 columns, 1000 rows, and a grid past them is refused whole', () => {
		const { a, id } = setup({ cols: Array.from({ length: 60 }, () => ({})), rows: [{ cells: [] }] });
		a.model.editTable(id, (t) => expect(t.addCol({})).toBe(''));
		const [many] = a.model.insert({}, [{ type: 'table', indent: 0, table: { cols: [{}], rows: Array.from({ length: 1000 }, () => ({ cells: [] })) } }]);
		a.model.editTable(many, (t) => expect(t.addRow({})).toBe(''));
		for (const table of [
			{ cols: Array.from({ length: 61 }, () => ({})), rows: [] },
			{ cols: [{}], rows: Array.from({ length: 1001 }, () => ({ cells: [] })) },
			{ cols: [{}], rows: [{ cells: [{ html: '' }, { html: '' }] }] }
		]) expect(a.model.insert({}, [{ type: 'table', indent: 0, table }])).toEqual([]);
		expect(a.model.blocks()).toHaveLength(2);
	});

	// Mutation: wrong width bounds or reversed colour precedence.
	it("widths clamp, colours are checked, and a cell shows its own colour, else its row's, else its column's", () => {
		const { a, id } = setup();
		const v = grid(a.model, id), r = v.rows[0].id, c = v.cols[0].id;
		a.model.editTable(id, (t) => { t.setWidth(c, 20); t.setRowColor(r, 'teal'); });
		expect(grid(a.model, id).cols[0].width).toBe(60);
		expect(grid(a.model, id).rows[0].color).toBeUndefined();
		a.model.editTable(id, (t) => { t.setWidth(c, 5000); t.setColColor(c, 'red'); t.setRowColor(r, 'blue'); t.setCellColor(r, c, 'green'); });
		expect(grid(a.model, id).cols[0].width).toBe(1200);
		expect(cellColor(grid(a.model, id), 0, 0)).toBe('green');
		a.model.editTable(id, (t) => { t.setWidth(c, null); t.setCellColor(r, c, null); });
		expect(grid(a.model, id).cols[0].width).toBeUndefined();
		expect(cellColor(grid(a.model, id), 0, 0)).toBe('blue');
		a.model.editTable(id, (t) => t.setRowColor(r, null));
		expect(cellColor(grid(a.model, id), 0, 0)).toBe('red');
		const col = entries(a.doc, id, 'cols').get(c)!;
		for (const [stored, read] of [[5000, 1200], [10, 60], [250.5, 250.5], [NaN, undefined], ['200', undefined]] as const) {
			col.set('width', stored);
			expect(grid(a.model, id).cols[0].width).toBe(read);
		}
	});

	// Mutation: write false instead of deleting the header key.
	it('the header flags set and clear', () => {
		const { a, id } = setup();
		a.model.editTable(id, (t) => { t.setHeader({ hrow: true }); t.setHeader({ hcol: true }); t.setHeader({ hrow: false }); });
		expect(grid(a.model, id)).toMatchObject({ hcol: true });
		expect(raw(a.doc, id).has('hrow')).toBe(false);
	});

	// Mutation: copied grid missing, shares cells, or includes deleted entries.
	it('duplicating a table copies its live grid with its ids, each cell a text of its own', () => {
		const { a, id } = setup();
		const v = grid(a.model, id);
		a.model.editTable(id, (t) => { t.removeRow(v.rows[0].id); t.removeCol(v.cols[0].id); t.setHeader({ hrow: true }); });
		const copy = a.model.duplicate(id);
		expect(grid(a.model, copy)).toEqual(grid(a.model, id));
		const r = v.rows[1].id, c = v.cols[1].id;
		a.doc.transact(() => cell(a.doc, copy, r, c).insert(0, 'copy'), LOCAL);
		expect(cell(a.doc, id, r, c).toString()).toBe('');
		expect(entries(a.doc, copy, 'rows').size).toBe(2);
		expect(entries(a.doc, copy, 'cols').size).toBe(1);
	});

	// Mutation: conversion guard removed.
	it('a table is never converted, to or from', () => {
		const { a, id } = setup();
		const [p] = a.model.insert({}, [{ type: 'p', indent: 0, html: 'x' }]);
		const before = a.model.blocks();
		a.model.convert(id, 'p');
		a.model.convert(p, 'table');
		expect(a.model.blocks()).toEqual(before);
	});

	// Mutation: twin keys are not deterministically re-keyed before placement.
	it('rows sharing one key are re-keyed the same way on two clients before placing next to them', () => {
		const { a, b, id } = setup();
		const v = grid(a.model, id);
		const rows = entries(a.doc, id, 'rows');
		rows.get(v.rows[1].id)!.set('pos', rows.get(v.rows[0].id)!.get('pos'));
		syncInto(a.doc, b.doc);
		const first = grid(a.model, id).rows[0].id;
		a.model.editTable(id, (t) => t.addRow({ after: first }));
		b.model.editTable(id, (t) => t.addRow({ after: first }));
		const twinPos = (doc: Y.Doc) => [v.rows[0].id, v.rows[1].id].map((r) => entries(doc, id, 'rows').get(r)!.get('pos'));
		expect(twinPos(a.doc)).toEqual(twinPos(b.doc));
		expect(new Set(twinPos(a.doc)).size).toBe(2);
		both(a.doc, b.doc);
		expect(grid(a.model, id)).toEqual(grid(b.model, id));
		expect(grid(a.model, id).rows).toHaveLength(5);
	});

	// Mutation: broken peer data throws or is changed.
	it('a table without its rows map reads empty and its changes do nothing', () => {
		const { a, id } = setup();
		raw(a.doc, id).delete('rows');
		expect(grid(a.model, id)).toEqual({ cols: [], rows: [] });
		let result = 'not called';
		a.model.editTable(id, (t) => { result = t.addRow({}); t.setHeader({ hrow: true }); });
		expect(result).toBe('');
		expect(grid(a.model, id)).toEqual({ cols: [], rows: [] });
	});

	// Mutation: a delete-and-insert instead of a diff (the peer's character moves out of the middle); a cell made
	// inside `setCells` (the crossing would exist after it); the cell HTML not sanitised.
	it('setCells writes each named cell by a diff, sanitised, and skips a missing or deleted one', () => {
		const { a, b, id } = setup({ cols: [{}, {}], rows: [{ cells: [{ html: 'ab' }, { html: 'cd' }] }, { cells: [{ html: 'ef' }, { html: 'gh' }] }] });
		const v = grid(a.model, id);
		const [r0, r1] = [v.rows[0].id, v.rows[1].id];
		const [c0, c1] = [v.cols[0].id, v.cols[1].id];
		// a crossing cell: a row here and a column there, added at once
		let row = '', col = '';
		a.model.editTable(id, (t) => { row = t.addRow({}); });
		b.model.editTable(id, (t) => { col = t.addCol({}); });
		both(a.doc, b.doc);
		a.model.editTable(id, (t) => { t.removeRow(r1); });
		both(a.doc, b.doc);
		// the peer types inside the first cell while this side rewrites it
		b.doc.transact(() => cell(b.doc, id, r0, c0).insert(1, 'Z'), LOCAL);
		const unsafe = '<script>alert(1)</script><b>y</b>';
		expect(() =>
			a.model.editTable(id, (t) => t.setCells([[r0, c0, 'abX'], [r0, c1, unsafe], [row, col, 'no'], [r1, c0, 'gone']]))
		).not.toThrow();
		expect(cell(a.doc, id, r0, c1).toString()).toBe(sanitizeInline(unsafe));
		expect(cell(a.doc, id, r0, c1).toString()).not.toContain('script');
		expect((entries(a.doc, id, 'rows').get(row)!.get('cells') as Y.Map<Y.Text>).has(col)).toBe(false);
		expect(cell(a.doc, id, r1, c0).toString()).toBe('ef');
		both(a.doc, b.doc);
		for (const peer of [a, b]) expect(cell(peer.doc, id, r0, c0).toString()).toBe('aZbX');
	});

	// Mutation: a revive that makes a fresh row (a new id, empty cells); true for a live row.
	it('revive clears a deleted row\'s mark, its cells\' text intact, and refuses a live or absent one', () => {
		const { a, id } = setup();
		const v = grid(a.model, id);
		const [r0, r1] = [v.rows[0].id, v.rows[1].id];
		const [c0, c1] = [v.cols[0].id, v.cols[1].id];
		a.model.setCell(id, r1, c0, 'kept');
		a.model.setCell(id, r1, c1, '<b>too</b>');
		a.model.editTable(id, (t) => { t.removeRow(r1); });
		expect(grid(a.model, id).rows.map((r) => r.id)).toEqual([r0, v.rows[2].id]);
		const answers: boolean[] = [];
		a.model.editTable(id, (t) => {
			answers.push(t.revive('rows', r1), t.revive('rows', r0), t.revive('rows', 'absent0000'), t.revive('cols', c0));
		});
		expect(answers).toEqual([true, false, false, false]);
		const after = grid(a.model, id);
		expect(after.rows.map((r) => r.id)).toEqual(v.rows.map((r) => r.id)); // back where it stood, under its id
		expect(after.rows[1].cells.map((c) => c.html)).toEqual(['kept', '<b>too</b>']);
		expect(entries(a.doc, id, 'rows').get(r1)!.has('deleted')).toBe(false);
	});
});
