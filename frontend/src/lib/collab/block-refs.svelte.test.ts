/**
 * The client project (see `vitest.config.ts`): the block chips' cache of `resolveBlocks` answers (D-034) over a stub
 * `Resolve` that records each call and a stub tree watch, under fake timers. Each test names in a comment the mutation
 * it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BlockRef } from '#lib/editor/model/block-ref';
import { BlockRefs, landingOf } from './block-refs';

type Answer = { state: string; text: string };

/** A stub `Resolve`: each call recorded; answered by `answer` (a reference → its answer), or rejected while
 * `failing`. */
function stubResolve(answer: (ref: BlockRef) => Answer) {
	const calls: BlockRef[][] = [];
	const state = { failing: false };
	const resolve = vi.fn(async (refs: BlockRef[]): Promise<Answer[]> => {
		calls.push(refs);
		if (state.failing) throw new Error('network');
		return refs.map(answer);
	});
	return { calls, state, resolve };
}

/** A stub tree watch: `fire` calls every subscriber; `count` the subscribers now standing. */
function stubTree() {
	const subs = new Set<() => void>();
	return {
		watch: (cb: () => void): (() => void) => {
			subs.add(cb);
			return () => subs.delete(cb);
		},
		fire: (): void => {
			for (const cb of subs) cb();
		},
		count: (): number => subs.size
	};
}

/** The clock moved on by `ms`, every timer due by then run and the promises it settles. */
async function settle(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
}

