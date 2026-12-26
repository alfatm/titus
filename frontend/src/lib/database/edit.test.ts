/**
 * Changes to a database's properties and views (D-052, D-054): one local transaction each, nothing written for no
 * change, deletions marked and undone whole, the table written on its first change, and two members at once. Each test
 * names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit, databaseUndo } from './edit';
import { FORMULA_MAX } from './formula/parse';
import { readDatabase, viewsOf } from './read';
import { NO_COVER, VIEWS_ALL_MAX, VIEWS_MAX } from './types';

const NAMES = { todo: 'Not started', doing: 'In progress', done: 'Done' };

/** A document, its editor, and a count of the updates it emitted. */
function fresh(): { doc: Y.Doc; edit: DatabaseEdit; updates: () => number } {
	const doc = new Y.Doc();
	let n = 0;
	doc.on('update', () => n++);
	return { doc, edit: new DatabaseEdit(doc), updates: () => n };
}

function sync(a: Y.Doc, b: Y.Doc): void {
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote');
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote');
}

function names(doc: Y.Doc): string[] {
	return readDatabase(doc).properties.map((p) => p.name);
}

describe('properties', () => {
	// Mutation: a new status written in several transactions (several undo steps) or without its three options, a
	// property placed last instead of after the one named.
	it('adds a property in one step, a status with its options, after the one named', () => {
		const { doc, edit, updates } = fresh();
		const undo = databaseUndo(doc);
		const a = edit.addProperty({ type: 'text', name: 'A' });
		edit.addProperty({ type: 'number', name: 'C' });
		const before = updates();
		edit.addProperty({ type: 'status', name: 'B', after: a ?? '', statusNames: NAMES });
		expect(updates() - before).toBe(1);
		expect(names(doc)).toEqual(['A', 'B', 'C']);
		expect(readDatabase(doc).properties[1].options.map((o) => [o.name, o.group, o.color])).toEqual([
			['Not started', 'todo', undefined],
			['In progress', 'doing', 'blue'],
			['Done', 'done', 'green']
		]);
		undo.undo();
		expect(names(doc)).toEqual(['A', 'C']);
	});

	// Mutation: a property asked for first placed last (`after: null` read as absent), or a twin key where it lands.
	it('adds a property first when asked, in one step', () => {
		const { doc, edit, updates } = fresh();
		edit.addProperty({ type: 'text', name: 'A' });
		edit.addProperty({ type: 'text', name: 'B' });
		const before = updates();
		expect(edit.addProperty({ type: 'number', name: 'First', after: null })).not.toBeNull();
		expect(updates() - before).toBe(1);
		expect(names(doc)).toEqual(['First', 'A', 'B']);
	});

	// Mutation: a change that changes nothing still writing, the 101st property made, a name past 200 kept whole.
	it('writes nothing for no change and keeps the limits', () => {
		const { doc, edit, updates } = fresh();
		const id = edit.addProperty({ type: 'text', name: 'x'.repeat(300) }) ?? '';
		expect(names(doc)[0]).toHaveLength(200);
		const before = updates();
		expect(edit.renameProperty(id, 'x'.repeat(250))).toBe(false);
		expect(edit.setType(id, 'text')).toBe(false);
		expect(edit.setFormat(id, null)).toBe(false);
		expect(edit.moveProperty(id, null)).toBe(false);
		expect(updates()).toBe(before);
		for (let i = 1; i < 100; i++) edit.addProperty({ type: 'text', name: `p${i}` });
		expect(edit.addProperty({ type: 'text', name: 'one too many' })).toBeNull();
	});

	// Mutation: the mark a restore left on the title's entry kept, so the column can never be renamed again.
	it("renames the title's column, one a restore marked too", () => {
		const { doc, edit, updates } = fresh();
		expect(edit.renameProperty('title', 'Task')).toBe(true);
		const before = updates();
		expect(edit.renameProperty('title', 'Task')).toBe(false);
		expect(updates()).toBe(before);
		(doc.getMap('props').get('title') as Y.Map<unknown>).set('deleted', true);
		expect(edit.renameProperty('title', 'Task')).toBe(true);
		expect(readDatabase(doc).titleName).toBe('Task');
	});

	// Mutation: a type change converting or dropping options, or a type back not bringing them back.
	it('changes a type without losing its options', () => {
		const { doc, edit } = fresh();
		const id = edit.addProperty({ type: 'select', name: 'S' }) ?? '';
		edit.addOption(id, 'Red', 'red');
		edit.setType(id, 'text');
		expect(readDatabase(doc).properties[0].options).toEqual([]);
		edit.setType(id, 'multi_select');
		expect(readDatabase(doc).properties[0].options.map((o) => o.name)).toEqual(['Red']);
		const empty = edit.addProperty({ type: 'text', name: 'T' }) ?? '';
		edit.setType(empty, 'status', NAMES);
		expect(readDatabase(doc).properties[1].options).toHaveLength(3);
	});

	// Mutation: a deletion that removes the entry or the views' references, so an undo cannot bring the grouping back.
	it('deletes a property as a mark, and an undo brings back the view grouped by it', () => {
		const { doc, edit } = fresh();
		const id = edit.addProperty({ type: 'select', name: 'S' }) ?? '';
		const [view] = readDatabase(doc).views;
		edit.setGroup(view.id, id);
		edit.saveFilters(view.id, null, [{ prop: id }]);
		const undo = databaseUndo(doc);
		edit.deleteProperty(id);
		expect(readDatabase(doc).properties).toEqual([]);
		expect(readDatabase(doc).views[0].group).toBeUndefined();
		expect((doc.getMap('props').get(id) as Y.Map<unknown>).get('deleted')).toBe(true);
		undo.undo();
		const back = readDatabase(doc);
		expect(back.properties.map((p) => p.id)).toEqual([id]);
		expect(back.views[0].group).toBe(id);
		expect(back.views[0].sorts).toEqual([{ prop: id }]);
	});

	// Mutation: a duplicate written in two steps, placed last, or losing its options.
	it('duplicates a property right after it with its options, in one step', () => {
		const { doc, edit } = fresh();
		const s = edit.addProperty({ type: 'select', name: 'S' }) ?? '';
		edit.addProperty({ type: 'text', name: 'T' });
		const red = edit.addOption(s, 'Red') ?? '';
		edit.deleteOption(s, edit.addOption(s, 'Gone') ?? '');
		const undo = databaseUndo(doc);
		edit.duplicateProperty(s, 'S copy');
		const db = readDatabase(doc);
		expect(db.properties.map((p) => p.name)).toEqual(['S', 'S copy', 'T']);
		expect(db.properties[1].options).toEqual([{ id: red, name: 'Red' }]);
		undo.undo();
		expect(names(doc)).toEqual(['S', 'T']);
	});

	// Mutation: an option moved to the wrong place, a colour outside the names written, a status group not set.
	it('orders, colours and groups options', () => {
		const { doc, edit } = fresh();
		const st = edit.addProperty({ type: 'status', name: 'St' }) ?? '';
		const a = edit.addOption(st, 'A') ?? '';
		const b = edit.addOption(st, 'B', 'blue', 'done') ?? '';
		expect(edit.moveOption(st, b, null)).toBe(true);
		expect(edit.recolorOption(st, a, 'chartreuse')).toBe(false);
		edit.setOptionGroup(st, a, 'doing');
		expect(readDatabase(doc).properties[0].options).toEqual([
			{ id: b, name: 'B', color: 'blue', group: 'done' },
			{ id: a, name: 'A', group: 'doing' }
		]);
	});
});

