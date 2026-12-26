/**
 * The page model over a `Y.Doc`: flat blocks ordered by fractional position, edited as one document by several
 * people at once. The mutations these catch: ordering by array position instead of `(pos, id)` (a move that
 * drops the other person's typing, inserts that land in the wrong place, two converged orders that differ),
 * a subtree rule off by one, `convert` leaking a previous type's fields, and an observer reporting too much or
 * the wrong origin. Named `*.svelte.test.ts` for its jsdom: `insert` and `setText` put rich HTML through the
 * sanitiser, which needs a DOM.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { columnsOf, isRow } from './columns';
import { LOCAL, LOCK, PageModel, UPLOADED } from './page';
import type { NewBlock } from './schema';
import { PageUndo } from './undo';

const REMOTE = Symbol('titus.test.remote');

function freshPage(): { doc: Y.Doc; model: PageModel } {
	const doc = new Y.Doc();
	return { doc, model: new PageModel(doc) };
}

const p = (html = ''): NewBlock => ({ type: 'p', indent: 0, html });

/** The ids of the page's blocks, in order. */
function ids(model: PageModel): string[] {
	return model.blocks().map((b) => b.id);
}

/** Brings `into` up to date with `from`, as the server would, under a non-local origin. */
function syncInto(from: Y.Doc, into: Y.Doc): void {
	Y.applyUpdate(into, Y.encodeStateAsUpdate(from, Y.encodeStateVector(into)), REMOTE);
}

describe('order', () => {
	it('inserts before, after and at the end, keeping the order', () => {
		const { model } = freshPage();
		const [base] = model.insert({}, [p('base')]);
		const [after] = model.insert({ after: base }, [p('after')]);
		const [before] = model.insert({ before: base }, [p('before')]);
		const [end] = model.insert({}, [p('end')]);
		expect(ids(model)).toEqual([before, base, after, end]);
		expect(model.block(after)?.html).toBe('after');
	});

	it('places a run of inserted blocks in the given order', () => {
		const { model } = freshPage();
		const [first] = model.insert({}, [p('first')]);
		const run = model.insert({ after: first }, [p('a'), p('b'), p('c')]);
		expect(ids(model)).toEqual([first, ...run]);
		expect(model.blocks().map((b) => b.html)).toEqual(['first', 'a', 'b', 'c']);
	});

	it('a key drawn for a new block carries a random tail of six characters, the last never 0', () => {
		// the mutation: the tail cut back to three (two blocks inserted at one place at once collide in practice), or its
		// last character allowed to be `0` (a key fractional-indexing refuses as a neighbour; a draw ends in one about once
		// in fifty, so three hundred draws let such a mutant through about once in three hundred runs)
		const { model } = freshPage();
		const placed: string[] = [];
		for (let i = 0; i < 300; i++) placed.push(...model.insert({}, [p()]));
		// each key at the end is the integer part after the last one (`a0`…`az`, then `b00`…) and the tail
		for (const id of placed) expect(model.block(id)!.pos).toMatch(/^(a[0-9A-Za-z]|b[0-9A-Za-z]{2})[0-9A-Za-z]{5}[1-9A-Za-z]$/);
		expect(ids(model)).toEqual(placed);
	});

	it('inserts nothing when the anchor is not in the page', () => {
		const { model } = freshPage();
		expect(model.insert({ before: 'nope' }, [p()])).toEqual([]);
		expect(model.blocks()).toEqual([]);
	});

	it('refuses an unknown anchor for move and ends up at the tail with neither anchor', () => {
		const { model } = freshPage();
		const [a, b] = model.insert({}, [p('a'), p('b')]);
		model.move([a], { before: 'nope' });
		expect(ids(model)).toEqual([a, b]);
		model.move([a], {});
		expect(ids(model)).toEqual([b, a]);
	});
});

describe('fields', () => {
	it('normalises a new block the way offidia normalises a loaded one', () => {
		const { model } = freshPage();
		const [id] = model.insert(
			{},
			[{ type: 'callout', indent: 99, html: '<script>x</script>hi', color: 'nope' }]
		);
		const block = model.block(id);
		expect(block?.type).toBe('callout');
		expect(block?.icon).toBe('💡');
		expect(block?.indent).toBe(8); // clamped to MAX_INDENT
		expect(block?.html).toBe('hi'); // sanitised on the way in
		expect(block?.color).toBeUndefined();
	});

	it('stores absent defaults as absent keys', () => {
		const { model } = freshPage();
		const [id] = model.insert(
			{},
			[{ type: 'todo', indent: 0, html: 't', checked: false, open: false, lang: '', color: '' }]
		);
		const block = model.block(id);
		expect(block?.checked).toBeUndefined();
		expect(block?.indent).toBe(0);
		expect(model.doc.getMap<Y.Map<unknown>>('blocks').get(id)?.has('indent')).toBe(false);
	});

	it('deletes keys for falsy values through set, and keeps the truthy ones', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [{ type: 'todo', indent: 1, html: 't', checked: true }]);
		model.set(id, { checked: false, indent: 0 });
		expect(model.block(id)?.checked).toBeUndefined();
		expect(model.block(id)?.indent).toBe(0);
		model.set(id, { icon: '⭐', size: 12, align: 'right', wrap: true });
		expect(model.block(id)).toMatchObject({ icon: '⭐', size: 12, align: 'right', wrap: true });
		model.set(id, { icon: '', size: 0, align: undefined, wrap: false });
		const cleared = model.block(id);
		expect(cleared?.icon).toBeUndefined();
		expect(cleared?.size).toBeUndefined();
		expect(cleared?.align).toBeUndefined();
		expect(cleared?.wrap).toBeUndefined();
	});

	it('keeps code text plain and rich text as HTML', () => {
		const { model } = freshPage();
		const [code] = model.insert({}, [{ type: 'code', indent: 0, text: 'let a = 1;\n' }]);
		expect(model.block(code)?.text).toBe('let a = 1;\n');
		expect(model.block(code)?.html).toBeUndefined();
		model.setText(code, 'let b = 2;\n');
		expect(model.block(code)?.text).toBe('let b = 2;\n');
		const [rich] = model.insert({}, [p('x')]);
		model.setText(rich, '<b>bold</b> & <blink>gone</blink>');
		expect(model.block(rich)?.html).toBe('<b>bold</b> &amp; gone');
	});

	it('keeps the title as a mergeable text', () => {
		const { model } = freshPage();
		model.setTitle('Hello');
		expect(model.title()).toBe('Hello');
		model.setTitle('Hello there');
		expect(model.title()).toBe('Hello there');
	});
});

describe('convert', () => {
	it('keeps the HTML between rich types', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [{ type: 'p', indent: 0, html: 'keep <b>this</b>' }]);
		model.convert(id, 'h2');
		expect(model.block(id)).toMatchObject({ type: 'h2', html: 'keep <b>this</b>' });
	});

	it('bridges rich to code through plain text, <br> to newline', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [p('a<br>b &amp; c')]);
		model.convert(id, 'code');
		expect(model.block(id)).toMatchObject({ type: 'code', text: 'a\nb & c' });
		expect(model.block(id)?.html).toBeUndefined();
	});

	it('bridges code to rich through escaping, newline to <br>', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [{ type: 'code', indent: 0, text: 'x&y\n<b>z</b>' }]);
		model.convert(id, 'p');
		expect(model.block(id)).toMatchObject({ type: 'p', html: 'x&amp;y<br>&lt;b&gt;z&lt;/b&gt;' });
		expect(model.block(id)?.text).toBeUndefined();
	});

	it('drops the old type\'s fields and keeps the shared text out of sight', () => {
		const { model } = freshPage();
		const [todo] = model.insert({}, [{ type: 'todo', indent: 0, html: 't', checked: true }]);
		model.convert(todo, 'p');
		expect(model.block(todo)?.checked).toBeUndefined();
		const [code] = model.insert({}, [{ type: 'code', indent: 0, text: 'x' }]);
		model.convert(code, 'divider');
		expect(model.block(code)?.text).toBeUndefined();
		const [rich] = model.insert({}, [p('html')]);
		model.convert(rich, 'divider');
		expect(model.block(rich)?.html).toBeUndefined();
		// the shared text was never deleted: coming back to a rich type reads it again
		model.convert(rich, 'p');
		expect(model.block(rich)?.html).toBe('html');
	});

	it('keeps toggle and open between heading types only', () => {
		const { model } = freshPage();
		const [id] = model.insert(
			{},
			[{ type: 'h1', indent: 0, html: 'T', toggle: true, open: true }]
		);
		model.convert(id, 'h3');
		expect(model.block(id)).toMatchObject({ type: 'h3', toggle: true, open: true, html: 'T' });
		model.convert(id, 'p');
		expect(model.block(id)).toMatchObject({ type: 'p', html: 'T' });
		expect(model.block(id)?.toggle).toBeUndefined();
		expect(model.block(id)?.open).toBeUndefined();
	});

	it('starts a toggle open and a callout with the default icon', () => {
		const { model } = freshPage();
		const [tg] = model.insert({}, [p('fold')]);
		model.convert(tg, 'toggle');
		expect(model.block(tg)).toMatchObject({ type: 'toggle', open: true, html: 'fold' });
		const [co] = model.insert({}, [{ type: 'quote', indent: 0, html: 'q', icon: '⭐' }]);
		model.convert(co, 'callout');
		expect(model.block(co)?.icon).toBe('💡'); // the old icon goes with the old type's fields
	});
});

describe('indent and subtree', () => {
	it('reports index and subtreeEnd along the nesting', () => {
		const { model } = freshPage();
		const [a, b, c, d, e] = model.insert({}, [
			{ ...p('a'), indent: 0 },
			{ ...p('b'), indent: 1 },
			{ ...p('c'), indent: 2 },
			{ ...p('d'), indent: 1 },
			{ ...p('e'), indent: 0 }
		]);
		expect(model.index(c)).toBe(2);
		expect(model.index('nope')).toBe(-1);
		expect(model.subtreeEnd(a)).toBe(4);
		expect(model.subtreeEnd(b)).toBe(3);
		expect(model.subtreeEnd(c)).toBe(3); // c has no children: its subtree is itself
		expect(model.subtreeEnd(e)).toBe(5);
		expect(ids(model)).toEqual([a, b, c, d, e]);
	});

	it('shifts the whole subtree along and clamps at the rules of canShift', () => {
		const { model } = freshPage();
		const [first, second] = model.insert({}, [p('first'), p('second')]);
		expect(model.canShift(first, 1)).toBe(false); // nothing before it to hang under
		expect(model.canShift(first, -1)).toBe(false);
		model.shiftIndent(second, 1);
		expect(model.block(second)?.indent).toBe(1);
		expect(model.canShift(second, 1)).toBe(false); // previous block is at depth 0: 1 + 1 would be 2
		model.shiftIndent(second, -1);
		expect(model.block(second)?.indent).toBe(0);
		// a subtree moves together: parent and both children gain the indent
		const [x, y, z, tail] = model.insert({}, [p('x'), p('y'), p('z'), p('tail')]);
		model.shiftIndent(y, 1); // y under x
		model.shiftIndent(z, 1); // z one step in
		model.shiftIndent(z, 1); // z under y: one step per Tab, as offidia
		expect(model.canShift(tail, 1)).toBe(true); // previous block z is at depth 2: up to 3 is fine
		model.shiftIndent(x, 1); // the whole subtree x,y,z
		expect(model.blocks().map((b) => b.indent)).toEqual([0, 0, 1, 2, 3, 0]);
		expect(model.block(tail)?.indent).toBe(0);
	});

	it('refuses to indent past MAX_INDENT', () => {
		const { model } = freshPage();
		const [head, deep] = model.insert({}, [p('head'), p('deep')]);
		model.set(head, { indent: 8 });
		model.set(deep, { indent: 8 });
		expect(model.canShift(deep, 1)).toBe(false);
		model.shiftIndent(deep, 1);
		expect(model.block(deep)?.indent).toBe(8);
	});
});

