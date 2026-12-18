// The node project: the breadcrumbs' plain functions, no DOM, no wire.
import { describe, expect, it } from 'vitest';
import { crumbTrail, foldTrail } from './breadcrumbs';
import type { TreePage } from './page-tree';

/** One page of a made-up tree; the title and icon are the crumbs' business, not the walk's. */
function page(id: string, parentId?: string): TreePage {
	return { id, parentId: parentId ?? null, title: id };
}

// The fixture: `root` at the top, `child` under it, `grand` under `child`, and `other` at the top.
const forest: TreePage[] = [page('root'), page('child', 'root'), page('grand', 'child'), page('other')];

describe('crumbTrail', () => {
	it('answers the ancestors root first, then the page itself', () => {
		// Mutation caught: the ancestors are not reversed (the trail reads grandchild, child, root —
		// the deepest page beside the top), or the page itself is left out (the trail ends at the
		// last ancestor and the open page has no crumb of its own).
		expect(crumbTrail(forest, 'grand').map((one) => one.id)).toEqual(['root', 'child', 'grand']);
	});

	it('answers a top-level page with the page alone', () => {
		// Mutation caught: a top-level page grows an empty ancestor crumb, or a stray root crumb the
		// page has no parent for.
		expect(crumbTrail(forest, 'other').map((one) => one.id)).toEqual(['other']);
	});

	it('answers an unknown id with nothing', () => {
		// Mutation caught: an id the tree does not hold answers a trail of its own — the topbar would
		// draw a crumb for a page that is not in the tree at all.
		expect(crumbTrail(forest, 'gone')).toEqual([]);
	});
});

describe('foldTrail', () => {
	it('keeps four crumbs whole', () => {
		// Mutation caught: the fold fires at four (the last crumb goes into `hidden` behind the `…`) —
		// a short trail would hide a crumb with nothing to justify it.
		const trail = ['c0', 'c1', 'c2', 'c3'];
		expect(foldTrail(trail)).toEqual({ head: trail, hidden: [], tail: [] });
	});

	it('folds a six-crumb trail to the first, the middle three and the last two', () => {
		// Mutation caught: the split counts from the wrong end (the head takes the last crumb, the
		// tail the first), or the hidden run is off by one and the `…` menu shows two pages while
		// three are hidden.
		const trail = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
		expect(foldTrail(trail)).toEqual({ head: ['c0'], hidden: ['c1', 'c2', 'c3'], tail: ['c4', 'c5'] });
	});
});
