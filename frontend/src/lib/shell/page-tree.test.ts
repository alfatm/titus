// The node project: the tree's plain functions, no DOM, no wire.
import { describe, expect, it } from 'vitest';
import { ancestorIds, lastChildId, moveTargets, siblingPlace, subtreeIds, treeRows } from './page-tree';
import type { TreePage } from './page-tree';

/** One page of a made-up tree; the title and icon are the rows' business, not the walk's. */
function page(id: string, parentId?: string): TreePage {
	return { id, parentId: parentId ?? null, title: id };
}

// The fixture: `t1` and `t2` at the top, `k1` and `k2` under `t1` (in that order), `g1` under `k1`,
// and `orph` under a parent the server never answered.
const forest: TreePage[] = [page('t1'), page('k1', 't1'), page('g1', 'k1'), page('k2', 't1'), page('t2'), page('orph', 'gone')];

describe('treeRows', () => {
	it('walks depth-first and counts depth from the top level', () => {
		// Mutation: a row keeps depth 0 whatever its parent (a flat list), or children print above their
		// parent, and the indent no longer says where a page hangs.
		const rows = treeRows(forest, new Set(['t1', 'k1']));
		expect(rows.map((row) => [row.page.id, row.depth])).toEqual([
			['t1', 0],
			['k1', 1],
			['g1', 2],
			['k2', 1],
			['t2', 0]
		]);
	});

	it('hides a closed parent’s whole subtree, grandchild included', () => {
		// Mutation: `open` is ignored (everything under a listed parent always prints), or a closed
		// parent hides only its direct children and a grandchild leaks out through its own row.
		expect(treeRows(forest, new Set()).map((row) => row.page.id)).toEqual(['t1', 't2']);
		expect(treeRows(forest, new Set(['t1'])).map((row) => row.page.id)).toEqual(['t1', 'k1', 'k2', 't2']);
	});

	it('keeps the server’s order among siblings, and the top level in front', () => {
		// Mutation: the walk sorts siblings by title (or id) instead of trusting the server, and
		// second-first becomes first-second.
		const shuffled = [page('p'), page('zz', 'p'), page('aa', 'p')];
		expect(treeRows(shuffled, new Set(['p'])).map((row) => row.page.id)).toEqual(['p', 'zz', 'aa']);
	});

	it('marks hasChildren true only where a child stands', () => {
		// Mutation: `hasChildren` is copied from `open` — the chevron would stand on pages with nothing
		// under them and vanish from folded ones.
		const rows = new Map(treeRows(forest, new Set()).map((row) => [row.page.id, row.hasChildren]));
		expect(rows.get('t1')).toBe(true);
		expect(rows.get('t2')).toBe(false);
	});

	it('leaves an orphan — a page whose parent the answer lacks — undrawn', () => {
		// Mutation: an orphan is treated as top-level, so a page hidden under a trashed branch (or any
		// broken parent link) shows in the sidebar anyway.
		const rows = treeRows(forest, new Set(['gone']));
		expect(rows.map((row) => row.page.id)).not.toContain('orph');
	});

	it('stops a walk that meets a cycle instead of spinning', () => {
		// Mutation: the row-count bound is dropped — a corrupt answer with two pages of the same id, one
		// standing under the other, sends the walk around their loop forever and the sidebar never draws.
		const loop: TreePage[] = [page('p'), { id: 'p', parentId: 'p', title: 'p again' }];
		const rows = treeRows(loop, new Set(['p']));
		expect(rows.length).toBeLessThanOrEqual(loop.length);
	});
});

describe('ancestorIds', () => {
	it('names the chain nearest first, and nothing for a top-level or unknown page', () => {
		// Mutation: the chain is farthest-first (the fold opens the wrong end), or an unknown id invents
		// an ancestor out of a missing parent.
		expect(ancestorIds(forest, 'g1')).toEqual(['k1', 't1']);
		expect(ancestorIds(forest, 't1')).toEqual([]);
		expect(ancestorIds(forest, 'nobody')).toEqual([]);
		expect(ancestorIds(forest, 'orph')).toEqual([]);
	});

	it('ends on a two-page cycle', () => {
		// Mutation: the walk trusts the links — `a` under `b` under `a` sends it around forever.
		const loop = [page('a', 'b'), page('b', 'a')];
		expect(ancestorIds(loop, 'a')).toEqual(['b']);
		expect(ancestorIds(loop, 'b')).toEqual(['a']);
	});
});