describe('move, duplicate, moveBy', () => {
	it('keeps the typing of another person who is in the moved block', () => {
		const a = freshPage();
		const b = freshPage();
		const [x, y] = a.model.insert({}, [p('one'), p('')]);
		syncInto(a.doc, b.doc);

		b.model.setText(y, 'hello'); // person B types in y
		a.model.move([y], { before: x }); // person A moves y to the top
		syncInto(b.doc, a.doc);
		syncInto(a.doc, b.doc);

		for (const { model } of [a, b]) {
			expect(ids(model)).toEqual([y, x]);
			expect(model.block(y)?.html).toBe('hello');
			expect(model.block(x)?.html).toBe('one');
		}
	});

	it('gives two concurrent inserts at one anchor different positions', () => {
		// the mutation: drawing keys without a random tail — both sides draw the same key and twins converge
		const a = freshPage();
		const b = freshPage();
		const [anchor] = a.model.insert({}, [p('anchor')]);
		syncInto(a.doc, b.doc);

		const [fromA] = a.model.insert({ after: anchor }, [p('A')]);
		const [fromB] = b.model.insert({ after: anchor }, [p('B')]);
		syncInto(b.doc, a.doc);
		syncInto(a.doc, b.doc);

		const posA = a.model.block(fromA)?.pos;
		const posB = a.model.block(fromB)?.pos;
		expect(posA).not.toBe(posB);
		expect(b.model.block(fromA)?.pos).toBe(posA); // both docs hold the same two keys
		expect(b.model.block(fromB)?.pos).toBe(posB);
		const order = ids(a.model);
		expect(order[0]).toBe(anchor); // both landed right after the anchor
		expect(order.slice(1).sort()).toEqual([fromA, fromB].sort());
		expect(ids(b.model)).toEqual(order); // one order, on both sides
	});

	it('moves a run of blocks keeping their relative order, and shifts indent when told', () => {
		const { model } = freshPage();
		const [a, b, c, d] = model.insert({}, [p('a'), p('b'), p('c'), p('d')]);
		model.move([c, b], { before: a });
		expect(ids(model)).toEqual([b, c, a, d]); // given order shuffled, document order kept
		model.move([b, c], { after: d }, 1);
		expect(ids(model)).toEqual([a, d, b, c]);
		expect(model.block(b)?.indent).toBe(1);
		expect(model.block(c)?.indent).toBe(1);
		model.move([c], { before: a }, -1);
		expect(model.block(c)?.indent).toBe(0);
	});

	it('removes blocks and keeps the rest', () => {
		const { doc, model } = freshPage();
		const [a, b, c] = model.insert({}, [p('a'), p('b'), p('c')]);
		model.remove([b]);
		expect(ids(model)).toEqual([a, c]);
		expect(model.block(b)).toBeUndefined();
		expect(model.index(b)).toBe(-1);
		// a mark, not a delete: the entry stays in the document, and every mutation naming it is a no-op
		model.setText(b, 'typed');
		model.set(b, { icon: 'x' });
		model.convert(b, 'h1');
		const entry = doc.getMap('blocks').get(b) as Y.Map<unknown>;
		expect(entry).toBeInstanceOf(Y.Map);
		expect(entry.get('deleted')).toBe(true);
		expect(entry.has('icon')).toBe(false);
		expect(entry.get('type')).toBe('p');
	});

	it('marks a removed block absent and brings it and its typing back on undo', () => {
		// the mutation: `blocksMap.delete` — a hard delete drops the peer's concurrent text with the block
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('hello')]);
		syncInto(a.doc, b.doc);
		const undoA = new PageUndo(a.model);

		undoA.structural({ selection: [id] }, () => a.model.remove([id]));
		b.model.setText(id, 'hello there'); // person B had not seen the removal yet
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) {
			expect(model.blocks()).toHaveLength(0);
			expect(model.block(id)).toBeUndefined();
		}

		expect(undoA.undo()).toEqual({ selection: [id] }); // the mark going away is the whole undo
		syncInto(a.doc, b.doc);
		for (const { model } of [a, b]) {
			expect(model.block(id)?.html).toBe('hello there'); // and B's text comes back with it
		}
	});

	it('duplicates a block with its subtree, with fresh ids, just after it', () => {
		const { model } = freshPage();
		const [a, b, tail] = model.insert({}, [p('A'), { ...p('B'), indent: 1 }, p('tail')]);
		model.set(a, { icon: '⭐' });
		const copy = model.duplicate(a);
		const all = model.blocks();
		expect(copy).toBeTruthy();
		expect(all.map((x) => x.id)).toEqual([a, b, copy, all[3].id, tail]); // copy + copy-of-child, right after
		expect(all[3].id).not.toBe(b); // the child was copied too, under a fresh id
		expect(all[2]).toMatchObject({ html: 'A', indent: 0, icon: '⭐' });
		expect(all[3]).toMatchObject({ html: 'B', indent: 1 });
		// the copy is its own block: typing in one does not touch the other
		model.setText(copy, 'A edited');
		expect(model.block(a)?.html).toBe('A');
		expect(model.block(all[3].id)?.html).toBe('B');
	});

	it('moves a block with its subtree past the neighbour chunk, both ways, no-op at the edges', () => {
		const { model } = freshPage();
		const [a, b, c] = model.insert({}, [p('a'), { ...p('b'), indent: 1 }, p('c')]);
		model.moveBy(a, -1); // already at the top
		expect(ids(model)).toEqual([a, b, c]);
		model.moveBy(a, 1); // a and its child b past c
		expect(ids(model)).toEqual([c, a, b]);
		model.moveBy(a, -1); // the a-subtree back down past c
		expect(ids(model)).toEqual([a, b, c]);
		model.moveBy(c, 1); // already at the bottom
		expect(ids(model)).toEqual([a, b, c]);
		model.moveBy(b, 1); // the child past its parent's next sibling
		expect(ids(model)).toEqual([a, c, b]);
	});
});

describe('observe', () => {
	it('reports exactly the changed ids with the local origin, on insert, text, field and removal', () => {
		const { model } = freshPage();
		const seen: Array<{ ids: string[]; origin: unknown }> = [];
		const off = model.observe((changed, origin) => seen.push({ ids: [...changed].sort(), origin }));

		const [a, b] = model.insert({}, [p('a'), p('b')]);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toEqual({ ids: [a, b].sort(), origin: LOCAL });
		seen.length = 0;

		model.setText(a, 'typed');
		expect(seen).toEqual([{ ids: [a], origin: LOCAL }]);
		seen.length = 0;

		model.set(b, { checked: true });
		expect(seen).toEqual([{ ids: [b], origin: LOCAL }]);
		seen.length = 0;

		model.shiftIndent(a, 1); // a is first: canShift says no, so nothing changes and nothing is reported
		expect(seen).toHaveLength(0);

		model.move([b], { before: a });
		expect(seen).toEqual([{ ids: [b], origin: LOCAL }]);
		seen.length = 0;

		model.remove([b]);
		expect(seen).toEqual([{ ids: [b], origin: LOCAL }]);
		seen.length = 0;

		off();
		model.setText(a, 'unwatched');
		expect(seen).toHaveLength(0);
	});

	it('does not report title-only transactions', () => {
		const { model } = freshPage();
		const seen: unknown[] = [];
		model.observe((changed) => seen.push(changed));
		model.setTitle('only the title');
		expect(seen).toHaveLength(0);
	});

	it('reports remote transactions with their own origin', () => {
		const a = freshPage();
		const b = freshPage();
		const [only] = a.model.insert({}, [p('x')]);
		syncInto(a.doc, b.doc);

		const seen: Array<{ ids: string[]; origin: unknown }> = [];
		b.model.observe((changed, origin) => seen.push({ ids: [...changed], origin }));
		a.model.setText(only, 'from A');
		syncInto(a.doc, b.doc);

		expect(seen).toEqual([{ ids: [only], origin: REMOTE }]);
	});

	it('reports a transaction over two blocks as exactly those two ids', () => {
		const { model } = freshPage();
		const [a, b] = model.insert({}, [p('a'), p('b')]);
		const seen: string[][] = [];
		model.observe((changed) => seen.push([...changed].sort()));
		// both `set` calls join the open transaction: one report, two ids, the outer origin
		model.doc.transact(() => {
			model.set(a, { color: 'red' });
			model.set(b, { color: 'blue' });
		}, REMOTE);
		expect(seen).toEqual([[a, b].sort()]);
	});
});

