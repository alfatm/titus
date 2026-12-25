/**
 * The search dialog's pure core: the arrow walk, the path of a found page, the rows of an answer,
 * the "n of total" counts, and the keys that open the dialog. Each test names in a comment the
 * mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page, PageHit, PageSearchResult, RecentPage } from '#lib/api/generated';
import { emptyQueryRows, isSearchShortcut, moreCount, pathOf, resultRows, stepActive } from './search';

function page(id: string, parent: string | null, title: string, icon: string | null = null): Page {
	return {
		id,
		parent_id: parent,
		position: `pos-${id}`,
		template: false,
		database: false,
		title,
		icon,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

function hit(
	pageHit: Page,
	titleParts: PageHit['title_parts'],
	blockIds: string[] = [],
	editedAt = pageHit.created_at
): PageHit {
	return {
		page: pageHit,
		title_parts: titleParts,
		edited_at: editedAt,
		blocks: blockIds.map((blockId, i) => ({
			block_id: blockId,
			snippet: [{ text: `snip ${i}`, hit: false }]
		})),
		tags: []
	};
}

function answer(pages: PageHit[], total: number): PageSearchResult {
	return { pages, total };
}

describe('stepActive', () => {
	it('walks the rows and wraps at both ends; no rows is 0', () => {
		// Mutation caught: no wrap — ↓ on the last row stands still or runs past the list (an ↑ from
		// 0 lands on -1, and the next read of rows[active] is nothing).
		expect(stepActive(0, -1, 3)).toBe(2);
		expect(stepActive(2, 1, 3)).toBe(0);
		expect(stepActive(1, 1, 3)).toBe(2);
		expect(stepActive(0, 1, 0)).toBe(0);
		expect(stepActive(0, -1, 0)).toBe(0);
	});
});

describe('pathOf', () => {
	// `g` stands under the untitled `k`, which stands under `t`.
	const tree = [page('t', null, 'Top'), page('k', 't', ''), page('g', 'k', 'Deep')];

	it('joins the ancestors root first, an untitled one as the given text', () => {
		// Mutation caught: the order reversed ('Untitled / Top' — nearest first, as `ancestorIds`
		// answers); the untitled text missing, leaving an empty member in the path.
		expect(pathOf(tree, 'g', 'Untitled')).toBe('Top / Untitled');
	});

	it('is empty for a top-level page and for an id the tree lacks', () => {
		// Mutation caught: the page's own title drawn into its path; a missing ancestor rendered as
		// 'undefined'.
		expect(pathOf(tree, 't', 'Untitled')).toBe('');
		expect(pathOf(tree, 'zz', 'Untitled')).toBe('');
	});
});

describe('resultRows', () => {
	const notes = page('p1', null, 'Meeting notes', '📄');
	const bare = page('p2', null, '');

	it('keeps the title parts and takes the first block, with its id', () => {
		// Mutation caught: the last block taken instead of the first (the row would point its jump
		// at the weaker match); the parts rewritten or reordered on the way to the row.
		const parts = [
			{ text: 'No', hit: false },
			{ text: 'tes', hit: true }
		];
		const rows = resultRows(
			answer([hit(notes, parts, ['b1', 'b2'])], 1),
			[notes],
			'Untitled'
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.title).toEqual(parts);
		expect(rows[0]?.snippet).toEqual([{ text: 'snip 0', hit: false }]);
		expect(rows[0]?.blockId).toBe('b1');
		expect(rows[0]?.icon).toBe('📄');
		expect(rows[0]?.id).toBe('p1');
		// The row carries the moments the bar may show at its end: the hit's last edit and the
		// page's creation.
		expect(rows[0]?.editedAt).toBe('2026-12-17T08:00:00.000Z');
		expect(rows[0]?.createdAt).toBe('2026-12-17T08:00:00.000Z');
	});

	it('keeps the hit\'s own last edit apart from the page\'s creation', () => {
		// Mutation caught: `editedAt` filled from `created_at` — a row dated by the wrong moment.
		const edited = hit(notes, [], [], '2026-01-05T10:00:00.000Z');
		const rows = resultRows(answer([edited], 1), [], 'Untitled');
		expect(rows[0]?.editedAt).toBe('2026-01-05T10:00:00.000Z');
		expect(rows[0]?.createdAt).toBe('2026-12-17T08:00:00.000Z');
	});

	it('draws an untitled hit as the untitled text, unmarked, and a title-only hit without a snippet', () => {
		// Mutation caught: an empty title drawn empty — the row has no words at all; a hit with no
		// blocks given an empty (not null) snippet, and the row draws an empty line.
		const rows = resultRows(answer([hit(bare, []), hit(notes, [])], 2), [], 'Untitled');
		expect(rows[0]?.title).toEqual([{ text: 'Untitled', hit: false }]);
		expect(rows[0]?.snippet).toBeNull();
		expect(rows[0]?.blockId).toBeNull();
		// The icon passes through: absent stays absent, for the row draws the tree's default.
		expect(rows[1]?.icon).toBe('📄');
		expect(resultRows(answer([hit(page('p3', null, 'x', null), [])], 1), [], 'Untitled')[0]?.icon).toBeNull();
	});

	it('takes a comment as the first hit with its thread, and a block without one', () => {
		// Mutation caught: the hit's thread dropped (the row could not open the comment); a block's row given a thread;
		// a comment of the page's own discussion, with no block, given an `undefined` block instead of null.
		const talk: PageHit = {
			...hit(notes, []),
			blocks: [{ block_id: null, thread_id: 't1', snippet: [{ text: 'said', hit: true }] }]
		};
		const rows = resultRows(answer([talk, hit(bare, [], ['b1'])], 2), [], 'Untitled');
		expect(rows[0]?.threadId).toBe('t1');
		expect(rows[0]?.blockId).toBeNull();
		expect(rows[0]?.snippet).toEqual([{ text: 'said', hit: true }]);
		expect(rows[1]?.threadId).toBeNull();
		expect(rows[1]?.blockId).toBe('b1');
	});
});

describe("a row's tags", () => {
	it('shows up to four of the tags a hit wears, in the order answered, and a Recent row those the listing found', () => {
		// Mutation caught: every tag shown, or none; the tags reordered on the way; a Recent page the listing holds shown
		// without its tags.
		const worn = { ...hit(page('p1', null, 'One'), []), tags: ['a', 'b', 'c', 'd', 'e'] };
		expect(resultRows(answer([worn], 1), [], 'Untitled')[0]?.tags).toEqual(['a', 'b', 'c', 'd']);
		const rows = emptyQueryRows(
			[{ page: page('p1', null, 'One'), opened_at: '2026-12-18T08:00:00.000Z' }, { page: page('p9', null, 'Nine'), opened_at: '2026-12-18T08:00:00.000Z' }],
			answer([worn], 1),
			[],
			'Untitled'
		);
		expect(rows.rows.map((one) => one.tags)).toEqual([['a', 'b', 'c', 'd'], []]);
	});
});

describe('emptyQueryRows', () => {
	const rec = (one: Page): RecentPage => ({ page: one, opened_at: '2026-12-18T08:00:00.000Z' });

	it('puts Recent first, shows each page once, and counts every row against the listing total', () => {
		// Mutation caught: a Recent page shown twice (not filtered out of the listing); Recent not
		// first; "n of total" taken from the listing alone (n 49 of 60, not the 51 rows shown).
		const rows = emptyQueryRows(
			[rec(page('B', null, 'B')), rec(page('A', null, 'A'))],
			answer(
				[hit(page('C', null, 'C'), []), hit(page('A', null, 'A'), []), hit(page('D', null, 'D'), [])],
				4
			),
			[],
			'Untitled'
		);
		expect(rows.rows.map((one) => one.id)).toEqual(['B', 'A', 'C', 'D']);
		expect(rows.recentCount).toBe(2);
		expect(rows.more).toBeNull();

		const fifty = Array.from({ length: 49 }, (_one, i) => hit(page(`x${i}`, null, `x${i}`), []));
		const cut = emptyQueryRows(
			[rec(page('B', null, 'B')), rec(page('A', null, 'A'))],
			answer([...fifty, hit(page('A', null, 'A'), [])], 60),
			[],
			'Untitled'
		);
		expect(cut.rows).toHaveLength(51);
		expect(cut.more).toEqual({ n: 51, total: 60 });
	});

	it('draws a Recent row unmarked, *Untitled* when its title is empty, with no snippet', () => {
		// Mutation caught: a Recent title drawn marked as if it had matched a query; an untitled
		// Recent page leaving the row with no words at all.
		const rows = emptyQueryRows([rec(page('u', null, '', '🌿'))], answer([], 1), [], 'Untitled');
		expect(rows.rows[0]?.title).toEqual([{ text: 'Untitled', hit: false }]);
		expect(rows.rows[0]?.icon).toBe('🌿');
		expect(rows.rows[0]?.snippet).toBeNull();
		expect(rows.rows[0]?.blockId).toBeNull();
		// A Recent row has no last edit to show; its page's creation it does have.
		expect(rows.rows[0]?.editedAt).toBeNull();
		expect(rows.rows[0]?.createdAt).toBe('2026-12-17T08:00:00.000Z');
	});

	it('without Recent answers the listing as it is, the head away and the count its own', () => {
		// Mutation caught: an empty Recent answer dropping the listing — the dialog says no results
		// while the server just listed every standing page.
		const rows = emptyQueryRows([], answer([hit(page('C', null, 'C'), []), hit(page('D', null, 'D'), [])], 2), [], 'Untitled');
		expect(rows.recentCount).toBe(0);
		expect(rows.rows.map((one) => one.id)).toEqual(['C', 'D']);
		expect(rows.more).toBeNull();
	});
});

describe('moreCount', () => {
	it('counts when the limit cut the list, and says nothing when it did not', () => {
		// Mutation caught: the counts swapped (n above total); the line shown for an answer that fit.
		const fifty = answer(
			Array.from({ length: 50 }, (_one, i) => hit(page(`p${i}`, null, `p${i}`), [])),
			120
		);
		expect(moreCount(fifty)).toEqual({ n: 50, total: 120 });
		const three = answer(
			[0, 1, 2].map((i) => hit(page(`p${i}`, null, `p${i}`), [])),
			3
		);
		expect(moreCount(three)).toBeNull();
	});
});

describe('isSearchShortcut', () => {
	const keys = (over: Partial<Parameters<typeof isSearchShortcut>[0]>) => ({
		key: '',
		code: '',
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		shiftKey: false,
		defaultPrevented: false,
		...over
	});

	it('opens on Ctrl/Cmd+P and on an untouched Ctrl/Cmd+K, whatever the layout types', () => {
		// Mutation caught: the physical key ignored — a Russian keyboard, whose 'з' sits on the P key,
		// cannot open the dialog; K taken from an editor that claimed it.
		expect(isSearchShortcut(keys({ key: 'p', code: 'KeyP', ctrlKey: true }))).toBe(true);
		expect(isSearchShortcut(keys({ key: 'p', code: 'KeyP', metaKey: true }))).toBe(true);
		expect(isSearchShortcut(keys({ key: 'k', code: 'KeyK', ctrlKey: true }))).toBe(true);
		expect(isSearchShortcut(keys({ key: 'з', code: 'KeyP', ctrlKey: true }))).toBe(true);
	});

	it('refuses a taken K, a held Alt or Shift, and the bare letter', () => {
		// Mutation caught: Alt or Shift not refused — Ctrl+Shift+P steals the browser's private window.
		expect(isSearchShortcut(keys({ key: 'k', code: 'KeyK', ctrlKey: true, defaultPrevented: true }))).toBe(
			false
		);
		expect(isSearchShortcut(keys({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true }))).toBe(false);
		expect(isSearchShortcut(keys({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))).toBe(false);
		expect(isSearchShortcut(keys({ key: 'p', code: 'KeyP' }))).toBe(false);
	});
});
