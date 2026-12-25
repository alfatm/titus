/**
 * The jump hand-off: the page's view takes a pending jump, once, for its own page only, within the
 * join budget. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { blockJump, dropBlockJump, holdBlockJump, JUMP_TTL_MS, requestBlockJump, takeBlockJump } from './block-jump.svelte';

describe('blockJump', () => {
	beforeEach(() => {
		blockJump.pending = null;
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime('2026-12-18T12:00:00.000Z');
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('a jump is taken by its own page, once, and stays for it elsewhere', () => {
		// Mutation caught: a jump taken by another page (P shows nothing, Q flashes some block it
		// never asked for); a jump never cleared — back on the page it jumps again forever.
		requestBlockJump('P', 'b1');
		expect(takeBlockJump('Q')).toBeNull();
		expect(blockJump.pending).not.toBeNull(); // still waiting for P
		expect(takeBlockJump('P')).toMatchObject({ pageId: 'P', blockId: 'b1', told: false });
		expect(takeBlockJump('P')).toBeNull();
	});

	it('the same block asked twice is two jumps', () => {
		// Mutation caught: a jump kept as a shared constant — the second ask would not be new, and
		// a view that already took the first would find nothing to take.
		requestBlockJump('P', 'b1');
		const first = blockJump.pending;
		requestBlockJump('P', 'b1');
		expect(blockJump.pending).not.toBeNull();
		expect(blockJump.pending).not.toBe(first);
	});

	it("the Inbox's reason outlives the hash's ask for the same block, and no other", () => {
		// Mutation caught: `told` taken from the last ask alone (the hash's ask after the Inbox's forgets the read);
		// `told` kept for another block or page (a search hit after an entry would read the hit's block).
		requestBlockJump('P', 'b1', true);
		requestBlockJump('P', 'b1');
		expect(blockJump.pending).toMatchObject({ pageId: 'P', blockId: 'b1', told: true });
		requestBlockJump('P', 'b2');
		expect(blockJump.pending).toMatchObject({ blockId: 'b2', told: false });
		requestBlockJump('P', 'b1', true);
		requestBlockJump('Q', 'b1');
		expect(takeBlockJump('Q')).toMatchObject({ pageId: 'Q', blockId: 'b1', told: false });
	});

	it('a jump older than the join budget is dropped, not taken', () => {
		// Mutation caught: the TTL missing — a jump left from a page opened long ago fires on the
		// next open of that page, mid-edit.
		requestBlockJump('P', 'b1');
		vi.setSystemTime(Date.parse('2026-12-18T12:00:00.000Z') + JUMP_TTL_MS + 1);
		expect(takeBlockJump('P')).toBeNull();
		expect(blockJump.pending).toBeNull();
	});

	it('a jump its view holds outlives the join budget, and goes when the view is left', () => {
		// Mutations caught: the TTL applied to a held jump (a page slower than 30 s drops it silently); a hold taken by
		// a view of another page; a drop that clears another page's jump; a held jump kept after its view was left
		// (opening the page later by hand would jump).
		requestBlockJump('P', 'b1', true);
		holdBlockJump('Q');
		expect(blockJump.pending?.held).toBe(false);
		holdBlockJump('P');
		vi.setSystemTime(Date.parse('2026-12-18T12:00:00.000Z') + JUMP_TTL_MS + 60_000);
		expect(takeBlockJump('P')).toMatchObject({ pageId: 'P', blockId: 'b1', told: true });

		requestBlockJump('P', 'b2');
		holdBlockJump('P');
		dropBlockJump('Q');
		expect(blockJump.pending).toMatchObject({ pageId: 'P', blockId: 'b2' });
		dropBlockJump('P');
		expect(blockJump.pending).toBeNull();
		expect(takeBlockJump('P')).toBeNull();
	});

	it('a jump already past the join budget is not held', () => {
		// Mutation caught: the hold given to a jump no view took up in time — one left from long ago would fire.
		requestBlockJump('P', 'b1');
		vi.setSystemTime(Date.parse('2026-12-18T12:00:00.000Z') + JUMP_TTL_MS + 1);
		holdBlockJump('P');
		expect(takeBlockJump('P')).toBeNull();
	});
});