describe('concurrent edits and a peer\'s data', () => {
	it('keeps the typing of another person when a block changes type rich to rich', () => {
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('hello')]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'h1');
		b.model.setText(id, 'hello world');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) {
			expect(model.block(id)?.type).toBe('h1');
			expect(model.block(id)?.html).toBe('hello world');
		}
	});

	it('keeps the typing of another person when a block changes type to code', () => {
		// the mutation: deleting the rich `html` text and creating a separate `text` one — B's typing,
		// landing in the text A deleted, would be lost and the block would end `code` with just 'hello'
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('hello')]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'code');
		b.model.setText(id, 'hello world');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) {
			expect(model.block(id)?.type).toBe('code');
			expect(model.block(id)?.text).toBe('hello world');
		}
	});

	it('converges a change to code and a change to a heading, both keeping the text', () => {
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('hello')]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'code');
		b.model.convert(id, 'h1');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		const type = a.model.block(id)?.type; // one type wins, the same on both docs
		expect(b.model.block(id)?.type).toBe(type);
		for (const { model } of [a, b]) {
			const view = model.block(id);
			// whichever type won, the block's visible text holds what was there
			const visible = type === 'code' ? view?.text : view?.html;
			expect(visible).toContain('hello');
		}
	});

	it('round-trips a code block through a rich type and back, exactly', () => {
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [{ type: 'code', indent: 0, text: 'a < b\nc' }]);
		const [rich] = a.model.insert({}, [p('x<br>y')]);
		syncInto(a.doc, b.doc);
		for (const { model } of [a, b]) expect(model.block(id)?.text).toBe('a < b\nc');

		a.model.convert(id, 'p');
		syncInto(a.doc, b.doc);
		for (const { model } of [a, b]) expect(model.block(id)?.html).toBe('a &lt; b<br>c');

		a.model.convert(id, 'code');
		a.model.convert(rich, 'code');
		syncInto(a.doc, b.doc);
		for (const { model } of [a, b]) {
			expect(model.block(id)?.text).toBe('a < b\nc'); // the exact text, escapes and newline alike
			expect(model.block(rich)?.text).toBe('x\ny'); // a break read as a newline
		}
	});

	it('places a block between two that share a position, the same on both sides', () => {
		// twins can no longer be made through `insert` (its keys carry random tails); they only come from a
		// peer's data or a repaired key, so write the shared `pos` directly into the document
		const a = freshPage();
		const b = freshPage();
		const [anchor] = a.model.insert({}, [p('anchor')]);
		const [ta] = a.model.insert({ before: anchor }, [p('A')]);
		const [tb] = a.model.insert({ before: anchor }, [p('B')]);
		a.doc.transact(() => {
			const blocks = a.doc.getMap<Y.Map<unknown>>('blocks');
			blocks.get(tb)?.set('pos', blocks.get(ta)?.get('pos') as string);
		}, REMOTE);
		syncInto(a.doc, b.doc);
		const [first, second] = ta < tb ? [ta, tb] : [tb, ta];
		expect(a.model.block(first)?.pos).toBe(a.model.block(second)?.pos); // the twins

		// each side places a block between the twins at once, each re-keying them on its own
		const [x] = a.model.insert({ after: first }, [p('x')]);
		const [y] = b.model.insert({ before: second }, [p('y')]);
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) {
			const order = ids(model);
			expect(order[0]).toBe(first);
			expect(order.slice(1, 3).sort()).toEqual([x, y].sort());
			expect(order.slice(3)).toEqual([second, anchor]);
		}
		expect(ids(a.model)).toEqual(ids(b.model));
		// the twins' re-keying is deterministic: both docs end with the same positions for them
		expect(a.model.block(first)?.pos).toBe(b.model.block(first)?.pos);
		expect(a.model.block(second)?.pos).toBe(b.model.block(second)?.pos);
		expect(a.model.block(first)?.pos).not.toBe(a.model.block(second)?.pos);
	});

	it('re-keys a position that is not a valid key before placing next to it', () => {
		const { doc, model } = freshPage();
		const [ok] = model.insert({}, [p('ok')]);
		doc.transact(() => {
			const bad = new Y.Map<unknown>();
			doc.getMap('blocks').set('bad', bad);
			bad.set('type', 'p');
			bad.set('pos', '!'); // no valid key starts with `!`; it sorts before every one
		}, REMOTE);
		expect(ids(model)).toEqual(['bad', ok]);

		const [n] = model.insert({ after: 'bad' }, [p('n')]);
		expect(ids(model)).toEqual(['bad', n, ok]);
	});

	it('skips an entry that is not a block and reads a peer\'s unknown values as defaults', () => {
		const { doc, model } = freshPage();
		const [ok] = model.insert({}, [p('ok')]);
		doc.transact(() => {
			const blocks = doc.getMap('blocks');
			blocks.set('junk', 'not a block');
			const odd = new Y.Map<unknown>();
			blocks.set('odd', odd);
			odd.set('type', 'columns');
			odd.set('pos', 'Zz'); // a valid key below the first one a page hands out (`a0`)
			odd.set('color', 'url(javascript:x)');
			odd.set('indent', 99);
		}, REMOTE);

		expect(ids(model)).toEqual(['odd', ok]);
		expect(model.block('junk')).toBeUndefined();
		const odd = model.block('odd');
		expect(odd?.type).toBe('p');
		expect(odd?.color).toBeUndefined();
		expect(odd?.indent).toBe(8);
		// mutations naming the junk entry do nothing, and do not throw
		model.setText('junk', 'x');
		model.set('junk', { checked: true });
		model.convert('junk', 'h1');
		expect(doc.getMap('blocks').get('junk')).toBe('not a block');
	});

	it('stores only a known colour through set', () => {
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [p('c')]);
		model.set(id, { color: 'red' });
		expect(model.block(id)?.color).toBe('red');
		model.set(id, { color: 'url(javascript:x)' });
		// refused before it is stored: what is stored goes out to every peer
		expect((doc.getMap('blocks').get(id) as Y.Map<unknown>).has('color')).toBe(false);
	});

	it('re-keys an invalid position in place, keeping it where it sorts', () => {
		// the mutation: gathering invalid keys at the front of the page — `zzz` would jump above `top`
		const { doc, model } = freshPage();
		const [top] = model.insert({}, [p('top')]);
		doc.transact(() => {
			const bad = new Y.Map<unknown>();
			doc.getMap('blocks').set('bad', bad);
			bad.set('type', 'p');
			bad.set('pos', 'zzz'); // no fractional key starts with `z`; it sorts after every key a page hands out
		}, REMOTE);

		const [n] = model.insert({ before: top }, [p('n')]); // an unrelated insert at the top
		expect(ids(model)).toEqual([n, top, 'bad']); // the invalid one stayed last, just re-keyed
		expect(model.block('bad')?.pos).not.toBe('zzz');

		const [last] = model.insert({ after: 'bad' }, [p('last')]);
		expect(ids(model)).toEqual([n, top, 'bad', last]); // and the new key is valid, so it lands right after
	});

	it('re-keys a peer position holding characters no key may have, and places right after it', () => {
		// the mutation: no base62 check in validKey — `generateKeyBetween('a0~', null)` answers 'a1' without
		// a murmur, so the junk key is trusted and the insert after it is computed from it
		const { doc, model } = freshPage();
		const [a, b] = model.insert({}, [p('a'), p('b')]); // keys 'a0' and 'a1'
		doc.transact(() => {
			const peer = new Y.Map<unknown>();
			doc.getMap('blocks').set('peer', peer);
			peer.set('type', 'p');
			peer.set('pos', 'a0~'); // sorts between 'a0' and 'a1'
		}, REMOTE);
		expect(ids(model)).toEqual([a, 'peer', b]);

		const [n] = model.insert({ after: 'peer' }, [p('n')]);
		expect(ids(model)).toEqual([a, 'peer', n, b]); // it lands right after the re-keyed peer block
	});

	it('reads junk peer values for lang, size and width as absent', () => {
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [p('v')]);
		doc.transact(() => {
			const peer = doc.getMap<Y.Map<unknown>>('blocks').get(id) as Y.Map<unknown>;
			peer.set('lang', 'a'.repeat(33)); // longer than 32
			peer.set('size', Number.POSITIVE_INFINITY);
			peer.set('width', -4);
		}, REMOTE);
		const junk = model.block(id);
		expect(junk?.lang).toBeUndefined();
		expect(junk?.size).toBeUndefined();
		expect(junk?.width).toBeUndefined();

		doc.transact(() => {
			const peer = doc.getMap<Y.Map<unknown>>('blocks').get(id) as Y.Map<unknown>;
			peer.set('lang', 'ts');
			peer.set('size', 1024);
			peer.set('width', 640);
		}, REMOTE);
		expect(model.block(id)).toMatchObject({ lang: 'ts', size: 1024, width: 640 });
	});

	it('shares one text between two people turning a divider into text at once', () => {
		// the mutation: `createBlock` giving only text types an `html` — each side repairs the divider's
		// missing text with its own fresh `Y.Text`, one creation wins the map key, and the other
		// person's typing is stranded in the orphan
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [{ type: 'divider', indent: 0 }]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'p');
		a.model.setText(id, 'from A');
		b.model.convert(id, 'p');
		b.model.setText(id, 'from B');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) {
			expect(model.block(id)?.type).toBe('p');
			const html = model.block(id)?.html ?? '';
			expect(html).toContain('from A');
			expect(html).toContain('from B');
		}
	});

	it('converges two people converting one block to code at the same moment', () => {
		// the mutation: one-span rewrite of the changed region — both sides rewrite the whole middle,
		// the merge keeps both rewrites and the text comes out 'xyyyyz'
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('x<b>yy</b>z')]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'code');
		b.model.convert(id, 'code');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) expect(model.block(id)?.text).toBe('xyyz');
	});

	it('writes no text when two people change one code block’s type at once', () => {
		// the mutation: code stored with literal newlines and a conversion rewriting them to `<br>` —
		// both sides insert their break at the same place and the block ends 'a<br><br>b'
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [{ type: 'code', indent: 0, text: 'a\nb' }]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'p');
		b.model.convert(id, 'quote');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) {
			const view = model.block(id);
			expect(view?.html).toBe('a<br>b'); // whichever type won, the shared text holds one break
		}
	});

	it('keeps typing that lands while the block converts to code', () => {
		// the tag deletes and the typed character merge by character: 'Q' survives between the deletes
		// of `<b>` and `</b>`
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('ab<b>LONG</b>cd')]);
		syncInto(a.doc, b.doc);

		a.model.convert(id, 'code');
		b.model.setText(id, 'ab<b>LOQNG</b>cd'); // person B types a 'Q' after 'LO'
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);

		for (const { model } of [a, b]) expect(model.block(id)?.text).toBe('abLOQNGcd');
	});

	it('keeps the stored form through a divider, and a code block’s quotes unescaped', () => {
		const { model } = freshPage();
		const [id] = model.insert({}, [{ type: 'code', indent: 0, text: 'a\nb' }]);
		model.convert(id, 'divider');
		model.convert(id, 'p');
		expect(model.block(id)?.html).toBe('a<br>b'); // the rich form it was born in, untouched
		const [q] = model.insert({}, [{ type: 'code', indent: 0, text: 'say "hi"' }]);
		model.convert(q, 'p');
		expect(model.block(q)?.html).toBe('say "hi"'); // no `&quot;` — the serializer does not write one
	});

	it('duplicates a block whose fields a peer filled with shared types', () => {
		// the mutation: copying every stored value verbatim — the peer's shared type is set under the
		// copy too, which takes it away from the block it belongs to or throws
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [p('text')]);
		doc.transact(() => {
			const m = doc.getMap<Y.Map<unknown>>('blocks').get(id) as Y.Map<unknown>;
			const peerMap = new Y.Map<string>();
			peerMap.set('peer', 'data');
			const peerArray = new Y.Array<string>();
			peerArray.push(['peer', 'data']);
			m.set('icon', peerMap);
			m.set('whatever', peerArray);
		}, REMOTE);

		const copy = model.duplicate(id);
		expect(copy).toBeTruthy();
		const blocks = doc.getMap<Y.Map<unknown>>('blocks');
		const fresh = blocks.get(copy) as Y.Map<unknown>;
		expect(typeof fresh.get('pos')).toBe('string'); // it has a place like any block
		expect(fresh.has('icon')).toBe(false); // shared types do not travel
		expect(fresh.has('whatever')).toBe(false);
		expect(model.block(copy)?.html).toBe('text'); // and it reads as a copy of the block
		expect(blocks.get(id)?.get('icon')).toBeInstanceOf(Y.Map); // the peer's map stayed where it was
	});
});

describe('fourth review round', () => {
	it('strips formatting a code block was left holding before two people type into it', () => {
		// Mutation: `setText` on code diffing straight against a string that still holds a peer's `<b>` — the
		// diff spans from the tag on, and two typists' edits duplicate the text between them.
		const a = freshPage();
		const b = freshPage();
		const [id] = a.model.insert({}, [p('xyz')]);
		syncInto(a.doc, b.doc);
		a.model.convert(id, 'code');
		b.model.setText(id, 'x<b>y</b>z'); // a bold landing as the block turns into code
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);
		expect(a.model.block(id)?.type).toBe('code');

		a.model.setText(id, 'Yxyz');
		b.model.setText(id, 'xyzX');
		syncInto(a.doc, b.doc);
		syncInto(b.doc, a.doc);
		for (const { model } of [a, b]) expect(model.block(id)?.text).toBe('YxyzX');
	});

	it('strips the tags a block kept through a type that shows no text, on its way into code', () => {
		// Mutation: only a rich source type stripped — rich → divider → code keeps `<b>` in the code text.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [p('ab<b>cd</b>ef')]);
		model.convert(id, 'divider');
		model.convert(id, 'code');
		expect(model.block(id)?.text).toBe('abcdef');
		const html = (doc.getMap('blocks').get(id) as Y.Map<unknown>).get('html') as Y.Text;
		expect(html.toString()).toBe('abcdef');
	});

	it('gives a copy its own text even when a peer\'s source had none', () => {
		// Mutation: the copy's text set only when the source has one — two people typing into the copy
		// would each create a text, and one of them would be lost.
		const { doc, model } = freshPage();
		doc.transact(() => {
			const bare = new Y.Map<unknown>();
			doc.getMap('blocks').set('bare', bare);
			bare.set('type', 'p');
			bare.set('pos', 'a0');
		}, REMOTE);
		const copy = model.duplicate('bare');
		expect((doc.getMap('blocks').get(copy) as Y.Map<unknown>).get('html')).toBeInstanceOf(Y.Text);
	});

	it('leaves a block untouched when it is converted to the type it has', () => {
		// Mutation: converting to its own type clears the type's fields — a code block loses its language.
		const { model } = freshPage();
		const [id] = model.insert({}, [{ type: 'code', indent: 0, text: 'fn main() {}', lang: 'rust' }]);
		model.convert(id, 'code');
		expect(model.block(id)?.lang).toBe('rust');
		expect(model.block(id)?.text).toBe('fn main() {}');
	});
});

