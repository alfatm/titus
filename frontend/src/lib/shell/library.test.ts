/**
 * The node project (see `vitest.config.ts`): the Library dialog's pure parts — the tree's order
 * unfolded, the title filter with its sorts, the path line, and the row's day — over hand-made
 * `Page` values, no server, no DOM. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page } from '#lib/api/generated';
import { libraryDay, libraryRows, pathOf, treeOrder } from './library';

/** A page as the API answers it, with only the parts these helpers read set. */
function wire(id: string, opts: { parent?: string | null; title?: string; edited?: string } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-16T08:00:00.000Z',
		edited_at: opts.edited ?? '2026-12-16T08:00:00.000Z'
	};
}

describe('treeOrder', () => {
	it('puts a child right after its parent, before the parent\'s next sibling', () => {
		// Mutation caught: the walk keeping the answer's own order (the child listed after its next
		// sibling would draw there) or a breadth-first one (every child at the end); the parent's
		// children drawn before the parent itself.
		const top = wire('top', { title: 'Top' });
		const kid = wire('kid', { parent: 'top', title: 'Kid' });
		const grand = wire('grand', { parent: 'kid', title: 'Grand' });
		const next = wire('next', { title: 'Next' });
		// The answer with the child's seat anywhere among the top level: the order comes from the tree.
		expect(treeOrder([top, next, grand, kid]).map((one) => one.id)).toEqual(['top', 'kid', 'grand', 'next']);
	});
});

describe('libraryRows', () => {
	const PAGES = [wire('a', { title: 'Alpha report' }), wire('b', { title: 'Beta notes' }), wire('c', { title: '' })];

	it('keeps only the titles holding every word, whatever the case', () => {
		// Mutation caught: any-word matching (OR) instead of every word; the fold dropped (REPORT
		// finds nothing); the needle not trimmed; the untitled page hiding from its own word.
		expect(libraryRows(PAGES, 'REPORT', 'default', 'Untitled', 'en').map((one) => one.id)).toEqual(['a']);
		expect(libraryRows(PAGES, ' beta notes ', 'default', 'Untitled', 'en').map((one) => one.id)).toEqual(['b']);
		expect(libraryRows(PAGES, 'untitled', 'default', 'Untitled', 'en').map((one) => one.id)).toEqual(['c']);
	});

	it('sorts edited the latest first, stable among equals', () => {
		// Mutation caught: the moments compared the wrong way round (oldest first); the stable order
		// among equals dropped (tied pages jumping).
		const pages = [
			wire('p1', { title: 'One' }),
			wire('p2', { title: 'Two', edited: '2026-12-17T08:00:00.000Z' }),
			wire('p3', { title: 'Three', edited: '2026-12-15T08:00:00.000Z' })
		];
		expect(libraryRows(pages, '', 'edited', 'Untitled', 'en').map((one) => one.id)).toEqual(['p2', 'p1', 'p3']);
		const tied = [wire('x', { title: 'X' }), wire('y', { title: 'Y' })];
		expect(libraryRows(tied, '', 'edited', 'Untitled', 'en').map((one) => one.id)).toEqual(['x', 'y']);
	});

	it('sorts name with numbers in order: Page 2 before Page 10', () => {
		// Mutation caught: the numeric option dropped ('Page 10' before 'Page 2'), or the untitled
		// page sorted under its raw empty title instead of the word shown.
		const pages = [wire('a', { title: 'Page 10' }), wire('b', { title: 'Page 2' }), wire('c', { title: '' })];
		expect(libraryRows(pages, '', 'name', 'Untitled', 'en').map((one) => one.id)).toEqual(['b', 'a', 'c']);
	});
});

describe('pathOf', () => {
	// *Mid* stands untitled under *Top*; *Kid* under *Mid*.
	const TREE = [wire('top', { title: 'Top' }), wire('mid', { parent: 'top', title: '' }), wire('kid', { parent: 'mid', title: 'Kid' })];

	it('joins the ancestors\' titles root first, and answers top at the top level', () => {
		// Mutation caught: nearest-first joining (the path reading deepest first); the empty ancestor
		// title read as '' — a path with a hole in it; a top-level page answered with an empty path.
		expect(pathOf(TREE, 'kid', 'Untitled', 'Top level')).toBe('Top / Untitled');
		expect(pathOf(TREE, 'mid', 'Untitled', 'Top level')).toBe('Top');
		expect(pathOf(TREE, 'top', 'Untitled', 'Top level')).toBe('Top level');
	});
});

describe('libraryDay', () => {
	it('shows the time for today and the date for yesterday', () => {
		// Mutation caught: the time shown for every day, the date for today; the day compared in UTC
		// rather than the local zone (a moment near midnight reading as the other day).
		const now = new Date(2026, 11, 18, 12, 0, 0);
		const today = new Date(2026, 11, 18, 9, 5, 0);
		const yesterday = new Date(2026, 11, 17, 9, 5, 0);
		const time = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(today);
		const date = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long' }).format(yesterday);
		expect(libraryDay(today.toISOString(), 'en', now)).toBe(time);
		expect(libraryDay(yesterday.toISOString(), 'en', now)).toBe(date);
	});
});