describe('a formula', () => {
	// Mutation: the text written on another kind of column or past the limit, a blank text written instead of the key
	// taken away, a write for no change (an empty undo step), or the text written in an undo step the member cannot
	// take back.
	it('sets its text in one step an undo takes back, within the limit, on a formula only', () => {
		const { doc, edit, updates } = fresh();
		const f = edit.addProperty({ type: 'formula', name: 'F' }) ?? '';
		const n = edit.addProperty({ type: 'number', name: 'N' }) ?? '';
		const undo = databaseUndo(doc);
		const expr = () => readDatabase(doc).properties[0].expr;
		const before = updates();
		expect(edit.setExpr(f, `prop("#${n}") * 2`)).toBe(true);
		expect(updates() - before).toBe(1);
		expect(expr()).toBe(`prop("#${n}") * 2`);
		expect(edit.setExpr(f, `prop("#${n}") * 2`)).toBe(false);
		expect(edit.setExpr(n, '1')).toBe(false);
		expect(edit.setExpr(f, '1'.repeat(FORMULA_MAX + 1))).toBe(false);
		expect(edit.setExpr(f, '1'.repeat(FORMULA_MAX))).toBe(true);
		expect(edit.setExpr(f, '  ')).toBe(true);
		const stored = doc.getMap('props').get(f) as Y.Map<unknown>;
		expect(stored.has('expr')).toBe(false);
		expect(edit.setExpr(f, '')).toBe(false);
		expect(updates() - before).toBe(3);
		undo.undo();
		expect(expr()?.length).toBe(FORMULA_MAX);
		undo.undo();
		undo.undo();
		expect(expr()).toBe('');
	});

	// Mutation: a duplicate formula left without its text or its number format.
	it('duplicates a formula with its text and format', () => {
		const { doc, edit } = fresh();
		const f = edit.addProperty({ type: 'formula', name: 'F' }) ?? '';
		edit.setExpr(f, '1 + 1');
		edit.setFormat(f, 'percent');
		edit.duplicateProperty(f, 'F copy');
		const copy = readDatabase(doc).properties[1];
		expect([copy.name, copy.type, copy.expr, copy.format]).toEqual(['F copy', 'formula', '1 + 1', 'percent']);
	});
});