describe('icon', () => {
	it('trims the icon it stores, and a null or a blank clears it', () => {
		// the mutation: no trim, and a blank stored as an icon
		const { doc, model } = freshPage();
		expect(model.setIcon(' 🌿 ')).toBe(true);
		expect(model.icon()).toBe('🌿');
		model.setIcon(null);
		expect(model.icon()).toBeNull();
		expect(doc.getMap('page').has('icon')).toBe(false);
		model.setIcon(' 🌿 ');
		model.setIcon('  ');
		expect(model.icon()).toBeNull();
		expect(doc.getMap('page').has('icon')).toBe(false);
	});

	it('keeps an icon of 64 UTF-8 bytes and refuses a longer one outright', () => {
		// the mutation: counting UTF-16 units or characters instead of bytes, the limit left at 32, or a
		// refused icon still written
		const { doc, model } = freshPage();
		const crabs = (n: number): string => '🦀'.repeat(n); // 4 bytes each
		expect(model.setIcon(crabs(16))).toBe(true); // exactly 64 bytes
		expect(model.icon()).toBe(crabs(16));
		model.setIcon('🌳');
		let updates = 0;
		doc.on('update', () => {
			updates++;
		});
		expect(model.setIcon(crabs(17))).toBe(false); // 68 bytes
		expect(model.setIcon(crabs(16) + 'a')).toBe(false); // 65 bytes: one past the limit
		expect(updates).toBe(0);
		expect(model.icon()).toBe('🌳');
	});

	it('refuses an icon holding a control character, which the tree\'s copy would drop', () => {
		// the mutation: control characters let through — the page would show an icon the sidebar never does
		const { model } = freshPage();
		model.setIcon('🌿');
		expect(model.setIcon('a\u0007b')).toBe(false);
		expect(model.setIcon('a\nb')).toBe(false);
		expect(model.icon()).toBe('🌿');
	});

	it('reads a peer\'s non-string icon as null', () => {
		// the mutation: a number rendered as an icon
		const { doc, model } = freshPage();
		doc.transact(() => doc.getMap('page').set('icon', 42), REMOTE);
		expect(model.icon()).toBeNull();
	});

	it('writes nothing when asked for the icon the page already has', () => {
		// the mutation: a no-op write per set
		const { doc, model } = freshPage();
		let updates = 0;
		doc.on('update', () => {
			updates++;
		});
		expect(model.setIcon('🌿')).toBe(true);
		expect(model.setIcon('🌿')).toBe(true);
		expect(updates).toBe(1);
	});

	it('observeIcon reports the icon\'s changes, a peer\'s included, and stops when released', () => {
		// Mutation: the `icon` key filter dropped (the block change below reported too); the
		// release not unobserving (the last `setIcon` still calling fn).
		const { doc, model } = freshPage();
		let calls = 0;
		const off = model.observeIcon(() => {
			calls += 1;
		});
		model.setIcon('🔥'); // a local set: reported
		doc.transact(() => doc.getMap('page').set('icon', '🌿'), REMOTE); // a peer's icon: reported
		model.insert({}, [p('a block')]); // a block change: not reported
		off();
		model.setIcon(null); // after the release: not reported
		expect(calls).toBe(2);
	});
});

describe('tags', () => {
	it('puts a tag on as one entry under its key, holding the clean name, and reads the tags by key', () => {
		// Mutation caught: the tags kept as one list value (two members' tags collide); the key left in the case typed;
		// the name stored uncleaned; the tags read in the order put on.
		const { doc, model } = freshPage();
		expect(model.addTag('  #Work ')).toBe(true);
		expect(model.addTag('Alpha / Beta')).toBe(true);
		expect(doc.getMap('page').get('tag:work')).toBe('Work');
		expect(doc.getMap('page').get('tag:alpha/beta')).toBe('Alpha/Beta');
		expect(model.tags()).toEqual(['Alpha/Beta', 'Work']);
	});

	it('refuses a tag worn already in any case, a name that cleans to nothing, and a fifty-first, writing nothing', () => {
		// Mutation caught: `work` put on beside `Work`; an empty name stored; the limit missing or off by one; a refused
		// tag still written.
		const { doc, model } = freshPage();
		model.addTag('Work');
		let updates = 0;
		doc.on('update', () => {
			updates++;
		});
		expect(model.addTag('WORK')).toBe(false);
		expect(model.addTag(' ## / ')).toBe(false);
		expect(updates).toBe(0);
		for (let i = 1; i < 50; i += 1) expect(model.addTag(`t${i}`)).toBe(true);
		expect(model.tags().length).toBe(50);
		expect(model.addTag('one more')).toBe(false);
		expect(model.tags()).not.toContain('one more');
	});

	it('takes a tag off by its key, every entry naming it, and leaves the others', () => {
		// Mutation caught: the entry looked up by the name as given (`work` not taking `Work` off); a peer's second
		// entry of the same key left behind, so the tag stays; another tag taken too.
		const { doc, model } = freshPage();
		model.addTag('Work');
		model.addTag('Home');
		doc.transact(() => doc.getMap('page').set('tag:odd', 'WORK'), REMOTE);
		model.removeTag('work');
		expect(model.tags()).toEqual(['Home']);
		expect(doc.getMap('page').has('tag:odd')).toBe(false);
		let updates = 0;
		doc.on('update', () => {
			updates++;
		});
		model.removeTag('absent');
		expect(updates).toBe(0);
	});

	it("reads a peer's entries by their value: no string or no name is no tag, and a key's first entry stands", () => {
		// Mutation caught: a number or a blank name read as a tag; the entry's own key trusted over its value; the last
		// of two entries giving one key kept.
		const { doc, model } = freshPage();
		doc.transact(() => {
			const page = doc.getMap('page');
			page.set('tag:n', 7);
			page.set('tag:blank', ' # ');
			page.set('tag:b', 'Shared');
			page.set('tag:a', 'SHARED');
			page.set('tag:x', 'Plan');
		}, REMOTE);
		expect(model.tags()).toEqual(['Plan', 'SHARED']);
	});

	it('makes each tag put on or taken off one undo step', () => {
		// Mutation caught: a tag written outside the undo's scope or origin (Ctrl+Z leaving it), or two tags merged into
		// one step.
		const { model } = freshPage();
		const undo = new PageUndo(model);
		undo.structural(null, () => model.addTag('One'));
		undo.structural(null, () => model.addTag('Two'));
		undo.structural(null, () => model.removeTag('One'));
		expect(model.tags()).toEqual(['Two']);
		undo.undo();
		expect(model.tags()).toEqual(['One', 'Two']);
		undo.undo();
		expect(model.tags()).toEqual(['One']);
		undo.undo();
		expect(model.tags()).toEqual([]);
		undo.destroy();
	});

	it("observeTags reports the tags' changes, a peer's included, and stops when released", () => {
		// Mutation caught: the prefix filter dropped (the icon below reported too); a peer's tag not reported; the
		// release not unobserving.
		const { doc, model } = freshPage();
		let calls = 0;
		const off = model.observeTags(() => {
			calls += 1;
		});
		model.addTag('Mine');
		doc.transact(() => doc.getMap('page').set('tag:theirs', 'Theirs'), REMOTE);
		model.setIcon('🌿');
		off();
		model.removeTag('Mine');
		expect(calls).toBe(2);
	});
});

describe('look', () => {
	it('stores offidia\'s names and values, the default as an absent field', () => {
		// the mutation: a default stored as `false` or `null`, or a field under another name than offidia's
		const { doc, model } = freshPage();
		model.setLook({ font: 'serif', smallText: true, fullWidth: true });
		const page = doc.getMap('page');
		expect(page.toJSON()).toEqual({ font: 'serif', smallText: true, fullWidth: true });
		expect(model.look()).toEqual({ font: 'serif', smallText: true, fullWidth: true });
		model.setLook({ font: null, smallText: false, fullWidth: false });
		expect(page.toJSON()).toEqual({});
		expect(model.look()).toEqual({});
	});

	it('reads a peer\'s value of the wrong type or an unknown font as the default', () => {
		// the mutation: a truthy value read as set (offidia's `!!`), or any string taken as a font
		const { doc, model } = freshPage();
		doc.transact(() => {
			const page = doc.getMap('page');
			page.set('font', 'comic');
			page.set('smallText', 'yes');
			page.set('fullWidth', 1);
			page.set('locked', 'true');
		}, REMOTE);
		expect(model.look()).toEqual({});
	});

	it('writes nothing for the value already had, and changes only the fields named', () => {
		// the mutation: a write per call (an empty step for every click on a ticked row), or an unnamed field reset
		const { doc, model } = freshPage();
		model.setLook({ font: 'mono', fullWidth: true });
		let updates = 0;
		doc.on('update', () => {
			updates++;
		});
		model.setLook({ font: 'mono' });
		model.setLook({ smallText: false });
		model.setLocked(false);
		expect(updates).toBe(0);
		model.setLook({ smallText: true });
		expect(updates).toBe(1);
		expect(model.look()).toEqual({ font: 'mono', smallText: true, fullWidth: true });
	});

	it('makes each look change one undo step, and never undoes a lock or an unlock', () => {
		// the mutation: the lock written under `LOCAL` (Ctrl+Z unlocks a page someone locked), or a look change that
		// merges into the step before
		const { model } = freshPage();
		const undo = new PageUndo(model);
		model.setLook({ font: 'serif' });
		model.setLook({ fullWidth: true });
		model.setLocked(true);
		undo.undo();
		expect(model.look()).toEqual({ font: 'serif', locked: true });
		model.setLocked(false);
		undo.undo();
		expect(model.look()).toEqual({});
		undo.undo();
		expect(model.look()).toEqual({});
		undo.redo();
		expect(model.look()).toEqual({ font: 'serif' });
	});

	it('locks under an origin of its own, sent like any change', () => {
		// the mutation: the lock written under `LOCAL` or `UPLOADED`, or not written at all
		const { doc, model } = freshPage();
		const origins: unknown[] = [];
		doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin));
		model.setLocked(true);
		expect(origins).toEqual([LOCK]);
		expect(doc.getMap('page').get('locked')).toBe(true);
		model.setLocked(false);
		expect(doc.getMap('page').has('locked')).toBe(false);
	});

	it('observeLook reports a change of any look field, a peer\'s included, and stops when released', () => {
		// the mutation: a key missing from the filter (the lock not reported), the icon reported too, or the release
		// not unobserving
		const { doc, model } = freshPage();
		let calls = 0;
		const off = model.observeLook(() => {
			calls += 1;
		});
		model.setLook({ smallText: true });
		doc.transact(() => doc.getMap('page').set('locked', true), REMOTE);
		model.setIcon('🌿');
		model.insert({}, [p('a block')]);
		off();
		model.setLook({ font: 'serif' });
		expect(calls).toBe(2);
	});
});

