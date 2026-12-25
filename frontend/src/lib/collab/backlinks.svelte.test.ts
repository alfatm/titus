/**
 * The client project (see `vitest.config.ts`): `refsByBlock`, the page's backlinks answer read by the block each
 * link names (D-034) — what a block's counter shows and lists. Pure: no wire, no component. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Page, PageBacklink, PageBacklinks } from '#lib/api/generated';
import { refsByBlock } from './backlinks.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

function wire(id: string, title: string, icon: string | null = null): Page {
	return {
		id,
		parent_id: null,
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

function entry(page: Page, blockId: string, text: string, target?: string): PageBacklink {
	return { page, block_id: blockId, text, target_block_id: target ?? null };
}

describe('refsByBlock', () => {
	it('refsByBlock groups the links to blocks, each source once', () => {
		// Mutations caught: a source counted twice (the mention and the address in one block); a link to the page
		// itself counted on a block; the answer's order lost.
		const A = wire('A', 'Alpha', '📄');
		const B = wire('B', '');
		const C = wire('C', 'Gamma');
		const answer: PageBacklinks = {
			links: [
				entry(A, 'a1', 'see b', 'b'),
				entry(A, 'a1', 'see b', 'b'),
				entry(A, 'a2', '', 'b'),
				entry(B, 'x', 'and c', 'c'),
				entry(C, 'y', 'the page')
			],
			total: 5,
			pages: 3
		};
		const refs = refsByBlock(answer);
		expect([...refs.keys()]).toEqual(['b', 'c']);
		expect(refs.get('b')).toEqual([
			{ pageId: 'A', title: 'Alpha', icon: '📄', blockId: 'a1', text: 'see b' },
			{ pageId: 'A', title: 'Alpha', icon: '📄', blockId: 'a2', text: '' }
		]);
		expect(refs.get('c')).toEqual([{ pageId: 'B', title: '', icon: null, blockId: 'x', text: 'and c' }]);
		expect(refsByBlock(undefined).size).toBe(0);
	});
});
