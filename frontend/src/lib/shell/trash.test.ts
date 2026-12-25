/**
 * The node project (see `vitest.config.ts`): the Trash dialog's pure parts — the title filter and
 * the "where it stood" line — over hand-made `TrashedPage` values, no server, no DOM. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page, TrashedPage } from '#lib/api/generated';
import { trashFrom, trashRows } from './trash';

/** A page as the API answers it, with only the parts these helpers read set. */
function wire(id: string, opts: { parent?: string | null; title?: string } = {}): Page {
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
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** A page in the trash, trashed by Grace at a fixed moment. */
function trashed(id: string, opts: { parent?: string | null; title?: string } = {}): TrashedPage {
	return {
		page: wire(id, opts),
		trashed_by: { id: 'm2', name: 'Grace Hopper' },
		trashed_at: '2026-12-17T09:00:00.000Z'
	};
}

const ITEMS = [trashed('p1', { title: 'Meeting notes' }), trashed('p2', { title: 'Budget' }), trashed('p3', { title: '' })];

describe('trashRows', () => {
	it('an empty query answers every row, in the order given', () => {
		// Mutation caught: the empty-query branch dropping (nothing shows until you type) or the
		// answer coming back in another order (newest trashing first is the server's, not alphabetical).
		expect(trashRows(ITEMS, '', 'Untitled')).toEqual(ITEMS);
		expect(trashRows(ITEMS, '   ', 'Untitled')).toEqual(ITEMS);
	});

	it('a query matches its words in any title, whatever the case', () => {
		// Mutation caught: the fold dropped (MEET finds nothing), or the needle not trimmed
		// (' notes' finds nothing), or the match on equality instead of holding.
		expect(trashRows(ITEMS, 'MEET', 'Untitled')).toEqual([ITEMS[0]]);
		expect(trashRows(ITEMS, ' notes ', 'Untitled')).toEqual([ITEMS[0]]);
	});

	it('an untitled page matches as the untitled word', () => {
		// Mutation caught: the empty title folded to '' — no word any query can hold, so the page
		// hides from every filter including the word its own row shows.
		expect(trashRows(ITEMS, 'untitled', 'Untitled')).toEqual([ITEMS[2]]);
		expect(trashRows(ITEMS, 'UNTI', 'без названия')).toEqual([]);
	});
});

describe('trashFrom', () => {
	const WORDS = {
		untitled: 'Untitled',
		inTrash: (title: string) => `${title} (in the trash)`,
		topLevel: 'Top level'
	};

	it('a standing parent answers its title', () => {
		// Mutation caught: the standing parent answered as `inTrash`; the empty parent title
		// answering '' — a row whose second line names no place at all.
		const item = trashed('p1', { parent: 's1' });
		expect(trashFrom(item, [{ id: 's1', title: 'Reports' }], [], WORDS)).toBe('Reports');
		expect(trashFrom(item, [{ id: 's1', title: '' }], [], WORDS)).toBe('Untitled');
	});

	it('a parent in the trash answers inTrash of its title', () => {
		// Mutation caught: the trashed parent answering its bare title (the reader is told it
		// stands); the untitled trashed parent answered '' inside the in-the-trash words.
		const item = trashed('p1', { parent: 'gone' });
		const items = [item, trashed('gone', { title: 'Old home' })];
		expect(trashFrom(item, [], items, WORDS)).toBe('Old home (in the trash)');
		expect(trashFrom(item, [], [item, trashed('gone', { title: '' })], WORDS)).toBe(
			'Untitled (in the trash)'
		);
	});

	it('a page with no parent answers the top level', () => {
		// Mutation caught: a missing parent falling through to a title or an in-the-trash line.
		expect(trashFrom(trashed('p1'), [{ id: 's1', title: 'Reports' }], [], WORDS)).toBe('Top level');
	});

	it('a parent in neither answer answers the top level', () => {
		// Mutation caught: an unknown parent id answered as the raw id, or as in-the-trash for a
		// page the trash does not hold.
		const item = trashed('p1', { parent: 'elsewhere' });
		expect(trashFrom(item, [{ id: 's1', title: 'Reports' }], [], WORDS)).toBe('Top level');
	});
});