describe('the cover', () => {
	const ASSET = `asset:${'a'.repeat(64)}`;

	it('stores a cover and its position under offidia\'s names, the middle and a preset\'s position as absent', () => {
		// the mutation: the position written at 50 or beside a preset, or the cover under another name than offidia's
		const { doc, model } = freshPage();
		const page = doc.getMap('page');
		model.setLook({ cover: 'preset:ocean', coverPos: 20 });
		expect(page.toJSON()).toEqual({ cover: 'preset:ocean' });
		model.setLook({ cover: ASSET, coverPos: 20 });
		expect(page.toJSON()).toEqual({ cover: ASSET, coverPos: 20 });
		expect(model.look()).toEqual({ cover: ASSET, coverPos: 20 });
		model.setLook({ coverPos: 50 });
		expect(page.toJSON()).toEqual({ cover: ASSET });
		model.setLook({ coverPos: 140.6 });
		expect(page.toJSON()).toEqual({ cover: ASSET, coverPos: 100 });
	});

	it('drops the position with a new cover and with none', () => {
		// the mutation: a new picture standing where the old one was moved to, or the position left behind by Remove
		const { doc, model } = freshPage();
		const page = doc.getMap('page');
		model.setLook({ cover: ASSET });
		model.setLook({ coverPos: 10 });
		model.setLook({ cover: 'https://pics.test/a.jpg' });
		expect(page.toJSON()).toEqual({ cover: 'https://pics.test/a.jpg' });
		model.setLook({ coverPos: 70 });
		model.setLook({ cover: null });
		expect(page.toJSON()).toEqual({});
		expect(model.look()).toEqual({});
	});

	it('reads a peer\'s cover of another scheme, an unknown or inherited name or another type as none', () => {
		// the mutation: any string taken as a cover (an `http:` or `javascript:` address reaching the `src`), a name
		// looked up on the prototype chain, or a position read beside a preset or out of range
		const { doc, model } = freshPage();
		const page = doc.getMap('page');
		for (const value of ['http://pics.test/a.jpg', 'javascript:alert(1)', 'preset:magenta', 'preset:constructor', 'asset:12', 'data:image/png;base64,AA', 7]) {
			doc.transact(() => page.set('cover', value), REMOTE);
			expect(model.look()).toEqual({});
		}
		doc.transact(() => {
			page.set('cover', 'preset:sky');
			page.set('coverPos', 10);
		}, REMOTE);
		expect(model.look()).toEqual({ cover: 'preset:sky' });
		doc.transact(() => {
			page.set('cover', ASSET);
			page.set('coverPos', 'top');
		}, REMOTE);
		expect(model.look()).toEqual({ cover: ASSET });
		doc.transact(() => page.set('coverPos', -12.4), REMOTE);
		expect(model.look()).toEqual({ cover: ASSET, coverPos: 0 });
	});

	it('writes nothing for a cover it refuses or for the one already had', () => {
		// the mutation: an unchecked value stored (a peer would read it as none, this tab as a cover), or an empty write
		const { doc, model } = freshPage();
		model.setLook({ cover: 'preset:mint' });
		let updates = 0;
		doc.on('update', () => {
			updates++;
		});
		model.setLook({ cover: 'http://pics.test/a.jpg' });
		model.setLook({ cover: 'preset:mint' });
		model.setLook({ coverPos: 30 });
		expect(updates).toBe(0);
		expect(doc.getMap('page').toJSON()).toEqual({ cover: 'preset:mint' });
	});

	it('makes each cover change one undo step, and observeLook reports it', () => {
		// the mutation: the cover outside the undo's scope, two acts merged into one step, or the cover keys missing from
		// the look's filter (the head never redrawn on a peer's cover)
		const { doc, model } = freshPage();
		const undo = new PageUndo(model);
		let calls = 0;
		const off = model.observeLook(() => {
			calls += 1;
		});
		model.setLook({ cover: ASSET });
		model.setLook({ coverPos: 80 });
		expect(calls).toBe(2);
		undo.undo();
		expect(model.look()).toEqual({ cover: ASSET });
		undo.undo();
		expect(model.look()).toEqual({});
		doc.transact(() => doc.getMap('page').set('cover', 'preset:dusk'), REMOTE);
		expect(calls).toBe(5);
		off();
	});
});

describe('blockData', () => {
	it('takes the block with its whole subtree, rebases the depths, reads the stored text and the view’s fields, takes an id inside another’s subtree once, and nothing for an absent id', () => {
		// Mutations caught: the subtree missed; the depths not rebased; a head counted twice;
		// the text read through the sanitiser (a code block's `&lt;` decoded, an html block's rewritten).
		const { doc, model } = freshPage();
		const [a, b, c, d] = model.insert({}, [
			{ type: 'p', indent: 1, html: 'A' },
			{ type: 'h2', indent: 2, html: 'B', color: 'red' },
			{ type: 'code', indent: 3, lang: 'js', text: 'x < y' },
			{ type: 'p', indent: 1, html: 'D' }
		]);
		const stored = ((doc.getMap('blocks').get(c) as Y.Map<unknown>).get('html') as Y.Text).toString();
		expect(stored).toBe('x &lt; y');
		expect(model.blockData([a])).toEqual([
			{ type: 'p', indent: 0, html: 'A' },
			{ type: 'h2', indent: 1, html: 'B', color: 'red' },
			{ type: 'code', indent: 2, html: 'x &lt; y', lang: 'js' }
		]);
		expect(model.blockData([a])[2]?.html).toBe(stored);
		// `c` stands inside `b`'s subtree: named with it, it is taken once, after its head
		expect(model.blockData([b, c])).toEqual([
			{ type: 'h2', indent: 0, html: 'B', color: 'red' },
			{ type: 'code', indent: 1, html: 'x &lt; y', lang: 'js' }
		]);
		expect(model.blockData([d])).toEqual([{ type: 'p', indent: 0, html: 'D' }]);
		expect(model.blockData(['nope'])).toEqual([]);
	});

	it('brings every field `dataOf` copies back from `blockData` equal', () => {
		// Mutations caught: any of `dataOf`'s three copy loops (the booleans, the strings, the numbers)
		// removed — a field of the moved block would not reach the target page.
		const { model } = freshPage();
		const [x] = model.insert({}, [
			{
				type: 'p',
				indent: 0,
				html: 'All',
				checked: true,
				open: true,
				toggle: true,
				wrap: true,
				lang: 'js',
				icon: '🌿',
				color: 'red',
				src: 'https://example.dev/f.png',
				name: 'f.png',
				align: 'left',
				page: 'PAGEID',
				size: 1234,
				width: 80
			}
		]);
		expect(model.blockData([x])).toEqual([
			{
				type: 'p',
				indent: 0,
				html: 'All',
				checked: true,
				open: true,
				toggle: true,
				wrap: true,
				lang: 'js',
				icon: '🌿',
				color: 'red',
				src: 'https://example.dev/f.png',
				name: 'f.png',
				align: 'left',
				page: 'PAGEID',
				size: 1234,
				width: 80
			}
		]);
	});
});

describe('a diagram\'s view', () => {
	it('reads one of its three values and nothing else, rides insert, duplicate and blockData, survives a language change and goes with a type change', () => {
		// Mutations caught: `mview` not read (a chosen view lost on reload); a peer's unknown value or a number shown as a
		// view; `createBlock`, `COPY_KEYS` or `dataOf` leaving it out (a duplicated, pasted or moved diagram shown as never
		// chosen); a language change clearing it; `CONVERTED_FIELDS` leaving it on a paragraph.
		const { doc, model } = freshPage();
		const [a, b] = model.insert({}, [
			{ type: 'code', indent: 0, text: 'graph TD; A-->B', lang: 'mermaid', mview: 'preview' },
			{ type: 'code', indent: 0, text: 'x', lang: 'mermaid' }
		]);
		expect(model.block(a)?.mview).toBe('preview');
		expect(model.block(b)?.mview).toBeUndefined();
		const blocks = doc.getMap<Y.Map<unknown>>('blocks');
		for (const odd of ['loose', 'Preview', 3, true]) {
			doc.transact(() => blocks.get(b)?.set('mview', odd), REMOTE);
			expect(model.block(b)?.mview, String(odd)).toBeUndefined();
		}
		const copy = model.duplicate(a);
		expect(model.block(copy)?.mview).toBe('preview');
		expect(model.blockData([a])[0]?.mview).toBe('preview');
		model.set(a, { lang: 'rust' });
		expect(model.block(a)?.mview).toBe('preview');
		model.convert(a, 'p');
		expect(model.block(a)?.mview).toBeUndefined();
		model.convert(a, 'code');
		expect(model.block(a)?.mview).toBeUndefined();
	});
});

describe('a database block\'s place', () => {
	it('reads an id\'s shape and nothing else, rides insert, duplicate and blockData, and no type change touches it', () => {
		// Mutations caught: `set` not read (a block showing its own views shows the database\'s after a reload); a peer\'s
		// value of no id\'s shape read; `createBlock`, `COPY_KEYS` or `dataOf` leaving it out (a duplicated, pasted or moved
		// block shows the database\'s own views); a database block turned into a paragraph, or a paragraph into one (D-056).
		const { doc, model } = freshPage();
		const [a, b] = model.insert({}, [
			{ type: 'database', indent: 0, page: 'db-1', set: 'Ab3_-xYz09Qw' },
			{ type: 'database', indent: 0, page: 'db-1' }
		]);
		expect(model.block(a)).toMatchObject({ type: 'database', page: 'db-1', set: 'Ab3_-xYz09Qw' });
		expect(model.block(b)?.set).toBeUndefined();
		const blocks = doc.getMap<Y.Map<unknown>>('blocks');
		for (const odd of ['a b', '', 'x'.repeat(65), 3, true]) {
			doc.transact(() => blocks.get(b)?.set('set', odd), REMOTE);
			expect(model.block(b)?.set, String(odd)).toBeUndefined();
		}
		const copy = model.duplicate(a);
		expect(model.block(copy)).toMatchObject({ type: 'database', page: 'db-1', set: 'Ab3_-xYz09Qw' });
		expect(model.blockData([a])[0]).toMatchObject({ type: 'database', page: 'db-1', set: 'Ab3_-xYz09Qw' });
		model.convert(a, 'p');
		expect(model.block(a)).toMatchObject({ type: 'database', page: 'db-1', set: 'Ab3_-xYz09Qw' });
		const [line] = model.insert({}, [{ type: 'p', indent: 0, html: 'x' }]);
		model.convert(line, 'database');
		expect(model.block(line)?.type).toBe('p');
	});
});

describe('attachAsset', () => {
	it('writes an upload into the empty block it names and leaves every other block alone', () => {
		// the mutation: the `taken` check dropped — the write would overwrite a peer's picture
		const { model } = freshPage();
		const src = 'asset:' + 'a'.repeat(64);
		const [empty] = model.insert({}, [{ type: 'image', indent: 0 }]);
		expect(model.attachAsset(empty, 'image', { src, name: 'a.png', size: 4096 })).toBe('written');
		expect(model.block(empty)).toMatchObject({ src, name: 'a.png', size: 4096 });
		const [peer] = model.insert({}, [{ type: 'image', indent: 0, src: 'https://x.test/p.png' }]);
		expect(model.attachAsset(peer, 'image', { src: 'asset:' + 'b'.repeat(64) })).toBe('taken');
		expect(model.block(peer)?.src).toBe('https://x.test/p.png');
		const [removed] = model.insert({}, [{ type: 'image', indent: 0 }]);
		model.remove([removed]);
		expect(model.attachAsset(removed, 'image', { src })).toBe('gone');
		const [converted] = model.insert({}, [{ type: 'image', indent: 0 }]);
		model.convert(converted, 'p');
		expect(model.attachAsset(converted, 'image', { src })).toBe('gone');
		expect(model.block(converted)?.src).toBeUndefined();
	});

	it('writes a src only as mediaUrl takes it and a size only when it is finite and positive', () => {
		// the mutations: the `src` check dropped (a `javascript:` or relative `src` stored), the refused write half done
		// (its `name` or `size` stored without a `src`), or answered `written` (the caller would say nothing); a `size`
		// of 0, a negative or NaN stored as given
		const { model } = freshPage();
		for (const src of ['javascript:alert(1)', 'pic.png', 'asset:xyz']) {
			const [id] = model.insert({}, [{ type: 'image', indent: 0 }]);
			const raw = model.doc.getMap<Y.Map<unknown>>('blocks').get(id)!;
			expect(model.attachAsset(id, 'image', { src, name: 'a.png', size: 10 })).toBe('gone');
			expect([raw.has('src'), raw.has('name'), raw.has('size')]).toEqual([false, false, false]);
		}
		for (const size of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
			const [id] = model.insert({}, [{ type: 'file', indent: 0 }]);
			const src = 'asset:' + 'd'.repeat(64);
			expect(model.attachAsset(id, 'file', { src, size })).toBe('written');
			expect(model.doc.getMap<Y.Map<unknown>>('blocks').get(id)!.has('size')).toBe(false);
			expect(model.block(id)?.src).toBe(src);
		}
		const [picture] = model.insert({}, [{ type: 'image', indent: 0 }]);
		const data = 'data:image/png;base64,AAAA';
		expect(model.attachAsset(picture, 'image', { src: data, size: 4 })).toBe('written');
		expect(model.block(picture)).toMatchObject({ src: data, size: 4 });
	});

	it('writes with the UPLOADED origin', () => {
		// the mutation: `LOCAL` used — the observer sees that origin instead, and the write would become
		// an undo step of its own (the other test here is the one that feels it)
		const { model } = freshPage();
		const [id] = model.insert({}, [{ type: 'file', indent: 0 }]);
		const origins: unknown[] = [];
		const stop = model.observe((_changed, origin) => origins.push(origin));
		const answer = model.attachAsset(id, 'file', { src: 'asset:' + 'c'.repeat(64) });
		stop();
		expect(answer).toBe('written');
		expect(origins).toEqual([UPLOADED]);
	});
});

