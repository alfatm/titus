/**
 * The jump hand-off: the page's view takes a pending jump, once, for its own page only, within the
 * join budget. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { blockJump, JUMP_TTL_MS, requestBlockJump, takeBlockJump } from './block-jump.svelte';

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
		expect(takeBlockJump('P')).toBe('b1');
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

	it('a jump older than the join budget is dropped, not taken', () => {
		// Mutation caught: the TTL missing — a jump left from a page opened long ago fires on the
		// next open of that page, mid-edit.
		requestBlockJump('P', 'b1');
		vi.setSystemTime(Date.parse('2026-12-18T12:00:00.000Z') + JUMP_TTL_MS + 1);
		expect(takeBlockJump('P')).toBeNull();
		expect(blockJump.pending).toBeNull();
	});
});
