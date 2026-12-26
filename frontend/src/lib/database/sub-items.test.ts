/**
 * Sub-items (D-064): the property that says the parent, the tree of the rows, the lines a nested view draws, what may
 * be a parent, and the children done. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import {
	ancestors,
	doneField,
	doneOf,
	mayParent,
	parentProperty,
	subLines,
	treeOf,
	under
} from './sub-items';
import type { SubLine, Tree } from './sub-items';
import { database, prop, row } from './test-rows';
import type { Row } from './types';

const SELF = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';

/** Rows `ids`, each naming the parents `parents` gives it in the relation `p`. */
function rowsOf(ids: string[], parents: Record<string, string[]> = {}): Row[] {
	return ids.map((id) => row(id, parents[id] === undefined ? {} : { p: { rows: parents[id] } }));
}

/** What lines say, short: `id@depth` with `+` open, `-` folded, `~` dimmed; `new:parent@depth`. */
function said(lines: SubLine[]): string[] {
	return lines.map((l) => (l.kind === 'new' ? `new:${l.parent}@${l.depth}` : `${l.row.id}@${l.depth}${l.children > 0 ? (l.open ? '+' : '-') : ''}${l.dimmed ? '~' : ''}`));
}

function linesOf(shown: Row[], all: Row[], tree: Tree, over: Partial<Parameters<typeof subLines>[0]> = {}): string[] {
	return said(subLines({ shown, rows: new Map(all.map((r) => [r.id, r])), tree, open: 'all', dim: true, add: false, ...over }));
}

describe('the property that says the parent', () => {
	// Mutation: the role read off any relation (one to another database, an other side), or the last of two taken.
	it('is the first relation to this database holding its value and carrying the role', () => {
		const other = prop('o', 'relation', { target: OTHER, role: 'parent' });
		const side = prop('s', 'relation', { target: SELF, mirror: 'x', role: 'parent' });
		const plain = prop('n', 'relation', { target: SELF });
		const first = prop('a', 'relation', { target: SELF, role: 'parent' });
		const second = prop('b', 'relation', { target: SELF, role: 'parent' });
		expect(parentProperty(database([other, side, plain]), SELF)).toBeUndefined();
		expect(parentProperty(database([other, side, plain, first, second]), SELF)?.id).toBe('a');
		expect(parentProperty(database([prop('t', 'text', { role: 'parent' })]), SELF)).toBeUndefined();
	});
});

describe('the tree', () => {
	// Mutation: a parent read from a row that does not stand (trashed, moved out) or from the row itself, or the second
	// row named taken over the first.
	it('takes the first row named that stands and is not the row itself', () => {
		const rows = rowsOf(['a', 'b', 'c'], { a: ['a', 'gone', 'b', 'c'], c: ['gone'] });
		const tree = treeOf(rows, 'p');
		expect(tree.parent.get('a')).toBe('b');
		expect(tree.parent.has('c')).toBe(false);
		expect(tree.children.get('b')).toEqual(['a']);
	});

	// Mutation: a loop kept (each row under the other, none drawn), or broken at the row met first rather than the least
	// id, so two browsers reading the rows in another order draw two trees.
	it('breaks a loop of two and of three at the least id, whatever order the rows come in', () => {
		const two = rowsOf(['y', 'x'], { x: ['y'], y: ['x'] });
		for (const order of [two, [...two].reverse()]) {
			const tree = treeOf(order, 'p');
			expect(tree.parent.has('x')).toBe(false);
			expect(tree.parent.get('y')).toBe('x');
		}
		const three = rowsOf(['k', 'm', 'l', 'top'], { k: ['l'], l: ['m'], m: ['k'], top: ['m'] });
		const orders = [three, [...three].reverse(), [three[2], three[0], three[3], three[1]]];
		const seen = orders.map((order) => [...treeOf(order as Row[], 'p').parent].sort().join());
		expect(new Set(seen).size).toBe(1);
		const tree = treeOf(three, 'p');
		expect(tree.parent.has('k')).toBe(false);
		expect(tree.parent.get('m')).toBe('k');
		expect(tree.parent.get('l')).toBe('m');
		expect(tree.parent.get('top')).toBe('m');
	});

	// Mutation: a random tree read differently for another order of its rows, a loop left in, or a parent no value named.
	it('reads every order of random rows alike, with no loop and only parents named', () => {
		let seed = 7;
		const next = (): number => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		for (let round = 0; round < 60; round++) {
			const ids = Array.from({ length: 2 + Math.floor(next() * 12) }, (_, i) => `r${i}`);
			const parents: Record<string, string[]> = {};
			for (const id of ids) if (next() < 0.8) parents[id] = [ids[Math.floor(next() * ids.length)] as string, ...(next() < 0.3 ? ['gone'] : [])];
			const rows = rowsOf(ids, parents);
			const shuffled = [...rows].sort(() => next() - 0.5);
			const a = treeOf(rows, 'p');
			const b = treeOf(shuffled, 'p');
			expect([...b.parent].sort()).toEqual([...a.parent].sort());
			for (const [child, parent] of a.parent) {
				expect(parents[child]).toContain(parent);
				expect(ancestors(a, child)).not.toContain(child);
			}
		}
	});
});