describe('default alignment', () => {
	it('keeps `left` and `right`, and reads a peer\'s `center` as no alignment', () => {
		// the mutation: `'center'` left in the read or the write — a `center` written straight into the
		// `Y.Map` would survive in the view instead of reading as the centred default
		const { model } = freshPage();
		const [left] = model.insert({}, [{ type: 'p', indent: 0, align: 'left' }]);
		expect(model.block(left)?.align).toBe('left');
		model.set(left, { align: 'right' });
		expect(model.block(left)?.align).toBe('right');
		const [stored] = model.insert({}, [{ type: 'p', indent: 0 }]);
		model.doc.transact(() => {
			const m = model.doc.getMap('blocks').get(stored);
			if (m instanceof Y.Map) m.set('align', 'center');
		}, REMOTE);
		expect(model.block(stored)?.align).toBeUndefined();
	});
});

describe('caption', () => {
	it('reads an image\'s and a file\'s caption as their html, sanitised, and gives a divider none', () => {
		// the mutation: `createBlock` leaving a captioned block's `html` unsanitised — the `<script>`
		// would ride into the caption a duplicate or a *Move to* carries along; or `view` handing `html`
		// to every type — a divider, a page or a peer's unknown type would read as a block with text
		const { model } = freshPage();
		const [img, file] = model.insert({}, [
			{ type: 'image', indent: 0, html: 'a <b>b</b><script>x</script>' },
			{ type: 'file', indent: 0, html: 'notes' }
		]);
		expect(model.block(img)?.html).toBe('a <b>b</b>');
		expect(model.block(file)?.html).toBe('notes');
		const [rule] = model.insert({}, [{ type: 'divider', indent: 0 }]);
		expect(model.block(rule)?.html).toBeUndefined();
	});
});

describe('comment marks', () => {
	it('a duplicate carries no comment', () => {
		// Catches: the mark copied, so one thread stands in two places (D-035); the original changed with the copy.
		const U = '11111111-1111-4111-8111-111111111111';
		const marked = `a<span data-comment="${U}">b</span>c`;
		const { model } = freshPage();
		const [para] = model.insert({}, [
			p(marked),
			{ type: 'table', indent: 1, table: { cols: [{}], rows: [{ cells: [{ html: marked }] }] } }
		]);
		const copy = model.duplicate(para);
		const all = model.blocks();
		expect(all.map((b) => b.id)[2]).toBe(copy);
		expect(all[0].html).toBe(marked);
		expect(all[1].table?.rows[0].cells[0].html).toBe(marked);
		expect(all[2].html).toBe('abc');
		expect(all[3].type).toBe('table');
		expect(all[3].table?.rows[0].cells[0].html).toBe('abc');
	});
});

describe('the new blocks', () => {
	const thumb = `asset:${'c'.repeat(64)}`;

	it('keeps an equation\'s TeX plain, stored as a code block\'s text is', () => {
		// Mutations caught: `equation` left out of the plain types in `insert`, `setText` or the view — its TeX run
		// through the sanitiser (a `<` eaten as a tag) or read as `html`.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [{ type: 'equation', indent: 0, text: 'a<b\nc' }]);
		const stored = (): string => String(doc.getMap<Y.Map<unknown>>('blocks').get(id)?.get('html'));
		expect(model.block(id)?.text).toBe('a<b\nc');
		expect(model.block(id)?.html).toBeUndefined();
		expect(stored()).toBe('a&lt;b<br>c');
		model.setText(id, 'x^2 <b>');
		expect(model.block(id)?.text).toBe('x^2 <b>');
		expect(stored()).toBe('x^2 &lt;b&gt;');
	});

	it('bridges rich text into an equation through plain text, and an equation into code writes nothing', () => {
		// Mutations caught: the formatting left in the shared text on the way into an equation (`convert` asking
		// for `code` alone); text written going from an equation to code, both plain.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [p('a<b>b</b><br>c')]);
		model.convert(id, 'equation');
		expect(model.block(id)).toMatchObject({ type: 'equation', text: 'ab\nc' });
		const text = doc.getMap<Y.Map<unknown>>('blocks').get(id)?.get('html') as Y.Text;
		let writes = 0;
		text.observe(() => writes++);
		model.convert(id, 'code');
		expect(model.block(id)).toMatchObject({ type: 'code', text: 'ab\nc' });
		expect(writes).toBe(0);
	});

	it('reads a peer\'s height clamped to whole pixels in its range, a picture only as an uploaded file, a description cut', () => {
		// Mutations caught: a height out of its range or fractional read as given (the server refuses the block on
		// a move); a junk height read as a number; a picture of another shape read (a web address in an `<img>` of
		// the page's own files); a description past its length read whole.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [{ type: 'bookmark', indent: 0 }]);
		const peer = (fields: Record<string, unknown>): void =>
			doc.transact(() => {
				const m = doc.getMap<Y.Map<unknown>>('blocks').get(id) as Y.Map<unknown>;
				for (const [key, value] of Object.entries(fields)) m.set(key, value);
			}, REMOTE);
		for (const [raw, read] of [
			[5000, 2000],
			[50, 120],
			[300.6, 301],
			[-1, 120]
		] as const) {
			peer({ height: raw });
			expect(model.block(id)?.height).toBe(read);
		}
		for (const junk of ['300', Number.NaN, Number.POSITIVE_INFINITY, true]) {
			peer({ height: junk });
			expect(model.block(id)?.height).toBeUndefined();
		}
		for (const junk of ['https://example.com/p.png', `asset:${'C'.repeat(64)}`, `asset:${'c'.repeat(63)}`, 7]) {
			peer({ thumb: junk });
			expect(model.block(id)?.thumb).toBeUndefined();
		}
		peer({ thumb, desc: 'd'.repeat(2500) });
		expect(model.block(id)?.thumb).toBe(thumb);
		expect(model.block(id)?.desc).toBe('d'.repeat(2000));
	});

	it('copies a bookmark\'s fields with the block, hands them to another page, and drops them on a type change', () => {
		// Mutations caught: `desc`, `thumb` or `height` left out of the keys a duplicate copies, of what `blockData`
		// hands a move, or of the fields a type change clears (a paragraph would carry a bookmark's picture).
		const { model } = freshPage();
		const fields = { src: 'https://example.com/', name: 'Example', desc: 'About', thumb, height: 480 };
		const [id] = model.insert({}, [{ type: 'bookmark', indent: 0, html: 'cap', ...fields }]);
		const copy = model.duplicate(id);
		expect(model.block(copy)).toMatchObject({ type: 'bookmark', html: 'cap', ...fields });
		expect(model.blockData([id])).toEqual([{ type: 'bookmark', indent: 0, html: 'cap', ...fields }]);
		model.convert(id, 'p');
		const after = model.block(id);
		expect([after?.desc, after?.thumb, after?.height, after?.src, after?.name]).toEqual([
			undefined,
			undefined,
			undefined,
			undefined,
			undefined
		]);
		expect(after?.html).toBe('cap');
	});

	it('fills a video, an audio and a PDF with an upload as it fills a file', () => {
		// Mutation caught: `attachAsset` taking only a picture and a file — an upload into a medium answers `gone`.
		const { model } = freshPage();
		for (const type of ['video', 'audio', 'pdf'] as const) {
			const [id] = model.insert({}, [{ type, indent: 0 }]);
			const src = `asset:${'e'.repeat(64)}`;
			expect(model.attachAsset(id, type, { src, name: `clip.${type}`, size: 10 })).toBe('written');
			expect(model.block(id)).toMatchObject({ src, name: `clip.${type}`, size: 10 });
		}
	});
});

describe('showAs', () => {
	const src = 'asset:' + 'd'.repeat(64);

	it('turns a file into a player and back in one write, its file, name, size and caption kept', () => {
		// Mutations caught: `showAs` going through `convert` (the file, its name and size dropped with the old type's
		// fields); the type and the fields written in two transactions (a peer would see an empty player between).
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [{ type: 'file', indent: 1, html: 'the <b>talk</b>', src, name: 'talk.mp4', size: 9 }]);
		let writes = 0;
		doc.on('afterTransaction', () => writes++);
		expect(model.showAs(id, 'video')).toBe(true);
		expect(writes).toBe(1);
		expect(model.block(id)).toMatchObject({ type: 'video', indent: 1, src, name: 'talk.mp4', size: 9 });
		expect(model.block(id)?.html).toBe('the <b>talk</b>');
		expect(model.showAs(id, 'file')).toBe(true);
		expect(model.block(id)).toMatchObject({ type: 'file', src, name: 'talk.mp4', size: 9 });
	});

	it('drops a PDF\'s height with the PDF, and writes nothing for another type, the same type or a removed block', () => {
		// Mutations caught: the height kept on a file (an unseen field a later *Show as a PDF* would bring back as if
		// set); a picture or a paragraph turned into a player; a change to the type the block has recorded as a write.
		const { model } = freshPage();
		const [pdf] = model.insert({}, [{ type: 'pdf', indent: 0, src, name: 'a.pdf', height: 900 }]);
		expect(model.showAs(pdf, 'file')).toBe(true);
		expect(model.block(pdf)?.height).toBeUndefined();
		const [image] = model.insert({}, [{ type: 'image', indent: 0, src }]);
		expect(model.showAs(image, 'video')).toBe(false);
		expect(model.block(image)?.type).toBe('image');
		const [para] = model.insert({}, [p('x')]);
		expect(model.showAs(para, 'pdf')).toBe(false);
		const [video] = model.insert({}, [{ type: 'video', indent: 0, src }]);
		expect(model.showAs(video, 'video')).toBe(false);
		model.remove([video]);
		expect(model.showAs(video, 'file')).toBe(false);
	});
});