describe('views', () => {
	// Mutation: the shown table not written on its first change, or written under another id than it is read under,
	// or adding a view making the table vanish.
	it('writes the table on its first change, under the id it was read under', () => {
		const { doc, edit } = fresh();
		edit.addProperty({ type: 'number', name: 'N' });
		const [shown] = readDatabase(doc).views;
		expect(doc.getMap('views').size).toBe(0);
		expect(edit.setWidth(shown.id, 'title', 300)).toBe(true);
		expect(doc.getMap('views').has(shown.id)).toBe(true);
		const other = new Y.Doc();
		const board = new DatabaseEdit(other).addView('board', 'Board');
		expect(readDatabase(other).views.map((v) => [v.kind, v.id === board])).toEqual([
			['table', false],
			['board', true]
		]);
	});

	// Mutation: a duplicate losing its columns' settings or its filter, or placed last.
	it('duplicates a view with every setting, right after it', () => {
		const { doc, edit } = fresh();
		const n = edit.addProperty({ type: 'number', name: 'N' }) ?? '';
		const [table] = readDatabase(doc).views;
		edit.setCalc(table.id, n, 'sum');
		edit.saveFilters(table.id, { op: 'and', items: [{ prop: n, is: 'gt', value: 1 }] }, []);
		edit.addView('list', 'List');
		const copy = edit.duplicateView(table.id, 'Copy') ?? '';
		const views = readDatabase(doc).views;
		expect(views.map((v) => v.name)).toEqual(['', 'Copy', 'List']);
		expect(views[1].id).toBe(copy);
		expect(views[1].columns.find((c) => c.prop === n)?.calc).toBe('sum');
		expect(views[1].filter).toEqual(views[0].filter);
	});

	// Mutation: a column moved before the title without the title given a key, a hidden title, a calculation that
	// does not fit written, a group by a number written.
	it('moves, hides and sets columns in one view', () => {
		const { doc, edit } = fresh();
		const n = edit.addProperty({ type: 'number', name: 'N' }) ?? '';
		const t = edit.addProperty({ type: 'text', name: 'T' }) ?? '';
		const [table] = readDatabase(doc).views;
		expect(edit.moveColumn(table.id, t, null)).toBe(true);
		expect(readDatabase(doc).views[0].columns.map((c) => c.prop)).toEqual([t, 'title', n]);
		expect(edit.moveColumn(table.id, 'title', n)).toBe(true);
		expect(readDatabase(doc).views[0].columns.map((c) => c.prop)).toEqual([t, n, 'title']);
		expect(readDatabase(doc).properties.map((p) => p.id)).toEqual([n, t]);
		expect(edit.setHidden(table.id, 'title', true)).toBe(false);
		expect(edit.setCalc(table.id, t, 'sum')).toBe(false);
		expect(edit.setGroup(table.id, 'title')).toBe(false);
		edit.setWidth(table.id, n, 10);
		expect(readDatabase(doc).views[0].columns.find((c) => c.prop === n)?.width).toBe(60);
	});

	// Mutation: saved filters not kept within the shape, or the same filters saved again written anew.
	it('saves filters for everyone once, within the limits', () => {
		const { doc, edit, updates } = fresh();
		const [table] = readDatabase(doc).views;
		const many = { op: 'and' as const, items: Array.from({ length: 60 }, () => ({ prop: 'title', is: 'empty' })) };
		expect(edit.saveFilters(table.id, many, [{ prop: 'title', desc: true }])).toBe(true);
		expect(readDatabase(doc).views[0].filter?.items).toHaveLength(50);
		const before = updates();
		expect(edit.saveFilters(table.id, many, [{ prop: 'title', desc: true }])).toBe(false);
		expect(updates()).toBe(before);
		expect(edit.saveFilters(table.id, null, [])).toBe(true);
		expect(readDatabase(doc).views[0].filter).toBeNull();
	});

	// Mutation: a calendar made or turned to writing a date of its own, a date property refused or one of another type
	// taken, the same choice written again, or the choice dropped when the view turns into a table and back.
	it('lays a calendar by the first date until one is chosen, and keeps the choice through its kinds', () => {
		const { doc, edit, updates } = fresh();
		const n = edit.addProperty({ type: 'number', name: 'N' }) ?? '';
		const due = edit.addProperty({ type: 'date', name: 'Due' }) ?? '';
		const start = edit.addProperty({ type: 'date', name: 'Start' }) ?? '';
		const cal = edit.addView('calendar', '') ?? '';
		const stored = (): unknown => (doc.getMap('views').get(cal) as Y.Map<unknown>).get('date');
		expect(stored()).toBeUndefined();
		expect(readDatabase(doc).views.find((v) => v.id === cal)?.date).toBe(due);
		expect(edit.setDate(cal, n)).toBe(false);
		expect(edit.setDate(cal, start)).toBe(true);
		const before = updates();
		expect(edit.setDate(cal, start)).toBe(false);
		expect(updates()).toBe(before);
		expect(edit.setKind(cal, 'table')).toBe(true);
		expect(edit.setKind(cal, 'calendar')).toBe(true);
		expect(stored()).toBe(start);
		expect(readDatabase(doc).views.find((v) => v.id === cal)).toMatchObject({ kind: 'calendar', date: start });
		const [table] = readDatabase(doc).views;
		expect(edit.setKind(table.id, 'calendar')).toBe(true);
		expect((doc.getMap('views').get(table.id) as Y.Map<unknown>).has('date')).toBe(false);
	});

	// Mutation: a cover naming a property that is no files one taken, `none` refused, the page's own not written as no
	// key, the same choice written again, a card size not cleared by null, or the choice dropped through the view's kinds.
	it("sets what a gallery's cards preview and their size, kept through its kinds", () => {
		const { doc, edit, updates } = fresh();
		const text = edit.addProperty({ type: 'text', name: 'T' }) ?? '';
		const files = edit.addProperty({ type: 'files', name: 'Photos' }) ?? '';
		const gallery = edit.addView('gallery', '') ?? '';
		const stored = (key: string): unknown => (doc.getMap('views').get(gallery) as Y.Map<unknown>).get(key);
		const shown = (): unknown => readDatabase(doc).views.find((v) => v.id === gallery);
		expect(edit.setCover(gallery, text)).toBe(false);
		expect(edit.setCover(gallery, 'elsewhere')).toBe(false);
		expect(edit.setCover(gallery, files)).toBe(true);
		const before = updates();
		expect(edit.setCover(gallery, files)).toBe(false);
		expect(updates()).toBe(before);
		expect(edit.setCover(gallery, NO_COVER)).toBe(true);
		expect(stored('cover')).toBe(NO_COVER);
		expect(edit.setCard(gallery, 'large')).toBe(true);
		expect(edit.setKind(gallery, 'table')).toBe(true);
		expect(edit.setKind(gallery, 'gallery')).toBe(true);
		expect(shown()).toMatchObject({ kind: 'gallery', cover: NO_COVER, card: 'large' });
		expect(edit.setCover(gallery, null)).toBe(true);
		expect(edit.setCard(gallery, null)).toBe(true);
		expect([stored('cover'), stored('card')]).toEqual([undefined, undefined]);
		expect(edit.setCard(gallery, null)).toBe(false);
	});

	// Mutation: an end property taken that is no date or is the view's date, month written instead of no key, the
	// same choice written again, the table at the left stored as shown, the title given a side column, or the settings
	// dropped through the view's kinds.
	it("sets a timeline's end, scale, its table at the left and the columns there, kept through its kinds", () => {
		const { doc, edit, updates } = fresh();
		const start = edit.addProperty({ type: 'date', name: 'Start' }) ?? '';
		const end = edit.addProperty({ type: 'date', name: 'End' }) ?? '';
		const text = edit.addProperty({ type: 'text', name: 'Note' }) ?? '';
		const timeline = edit.addView('timeline', '') ?? '';
		const stored = (key: string): unknown => (doc.getMap('views').get(timeline) as Y.Map<unknown>).get(key);
		const shown = () => readDatabase(doc).views.find((v) => v.id === timeline);
		expect(shown()?.date).toBe(start);
		expect(edit.setDateEnd(timeline, text)).toBe(false);
		expect(edit.setDateEnd(timeline, start)).toBe(false);
		expect(edit.setDateEnd(timeline, end)).toBe(true);
		const before = updates();
		expect(edit.setDateEnd(timeline, end)).toBe(false);
		expect(edit.setScale(timeline, null)).toBe(false);
		expect(edit.setSideShown(timeline, true)).toBe(false);
		expect(updates()).toBe(before);
		expect(edit.setScale(timeline, 'quarter')).toBe(true);
		expect(edit.setSideShown(timeline, false)).toBe(true);
		expect(stored('noSide')).toBe(true);
		expect(edit.setSideColumn(timeline, 'title', true)).toBe(false);
		expect(edit.setSideColumn(timeline, text, true)).toBe(true);
		expect(edit.setKind(timeline, 'table')).toBe(true);
		expect(edit.setKind(timeline, 'timeline')).toBe(true);
		expect(shown()).toMatchObject({ kind: 'timeline', dateEnd: end, scale: 'quarter', noSide: true });
		expect(shown()?.columns.find((c) => c.prop === text)?.side).toBe(true);
		expect(edit.setDateEnd(timeline, null)).toBe(true);
		expect(edit.setScale(timeline, null)).toBe(true);
		expect(edit.setSideShown(timeline, true)).toBe(true);
		expect(edit.setSideColumn(timeline, text, false)).toBe(true);
		expect([stored('dateEnd'), stored('scale'), stored('noSide')]).toEqual([undefined, undefined, undefined]);
		expect(shown()?.columns.some((c) => c.side === true)).toBe(false);
	});
});

