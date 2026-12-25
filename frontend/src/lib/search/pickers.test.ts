/**
 * The pickers' pure core: the place list offidia's *Under* button draws, the author list the
 * *Created by* button draws, and the search input the two new filters join. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page } from '#lib/api/generated';
import { NO_FILTERS } from './filters';
import type { SearchFilters } from './filters';
import { filtersSet, searchInput } from './filters';
import { authorOptions, pickWords, placeOptions } from './pickers';

/** A fixed local afternoon to stand at "now". */
const NOW = new Date(2026, 11, 18, 13, 45, 30);
/** The untitled and *All locations* texts, as the components pass the member's own. */
const UNTITLED = 'Untitled';
const EVERYWHERE = 'All locations';

/** A tree page with this shape: offidia's index entry, in short. */
function page(
	id: string,
	opts: { parent?: string; title?: string; icon?: string; author?: [string, string] } = {}
): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: opts.author?.[0] ?? 'm1', name: opts.author?.[1] ?? 'Ada Lovelace' },
		edited_by: { id: opts.author?.[0] ?? 'm1', name: opts.author?.[1] ?? 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** A tree whose server order (`a, b, a1`) differs from its depth-first one (`a, a1, b`). */
const TREE: Page[] = [
	page('a', { title: 'Alpha', icon: '📁' }),
	page('b', { title: 'Bravo' }),
	page('a1', { parent: 'a', title: 'Alpha one' })
];

describe('placeOptions', () => {
	it('with no words lists *All*, the chosen place, the Recent pages, then the rest depth-first, no page twice', () => {
		// Mutation caught: a page shown twice (the tree part not skipping the chosen or Recent
		// ones); the order — the depth-first tail in server order, or Recent after it; the chosen
		// place missing from the front.
		expect(placeOptions(TREE, [], null, '', UNTITLED, EVERYWHERE)).toEqual([
			{ id: null, title: EVERYWHERE, icon: null, path: '' },
			{ id: 'a', title: 'Alpha', icon: '📁', path: '' },
			{ id: 'a1', title: 'Alpha one', icon: null, path: 'Alpha' },
			{ id: 'b', title: 'Bravo', icon: null, path: '' }
		]);
		// Chosen first, then Recent in the server's order, then the rest — no page twice.
		const rows = placeOptions(TREE, ['b', 'a'], 'a1', '', UNTITLED, EVERYWHERE);
		expect(rows.map((one) => one.id)).toEqual([null, 'a1', 'b', 'a']);
		const ids = rows.map((one) => one.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('with words keeps only titles holding every one, depth-first, and drops the *All* row', () => {
		// Mutation caught: a page holding one word but not the other kept; the *All locations*
		// row answering a filtered list; the match read case- or `ё`-sensitively.
		const tree = [
			page('x', { title: 'Роза Кафе' }),
			page('y', { title: 'Роза' }),
			page('z', { title: 'Кафе' })
		];
		expect(placeOptions(tree, [], null, 'ро ка', UNTITLED, EVERYWHERE).map((one) => one.id)).toEqual(
			['x']
		);
		// `ё` as `е`, both ways.
		expect(placeOptions([page('e', { title: 'Ёлка' })], [], null, 'елка', UNTITLED, EVERYWHERE)).toEqual(
			[{ id: 'e', title: 'Ёлка', icon: null, path: '' }]
		);
		expect(placeOptions([page('e', { title: 'елка' })], [], null, 'Ёлка', UNTITLED, EVERYWHERE)).toEqual(
			[{ id: 'e', title: 'елка', icon: null, path: '' }]
		);
	});

	it('cuts the list at fifty pages, the *All* row aside, and names an untitled page', () => {
		// Mutation caught: the cap missing (the whole tree answers); the cap counting the *All*
		// row too; an untitled page answering with an empty title.
		const many = Array.from({ length: 60 }, (_one, i) => page(`p${i}`, { title: `Page ${i}` }));
		const rows = placeOptions(many, [], null, '', UNTITLED, EVERYWHERE);
		expect(rows).toHaveLength(51); // *All* plus fifty pages
		expect(rows[0]?.id).toBeNull();
		expect(placeOptions(many, [], null, 'page', UNTITLED, EVERYWHERE)).toHaveLength(50);
		const one = placeOptions([page('u', { title: '' })], [], null, '', UNTITLED, EVERYWHERE);
		expect(one[1]?.title).toBe(UNTITLED);
	});
});

describe('authorOptions', () => {
	it('counts each member once across their pages and sorts the list by name', () => {
		// Mutation caught: a member per page instead of per person; the counts wrong; the list in
		// tree order rather than by name.
		const tree = [
			page('g1', { author: ['m2', 'Grace Hopper'] }),
			page('a1', { author: ['m1', 'Ada Lovelace'] }),
			page('a2', { author: ['m1', 'Ada Lovelace'] }),
			page('a3', { author: ['m1', 'Ada Lovelace'] })
		];
		expect(authorOptions(tree, '', 'en')).toEqual([
			{ id: 'm1', name: 'Ada Lovelace', pages: 3 },
			{ id: 'm2', name: 'Grace Hopper', pages: 1 }
		]);
		expect(authorOptions(tree, 'gra', 'en')).toEqual([
			{ id: 'm2', name: 'Grace Hopper', pages: 1 }
		]);
	});
});

describe('pickWords', () => {
	it('folds the words as the search’s fold folds them: `İ` stands, `ёлка` arrives as `елка`', () => {
		// Mutation caught: pickers kept its own fold — `toLowerCase()` over the whole string turns
		// `İ` into an `i` with a combining dot, a word no title holds the way the search reads it.
		expect(pickWords('İSTANBUL Ёлка')).toEqual(['İstanbul', 'елка']);
	});
});

describe('the two new filters reach the search and the bar', () => {
	it('sends under_id and created_by, and either one counts as a filter set', () => {
		// Mutation caught: `under` or `createdBy` left out of the input (the server answering the
		// whole tree); `filtersSet` blind to one of them (Recent standing in a narrowed list).
		const both: SearchFilters = { ...NO_FILTERS, under: 'p1', createdBy: ['m1', 'm2'] };
		expect(searchInput('x', both, NOW)).toEqual({
			query: 'x',
			limit: 50,
			under_id: 'p1',
			created_by: ['m1', 'm2']
		});
		// At rest they say nothing: not even an empty `created_by`.
		expect(searchInput('x', { ...NO_FILTERS, under: null, createdBy: [] }, NOW)).toEqual({
			query: 'x',
			limit: 50
		});
		expect(filtersSet({ ...NO_FILTERS, under: 'p1' })).toBe(true);
		expect(filtersSet({ ...NO_FILTERS, createdBy: ['m1'] })).toBe(true);
		expect(filtersSet({ ...NO_FILTERS, createdBy: [] })).toBe(false);
	});
});
