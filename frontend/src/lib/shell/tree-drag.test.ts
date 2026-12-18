/**
 * Where a tree drag lands, as plain functions (the `server` project): the zones of a row, the descendant
 * guard, the place `setPlace` is told, and the drop line's geometry — offidia's rules from
 * `drag-sidebar.js`. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import type { TreePage } from './page-tree';
import { canDropOn, dropLine, dropPlace, dropZone } from './tree-drag';
import type { DropTarget } from './tree-drag';

/** The fixture: `t1` (children `k1`, `k2`; `k1` has `g1`) and `t2`, `t3` at the top level, in the
 * server's answer order. */
const PAGES: TreePage[] = [
	{ id: 't1', title: 'Top one' },
	{ id: 'k1', parentId: 't1', title: 'Kid one' },
	{ id: 'g1', parentId: 'k1', title: 'Deep down' },
	{ id: 'k2', parentId: 't1', title: 'Kid two' },
	{ id: 't2', title: 'Top two' },
	{ id: 't3', title: 'Top three' }
];

const target = (id: string, zone: DropTarget['zone']): DropTarget => ({ id, zone });

describe('dropZone', () => {
	it('cuts the row at 28% and 72%, both edges exclusive', () => {
		// Mutations: a threshold moved (0.28 became 0.3, the quarter shrinks); `<` turned `<=`
		// (28% exactly answers `before` instead of `in`); before and after swapped (the top of a row
		// sends the page below it).
		expect(dropZone(0.27 * 100, 100)).toBe('before');
		expect(dropZone(0.28 * 100, 100)).toBe('in');
		expect(dropZone(0.72 * 100, 100)).toBe('in');
		expect(dropZone(0.73 * 100, 100)).toBe('after');
		// A row with no height cannot be cut: the pointer is inside it.
		expect(dropZone(0, 0)).toBe('in');
	});
});

describe('canDropOn', () => {
	it('refuses the page itself and its whole subtree, not just its children', () => {
		// Mutations: the descendant check dropped (a page becomes its own child — the server refuses
		// it as `page_cycle` after the browser already drew the drop); the check limited to direct
		// children (a grandchild row answers as a fine target).
		expect(canDropOn(PAGES, 't1', 't1')).toBe(false);
		expect(canDropOn(PAGES, 't1', 'k1')).toBe(false);
		expect(canDropOn(PAGES, 't1', 'g1')).toBe(false);
		expect(canDropOn(PAGES, 't1', 't2')).toBe(true);
		expect(canDropOn(PAGES, 'g1', 'k1')).toBe(true);
		expect(canDropOn(PAGES, 't1', 't3')).toBe(true);
	});
});

describe('dropPlace', () => {
	it('`in` lands under the target, after its last child', () => {
		// Mutations: `in` sends the wrong parent; the dragged page counts in "last child" (a page
		// dropped inside its new parent stands after itself); a childless target invents an `after_id`
		// instead of leaving it out.
		expect(dropPlace(PAGES, new Set(), 't2', target('k2', 'in'))).toEqual({
			parentId: 'k2',
			afterId: null
		});
		expect(dropPlace(PAGES, new Set(), 't2', target('t1', 'in'))).toEqual({
			parentId: 't1',
			afterId: 'k2'
		});
	});

	it('`after` makes the first child of an open target, and stands beside a closed one', () => {
		// Mutations: offidia's open-row rule (ds:122) dropped — the line under an open row sits above
		// its first child, and without the rule the page lands after the target's whole subtree,
		// outside what the line promised; the fold ignored (an open parent swallows the page the
		// reader meant as a neighbour); the only child counted as "a child" (dragging it below its
		// parent would put it under that parent again, where it stands).
		expect(dropPlace(PAGES, new Set(['t1']), 't2', target('t1', 'after'))).toEqual({
			parentId: 't1',
			afterId: null
		});
		expect(dropPlace(PAGES, new Set(), 't3', target('t1', 'after'))).toEqual({
			parentId: null,
			afterId: 't1'
		});
		expect(dropPlace(PAGES, new Set(['k1']), 'g1', target('k1', 'after'))).toEqual({
			parentId: 't1',
			afterId: 'k1'
		});
	});

	it('`before` stands beside the target, behind the sibling before it', () => {
		// Mutations: `before` mapped as `after` (the page lands below the row the line promised it
		// above); the dragged page not skipped (dropping `t2` above `t3` names `t2` itself as its own
		// `after_id` and lands out of place); the first row's line sends some stranger's id instead of
		// "first".
		expect(dropPlace(PAGES, new Set(), 't3', target('t1', 'before'))).toEqual({
			parentId: null,
			afterId: null
		});
		expect(dropPlace(PAGES, new Set(), 't1', target('t3', 'before'))).toEqual({
			parentId: null,
			afterId: 't2'
		});
		// `t2` already stands right before `t3`: skipping the dragged page finds `t1`, which is where
		// `t2` already stands — in place, nothing to send.
		expect(dropPlace(PAGES, new Set(), 't2', target('t3', 'before'))).toBeNull();
	});

	it('a drop that leaves the page where it stands sends nothing', () => {
		// Mutations: the in-place check dropped — the browser sends a `setPlace` that changes nothing,
		// refetches the tree, and the page jumps nowhere.
		expect(dropPlace(PAGES, new Set(), 't2', target('t1', 'after'))).toBeNull();
		expect(dropPlace(PAGES, new Set(), 'k2', target('t1', 'in'))).toBeNull();
	});

	it('refuses a cycle and an unknown id', () => {
		// Mutations: a cycle offered (`t1` into its own child `k1` — the server refuses it, but the
		// browser drew a promise it will break); an unknown id answered as a top-level move instead of
		// nothing.
		expect(dropPlace(PAGES, new Set(), 't1', target('k1', 'in'))).toBeNull();
		expect(dropPlace(PAGES, new Set(), 'nope', target('t1', 'in'))).toBeNull();
		expect(dropPlace(PAGES, new Set(), 't1', target('nope', 'in'))).toBeNull();
	});
});

describe('dropLine', () => {
	it('sits 2px above the row’s top edge or 2px off its bottom, inset by depth', () => {
		// Mutations: the inset changed (every row's line slides under a deeper or shallower start);
		// the 2px shift changed (the line straddles the edge it names); the 30px floor dropped (a deep
		// row's line goes invisible on a narrow sidebar).
		const rect = { top: 100, bottom: 130, left: 10, width: 200 };
		expect(dropLine(rect, 0, 'before')).toEqual({ top: 98, left: 34, width: 176 });
		expect(dropLine(rect, 1, 'after')).toEqual({ top: 128, left: 48, width: 162 });
		expect(dropLine({ top: 0, bottom: 30, left: 0, width: 50 }, 1, 'before')).toEqual({
			top: -2,
			left: 38,
			width: 30
		});
	});
});