describe('subtreeIds', () => {
	it('holds the page and everything below it, nothing beside it', () => {
		// Mutation: siblings leak into the subtree — trashing `t1` would then navigate away from an open
		// `t2` that never moved anywhere.
		expect([...subtreeIds(forest, 't1')].sort()).toEqual(['g1', 'k1', 'k2', 't1']);
		expect([...subtreeIds(forest, 't2')]).toEqual(['t2']);
	});

	it('ends on a two-page cycle', () => {
		// Mutation: the seen set is dropped — the queue around an `a`-under-`b` loop never empties.
		const loop = [page('a', 'b'), page('b', 'a')];
		expect([...subtreeIds(loop, 'a')].sort()).toEqual(['a', 'b']);
	});
});

describe('lastChildId', () => {
	it('takes the last child of a parent, and the last top-level page for the top', () => {
		// Mutation: the first child answers instead of the last (a new page would push itself in front),
		// or the top level is mistaken for a parent and answers none.
		expect(lastChildId(forest, 't1')).toBe('k2');
		expect(lastChildId(forest, null)).toBe('t2');
	});

	it('answers null where no child stands', () => {
		// Mutation: the scan hands out some unrelated page's id when nothing matches, and a new sibling
		// is told to stand after a page that is not its sibling at all.
		expect(lastChildId(forest, 'g1')).toBeNull();
		expect(lastChildId([], null)).toBeNull();
	});
});

describe('siblingPlace', () => {
	// `a`, `b` and `c` stand under `p` in that order.
	const three: TreePage[] = [page('p'), page('a', 'p'), page('b', 'p'), page('c', 'p')];

	it('up takes the place the previous sibling stood in', () => {
		// Mutation: `afterId` names the sibling itself instead of the one before it — the page lands
		// where it stood (or after its neighbour), and *Move up* moves nothing or two steps.
		expect(siblingPlace(three, 'b', -1)).toEqual({ parentId: 'p', afterId: null });
		expect(siblingPlace(three, 'c', -1)).toEqual({ parentId: 'p', afterId: 'a' });
	});

	it('down lands after the next sibling', () => {
		// Mutation: `afterId` skips the neighbour and names the sibling after it — *Move down* jumps
		// two places, or the current neighbour answers and the page stands still.
		expect(siblingPlace(three, 'a', 1)).toEqual({ parentId: 'p', afterId: 'b' });
		expect(siblingPlace(three, 'b', 1)).toEqual({ parentId: 'p', afterId: 'c' });
	});

	it('answers null for the first going up, the last going down, and an unknown page', () => {
		// Mutation: the edge answers run off the row — `siblings[-1]` or an out-of-range index invents
		// an `afterId` (or throws), and a menu row disabled-check never sees null.
		expect(siblingPlace(three, 'a', -1)).toBeNull();
		expect(siblingPlace(three, 'c', 1)).toBeNull();
		expect(siblingPlace(three, 'nobody', -1)).toBeNull();
		expect(siblingPlace(three, 'nobody', 1)).toBeNull();
	});

	it('keeps a nested page under its own parent', () => {
		// Mutation: `parentId` is taken from the sibling rather than the page — the move would pull the
		// page out to another parent while it only meant to trade places beside its siblings.
		expect(siblingPlace(forest, 'k2', -1)).toEqual({ parentId: 't1', afterId: null });
		expect(siblingPlace(forest, 'g1', 1)).toBeNull();
		expect(siblingPlace(forest, 'g1', -1)).toBeNull();
		expect(siblingPlace(forest, 't2', -1)).toEqual({ parentId: null, afterId: null });
	});
});

describe('moveTargets', () => {
	it('leaves out the page and every descendant, and keeps the rest in the order given', () => {
		// Mutation: only the page itself is left out — the picker would offer to move a page under its
		// own child (the server refuses, and the row says only *Could not move*); or the filter
		// reorders what remains, so the picker no longer reads like the tree.
		expect(moveTargets(forest, 'k1').map((one) => one.id)).toEqual(['t1', 'k2', 't2', 'orph']);
		expect(moveTargets(forest, 't1').map((one) => one.id)).toEqual(['t2', 'orph']);
	});

	it('answers every other page for a leaf', () => {
		// Mutation: the subtree of a page with no children is taken to be empty — the page itself
		// would stand in its own picker.
		expect(moveTargets(forest, 'g1').map((one) => one.id)).toEqual(['t1', 'k1', 'k2', 't2', 'orph']);
	});
});