describe('undo', () => {
	// Mutation: the undo tracking every origin, so it takes back another member's change.
	it("takes back this member's changes only", () => {
		const { doc, edit } = fresh();
		const undo = databaseUndo(doc);
		edit.addProperty({ type: 'text', name: 'Mine' });
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
		new DatabaseEdit(peer).addProperty({ type: 'text', name: 'Theirs' });
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');
		undo.undo();
		expect(names(doc)).toEqual(['Theirs']);
		expect(undo.undoStack).toHaveLength(0);
	});
});

describe('two members at once', () => {
	// Mutation: keys drawn without a random tail, so two properties added at one place at once tie and order apart.
	it('keeps both properties added at once, in one order on both', () => {
		const a = new Y.Doc();
		const b = new Y.Doc();
		new DatabaseEdit(a).addProperty({ type: 'text', name: 'First' });
		sync(a, b);
		new DatabaseEdit(a).addProperty({ type: 'text', name: 'From A' });
		new DatabaseEdit(b).addProperty({ type: 'text', name: 'From B' });
		sync(a, b);
		expect(names(a)).toHaveLength(3);
		expect(names(a)).toEqual(names(b));
		expect(names(a)[0]).toBe('First');
	});

	// Mutation: a move writing more than its own key, so two moves at once leave the documents in different orders.
	it('settles two moves at once into one order', () => {
		const a = new Y.Doc();
		const ea = new DatabaseEdit(a);
		const ids = ['A', 'B', 'C'].map((name) => ea.addProperty({ type: 'text', name }) ?? '');
		const b = new Y.Doc();
		sync(a, b);
		ea.moveProperty(ids[2], null);
		new DatabaseEdit(b).moveProperty(ids[0], ids[2]);
		sync(a, b);
		expect(names(a)).toEqual(names(b));
		expect(new Set(names(a))).toEqual(new Set(['A', 'B', 'C']));
	});

	// Mutation: a deleted property brought back by a rename made at the same time, or two views deleted at once
	// leaving no view at all.
	it('keeps a deletion against a rename, and shows the table when both views go at once', () => {
		const a = new Y.Doc();
		const ea = new DatabaseEdit(a);
		const p = ea.addProperty({ type: 'text', name: 'P' }) ?? '';
		const v1 = ea.addView('board', 'One') ?? '';
		const v2 = readDatabase(a).views.find((v) => v.id !== v1)?.id ?? '';
		const b = new Y.Doc();
		sync(a, b);
		const eb = new DatabaseEdit(b);
		ea.deleteProperty(p);
		eb.renameProperty(p, 'Renamed');
		ea.deleteView(v1);
		eb.deleteView(v2);
		sync(a, b);
		expect(readDatabase(a).properties).toEqual([]);
		expect(readDatabase(b).properties).toEqual([]);
		for (const doc of [a, b]) {
			const views = readDatabase(doc).views;
			expect(views).toHaveLength(1);
			expect(views[0].kind).toBe('table');
		}
	});
});