const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('BlockRefs', () => {
	it('refs first asked in one tick go in one call, at most 100 a call', async () => {
		// Mutation caught: a call per chip (150 calls); the limit passed (one call of 150, which the server refuses);
		// a reference already being asked queued again (a third call).
		const { calls, resolve } = stubResolve(() => ({ state: 'live', text: 't' }));
		const tree = stubTree();
		const refs = new BlockRefs(resolve, tree.watch);
		const ids = Array.from({ length: 150 }, (_, i) => `b${i}`);
		for (const id of ids) expect(refs.get(P, id)).toBeUndefined();
		expect(calls).toHaveLength(0);
		await settle();
		expect(calls.map((c) => c.length)).toEqual([100, 50]);
		expect(calls.flat().map((r) => r.blockId)).toEqual(ids);
		expect(calls[0][0]).toEqual({ pageId: P, blockId: 'b0' });
		// asked again before (and after) the answer: nothing new goes out
		const slow = stubResolve(() => ({ state: 'live', text: 't' }));
		let release: () => void = () => {};
		slow.resolve.mockImplementation(async (r: BlockRef[]) => {
			slow.calls.push(r);
			await new Promise<void>((done) => (release = done));
			return r.map(() => ({ state: 'live', text: 't' }));
		});
		const held = new BlockRefs(slow.resolve, tree.watch);
		held.get(P, 'x');
		held.get(P, 'y');
		await settle();
		expect(slow.calls).toHaveLength(1);
		held.get(P, 'x');
		await settle();
		expect(slow.calls).toHaveLength(1);
		release();
		await settle();
		expect(held.get(P, 'x')).toEqual({ state: 'live', text: 't' });
		await settle();
		expect(slow.calls).toHaveLength(1);
	});

	it('answers are read as a chip draws them', async () => {
		// Mutation caught: `moved` drawn missing; a trashed block drawn live; the text of a block not live kept.
		expect(landingOf('live', 'A')).toEqual({ state: 'live', text: 'A' });
		expect(landingOf('moved', 'B')).toEqual({ state: 'live', text: 'B' });
		expect(landingOf('gone', 'C')).toEqual({ state: 'missing', text: '' });
		expect(landingOf('trashed', 'D')).toEqual({ state: 'missing', text: '' });
		expect(landingOf('pending', 'E')).toEqual({ state: 'pending', text: '' });
		// the cache holds what the answer said, each reference its own
		const states: Record<string, string> = { a: 'live', b: 'moved', c: 'gone', d: 'trashed', e: 'pending' };
		const { resolve } = stubResolve((r) => ({ state: states[r.blockId], text: r.blockId.toUpperCase() }));
		const refs = new BlockRefs(resolve, stubTree().watch);
		for (const id of Object.keys(states)) refs.get(P, id);
		await settle();
		expect(Object.keys(states).map((id) => refs.get(P, id))).toEqual([
			{ state: 'live', text: 'A' },
			{ state: 'live', text: 'B' },
			{ state: 'missing', text: '' },
			{ state: 'missing', text: '' },
			{ state: 'pending', text: '' }
		]);
	});

	it('a fresh tree answer and 30 s ask again, 5 s after pending, and nothing while unwatched', async () => {
		// Mutation caught: a label stale for good (no refresh on the tree, the 30 s timer, or after `pending`); the
		// watcher not told of a changed landing, or told of an unchanged one; a timer or the tree subscription left
		// running after the last watcher left (the page closed).
		let text = 'one';
		let state = 'pending';
		const { calls, resolve } = stubResolve(() => ({ state, text }));
		const tree = stubTree();
		const refs = new BlockRefs(resolve, tree.watch);
		const seen = vi.fn();
		const stop = refs.watch(seen);
		expect(tree.count()).toBe(1);
		refs.get(P, 'a');
		await settle();
		expect(calls).toHaveLength(1);
		expect(refs.get(P, 'a')).toEqual({ state: 'pending', text: '' });
		expect(seen).toHaveBeenCalledTimes(1);
		// pending: asked again 5 s later
		state = 'live';
		await settle(4_999);
		expect(calls).toHaveLength(1);
		await settle(2); // the 5 s timer, then the flush it queues (a 0 ms timer set inside a fake tick runs 1 ms later)
		expect(calls).toHaveLength(2);
		expect(refs.get(P, 'a')).toEqual({ state: 'live', text: 'one' });
		expect(seen).toHaveBeenCalledTimes(2);
		// a fresh tree answer: asked again; the same answer tells nobody
		tree.fire();
		await settle();
		expect(calls).toHaveLength(3);
		expect(seen).toHaveBeenCalledTimes(2);
		// 30 s after the watch began: asked again, and the change told
		text = 'two';
		await settle(30_000 - 5_000);
		expect(calls).toHaveLength(4);
		expect(refs.get(P, 'a')).toEqual({ state: 'live', text: 'two' });
		expect(seen).toHaveBeenCalledTimes(3);
		// the last watcher gone: nothing runs any more
		stop();
		expect(tree.count()).toBe(0);
		tree.fire();
		await settle(120_000);
		expect(calls).toHaveLength(4);
		// a pending answer while nobody watches sets no timer either
		state = 'pending';
		const quiet = new BlockRefs(resolve, tree.watch);
		quiet.get(P, 'q');
		await settle();
		expect(calls).toHaveLength(5);
		await settle(60_000);
		expect(calls).toHaveLength(5);
	});

	it('a chip no longer on the page is not asked again, until it is drawn once more', async () => {
		// Mutations caught: every reference ever drawn asked on each refresh while the page stays open (the cache only
		// growing); a reference forgotten while its chip stands; a forgotten one left answered, so a chip drawn again keeps
		// a stale answer for good.
		const { calls, resolve } = stubResolve(() => ({ state: 'live', text: 'here' }));
		const tree = stubTree();
		const standing = new Set(['a', 'b']);
		const refs = new BlockRefs(resolve, tree.watch, (ref) => standing.has(ref.blockId));
		const stop = refs.watch(() => {});
		refs.get(P, 'a');
		refs.get(P, 'b');
		await settle();
		expect(calls).toEqual([[{ pageId: P, blockId: 'a' }, { pageId: P, blockId: 'b' }]]);
		standing.delete('b'); // its chip deleted from the page
		tree.fire();
		await settle();
		expect(calls[1]).toEqual([{ pageId: P, blockId: 'a' }]);
		await settle(30_001); // the 30 s timer, then the flush it queues
		expect(calls[2]).toEqual([{ pageId: P, blockId: 'a' }]);
		standing.add('b'); // an undo brings the chip back
		expect(refs.get(P, 'b')).toBeUndefined();
		await settle();
		expect(calls[3]).toEqual([{ pageId: P, blockId: 'b' }]);
		stop();
	});

	it('a failed call keeps the answers held', async () => {
		// Mutation caught: chips turning missing (or their answers dropped) on a network fault; a failed reference never
		// asked again.
		const { calls, state, resolve } = stubResolve(() => ({ state: 'live', text: 'kept' }));
		const tree = stubTree();
		const refs = new BlockRefs(resolve, tree.watch);
		const seen = vi.fn();
		refs.watch(seen);
		refs.get(P, 'a');
		await settle();
		expect(refs.get(P, 'a')).toEqual({ state: 'live', text: 'kept' });
		state.failing = true;
		tree.fire();
		refs.get(P, 'b');
		await settle();
		expect(calls).toHaveLength(2);
		expect(refs.get(P, 'a')).toEqual({ state: 'live', text: 'kept' });
		expect(seen).toHaveBeenCalledTimes(1);
		// the failed reference is asked again by the next refresh
		state.failing = false;
		tree.fire();
		await settle();
		expect(calls).toHaveLength(3);
		expect(calls[2].map((r) => r.blockId)).toEqual(['a', 'b']);
		expect(refs.get(P, 'b')).toEqual({ state: 'live', text: 'kept' });
	});
});