describe('fillPreview and turnLink', () => {
	const url = 'https://example.com/a';
	const thumb = 'asset:' + 'e'.repeat(64);
	const icon = 'asset:' + 'f'.repeat(64);

	it('fills only the empty fields of a bookmark of the same address, as no undo step', () => {
		// Mutations caught: a member's own title overwritten by the server's; the answer for an old address written
		// after the address changed; the fill tracked by undo (Ctrl+Z would take back the page's title, not the
		// member's edit); a picture that is no upload stored.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [{ type: 'bookmark', indent: 0, src: url, name: 'Mine' }]);
		const undo = new PageUndo(model);
		const origins: unknown[] = [];
		doc.on('afterTransaction', (txn: Y.Transaction) => origins.push(txn.origin));
		expect(model.fillPreview(id, url, { name: 'Theirs', desc: 'About', thumb, icon })).toBe(true);
		expect(origins).toEqual([UPLOADED]);
		expect(model.block(id)).toMatchObject({ name: 'Mine', desc: 'About', thumb, icon });
		expect(undo.canUndo()).toBe(false);
		expect(model.fillPreview(id, 'https://example.com/b', { name: 'x' })).toBe(false);
		const [bare] = model.insert({}, [{ type: 'bookmark', indent: 0, src: url }]);
		expect(model.fillPreview(bare, url, { thumb: 'https://x.y/p.png', icon: 'data:image/png;base64,AA' })).toBe(false);
		expect(model.block(bare)?.thumb).toBeUndefined();
		const [embed] = model.insert({}, [{ type: 'embed', indent: 0, src: url }]);
		expect(model.fillPreview(embed, url, { name: 'x' })).toBe(false);
		undo.destroy();
	});

	it('turns a bookmark into an embed and back in one write, the address and caption kept, the card fields dropped', () => {
		// Mutations caught: `turnLink` going through `convert` (the address dropped); a bookmark's picture or an
		// embed's height kept on the other kind; a paragraph turned into either.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [{ type: 'bookmark', indent: 0, html: 'see', src: url, name: 'T', desc: 'D', thumb, icon }]);
		let writes = 0;
		doc.on('afterTransaction', () => writes++);
		expect(model.turnLink(id, 'embed')).toBe(true);
		expect(writes).toBe(1);
		const embed = model.block(id);
		expect(embed).toMatchObject({ type: 'embed', src: url, html: 'see' });
		expect([embed?.name, embed?.desc, embed?.thumb, embed?.icon]).toEqual([undefined, undefined, undefined, undefined]);
		model.set(id, { height: 700 });
		expect(model.turnLink(id, 'bookmark')).toBe(true);
		expect(model.block(id)).toMatchObject({ type: 'bookmark', src: url });
		expect(model.block(id)?.height).toBeUndefined();
		expect(model.turnLink(id, 'bookmark')).toBe(false);
		const [para] = model.insert({}, [p('x')]);
		expect(model.turnLink(para, 'embed')).toBe(false);
	});
});