describe('views of one place (D-056)', () => {
	// Mutation: `viewsOf` not filtering by `set` (a block's views on the database's page, or the page's in a block), a
	// view of a block added without its `set`, or a block's first view written under the database's default id.
	it('keeps the views of each place apart', () => {
		const { doc, edit } = fresh();
		const own = edit.addView('board', 'Own') ?? '';
		const block = new DatabaseEdit(doc, 'SETaaaaaaaaa');
		expect(viewsOf(readDatabase(doc), 'SETaaaaaaaaa').views.map((v) => v.id)).toEqual(['SETaaaaaaaaa']);
		const first = block.addView('list', 'Mine') ?? '';
		const all = readDatabase(doc);
		expect(viewsOf(all).views.map((v) => v.name)).toEqual(['', 'Own']);
		expect(viewsOf(all, 'SETaaaaaaaaa').views.map((v) => v.name)).toEqual(['', 'Mine']);
		expect(viewsOf(all, 'SETaaaaaaaaa').views[0].id).toBe('SETaaaaaaaaa');
		expect(viewsOf(all, 'SETaaaaaaaaa').views.every((v) => v.set === 'SETaaaaaaaaa')).toBe(true);
		expect(viewsOf(all).views.some((v) => v.id === first)).toBe(false);
		expect(viewsOf(all, 'SETbbbbbbbbb').views).toHaveLength(1);
		expect(viewsOf(all, 'SETbbbbbbbbb').views[0].kind).toBe('table');
		// an edit of one place changes no view of another
		expect(block.renameView(own, 'Taken')).toBe(false);
		expect(edit.deleteView(first)).toBe(false);
		const copy = block.duplicateView(first, 'Copy') ?? '';
		expect(viewsOf(readDatabase(doc), 'SETaaaaaaaaa').views.find((v) => v.id === copy)?.set).toBe('SETaaaaaaaaa');
	});

	// Mutation: the last view of a place deleted (the block left to show a table it never chose), or the count taken over
	// every place, so a block's views keep the database's last one from being deleted.
	it('keeps the last view of a place', () => {
		const { doc, edit } = fresh();
		const block = new DatabaseEdit(doc, 'SETaaaaaaaaa');
		const only = block.addView('board', 'Only') ?? '';
		const two = viewsOf(readDatabase(doc), 'SETaaaaaaaaa').views.map((v) => v.id);
		expect(two).toHaveLength(2);
		expect(block.deleteView(two[0])).toBe(true);
		expect(block.deleteView(only)).toBe(false);
		expect(viewsOf(readDatabase(doc), 'SETaaaaaaaaa').views.map((v) => v.id)).toEqual([only]);
		const mine = edit.addView('list', 'One') ?? '';
		const ownViews = viewsOf(readDatabase(doc)).views.map((v) => v.id);
		expect(edit.deleteView(ownViews[0])).toBe(true);
		expect(edit.deleteView(mine)).toBe(false);
	});

	// Mutation: the limit counted over every place (a block refused once the database holds 50), or not at all, or the
	// whole database's 500 not kept.
	it('holds 50 views a place and 500 in all', () => {
		const { doc, edit } = fresh();
		for (let i = 1; i < VIEWS_MAX; i++) expect(edit.addView('table', `v${i}`)).not.toBeNull();
		expect(viewsOf(readDatabase(doc)).views).toHaveLength(VIEWS_MAX);
		expect(edit.addView('table', 'past')).toBeNull();
		const block = new DatabaseEdit(doc, 'SETaaaaaaaaa');
		expect(block.addView('table', 'b')).not.toBeNull();
		doc.transact(() => {
			for (let i = liveCount(doc); i < VIEWS_ALL_MAX; i++) {
				const view = new Y.Map<unknown>();
				doc.getMap('views').set(`x${i}`, view);
				view.set('kind', 'table');
				view.set('pos', `a${String(i).padStart(4, '0')}`);
				view.set('set', `SET${String(i).padStart(9, '0')}`);
			}
		});
		expect(readDatabase(doc).views).toHaveLength(VIEWS_ALL_MAX);
		expect(new DatabaseEdit(doc, 'SETcccccccccc').addView('table', 'past')).toBeNull();
	});
});

