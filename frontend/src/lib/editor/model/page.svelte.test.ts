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

import { LOCAL, PageModel } from './page';
import type { NewBlock } from './schema';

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

	it('drops the old type\'s fields: checked, text, html, src', () => {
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
		model.convert(rich, 'p');
		expect(model.block(rich)?.html).toBe('');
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

	it('converges two inserts at the same place to the same order', () => {
		const a = freshPage();
		const b = freshPage();
		const [anchor] = a.model.insert({}, [p('anchor')]);
		syncInto(a.doc, b.doc);

		const [fromA] = a.model.insert({ before: anchor }, [p('A')]);
		const [fromB] = b.model.insert({ before: anchor }, [p('B')]);
		syncInto(b.doc, a.doc);
		syncInto(a.doc, b.doc);

		expect(a.model.block(fromA)?.pos).toBe(b.model.block(fromA)?.pos);
		const first = a.model.blocks()[0].id;
		const tieBreak = fromA < fromB ? [fromA, fromB] : [fromB, fromA];
		expect(ids(a.model)).toEqual([...tieBreak, anchor]);
		expect(ids(b.model)).toEqual(ids(a.model));
		expect(first).toBe(tieBreak[0]);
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
		const { model } = freshPage();
		const [a, b, c] = model.insert({}, [p('a'), p('b'), p('c')]);
		model.remove([b]);
		expect(ids(model)).toEqual([a, c]);
		expect(model.block(b)).toBeUndefined();
		expect(model.index(b)).toBe(-1);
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

	it('places a block between two that converged on one position, the same on both sides', () => {
		const a = freshPage();
		const b = freshPage();
		const [anchor] = a.model.insert({}, [p('anchor')]);
		syncInto(a.doc, b.doc);
		const [fromA] = a.model.insert({ before: anchor }, [p('A')]);
		const [fromB] = b.model.insert({ before: anchor }, [p('B')]);
		syncInto(b.doc, a.doc);
		syncInto(a.doc, b.doc);
		const [first, second] = fromA < fromB ? [fromA, fromB] : [fromB, fromA];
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
});
