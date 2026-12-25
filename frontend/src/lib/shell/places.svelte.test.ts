/**
 * The client project (see `vitest.config.ts`): the book of where pages outside the tree stand (D-052) over a stub
 * `ask` that records each call and a stub tree watch, under fake timers. Each test names in a comment the mutation it
 * catches.
 */
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Page, PagePlace } from '#lib/api/generated';
import { Places, placeOutside, whereIs, withPlaces } from './places.svelte';

/** One page on the wire. */
function wire(id: string, parent: string | null, title = `Title ${id}`): Page {
	return {
		id,
		parent_id: parent,
		position: `pos-${id}`,
		template: false,
		database: false,
		title,
		icon: null,
		created_by: { id: 'm1', name: 'Ada' },
		edited_by: { id: 'm1', name: 'Ada' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** The database `db` at the top, `row` a row of it, `under` a page under the row. */
const DB = { ...wire('db', null), database: true };
const ROW = wire('row', 'db');
const UNDER = wire('under', 'row');
const TREE: Page[] = [DB];

/** A stub `ask`: each call recorded; answered from `known` (an id it lacks is left out, as the server leaves out a
 * page that never was), or rejected while `failing`. */
function stubAsk(known: Map<string, PagePlace>) {
	const calls: string[][] = [];
	const state = { failing: false };
	const ask = vi.fn(async (ids: string[]): Promise<PagePlace[]> => {
		calls.push(ids);
		if (state.failing) throw new Error('network');
		return ids.flatMap((id) => {
			const one = known.get(id);
			return one === undefined ? [] : [one];
		});
	});
	return { calls, state, ask };
}

/** A stub tree watch: `fire` calls every subscriber; `count` the subscribers standing. */
function stubTree() {
	const subs = new Set<() => void>();
	return {
		watch: (cb: () => void): (() => void) => {
			subs.add(cb);
			return () => subs.delete(cb);
		},
		fire: (): void => {
			for (const cb of [...subs]) cb();
		},
		count: (): number => subs.size
	};
}

function placesOf(...pages: Array<{ page: Page; standing?: boolean; above: Page[] }>): Map<string, PagePlace> {
	return new Map(pages.map((one) => [one.page.id, { page: one.page, standing: one.standing ?? true, above: one.above }]));
}

const KNOWN = placesOf({ page: ROW, above: [DB] }, { page: UNDER, above: [DB, ROW] });

/** The clock moved on by `ms`, every timer due by then run and the promises it settles. */
async function settle(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('Places', () => {
	it('ids first read in one tick go in one call, at most 100 a call, an id never in two calls at once', async () => {
		// Mutation caught: a call per read (150 calls); the limit passed (one call of 150, which the server refuses);
		// an id asked while its call runs queued again (a third call).
		const { calls, ask } = stubAsk(new Map());
		const tree = stubTree();
		const book = new Places({ ask, watchTree: tree.watch });
		const ids = Array.from({ length: 150 }, (_, i) => `p${i}`);
		for (const id of ids) expect(book.of(id)).toBeUndefined();
		expect(calls).toHaveLength(0);
		let release: () => void = () => {};
		ask.mockImplementationOnce(async (asked: string[]) => {
			calls.push(asked);
			await new Promise<void>((done) => (release = done));
			return [];
		});
		await settle();
		expect(calls.map((c) => c.length)).toEqual([100, 50]);
		expect(calls.flat()).toEqual(ids);
		// p0's call still runs: reading it again, and a refresh, send nothing
		book.of('p0');
		book.refresh(['p0']);
		await settle();
		expect(calls).toHaveLength(2);
		release();
		await settle();
		expect(calls).toHaveLength(2);
	});

	it('holds the answer, null for a page that never was, and tells the watchers once per changed call', async () => {
		// Mutation caught: the answers matched by position instead of by id (the server leaves a missing page out, so
		// `under` would read `ghost`'s answer); a page left out kept undefined, asked forever; watchers told when
		// nothing changed.
		const { calls, ask } = stubAsk(KNOWN);
		const tree = stubTree();
		const book = new Places({ ask, watchTree: tree.watch });
		const told = vi.fn();
		book.watch(told);
		book.of('ghost');
		book.of('under');
		await settle();
		expect(calls).toEqual([['ghost', 'under']]);
		expect(book.of('ghost')).toBeNull();
		expect(book.of('under')).toEqual({ page: UNDER, standing: true, above: [DB, ROW] });
		expect(told).toHaveBeenCalledTimes(1);
		// the same answers again: nothing to tell
		book.refresh();
		await settle();
		expect(calls).toHaveLength(2);
		expect(told).toHaveBeenCalledTimes(1);
	});

	it('asks again what was read lately on each fresh tree answer, and forgets the rest', async () => {
		// Mutation caught: the tree answer ignored (a row renamed elsewhere never shows); every answer kept and asked
		// for good (an endless list of calls); an answer forgotten while an effect still reads it.
		const { calls, ask } = stubAsk(KNOWN);
		const tree = stubTree();
		const book = new Places({ ask, watchTree: tree.watch });
		book.of('row');
		book.of('under');
		await settle();
		expect(tree.count()).toBe(1);
		tree.fire();
		await settle();
		expect(calls).toEqual([['row', 'under'], ['row', 'under']]);
		// five minutes on, `row` read again, `under` not
		await settle(5 * 60_000);
		book.of('row');
		await settle();
		const before = calls.length;
		tree.fire();
		await settle();
		expect(calls.slice(before)).toEqual([['row']]);
		expect(book.of('under')).toBeUndefined(); // forgotten: asked afresh
		await settle();
		expect(calls[calls.length - 1]).toEqual(['under']);
		// an effect reading `row` keeps it however long nothing else reads it
		const stop = $effect.root(() => {
			$effect(() => {
				book.of('row');
			});
		});
		flushSync();
		await settle(10 * 60_000);
		const kept = calls.length;
		tree.fire();
		await settle();
		expect(calls.slice(kept)).toEqual([['row']]);
		stop();
		// nobody reads anything now: the next tree answer forgets all, and the book lets the tree go
		await settle(10 * 60_000);
		tree.fire();
		await settle();
		expect(tree.count()).toBe(0);
	});

	it('asks again a read past 30 s after its ask, and shows the old answer meanwhile', async () => {
		// Mutation caught: no staleness (a row open for an hour shows its first title); every read asking (a call per
		// render).
		const { calls, ask } = stubAsk(KNOWN);
		const book = new Places({ ask, watchTree: stubTree().watch });
		book.of('row');
		await settle();
		await settle(29_000);
		book.of('row');
		await settle();
		expect(calls).toHaveLength(1);
		await settle(1_000);
		expect(book.of('row')).toEqual({ page: ROW, standing: true, above: [DB] });
		await settle();
		expect(calls).toHaveLength(2);
	});

	it('keeps what it knew through a failure, tries once more 10 s later, and never loops', async () => {
		// Mutation caught: a failure dropping the answer (the breadcrumbs vanish); a read during the failure asking a
		// failing server at once; a failed retry arming another timer (a call every 10 s for good).
		const { calls, state, ask } = stubAsk(KNOWN);
		const tree = stubTree();
		const book = new Places({ ask, watchTree: tree.watch });
		book.of('row');
		await settle();
		state.failing = true;
		tree.fire();
		await settle();
		expect(calls).toHaveLength(2);
		expect(book.of('row')).toEqual({ page: ROW, standing: true, above: [DB] });
		await settle(9_000);
		book.of('row');
		await settle();
		expect(calls).toHaveLength(2);
		await settle(1_000);
		await settle(1); // the retry's call goes out a tick after its timer, which the fake clock takes for 1 ms
		expect(calls).toHaveLength(3); // the one retry, failing too
		await settle(60_000);
		expect(calls).toHaveLength(3);
		// the next tree answer asks again, and answers
		state.failing = false;
		tree.fire();
		await settle();
		expect(calls).toHaveLength(4);
	});

	it('takes a page another call answered into every answer it stands in, and asks again one moved', async () => {
		// Mutation caught: a rename shown only after the next tree answer; the copy in `above` left old (the path of a
		// page under the row keeps the old title); a move kept as the old place.
		const { calls, ask } = stubAsk(KNOWN);
		const book = new Places({ ask, watchTree: stubTree().watch });
		const told = vi.fn();
		book.watch(told);
		book.of('row');
		book.of('under');
		await settle();
		const renamed = { ...ROW, title: 'Renamed' };
		book.put(renamed);
		expect(book.of('row')?.page.title).toBe('Renamed');
		expect(book.of('under')?.above.map((one) => one.title)).toEqual(['Title db', 'Renamed']);
		expect(told).toHaveBeenCalledTimes(2);
		await settle();
		expect(calls).toHaveLength(1);
		book.put({ ...renamed, parent_id: null });
		await settle();
		expect(calls[1]).toEqual(['row', 'under']);
	});
});

describe('whereIs', () => {
	it('answers from the tree and the templates without asking, and nothing before both answered', async () => {
		// Mutation caught: a page of the tree asked for (a request more for every page); asking before the tree
		// answered (every page of the tree asked once); the path built nearest first.
		const { calls, ask } = stubAsk(KNOWN);
		const book = new Places({ ask, watchTree: stubTree().watch });
		const child = wire('child', 'db');
		const tpl = { ...wire('tpl', null), template: true };
		expect(whereIs('child', undefined, [], book)).toBeUndefined();
		expect(whereIs('child', [DB, child], undefined, book)).toBeUndefined();
		expect(whereIs('child', [DB, child], [tpl], book)).toEqual({ page: child, standing: true, above: [DB] });
		expect(whereIs('tpl', TREE, [tpl], book)).toEqual({ page: tpl, standing: true, above: [] });
		expect(placeOutside('tpl', TREE, [tpl], book)).toBeUndefined();
		await settle();
		expect(calls).toHaveLength(0);
		expect(whereIs('row', TREE, [tpl], book)).toBeUndefined();
		await settle();
		expect(calls).toEqual([['row']]);
		expect(whereIs('row', TREE, [tpl], book)).toEqual({ page: ROW, standing: true, above: [DB] });
	});

	it('adds to the tree a standing page outside it and those above it, for a path', async () => {
		// Mutation caught: a page in the trash given a path; the database added twice; a page of the tree asked.
		const known = placesOf({ page: ROW, above: [DB] }, { page: wire('binned', 'db'), standing: false, above: [DB] });
		const { calls, ask } = stubAsk(known);
		const book = new Places({ ask, watchTree: stubTree().watch });
		withPlaces(TREE, [], ['db', 'row', 'binned'], book);
		await settle();
		expect(calls).toEqual([['row', 'binned']]);
		expect(withPlaces(TREE, [], ['db', 'row', 'binned'], book).map((one) => one.id)).toEqual(['db', 'row']);
		expect(withPlaces(undefined, [], ['row'], book)).toEqual([]);
	});
});
