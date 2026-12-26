// The pages' text a feed's cards show (D-068): read once per row's last edit, read again when it moves with the old one
// shown meanwhile, at most three at once, a failure said and read again on *Try again*; what a card draws cut to its
// first sixty blocks, a database, an embed or a video a line with its name, a page with no text nothing.

import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import type { PageVersionDocument, PageVersions } from '#lib/api/generated';
import { PageModel } from '#lib/editor/model/page';
import type { NewBlock } from '#lib/editor/model/schema';
import { FEED_MAX_BLOCKS, FEED_READS, FeedBodies, cutForFeed } from './feed-bodies.svelte';
import type { FeedDeps } from './feed-bodies.svelte';

/** A page holding `blocks`, as `version/get` answers it. */
function update(blocks: NewBlock[]): string {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	if (blocks.length > 0) model.insert({}, blocks);
	const bytes = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	let raw = '';
	for (const byte of bytes) raw += String.fromCharCode(byte);
	return btoa(raw);
}

const p = (text: string): NewBlock => ({ type: 'p', indent: 0, html: text });

/** History calls answering each page with `pages[id]`, held until `release` lets them go when `hold` is on. */
function history(pages: Record<string, NewBlock[]>) {
	const waiting: Array<() => void> = [];
	let hold = false;
	let failing = false;
	let inFlight = 0;
	let most = 0;
	const gate = async (): Promise<void> => {
		inFlight++;
		most = Math.max(most, inFlight);
		try {
			if (hold) await new Promise<void>((go) => waiting.push(go));
			if (failing) throw new Error('offline');
		} finally {
			inFlight--;
		}
	};
	const list = vi.fn(async ({ id }: { id: string }): Promise<PageVersions> => {
		await gate();
		return { versions: id in pages ? [{ seq: 1 }] : [] } as unknown as PageVersions;
	});
	const get = vi.fn(async ({ id }: { id: string }): Promise<PageVersionDocument> => ({ update: update(pages[id] ?? []) }) as unknown as PageVersionDocument);
	const deps: Partial<FeedDeps> = { history: { list, get } as unknown as FeedDeps['history'], titleOf: (page) => (page === 'tasks' ? 'Tasks' : null) };
	return {
		deps,
		list,
		holdOn: () => (hold = true),
		release: () => {
			hold = false;
			for (const go of waiting.splice(0)) go();
		},
		fail: (on: boolean) => (failing = on),
		most: () => most
	};
}

async function settle(): Promise<void> {
	for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0));
}

function texts(bodies: FeedBodies, row: string): string[] {
	const body = bodies.body(row);
	return body?.state === 'ready' ? body.model.blocks().map((b) => (b.html ?? b.text ?? '').replace(/<[^>]*>/g, '')) : [];
}

describe('FeedBodies', () => {
	// Mutation: a body read again at the same last edit, not read again when it moves, or dropped while read again.
	it('reads a page once per last edit, again when it moves, the old one shown meanwhile', async () => {
		const h = history({ a: [p('first')] });
		const bodies = new FeedBodies(h.deps);
		bodies.want('a', 't1');
		bodies.want('a', 't1');
		await settle();
		expect(h.list).toHaveBeenCalledTimes(1);
		expect(texts(bodies, 'a')).toEqual(['first']);
		bodies.want('a', 't1');
		await settle();
		expect(h.list).toHaveBeenCalledTimes(1);
		h.holdOn();
		bodies.want('a', 't2');
		await settle();
		expect(texts(bodies, 'a')).toEqual(['first']);
		h.release();
		await settle();
		expect(h.list).toHaveBeenCalledTimes(2);
		bodies.destroy();
	});

	// Mutation: every body read at once, or the queue not walked on once a read lands.
	it('reads at most three pages at once, the rest after', async () => {
		const pages = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, [p(id)]]));
		const h = history(pages);
		const bodies = new FeedBodies(h.deps);
		h.holdOn();
		for (const id of Object.keys(pages)) bodies.want(id, 't1');
		await settle();
		expect(h.list).toHaveBeenCalledTimes(FEED_READS);
		h.release();
		await settle();
		expect(h.most()).toBe(FEED_READS);
		expect(Object.keys(pages).map((id) => texts(bodies, id)[0])).toEqual(['a', 'b', 'c', 'd', 'e']);
		bodies.destroy();
	});

	// Mutation: a failure shown as reading for ever or as an empty page, or *Try again* reading nothing.
	it('says a page it could not read, and reads it again on Try again', async () => {
		const h = history({ a: [p('there')] });
		const bodies = new FeedBodies(h.deps);
		h.fail(true);
		bodies.want('a', 't1');
		await settle();
		expect(bodies.body('a')?.state).toBe('failed');
		bodies.want('a', 't1');
		await settle();
		expect(h.list).toHaveBeenCalledTimes(1);
		h.fail(false);
		bodies.retry('a');
		await settle();
		expect(texts(bodies, 'a')).toEqual(['there']);
		bodies.destroy();
	});

	// Mutation: a page with no version or no text drawn as an empty box.
	it('draws nothing for a page with no text', async () => {
		const h = history({ blank: [p(''), { type: 'divider', indent: 0 }] });
		const bodies = new FeedBodies(h.deps);
		bodies.want('blank', 't1');
		bodies.want('never', 't1');
		await settle();
		expect(bodies.body('blank')?.state).toBe('none');
		expect(bodies.body('never')?.state).toBe('none');
		bodies.destroy();
	});
});

describe('cutForFeed', () => {
	// Mutation: a page drawn whole past sixty blocks, `cut` not said, or a database, an embed or a video drawn as itself
	// (a database's rows read, a site's frame or a player in a card) or without its name.
	it('keeps the first sixty blocks and names a database, an embed and a video', () => {
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.insert({}, [
			{ type: 'database', indent: 0, page: 'tasks' },
			{ type: 'embed', indent: 0, src: 'https://example.com/map', name: 'Map' },
			{ type: 'video', indent: 0, src: 'https://example.com/v.mp4' },
			...Array.from({ length: FEED_MAX_BLOCKS + 5 }, (_, i) => p(`line ${i}`))
		]);
		expect(cutForFeed(model, (page) => (page === 'tasks' ? 'Tasks' : null))).toEqual({ cut: true });
		const blocks = model.blocks();
		expect(blocks).toHaveLength(FEED_MAX_BLOCKS);
		expect(blocks.slice(0, 3).map((b) => [b.type, b.html])).toEqual([
			['p', '🗂 Tasks'],
			['p', '🔗 Map'],
			['p', '🎞 https://example.com/v.mp4']
		]);
		expect(blocks.at(-1)?.html).toBe(`line ${FEED_MAX_BLOCKS - 4}`);
		doc.destroy();
	});
});