describe('what may be a parent', () => {
	// Mutation: a row offered as its own parent, or a row standing under it (a grandchild) offered, which makes a loop.
	it('is neither the row nor what stands under it', () => {
		const tree = treeOf(rowsOf(['a', 'b', 'c', 'd'], { b: ['a'], c: ['b'] }), 'p');
		expect(mayParent(tree, 'a', 'a')).toBe(false);
		expect(mayParent(tree, 'a', 'c')).toBe(false);
		expect(mayParent(tree, 'a', 'b')).toBe(false);
		expect(mayParent(tree, 'a', 'd')).toBe(true);
		expect(mayParent(tree, 'c', 'a')).toBe(true);
		expect([...under(tree, 'a')].sort()).toEqual(['b', 'c']);
	});
});

describe('the lines of a nested view', () => {
	const all = rowsOf(['a', 'a1', 'a2', 'a1x', 'b'], { a1: ['a'], a2: ['a'], a1x: ['a1'] });
	const tree = treeOf(all, 'p');

	// Mutation: children drawn at the top level, depth not counted, or siblings in the rows' order rather than the
	// view's (a sort holding at the top level alone).
	it('nests each row under its parent, siblings in the view order', () => {
		const sorted = [all[4], all[2], all[3], all[1], all[0]] as Row[]; // b, a2, a1x, a1, a
		expect(linesOf(sorted, all, tree)).toEqual(['b@0', 'a@0+', 'a2@1', 'a1@1+', 'a1x@2']);
	});

	// Mutation: a folded row's children drawn, rows folded at first drawn open, or *New sub-item* drawn under a folded
	// row or above the children instead of after them.
	it('leaves out what a folded row holds and adds New sub-item after open children', () => {
		expect(linesOf(all, all, tree, { open: new Set() })).toEqual(['a@0-', 'b@0']);
		expect(linesOf(all, all, tree, { open: new Set(['a']), add: true })).toEqual(['a@0+', 'a1@1-', 'a2@1', 'new:a@1', 'b@0']);
	});

	// Mutation: a parent the filter hides left out (its sub-item drawn at the top level unsaid), not marked dimmed, or a
	// dimmed parent folded so that the row it was brought in for is not drawn.
	it('draws the parents a filter hides, dimmed and open, where their first shown row stands', () => {
		const shown = [all[4], all[3]] as Row[]; // b, a1x
		expect(linesOf(shown, all, tree, { open: new Set() })).toEqual(['b@0', 'a@0+~', 'a1@1+~', 'a1x@2']);
		expect(linesOf([all[3], all[4]] as Row[], all, tree, { open: new Set() })).toEqual(['a@0+~', 'a1@1+~', 'a1x@2', 'b@0']);
	});

	// Mutation: a grouped view bringing in the parent from another group, or a row whose parent stands elsewhere left out.
	it('brings in no parent where it is told not to: the row stands at the top level', () => {
		expect(linesOf([all[3], all[2]] as Row[], all, tree, { dim: false })).toEqual(['a1x@0', 'a2@0']);
	});

	// Mutation: a search's words leaving folded rows folded (a match under a folded row unseen).
	it('opens everything while searched', () => {
		expect(linesOf(all, all, tree, { open: 'all' })).toEqual(['a@0+', 'a1@1+', 'a1x@2', 'a2@1', 'b@0']);
	});
});

describe('the children done', () => {
	const status = prop('st', 'status', {
		options: [
			{ id: 'todo', name: 'To do', group: 'todo' },
			{ id: 'done', name: 'Done', group: 'done' }
		]
	});
	const check = prop('ck', 'checkbox');

	// Mutation: the checkbox taken over the first status, or a status option of another group counted done.
	it('counts by the first status, else the first checkbox, else not at all', () => {
		expect(doneField(database([check, status]))?.id).toBe('st');
		expect(doneField(database([prop('t', 'text'), check]))?.id).toBe('ck');
		expect(doneField(database([prop('t', 'text')]))).toBeUndefined();
		const kids = [row('1', { st: { options: ['done'] }, ck: { check: true } }), row('2', { st: { options: ['todo'] } }), row('3')];
		expect(doneOf(kids, status)).toEqual({ done: 1, total: 3 });
		expect(doneOf(kids, check)).toEqual({ done: 1, total: 3 });
		expect(doneOf(kids, undefined)).toEqual({ done: null, total: 3 });
	});
});