function liveCount(doc: Y.Doc): number {
	let n = 0;
	doc.getMap('views').forEach((v) => {
		if (v instanceof Y.Map && v.get('deleted') !== true) n++;
	});
	return n;
}

describe('relations', () => {
	const TARGET = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';

	function relations(doc: Y.Doc): Array<[string, string | undefined, string | undefined]> {
		return readDatabase(doc)
			.properties.filter((p) => p.type === 'relation')
			.map((p) => [p.name, p.target, p.mirror]);
	}

	// Mutation: a relation written in several steps or without its target or mirror, one made with a target or a
	// mirror the shape does not write, or made through `addProperty` with no target at all.
	it('makes a relation in one step, with what it points at', () => {
		const { doc, edit, updates } = fresh();
		const before = updates();
		const id = edit.addRelation({ target: TARGET, name: 'Projects' });
		expect(id).not.toBeNull();
		expect(updates() - before).toBe(1);
		expect(edit.addRelation({ target: TARGET, name: 'Tasks', mirror: 'rel-1', after: null })).not.toBeNull();
		expect(relations(doc)).toEqual([
			['Tasks', TARGET, 'rel-1'],
			['Projects', TARGET, undefined]
		]);
		expect(edit.addRelation({ target: TARGET.toUpperCase(), name: 'x' })).toBeNull();
		expect(edit.addRelation({ target: 'not a page', name: 'x' })).toBeNull();
		expect(edit.addRelation({ target: TARGET, name: 'x', mirror: 'bad id' })).toBeNull();
		expect(edit.addProperty({ type: 'relation', name: 'x' })).toBeNull();
		expect(relations(doc)).toHaveLength(2);
	});

	// Mutation: a type changed to or from a relation, so a property points at nothing or a relation's target is left
	// on a text.
	it('changes no type to or from a relation', () => {
		const { doc, edit } = fresh();
		const rel = edit.addRelation({ target: TARGET, name: 'R' }) ?? '';
		const text = edit.addProperty({ type: 'text', name: 'T' }) ?? '';
		expect(edit.setType(rel, 'text')).toBe(false);
		expect(edit.setType(text, 'relation')).toBe(false);
		expect(readDatabase(doc).properties.map((p) => p.type)).toEqual(['relation', 'text']);
	});

	// Mutation: a relation's copy losing its target (it would be skipped as malformed), or a mirror's copy its mirror
	// (it would become a relation of its own, holding values).
	it('duplicates a relation with its target, and a mirror with both', () => {
		const { doc, edit } = fresh();
		const rel = edit.addRelation({ target: TARGET, name: 'R' }) ?? '';
		const back = edit.addRelation({ target: TARGET, name: 'B', mirror: 'm1' }) ?? '';
		edit.duplicateProperty(rel, 'R2');
		edit.duplicateProperty(back, 'B2');
		expect(relations(doc)).toEqual([
			['R', TARGET, undefined],
			['R2', TARGET, undefined],
			['B', TARGET, 'm1'],
			['B2', TARGET, 'm1']
		]);
	});

	// Mutation: an undo of a deletion, or a redo of the making, bringing the relation back without its target or mirror.
	it('comes back whole with an undo of its deletion and a redo of its making', () => {
		const { doc, edit } = fresh();
		const undo = databaseUndo(doc);
		const back = edit.addRelation({ target: TARGET, name: 'B', mirror: 'm1' }) ?? '';
		edit.deleteProperty(back);
		expect(relations(doc)).toEqual([]);
		undo.undo();
		expect(relations(doc)).toEqual([['B', TARGET, 'm1']]);
		undo.undo();
		expect(relations(doc)).toEqual([]);
		undo.redo();
		expect(relations(doc)).toEqual([['B', TARGET, 'm1']]);
	});
});
