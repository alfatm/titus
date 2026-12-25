/**
 * The client project (see `vitest.config.ts`): what the open page still has to tell members picked in its text, over a
 * stubbed call answered by hand and fake timers; the toast is a spy. Each test names in a comment the mutation it
 * catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { MentionPerson } from '#lib/editor/page-ops';
import * as m from '#lib/paraglide/messages.js';
import { MentionTells } from './mention-tells';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** One call the stub took, answered by the test. */
interface Call {
	blockId: string;
	memberId: string;
	ok: () => void;
	fail: (error: unknown) => void;
}

/** A call that waits for the test's answer, and the calls it took, in order. */
function server(): { calls: Call[]; call: (blockId: string, memberId: string) => Promise<unknown> } {
	const calls: Call[] = [];
	const call = (blockId: string, memberId: string): Promise<unknown> =>
		new Promise((resolve, reject) => {
			calls.push({ blockId, memberId, ok: () => resolve({}), fail: reject });
		});
	return { calls, call };
}

/** The answers already given reach the class. */
const settle = async (): Promise<void> => {
	await vi.advanceTimersByTimeAsync(0);
};

const lost = (): TypeError => new TypeError('network down');
const refused = (code: 'not_found' | 'unauthorized'): RpcError => new RpcError(200, [{ code, message: code }]);

const ann: MentionPerson = { id: 'm-ann', name: 'Ann', email: 'ann@x.y' };
const bob: MentionPerson = { id: 'm-bob', name: '', email: 'bob@x.y' };

beforeEach(() => {
	vi.useFakeTimers();
	toastStub.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('MentionTells', () => {
	it('a pick is told until the server answers', async () => {
		// Mutations caught: given up after one try; the wait not growing (the third call 2 s after the second).
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', ann);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ blockId: 'b-1', memberId: 'm-ann' });
		calls[0]?.fail(lost());
		await settle();
		expect(tells.pending()).toBe(true);
		await vi.advanceTimersByTimeAsync(1999);
		expect(calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(2); // 2 s after the first
		calls[1]?.fail(lost());
		await settle();
		await vi.advanceTimersByTimeAsync(3999);
		expect(calls).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(3); // 4 s after the second
		expect(tells.pending()).toBe(true);
		calls[2]?.ok();
		await settle();
		expect(tells.pending()).toBe(false);
		expect(toastStub).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('a refusal is said by name and not tried again', async () => {
		// Mutation caught: a refusal retried without end; the writer not told whom it was about.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', ann);
		calls[0]?.fail(refused('not_found'));
		await settle();
		expect(tells.pending()).toBe(false);
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(toastStub).toHaveBeenCalledWith(m.mention_not_told({ names: 'Ann' }));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(calls).toHaveLength(1);
	});

	it('an ended session waits for the sign-in', async () => {
		// Mutation caught: the timer running with nobody signed in (it could tell in the name of whoever signs in next).
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', ann);
		calls[0]?.fail(refused('unauthorized'));
		await settle();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(calls).toHaveLength(1);
		expect(tells.pending()).toBe(true);
		expect(toastStub).not.toHaveBeenCalled();
		tells.retry();
		expect(calls).toHaveLength(2);
		calls[1]?.ok();
		await settle();
		expect(tells.pending()).toBe(false);
	});

	it('closing never tries what waits for a sign-in, and names it', async () => {
		// Mutation caught: the last try sent for it too (another member may be signed in by then, and would be the one
		// who named Ann).
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', ann);
		calls[0]?.fail(refused('unauthorized'));
		await settle();
		tells.close();
		await settle();
		expect(calls).toHaveLength(1);
		expect(tells.pending()).toBe(false);
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(toastStub).toHaveBeenCalledWith(m.mention_not_told({ names: 'Ann' }));
	});

	it('closing tries once more and names those not told', async () => {
		// Mutations caught: the toast per member, or at every close; a retry after close; a timer left behind.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', bob);
		tells.tell('b-2', ann);
		calls[0]?.fail(lost());
		calls[1]?.fail(lost());
		await settle();
		expect(calls).toHaveLength(2);
		tells.close();
		expect(calls).toHaveLength(4); // the last try of each, at once
		expect(vi.getTimerCount()).toBe(0);
		calls[3]?.fail(lost()); // Ann's last try fails first
		await settle();
		expect(toastStub).not.toHaveBeenCalled(); // Bob's is still under way
		calls[2]?.fail(refused('not_found'));
		await settle();
		expect(toastStub).toHaveBeenCalledTimes(1);
		// in the order picked; a member with no name by the e-mail
		expect(toastStub).toHaveBeenCalledWith(m.mention_not_told({ names: 'bob@x.y, Ann' }));
		tells.close();
		tells.retry();
		tells.tell('b-3', ann);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(calls).toHaveLength(4);
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(tells.pending()).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('a second pick of one member in one block', async () => {
		// Mutations caught: one key for the member alone (another block's pick would ride on the first); the later pick
		// dropped while a call is under way; a waiting pick left to its timer, or its wait not started over.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', ann);
		calls[0]?.fail(lost());
		await settle();
		await vi.advanceTimersByTimeAsync(1000);
		tells.tell('b-1', ann); // while it waits: tried at once
		expect(calls).toHaveLength(2);
		calls[1]?.fail(lost());
		await settle();
		await vi.advanceTimersByTimeAsync(1999);
		expect(calls).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(3); // the wait started over from 2 s

		tells.tell('b-1', ann); // while under way: no call now
		tells.tell('b-2', ann); // another block: its own call
		expect(calls).toHaveLength(4);
		expect(calls[3]).toMatchObject({ blockId: 'b-2', memberId: 'm-ann' });
		calls[2]?.ok();
		await settle();
		expect(calls).toHaveLength(5); // one more once the first was answered
		expect(calls[4]).toMatchObject({ blockId: 'b-1', memberId: 'm-ann' });
		calls[3]?.ok();
		calls[4]?.ok();
		await settle();
		expect(tells.pending()).toBe(false);
		expect(toastStub).not.toHaveBeenCalled();
	});
});