describe('columns (D-049)', () => {
	/** The page as read: a full-width block's text, or a row as its columns' texts. */
	function read(model: PageModel): Array<string | string[][]> {
		return columnsOf(model.blocks()).map((part) =>
			isRow(part) ? part.cols.map((c) => c.blocks.map((one) => one.html ?? '')) : (part.block.html ?? '')
		);
	}

	/** The row the page reads first, by name. */
	function firstRow(model: PageModel): string {
		const row = columnsOf(model.blocks()).find(isRow);
		if (row === undefined) throw new Error('no row');
		return row.row;
	}

	/** A page of `top`, a row of the columns `cols` (each a list of texts), then `end`; the ids by text. */
	function rowPage(cols: string[][], top = 'top', end = 'end'): { doc: Y.Doc; model: PageModel; id: (html: string) => string } {
		const { doc, model } = freshPage();
		model.insert({}, [p(top)]);
		model.insert(
			{},
			cols.flatMap((texts, k) => texts.map((html): NewBlock => ({ ...p(html), col: `x/c${k}` })))
		);
		model.insert({}, [p(end)]);
		const id = (html: string): string => {
			const found = model.blocks().find((one) => one.html === html);
			if (found === undefined) throw new Error(`no ${html}`);
			return found.id;
		};
		return { doc, model, id };
	}

	it('inserts after a block in its column, and before a column’s first block in that column', () => {
		// Mutation caught: an insert taking no column (the row split by a full-width block), or "after the last block of a
		// column" landing in the next column.
		const { model, id } = rowPage([['a1', 'a2'], ['b1']]);
		model.insert({ after: id('a2') }, [p('a3')]);
		model.insert({ before: id('b1') }, [p('b0')]);
		model.insert({ after: id('b1') }, [p('b2')]);
		expect(read(model)).toEqual(['top', [['a1', 'a2', 'a3'], ['b0', 'b1', 'b2']], 'end']);
	});

	it('inserts at the page’s end, or where the place says full width, at full width; into a column it names, with its share', () => {
		// Mutation caught: the end taking the last block's column (the page could never leave a row it ends with); `col:
		// null` ignored; a named column written without the share its blocks carry.
		const { model, id } = rowPage([['a1'], ['b1']], 'top', 'end');
		model.remove([id('end')]);
		model.insert({}, [p('after')]);
		model.insert({ before: id('a1'), col: null }, [p('wide')]);
		model.setShares(firstRow(model), { c1: 2 });
		const row = firstRow(model);
		model.insert({ after: id('top'), col: `${row}/c1` }, [p('named')]);
		// alone away from its row, a column is no row: full width, but it carries the column and its share
		expect(read(model)).toEqual(['top', 'named', 'wide', [['a1'], ['b1']], 'after']);
		expect(model.block(id('named'))).toMatchObject({ col: `${row}/c1`, colw: 2 });
	});

	it('pastes a row at full width as a row under a new name, and into a column one block after another', () => {
		// Mutation caught: a pasted row keeping its name (pasted beside the row it was copied from, the two merge into
		// one); a row pasted into a column kept as columns (a row inside a column).
		const { model, id } = rowPage([['a1'], ['b1']]);
		const copied = model.blockData([id('a1'), id('b1')]);
		expect(copied.map((one) => one.col)).toEqual([`${firstRow(model)}/c0`, `${firstRow(model)}/c1`]);
		const asNew = (html: string): NewBlock[] => copied.map((one, k) => ({ ...p(`${html}${k}`), col: one.col }));
		model.insert({ after: id('b1'), col: null }, asNew('p'));
		model.insert({ after: id('a1') }, asNew('in'));
		expect(read(model)).toEqual(['top', [['a1', 'in0', 'in1'], ['b1']], [['p0'], ['p1']], 'end']);
	});

	it('moves blocks into the column of the block they land beside', () => {
		// Mutation caught: a move keeping the block's old column (it lands among one column but reads in another); a move
		// to full width keeping one lone column's name.
		const { model, id } = rowPage([['a1', 'a2'], ['b1']]);
		model.move([id('top')], { after: id('b1') });
		model.move([id('a2')], { after: id('end') });
		expect(read(model)).toEqual([[['a1'], ['b1', 'top']], 'end', 'a2']);
		expect(model.block(id('a2'))?.col).toBeUndefined();
	});

	it('keeps the columns of a whole row moved to full width, and renames them when part of the row stays', () => {
		// Mutation caught: a moved row flattened into one run of full-width blocks; two columns taken out of a row landing
		// beside its rest and merging back into it under the shared name.
		const { model, id } = rowPage([['a1'], ['b1']]);
		model.move([id('a1'), id('b1')], { after: id('end') });
		expect(read(model)).toEqual(['top', 'end', [['a1'], ['b1']]]);
		const three = rowPage([['a1'], ['b1'], ['c1']]);
		three.model.move([three.id('a1'), three.id('b1')], { after: three.id('c1'), col: null });
		expect(read(three.model)).toEqual(['top', 'c1', [['a1'], ['b1']], 'end']);
	});

	it('brings a block outdented to depth 0 into the column it stood under, and never indents one into another column', () => {
		// Mutation caught: an outdent leaving a stale or no column (the block jumping to full width or to the column it
		// once stood in); a first block of a column indented under the last block of the column before it; `set` of an
		// indent bypassing the rule.
		const { model, id } = rowPage([['a1'], ['b1']]);
		const [kid] = model.insert({ after: id('a1') }, [{ ...p('kid'), indent: 1, col: 'old/z' }]);
		const [kid2] = model.insert({ after: id('b1') }, [{ ...p('kid2'), indent: 1 }]);
		model.shiftIndent(kid, -1);
		model.set(kid2, { indent: 0 });
		expect(read(model)).toEqual(['top', [['a1', 'kid'], ['b1', 'kid2']], 'end']);
		expect(model.canShift(id('b1'), 1)).toBe(false);
		expect(model.canShift(id('end'), 1)).toBe(false);
		expect(model.canShift(kid, 1)).toBe(true);
	});

	it('keeps a block’s column when it is duplicated or turned into another type, and walks one step at a time with moveBy', () => {
		// Mutation caught: a copy at full width (the row cut in two), a type change clearing the column, a moveBy keeping
		// the old column (a block passing into another column reading back in its own and reordering the rows).
		const { model, id } = rowPage([['a1'], ['b1']]);
		model.duplicate(id('a1'));
		model.convert(id('b1'), 'h2');
		expect(read(model)).toEqual(['top', [['a1', 'a1'], ['b1']], 'end']);
		// b1 passes the copy into the first column, the last block leaving the second: the row is gone, nothing reordered
		model.moveBy(id('b1'), -1);
		expect(read(model)).toEqual(['top', 'a1', 'b1', 'a1', 'end']);
		const [c1] = model.insert({ after: id('end'), col: 'y/b' }, [p('c1')]);
		model.insert({ before: c1, col: 'y/a' }, [p('c0')]);
		model.moveBy(id('end'), 1);
		expect(read(model)).toEqual(['top', 'a1', 'b1', 'a1', [['end', 'c0'], ['c1']]]);
	});

	it('moves a full-width block one step up into a row to the bottom of its last column, below that one’s subtree', () => {
		// Mutation caught: the block swapped with the last column's last block (landing above it); its position kept but
		// its column not written (it stays full width); a block of another column moved up taken for a full-width one.
		const { model, id } = rowPage([['a1'], ['b1', 'b2']]);
		model.insert({ after: id('b2') }, [{ ...p('kid'), indent: 1 }]);
		model.moveBy(id('end'), -1);
		expect(read(model)).toEqual(['top', [['a1'], ['b1', 'b2', 'kid', 'end']]]);
		expect(model.blocks().map((b) => [b.html, b.indent])).toEqual([
			['top', 0], ['a1', 0], ['b1', 0], ['b2', 0], ['kid', 1], ['end', 0]
		]);
		model.moveBy(id('end'), -1); // inside the column it walks as ever: past b2 and its child
		expect(read(model)).toEqual(['top', [['a1'], ['b1', 'end', 'b2', 'kid']]]);
		model.moveBy(id('b1'), -1); // a column's first block passes the column before: still the old step
		expect(read(model)).toEqual(['top', [['b1', 'a1'], ['end', 'b2', 'kid']]]);
	});

	it('moves a full-width block one step down into a row to the top of its first column, its subtree with it', () => {
		// Mutation caught: the block swapped with the first column's first block (landing below it); its column not written;
		// a block of a column moved down taken for a full-width one (it would stay where it stands).
		const { model, id } = rowPage([['a1', 'a2'], ['b1']]);
		model.insert({ after: id('top') }, [{ ...p('kid'), indent: 1 }]);
		model.moveBy(id('top'), 1);
		expect(read(model)).toEqual([[['top', 'kid', 'a1', 'a2'], ['b1']], 'end']);
		expect(model.block(id('kid'))?.indent).toBe(1);
		model.moveBy(id('top'), 1); // inside the column it walks as ever: past a1
		expect(read(model)).toEqual([[['a1', 'top', 'kid', 'a2'], ['b1']], 'end']);
		model.moveBy(id('a2'), 1); // a column's last block passes into the next column: still the old step
		expect(read(model)).toEqual([[['a1', 'top', 'kid'], ['b1', 'a2']], 'end']);
	});

	it('gives a row new shares in one undo step, a share of 1 stored as none', () => {
		// Mutation caught: shares written block by block (several steps), on a column's first block only (a later block
		// keeping its old share), or a 1 stored.
		const { model, id } = rowPage([['a1', 'a2'], ['b1']]);
		const undo = new PageUndo(model);
		undo.structural(null, () => model.setShares(firstRow(model), { c0: 1.5, c1: 0.5 }));
		expect([model.block(id('a1'))?.colw, model.block(id('a2'))?.colw, model.block(id('b1'))?.colw]).toEqual([1.5, 1.5, 0.5]);
		model.setShares(firstRow(model), { c0: 1, c1: 99 });
		expect(model.block(id('a2'))?.colw).toBeUndefined();
		expect(model.block(id('b1'))?.colw).toBe(0.5);
		undo.undo();
		expect(model.block(id('a1'))?.colw).toBe(1.5);
		undo.undo();
		expect(model.block(id('a1'))?.colw).toBeUndefined();
		undo.destroy();
	});

	it('copies only the rows a set holds two or more columns of', () => {
		// Mutation caught: a single column copied with its name (pasted at full width, it would rejoin a row of that
		// name); a share lost on the way.
		const { model, id } = rowPage([['a1'], ['b1']]);
		model.setShares(firstRow(model), { c0: 3 });
		expect(model.blockData([id('a1')]).map((one) => one.col)).toEqual([undefined]);
		const both = model.blockData([id('top'), id('a1'), id('b1')]);
		expect(both.map((one) => [one.col !== undefined, one.colw])).toEqual([[false, undefined], [true, 3], [true, undefined]]);
	});

	it('reads a peer’s malformed column or share as absent', () => {
		// Mutation caught: a peer's `col` or `colw` passed to the view unchecked.
		const { doc, model } = freshPage();
		const [id] = model.insert({}, [p('a')]);
		doc.transact(() => {
			const m = doc.getMap('blocks').get(id) as Y.Map<unknown>;
			m.set('col', 'X/<b>');
			m.set('colw', 'wide');
		}, REMOTE);
		expect(model.block(id)?.col).toBeUndefined();
		expect(model.block(id)?.colw).toBeUndefined();
	});

	/** How many updates the document sends while `fn` runs: none means nothing was written. */
	function writes(doc: Y.Doc, fn: () => void): number {
		let n = 0;
		const count = (): void => {
			n++;
		};
		doc.on('update', count);
		fn();
		doc.off('update', count);
		return n;
	}

	it('beside a full-width block makes a row of two in one undo step: that block with its subtree, and the moved ones at depth 0', () => {
		// Mutation caught: the block beside left at full width (the moved one a column alone, read full width); its child
		// left out of its column; the moved blocks keeping their depth (read in the column before); the step split in two.
		const { doc, model } = freshPage();
		const [x, kid, m1, m2, end] = model.insert({}, [
			p('x'),
			{ ...p('kid'), indent: 1 },
			{ ...p('m1'), indent: 2 },
			{ ...p('m2'), indent: 3 },
			p('end')
		]);
		const undo = new PageUndo(model);
		let placed: string[] = [];
		undo.structural(null, () => {
			placed = model.newColumn({ beside: x, side: 'right' }, { move: [m1, m2] });
		});
		expect(placed).toEqual([m1, m2]);
		expect(read(model)).toEqual([[['x', 'kid'], ['m1', 'm2']], 'end']);
		expect([model.block(m1)?.indent, model.block(m2)?.indent, model.block(kid)?.indent]).toEqual([0, 1, 1]);
		expect([model.block(x)?.colw, model.block(m1)?.colw]).toEqual([undefined, undefined]);
		undo.undo();
		expect(ids(model)).toEqual([x, kid, m1, m2, end]);
		expect(read(model)).toEqual(['x', 'kid', 'm1', 'm2', 'end']);
		const left = model.newColumn({ beside: end, side: 'left' }, { insert: [p('new')] });
		expect(left).toHaveLength(1);
		expect(read(model)).toEqual(['x', 'kid', 'm1', 'm2', [['new'], ['end']]]);
		expect(writes(doc, () => model.newColumn({ beside: kid, side: 'right' }, { move: [end] }))).toBe(0); // a child at full width
		undo.destroy();
	});

	it('in a row, a new column stands between the two columns it was dropped between, at its left or its right edge', () => {
		// Mutation caught: the new column put after the block named (inside its column, read in it) rather than at its
		// column's edge; the blocks taking the column beside instead of one of their own; the row's shares rewritten.
		const { model, id } = rowPage([['a1', 'a2'], ['b1']]);
		model.setShares(firstRow(model), { c0: 2 });
		model.newColumn({ beside: id('b1'), side: 'left' }, { move: [id('top')] });
		expect(read(model)).toEqual([[['a1', 'a2'], ['top'], ['b1']], 'end']);
		model.newColumn({ beside: id('a1'), side: 'left' }, { insert: [p('l')] });
		model.newColumn({ beside: id('b1'), side: 'right' }, { insert: [p('r')] });
		expect(read(model)).toEqual([[['l'], ['a1', 'a2'], ['top'], ['b1'], ['r']], 'end']);
		expect(model.block(id('a2'))?.colw).toBe(2);
		expect(model.block(id('top'))?.colw).toBeUndefined();
	});

	it('the limit of five counts the columns standing after the move', () => {
		// Mutation caught: a sixth column made; the columns counted before the move, so a column's only block could
		// never move to another edge of a full row.
		const { doc, model, id } = rowPage([['a'], ['b'], ['c'], ['d'], ['e']]);
		expect(writes(doc, () => model.newColumn({ beside: id('e'), side: 'right' }, { move: [id('top')] }))).toBe(0);
		expect(writes(doc, () => model.newColumn({ beside: id('a'), side: 'left' }, { insert: [p('f')] }))).toBe(0);
		expect(model.newColumn({ beside: id('e'), side: 'right' }, { move: [id('b')] })).toEqual([id('b')]);
		expect(read(model)).toEqual(['top', [['a'], ['c'], ['d'], ['e'], ['b']], 'end']);
	});

	it('what is dropped where it already stands, or beside a block gone or carried, writes nothing', () => {
		// Mutation caught: a column's only block dropped at its own gap or edge rewritten under a new name (a step and a
		// change for peers that change nothing); a place whose block a peer deleted, or which the drag carries, written.
		const { doc, model, id } = rowPage([['a1'], ['b1', 'b2'], ['c1']]);
		const none = (fn: () => string[]): number => writes(doc, () => expect(fn()).toEqual([]));
		expect(none(() => model.newColumn({ beside: id('c1'), side: 'left' }, { move: [id('b1'), id('b2')] }))).toBe(0);
		expect(none(() => model.newColumn({ beside: id('a1'), side: 'right' }, { move: [id('b1'), id('b2')] }))).toBe(0);
		expect(none(() => model.newColumn({ beside: id('b1'), side: 'left' }, { move: [id('a1')] }))).toBe(0);
		expect(none(() => model.newColumn({ beside: id('b1'), side: 'right' }, { move: [id('b1')] }))).toBe(0);
		const two = rowPage([['a1'], ['b1']]);
		expect(writes(two.doc, () => two.model.newColumn({ beside: two.id('b1'), side: 'left' }, { move: [two.id('a1')] }))).toBe(0);
		const end = id('end');
		model.remove([end]);
		expect(none(() => model.newColumn({ beside: end, side: 'right' }, { move: [id('top')] }))).toBe(0);
		expect(read(model)).toEqual(['top', [['a1'], ['b1', 'b2'], ['c1']]]);
	});

	it('a set holding two or more columns of one row makes no column', () => {
		// Mutation caught: a row carried whole folded into one column beside a block.
		const { doc, model, id } = rowPage([['a1'], ['b1']]);
		expect(writes(doc, () => model.newColumn({ beside: id('top'), side: 'right' }, { move: [id('a1'), id('b1')] }))).toBe(0);
	});

	it('names the row by a block of it: a name met twice on a page takes the new column where the block stands', () => {
		// Mutation caught: the place read as the row's name, the new column landing in the first row of that name.
		const { doc, model } = freshPage();
		const [a1, a2, , b1, b2, m] = model.insert({}, [p('a1'), p('a2'), p('mid'), p('b1'), p('b2'), p('m')]);
		doc.transact(() => {
			const blocks = doc.getMap('blocks');
			const cols = [[a1, 'x/ka'], [a2, 'x/kb'], [b1, 'x/ka'], [b2, 'x/kb']];
			for (const [one, col] of cols) (blocks.get(one) as Y.Map<unknown>).set('col', col);
		}, REMOTE);
		expect(read(model)).toEqual([[['a1'], ['a2']], 'mid', [['b1'], ['b2']], 'm']);
		model.newColumn({ beside: b2, side: 'left' }, { move: [m] });
		expect(read(model)).toEqual([[['a1'], ['a2']], 'mid', [['b1'], ['m'], ['b2']]]);
		expect(model.block(m)?.col?.split('/')[0]).toBe('x');
	});

	it('two people writing columns at once read the same blocks, in the same order, in the same columns, and lose no typing', () => {
		// Mutation caught: a write that rewrites anything but `pos`, `indent`, `col` and `colw` (concurrent typing lost);
		// a reading that depends on more than the merged fields (the two sides drawing different rows); an order that
		// differs between the two sides; a new column made by dragging that writes more than those four fields.
		let state = 0x1b873593;
		const roll = (n: number): number => {
			state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
			return Math.floor((state / 0x100000000) * n);
		};
		for (let round = 0; round < 60; round++) {
			const a = freshPage();
			const b = freshPage();
			a.model.insert({}, [p('s0'), { ...p('s1'), col: 'r/a' }, { ...p('s2'), col: 'r/b' }, p('s3')]);
			syncInto(a.doc, b.doc);
			const typed = new Map<string, string>(); // a char → the block it was typed into
			let next = 0;
			const step = (model: PageModel): void => {
				const blocks = model.blocks();
				const any = (): string => blocks[roll(blocks.length)]?.id ?? '';
				const op = roll(10);
				if (op === 0) model.insert({ after: any() }, [p('n')]);
				else if (op === 1) model.insert({ before: any(), col: roll(2) === 0 ? null : `r/${'abcdefg'.charAt(roll(7))}` }, [p('m')]);
				else if (op === 2) {
					const one = any();
					const at = any();
					if (one !== at) model.move([one], roll(2) === 0 ? { after: at } : { before: at }, roll(3) - 1);
				} else if (op === 3) model.moveBy(any(), roll(2) === 0 ? 1 : -1);
				else if (op === 4) model.shiftIndent(any(), roll(2) === 0 ? 1 : -1);
				else if (op === 5) model.duplicate(any());
				else if (op === 6) {
					const row = columnsOf(blocks).find(isRow);
					if (row !== undefined) model.setShares(row.row, { [row.cols[0].key]: 0.5 + roll(5) });
				} else if (op === 7) {
					const one = any();
					const at = { beside: any(), side: roll(2) === 0 ? ('left' as const) : ('right' as const) };
					if (roll(2) === 0) model.newColumn(at, { move: [one] });
					else model.newColumn(at, { insert: [p('c')] });
				} else {
					const one = any();
					const ch = String.fromCharCode(0x4e00 + next++);
					typed.set(ch, one);
					model.setText(one, (model.block(one)?.html ?? '') + ch);
				}
			};
			for (let k = 0; k < 24; k++) {
				step(a.model);
				step(b.model);
				if (roll(3) === 0) syncInto(a.doc, b.doc);
				if (roll(3) === 0) syncInto(b.doc, a.doc);
			}
			syncInto(a.doc, b.doc);
			syncInto(b.doc, a.doc);
			expect(ids(a.model)).toEqual(ids(b.model));
			const parts = (model: PageModel): unknown =>
				columnsOf(model.blocks()).map((part) =>
					isRow(part) ? [part.row, part.cols.map((c) => [c.key, c.share, c.blocks.map((one) => one.id)])] : part.block.id
				);
			expect(parts(a.model)).toEqual(parts(b.model));
			for (const [ch, id] of typed) expect(a.model.block(id)?.html ?? '').toContain(ch);
		}
	});
});
