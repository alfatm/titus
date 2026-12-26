// What a gallery's cards show of their rows' pages (D-062): asked in batches for the rows wanted, kept by row and
// `editedAt`, asked again once that moves with the old one shown meanwhile, and a failed call asked again with the next
// rows wanted, never by itself; a row whose page this tab changed asked again once the change is stored.

import { describe, expect, it, vi } from 'vitest';

import { PREVIEWS_BATCH, RowPreviews } from './previews.svelte';
import type { ReadPreviews, RowPreviewAnswer } from './previews.svelte';
import { row } from './test-rows';

/** A reader answering each id with `text: <id>@<call>`, whose calls are counted and may be made to fail. */
function reader(): { read: ReturnType<typeof vi.fn<ReadPreviews>>; fail: (on: boolean) => void } {
	let failing = false;
	let calls = 0;
	const read = vi.fn<ReadPreviews>(async (_database, ids) => {
		calls++;
		const call = calls;
		if (failing) throw new Error('offline');
		return ids.filter((id) => id !== 'gone').map((id): RowPreviewAnswer => ({ id, text: `${id}@${call}` }));
	});
	return { read, fail: (on) => (failing = on) };
}

/** Let the queued call go out and its answer land. */
async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('RowPreviews', () => {
	// Mutation: each want a call of its own, the database not named, more than a batch in one call, an answer not kept,
	// a kept answer asked again at the same `editedAt`.
	it('asks the rows wanted together, a hundred a call, and keeps the answers', async () => {
		const { read } = reader();
		const previews = new RowPreviews(() => 'db', read);
		const many = Array.from({ length: PREVIEWS_BATCH + 1 }, (_, i) => row(`r${i}`));
		previews.want(many.slice(0, 50));
		previews.want(many.slice(50));
		await settle();
		expect(read.mock.calls.map(([database, ids]) => [database, ids.length])).toEqual([
			['db', PREVIEWS_BATCH],
			['db', 1]
		]);
		expect(previews.get('r0')).toEqual({ text: 'r0@1', cover: undefined, cover_pos: undefined, image: undefined });
		expect(previews.get(`r${PREVIEWS_BATCH}`)?.text).toBe(`r${PREVIEWS_BATCH}@2`);
		previews.want(many);
		await settle();
		expect(read).toHaveBeenCalledTimes(2);
	});

	// Mutation: a row asked again while its call is under way, a moved `editedAt` not asked again, the old answer dropped
	// while the new one is on its way.
	it('asks a row again once it is edited, showing the old answer meanwhile', async () => {
		const { read } = reader();
		const previews = new RowPreviews(() => 'db', read);
		const a = row('a');
		previews.want([a]);
		previews.want([a]);
		await settle();
		expect(read).toHaveBeenCalledTimes(1);
		previews.want([{ ...a, editedAt: '2026-12-02T10:00:00Z' }]);
		expect(previews.get('a')?.text).toBe('a@1');
		await settle();
		expect(read).toHaveBeenCalledTimes(2);
		expect(previews.get('a')?.text).toBe('a@2');
	});

	// Mutation: a failed call kept as an answer, asked again by itself (a loop), or never asked again; a row the server
	// left out asked again and again.
	it('asks a failed row again with the next rows wanted, never by itself', async () => {
		const { read, fail } = reader();
		const previews = new RowPreviews(() => 'db', read);
		fail(true);
		previews.want([row('a'), row('gone')]);
		await settle();
		expect(read).toHaveBeenCalledTimes(1);
		expect(previews.get('a')).toBeUndefined();
		await settle();
		expect(read).toHaveBeenCalledTimes(1);
		fail(false);
		previews.want([row('a'), row('gone'), row('b')]);
		await settle();
		expect(read.mock.calls[1]?.[1]).toEqual(['a', 'gone', 'b']);
		expect(previews.get('a')?.text).toBe('a@2');
		expect(previews.get('gone')).toBeUndefined();
		previews.want([row('gone')]);
		await settle();
		expect(read).toHaveBeenCalledTimes(2);
	});

	// Mutation: a row asked again only when its `editedAt` moves (a page changed here shows late), asked again more than
	// once for one change or for changes told in one task, a row no card asked for asked, or the answer of a call that
	// went out before the change kept over the later one.
	it('asks a row again once its page changed here is stored, once a change, and keeps the later answer', async () => {
		const { read } = reader();
		const previews = new RowPreviews(() => 'db', read);
		previews.want([row('a'), row('b')]);
		await settle();
		previews.again('a');
		previews.again('a');
		previews.again('never');
		await settle();
		expect(read.mock.calls.map(([, ids]) => ids)).toEqual([['a', 'b'], ['a']]);
		expect(previews.get('a')?.text).toBe('a@2');
		previews.want([row('a')]);
		await settle();
		expect(read).toHaveBeenCalledTimes(2);

		let release: (answer: RowPreviewAnswer[]) => void = () => {};
		// the reader counts its own calls: this one, held, is none of them
		read.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
		previews.want([{ ...row('b'), editedAt: '2026-12-02T10:00:00Z' }]);
		await settle();
		previews.again('b');
		await settle();
		expect(previews.get('b')?.text).toBe('b@3');
		release([{ id: 'b', text: 'before the change' }]);
		await settle();
		expect(previews.get('b')?.text).toBe('b@3');
	});
});
