/**
 * The client project (see `vitest.config.ts`): what the open page still has to tell members picked in its text, over a
 * stubbed call answered by hand and fake timers; the toast is a spy. Each test names in a comment the mutation it
 * catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { whoamiOptions } from '#lib/session/session.svelte';
import type { MentionPerson } from '#lib/editor/page-ops';
import * as m from '#lib/paraglide/messages.js';
import { KEEP_MS, MentionTells, sendLeftPicks } from './mention-tells';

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

/** The writer every test signs in as. */
const me = (): string => 'm-me';

/** What the store keeps of picks: the key's tail after the prefix, and the member picked. */
function keptPicks(): Record<string, string> {
	const out: Record<string, string> = {};
	for (let at = 0; at < localStorage.length; at += 1) {
		const key = localStorage.key(at) ?? '';
		if (!key.startsWith('titus:mention-pick:')) continue;
		const value = JSON.parse(localStorage.getItem(key) ?? '{}') as { person: { id: string } };
		out[key.slice('titus:mention-pick:'.length)] = value.person.id;
	}
	return out;
}

beforeEach(() => {
	vi.useFakeTimers();
	toastStub.mockClear();
	localStorage.clear();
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

	it('an ended session waits for the sign-in, and asks the gate who is signed in', async () => {
		// Mutations caught: the timer running with nobody signed in (it could tell in the name of whoever signs in next);
		// the whoami invalidate dropped (the gate, which hears of no call but a query's, never learns the session ended,
		// so no sign-in is offered and the pick waits for good).
		const whoami = whoamiOptions().queryKey;
		queryClient.setQueryData(whoami, { id: 'm-me', name: 'Me' });
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call);
		tells.tell('b-1', ann);
		expect(queryClient.getQueryState(whoami)?.isInvalidated).toBe(false);
		calls[0]?.fail(refused('unauthorized'));
		await settle();
		expect(queryClient.getQueryState(whoami)?.isInvalidated).toBe(true);
		queryClient.removeQueries({ queryKey: whoami });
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

	it('closing never tries what waits for a sign-in: it stays kept for its writer, unsaid', async () => {
		// Mutations caught: the last try sent for it too (another member may be signed in by then, and would be the one
		// who named Ann); the kept pick taken out at the close, or said as not told.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', ann);
		calls[0]?.fail(refused('unauthorized'));
		await settle();
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-1:m-ann': 'm-ann' });
		tells.close();
		await settle();
		expect(calls).toHaveLength(1);
		expect(tells.pending()).toBe(false);
		expect(toastStub).not.toHaveBeenCalled();
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-1:m-ann': 'm-ann' });
	});

	it('closing tries once more: what is lost is kept, what is refused is said', async () => {
		// Mutations caught: no last try; a lost last try said as not told, or not kept; a refusal kept; a retry after
		// close; a timer left behind.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', bob);
		tells.tell('b-2', ann);
		calls[0]?.fail(lost());
		calls[1]?.fail(lost());
		await settle();
		expect(calls).toHaveLength(2);
		tells.close();
		expect(calls).toHaveLength(4); // the last try of each, at once
		expect(keptPicks()).toEqual({}); // taken out for the call
		expect(vi.getTimerCount()).toBe(0);
		calls[3]?.fail(lost()); // Ann's last try is lost
		await settle();
		expect(toastStub).not.toHaveBeenCalled();
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-2:m-ann': 'm-ann' });
		calls[2]?.fail(refused('not_found'));
		await settle();
		expect(toastStub).toHaveBeenCalledTimes(1);
		// a member with no name by the e-mail
		expect(toastStub).toHaveBeenCalledWith(m.mention_not_told({ names: 'bob@x.y' }));
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-2:m-ann': 'm-ann' });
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
	it('a pick waiting between tries is kept under its writer until its answer', async () => {
		// Mutations caught: nothing kept for a reload; kept under no writer, or without the page and block; the kept pick
		// left behind once told; kept while a call is under way (another tab would send it too).
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', ann);
		expect(keptPicks()).toEqual({}); // under way: not kept
		calls[0]?.fail(lost());
		await settle();
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-1:m-ann': 'm-ann' });
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(2);
		expect(keptPicks()).toEqual({}); // taken out for the call
		calls[1]?.ok();
		await settle();
		expect(keptPicks()).toEqual({});
		expect(tells.pending()).toBe(false);
	});

	it('a pick another tab took is let go, not sent twice', async () => {
		// Mutation caught: the timer's try sent although the kept pick is gone (the other tab sent it: a second tell would
		// make a read entry unread again).
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', ann);
		calls[0]?.fail(lost());
		await settle();
		localStorage.removeItem('titus:mention-pick:m-me:page-1:b-1:m-ann'); // the other tab's late send took it
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(1);
		expect(tells.pending()).toBe(false);
		expect(toastStub).not.toHaveBeenCalled();
	});

	it('a call under way when the tab is hidden for good is kept', async () => {
		// Mutation caught: the pagehide unheard (a reload right after the pick loses it, its answer never coming).
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', ann);
		window.dispatchEvent(new Event('pagehide'));
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-1:m-ann': 'm-ann' });
		calls[0]?.ok(); // the page came back after all, and the answer with it
		await settle();
		expect(keptPicks()).toEqual({});
	});

	it('the next page sends the writer\'s kept picks, quietly; another member\'s stay, a week-old one goes', async () => {
		// Mutations caught: another member's pick sent (in this member's name); a stale one sent or kept; a late refusal
		// said; a lost late call dropped, or not tried again; a pick sent while still kept (a second tab would send it too).
		const now = Date.now();
		const put = (key: string, page: string, block: string, person: MentionPerson, at: number): void =>
			localStorage.setItem(`titus:mention-pick:${key}`, JSON.stringify({ page, block, person, at }));
		put('m-me:p-1:b-1:m-ann', 'p-1', 'b-1', ann, now - 1000);
		put('m-me:p-2:b-2:m-bob', 'p-2', 'b-2', bob, now - 2000);
		put('m-other:p-1:b-1:m-ann', 'p-1', 'b-1', ann, now - 1000);
		put('m-other:p-3:b-3:m-bob', 'p-3', 'b-3', bob, now - KEEP_MS - 1);
		const calls: Array<{ args: string[]; ok: () => void; fail: (error: unknown) => void }> = [];
		const call = (page: string, block: string, member: string): Promise<unknown> =>
			new Promise((resolve, reject) => {
				calls.push({ args: [page, block, member], ok: () => resolve({}), fail: reject });
			});
		let signedIn = 'm-me';
		sendLeftPicks('m-me', call, () => signedIn);
		expect(calls.map((one) => one.args).sort()).toEqual([
			['p-1', 'b-1', 'm-ann'],
			['p-2', 'b-2', 'm-bob']
		]);
		expect(keptPicks()).toEqual({ 'm-other:p-1:b-1:m-ann': 'm-ann' });
		const annCall = calls.find((one) => one.args[2] === 'm-ann');
		const bobCall = calls.find((one) => one.args[2] === 'm-bob');
		annCall?.fail(refused('not_found'));
		bobCall?.fail(lost());
		await settle();
		expect(toastStub).not.toHaveBeenCalled();
		expect(keptPicks()).toEqual({ 'm-other:p-1:b-1:m-ann': 'm-ann', 'm-me:p-2:b-2:m-bob': 'm-bob' });
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(3);
		expect(calls[2]?.args).toEqual(['p-2', 'b-2', 'm-bob']);
		// lost again, and another member signs in meanwhile: the pick waits for its writer (mutation caught: the retry
		// sent in the name of whoever is signed in)
		calls[2]?.fail(lost());
		await settle();
		signedIn = 'm-other';
		await vi.advanceTimersByTimeAsync(4000);
		expect(calls).toHaveLength(3);
		expect(keptPicks()).toEqual({ 'm-other:p-1:b-1:m-ann': 'm-ann', 'm-me:p-2:b-2:m-bob': 'm-bob' });
		signedIn = 'm-me';
		sendLeftPicks('m-me', call, () => signedIn);
		calls[3]?.ok();
		await settle();
		expect(keptPicks()).toEqual({ 'm-other:p-1:b-1:m-ann': 'm-ann' });
	});

	it('two refusals close together are said in one toast naming both', async () => {
		// Mutations caught: each refusal said alone (the second toast hides the first's name); a refusal long after joined
		// to an old toast.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', ann);
		tells.tell('b-2', bob);
		calls[0]?.fail(refused('not_found'));
		await settle();
		await vi.advanceTimersByTimeAsync(1000);
		calls[1]?.fail(refused('not_found'));
		await settle();
		expect(toastStub).toHaveBeenLastCalledWith(m.mention_not_told({ names: 'Ann, bob@x.y' }));
		await vi.advanceTimersByTimeAsync(10_000);
		tells.tell('b-3', ann);
		calls[2]?.fail(refused('not_found'));
		await settle();
		expect(toastStub).toHaveBeenLastCalledWith(m.mention_not_told({ names: 'Ann' }));
	});

	it('picked again while the last try is under way: tried once more, then kept', async () => {
		// Mutations caught: the later pick dropped once closed (the member named, or kept, without the try it is owed);
		// tried more than once more.
		const { calls, call } = server();
		const tells = new MentionTells('page-1', call, me);
		tells.tell('b-1', ann);
		tells.tell('b-1', ann); // under way: one more call owed
		tells.close();
		calls[0]?.fail(lost());
		await settle();
		expect(calls).toHaveLength(2);
		expect(toastStub).not.toHaveBeenCalled();
		calls[1]?.fail(lost());
		await settle();
		expect(calls).toHaveLength(2);
		expect(toastStub).not.toHaveBeenCalled();
		expect(keptPicks()).toEqual({ 'm-me:page-1:b-1:m-ann': 'm-ann' });
	});
});
