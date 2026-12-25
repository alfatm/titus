/**
 * The client project (see `vitest.config.ts`): a page's comment threads (D-035) — the answer read by block, a write's
 * answer taken into the list, and the writes over a real query cache with the calls handed in. Each test names in a
 * comment the mutation it catches.
 */
import { QueryClient } from '@tanstack/svelte-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { CommentThread } from '#lib/api/generated';
import { commentOps, commentsOptions, pageThreads, threadsAfter, threadsByBlock } from './comments.svelte';
import type { CommentCalls } from './comments.svelte';

const ADA = { id: 'u-1', name: 'Ada' };

/** A thread on `block` (none: the whole page) holding comments `ids`. */
function wire(id: string, block: string | null, ids: string[], extra: Partial<CommentThread> = {}): CommentThread {
	return {
		id,
		block_id: block,
		comments: ids.map((commentId) => ({
			id: commentId,
			author: ADA,
			body: `text of ${commentId}`,
			mentions: [],
			created_at: '2026-12-20T10:00:00.000Z'
		})),
		...extra
	};
}

/** Calls that each answer `thread`, or throw `error` when one is given. */
function calls(thread: CommentThread | null, error?: unknown): CommentCalls {
	const answer = async (): Promise<CommentThread> => {
		if (error !== undefined) throw error;
		return thread as CommentThread;
	};
	return {
		create: vi.fn(answer),
		reply: vi.fn(answer),
		setBody: vi.fn(answer),
		delete: vi.fn(async () => {
			if (error !== undefined) throw error;
			return thread;
		}),
		setResolved: vi.fn(answer)
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("a page's threads", () => {
	it("reads the threads by block and takes a write's answer in", async () => {
		// Mutations caught: the page thread under a block; the answered thread doubled; `viewOf` leaving a comment's
		// mentions empty; `people` giving `undefined` for a member without an e-mail, or not reading the shared cache.
		const page = wire('t-page', null, ['c0']);
		const first = wire('t-1', 'b', ['c1'], { resolved_at: '2026-12-21T09:00:00.000Z', resolved_by: ADA });
		const second = wire('t-2', 'b', ['c2', 'c3'], { quote: 'words' });
		const named = second.comments[1];
		if (named !== undefined) {
			named.body = 'text of c3 @[u-2]';
			named.mentions = [{ id: 'u-2', name: 'Grace', picture_url: 'https://x.y/g.png' }];
		}
		const other = wire('t-3', 'a', ['c4']);
		const byBlock = threadsByBlock([page, first, second, other]);
		expect([...byBlock.keys()]).toEqual(['b', 'a']);
		expect(byBlock.get('b')?.map((thread) => thread.id)).toEqual(['t-1', 't-2']);
		expect(byBlock.get('b')?.[0].resolved).toEqual({ at: '2026-12-21T09:00:00.000Z', by: 'Ada' });
		expect(byBlock.get('b')?.[1]).toMatchObject({ quote: 'words', resolved: null });
		expect(byBlock.get('b')?.[1].comments[1]).toEqual({
			id: 'c3',
			authorId: 'u-1',
			author: 'Ada',
			body: 'text of c3 @[u-2]',
			mentions: [{ id: 'u-2', name: 'Grace' }],
			createdAt: '2026-12-20T10:00:00.000Z',
			editedAt: null
		});
		expect(byBlock.get('b')?.[0].comments[0].mentions).toEqual([]);
		expect(threadsByBlock(undefined).size).toBe(0);

		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(api.membersservice.list.queryKey(), [
			{ id: 'u-1', name: 'Ada', email: 'ada@x.y' },
			{ id: 'u-2', name: 'Grace' }
		]);
		expect(await commentOps('p-1', client, calls(null)).people()).toEqual([
			{ id: 'u-1', name: 'Ada', email: 'ada@x.y' },
			{ id: 'u-2', name: 'Grace', email: null }
		]);
		client.clear();

		const list = [first, second];
		const replied = wire('t-1', 'b', ['c1', 'c9']);
		expect(threadsAfter(list, replied).map((thread) => [thread.id, thread.comments.length])).toEqual([
			['t-1', 2],
			['t-2', 2]
		]);
		expect(threadsAfter(list, other).map((thread) => thread.id)).toEqual(['t-1', 't-2', 't-3']);
		expect(threadsAfter(list, null, 'c3').map((thread) => thread.id)).toEqual(['t-1']);
		expect(list.map((thread) => thread.id)).toEqual(['t-1', 't-2']); // the cached list itself is never changed
	});

	it("a write shows in the page's answer at once, and a refusal says why", async () => {
		// Mutations caught: the answer not put in the cache; a refusal answered as `ok`, or thrown.
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const key = commentsOptions('p-1').queryKey;
		const before = [wire('t-1', 'b', ['c1'])];
		client.setQueryData(key, before);
		const invalidate = vi.spyOn(client, 'invalidateQueries');

		const answered = wire('t-1', 'b', ['c1', 'c2']);
		const fine = calls(answered);
		const ops = commentOps('p-1', client, fine);
		expect(await ops.reply('t-1', 'two')).toEqual({ ok: true });
		expect(fine.reply).toHaveBeenCalledWith({ thread_id: 't-1', body: 'two' });
		expect(client.getQueryData<CommentThread[]>(key)).toEqual([answered]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: key });

		const made = wire('t-2', 'a', ['c5']);
		const creating = calls(made);
		expect(await commentOps('p-1', client, creating).create('a', 'new')).toEqual({ ok: true });
		expect(creating.create).toHaveBeenCalledWith({ page_id: 'p-1', block_id: 'a', body: 'new' });
		expect(client.getQueryData<CommentThread[]>(key)?.map((thread) => thread.id)).toEqual(['t-1', 't-2']);

		expect(await commentOps('p-1', client, calls(null)).remove('c5')).toEqual({ ok: true });
		expect(client.getQueryData<CommentThread[]>(key)?.map((thread) => thread.id)).toEqual(['t-1']);

		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const held = client.getQueryData<CommentThread[]>(key);
		const refusals: Array<[unknown, string]> = [
			[new RpcError(409, [{ code: 'page_trashed' }]), 'gone'],
			[new RpcError(404, [{ code: 'not_found' }]), 'gone'],
			[new RpcError(403, [{ code: 'comment_not_yours' }]), 'gone'],
			[new RpcError(400, [{ code: 'comment_invalid' }]), 'invalid'],
			[new TypeError('network down'), 'failed']
		];
		for (const [error, reason] of refusals) {
			const refused = commentOps('p-1', client, calls(answered, error));
			expect(await refused.setBody('c1', 'changed')).toEqual({ ok: false, reason });
			expect(await refused.setResolved('t-1', true)).toEqual({ ok: false, reason });
			expect(await refused.remove('c1')).toEqual({ ok: false, reason });
		}
		expect(client.getQueryData<CommentThread[]>(key)).toBe(held); // the cache untouched by every refusal
		expect(warn).toHaveBeenCalledTimes(3); // only what the member cannot be told more of
		client.clear();
	});

	it("tells the page's own threads from its blocks'", async () => {
		// Mutations caught: the page's thread under a block, or a block's among the page's; `null` sent as an id.
		const page = wire('t-page', null, ['c0']);
		const other = wire('t-other', null, ['c1'], { resolved_at: '2026-12-21T09:00:00.000Z', resolved_by: ADA });
		const onBlock = wire('t-1', 'b', ['c2']);
		const answer = [page, onBlock, other];
		expect(pageThreads(answer).map((thread) => [thread.id, thread.blockId])).toEqual([
			['t-page', null],
			['t-other', null]
		]);
		expect(pageThreads(answer)[1].resolved).toEqual({ at: '2026-12-21T09:00:00.000Z', by: 'Ada' });
		expect(pageThreads(undefined)).toEqual([]);
		expect([...threadsByBlock(answer).keys()]).toEqual(['b']);
		expect(threadsByBlock(answer).get('b')?.map((thread) => thread.id)).toEqual(['t-1']);

		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(commentsOptions('p-1').queryKey, []);
		const creating = calls(page);
		expect(await commentOps('p-1', client, creating).create(null, 'x')).toEqual({ ok: true });
		const sent = vi.mocked(creating.create).mock.calls[0]?.[0];
		expect(sent).toEqual({ page_id: 'p-1', body: 'x' });
		expect(sent !== undefined && 'block_id' in sent).toBe(false);
		client.clear();
	});

	it('a comment on a text waits for the edits, then asks where the words are', async () => {
		// Mutations caught: the range read before the wait; a refusal shown as another.
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const key = commentsOptions('p-1').queryKey;
		client.setQueryData(key, [wire('t-1', 'b', ['c1'])]);
		const order: string[] = [];
		const at = { start: 1, end: 3, text: 'bc' };
		const made = wire('t-9', 'b', ['c9'], { quote: 'bc' });
		const fine = calls(made);
		vi.mocked(fine.create).mockImplementation(async () => {
			order.push('create');
			return made;
		});
		const settled = async (): Promise<boolean> => {
			order.push('settled');
			return true;
		};
		const range = (): typeof at => {
			order.push('range');
			return at;
		};
		const ops = commentOps('p-1', client, fine, settled);
		expect(await ops.createOnText('b', 'why', range)).toEqual({ ok: true, thread: 't-9' });
		expect(order).toEqual(['settled', 'range', 'create']);
		expect(fine.create).toHaveBeenCalledWith({ page_id: 'p-1', block_id: 'b', body: 'why', range: at });
		expect(client.getQueryData<CommentThread[]>(key)?.map((thread) => thread.id)).toEqual(['t-1', 't-9']);

		const unsaved = calls(made);
		const asked = vi.fn(() => at);
		expect(await commentOps('p-1', client, unsaved, async () => false).createOnText('b', 'why', asked)).toEqual({
			ok: false,
			reason: 'failed'
		});
		expect(asked).not.toHaveBeenCalled();
		expect(unsaved.create).not.toHaveBeenCalled();

		const lost = calls(made);
		expect(await commentOps('p-1', client, lost).createOnText('b', 'why', () => null)).toEqual({
			ok: false,
			reason: 'changed'
		});
		expect(lost.create).not.toHaveBeenCalled();

		const held = client.getQueryData<CommentThread[]>(key);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const refusals: Array<[unknown, string]> = [
			[new RpcError(409, [{ code: 'comment_text_changed' }]), 'changed'],
			[new RpcError(404, [{ code: 'not_found' }]), 'gone'],
			[new RpcError(400, [{ code: 'comment_invalid' }]), 'invalid'],
			[new TypeError('network down'), 'failed']
		];
		for (const [error, reason] of refusals) {
			const refused = commentOps('p-1', client, calls(made, error));
			expect(await refused.createOnText('b', 'why', () => at)).toEqual({ ok: false, reason });
		}
		expect(await commentOps('p-1', client, calls(made), async () => {
			throw new Error('closed');
		}).createOnText('b', 'why', () => at)).toEqual({ ok: false, reason: 'failed' }); // never rejects
		expect(client.getQueryData<CommentThread[]>(key)).toBe(held); // the cache untouched by every refusal
		expect(warn).toHaveBeenCalledTimes(1);
		client.clear();
	});

	it('a write that fails while this tab is offline says so', async () => {
		// Mutations caught: `offline` never asked (the member reads the general *Not sent* words, not that there is no
		// connection); every refusal said as offline (a text the server refused, or a page gone, would read as a
		// connection lost).
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(commentsOptions('p-1').queryKey, [wire('t-1', 'b', ['c1'])]);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const made = wire('t-9', 'b', ['c9']);
		const down = commentOps('p-1', client, calls(made, new TypeError('network down')), undefined, () => true);
		expect(await down.reply('t-1', 'hi')).toEqual({ ok: false, reason: 'offline' });
		expect(await down.create(null, 'hi')).toEqual({ ok: false, reason: 'offline' });
		const unsaved = commentOps('p-1', client, calls(made), async () => false, () => true);
		expect(await unsaved.createOnText('b', 'why', () => ({ start: 0, end: 1, text: 'b' }))).toEqual({
			ok: false,
			reason: 'offline'
		});
		const invalid = new RpcError(400, [{ code: 'comment_invalid' }]);
		const refused = commentOps('p-1', client, calls(made, invalid), undefined, () => true);
		expect(await refused.reply('t-1', 'hi')).toEqual({ ok: false, reason: 'invalid' });
		const online = commentOps('p-1', client, calls(made, new TypeError('network down')), undefined, () => false);
		expect(await online.reply('t-1', 'hi')).toEqual({ ok: false, reason: 'failed' });
		client.clear();
	});
});
