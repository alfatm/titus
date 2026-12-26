// The rows' store acting on many rows at once against fake calls answered by hand: each row's own call, answered once
// for all, its refusals gathered there and never told a row at a time.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { ErrorCode } from '#lib/api/generated';
import { DatabaseRows, IN_FLIGHT_MAX, RETRY_FIRST } from './rows.svelte';
import type { RowRefused, RowsDeps } from './rows.svelte';
import type { Fault } from './rows-api';
import type { Row } from './types';

interface Call {
	kind: string;
	args: unknown[];
	done: boolean;
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

function harness() {
	const calls: Call[] = [];
	const refused: { what: string; fault: Fault }[] = [];
	const call =
		(kind: string) =>
		(...args: unknown[]): Promise<never> =>
			new Promise((resolve, reject) => {
				const c: Call = {
					kind,
					args,
					done: false,
					resolve: (v) => {
						c.done = true;
						resolve(v as never);
					},
					reject: (e) => {
						c.done = true;
						reject(e);
					}
				};
				calls.push(c);
			});
	const deps: RowsDeps = {
		read: call('read'),
		setValues: call('setValues'),
		setTitle: call('setTitle'),
		create: call('create'),
		trash: call('trash'),
		restore: call('restore'),
		copy: call('copy'),
		place: call('place'),
		refused: (what, fault) => refused.push({ what, fault })
	};
	const store = new DatabaseRows(deps);
	const open = (kind: string): Call[] => calls.filter((c) => !c.done && c.kind === kind);
	return { store, calls, refused, open };
}

type H = ReturnType<typeof harness>;

async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

const lost = (): Error => new TypeError('Failed to fetch');
const code = (c: ErrorCode): RpcError => new RpcError(200, [{ code: c }]);

function R(id: string, position: string): Row {
	return {
		id,
		title: id,
		icon: null,
		position,
		createdBy: 'm',
		createdAt: '2026-12-01T10:00:00.000Z',
		editedBy: 'm',
		editedAt: '2026-12-01T10:00:00.000Z',
		number: null,
		values: new Map()
	};
}

async function load(h: H, rows: Row[]): Promise<void> {
	h.store.ask(null);
	h.open('read')[0].resolve(rows);
	await settle();
}

/** The open call of `kind` for row `row`. */
function callOf(h: H, kind: string, row: string): Call {
	const c = h.open(kind).find((one) => one.args[0] === row);
	if (c === undefined) throw new Error(`no ${kind} of ${row} on its way`);
	return c;
}

const ids = (h: H): string[] => h.store.rows.map((r) => r.id);

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('acts on many rows', () => {
	it('trashes all at once, answers once all are answered with each refusal and why, and tells none a row at a time', async () => {
		// Mutation: the answer given before the last row is answered, a refusal told through `refused` (a toast a row),
		// a refused row left hidden, a row already in the trash taken as refused, the page not unsaved meanwhile.
		const h = harness();
		await load(h, [R('a', 'a1'), R('b', 'a2'), R('c', 'a3'), R('d', 'a4')]);
		let answered: RowRefused[] | null = null;
		void h.store.trashMany(['a', 'b', 'c', 'd']).then((refused) => (answered = refused));
		expect(ids(h)).toEqual([]);
		expect(h.open('trash')).toHaveLength(4);
		h.open('trash')[0].resolve(undefined);
		callOf(h, 'trash', 'b').reject(code('page_locked'));
		callOf(h, 'trash', 'c').reject(code('page_trashed'));
		await settle();
		expect(answered).toBeNull();
		expect(h.store.unsaved()).toBe(true);
		callOf(h, 'trash', 'd').reject(code('internal_error'));
		await settle();
		expect(answered).toEqual([
			{ row: 'b', fault: 'locked' },
			{ row: 'd', fault: 'refused' }
		]);
		expect(h.refused).toEqual([]);
		expect(ids(h)).toEqual(['b', 'd']);
		expect(h.store.unsaved()).toBe(false);
	});

	it('waits for a trash that got no answer, sent again by itself, and holds the page unsaved until then', async () => {
		// Mutation: a call with no answer taken as refused (or as done) instead of sent again and waited for.
		const h = harness();
		await load(h, [R('a', 'a1'), R('b', 'a2')]);
		let answered: RowRefused[] | null = null;
		void h.store.trashMany(['a', 'b']).then((refused) => (answered = refused));
		callOf(h, 'trash', 'a').resolve(undefined);
		callOf(h, 'trash', 'b').reject(lost());
		await settle();
		expect(answered).toBeNull();
		expect(h.store.unsaved()).toBe(true);
		await vi.advanceTimersByTimeAsync(RETRY_FIRST);
		callOf(h, 'trash', 'b').resolve(undefined);
		await settle();
		expect(answered).toEqual([]);
		expect(h.store.unsaved()).toBe(false);
	});

	it('restores all it trashed, each in its own place', async () => {
		// Mutation: a restore that only some rows get, or rows coming back out of their order.
		const h = harness();
		await load(h, [R('a', 'a1'), R('b', 'a2'), R('c', 'a3')]);
		void h.store.trashMany(['a', 'c']);
		for (const c of h.open('trash')) c.resolve(undefined);
		await settle();
		expect(ids(h)).toEqual(['b']);
		let answered: RowRefused[] | null = null;
		void h.store.restoreMany(['a', 'c']).then((refused) => (answered = refused));
		expect(ids(h)).toEqual(['a', 'b', 'c']);
		for (const c of h.open('restore')) c.resolve(undefined);
		await settle();
		expect(answered).toEqual([]);
	});

	it('copies each row once, a refusal gathered and never sent again unasked', async () => {
		// Mutation: a copy lost to no answer sent again (a second copy), its refusal told a row at a time, the copies not
		// answered by their row.
		const h = harness();
		await load(h, [R('a', 'a1'), R('b', 'a2')]);
		let answered: { copies: Map<string, string>; refused: RowRefused[] } | null = null;
		void h.store.copyMany(['a', 'b']).then((got) => (answered = got));
		callOf(h, 'copy', 'a').resolve('a-copy');
		callOf(h, 'copy', 'b').reject(lost());
		await settle();
		await vi.advanceTimersByTimeAsync(RETRY_FIRST * 4);
		expect(h.open('copy')).toHaveLength(0);
		expect(h.refused).toEqual([]);
		expect(answered).toEqual({ copies: new Map([['a', 'a-copy']]), refused: [{ row: 'b', fault: 'unsent' }] });
	});

	it('takes ten thousand rows by its own limit of calls at once, handing the rows out once and not on each answer', async () => {
		// Mutation: every row's call sent at once, or the rows handed out anew on each answer (the view worked out ten
		// thousand times), or the answer lost past the first thousand.
		const h = harness();
		const many = Array.from({ length: 10_000 }, (_, i) => R(`r${i}`, `a${String(i).padStart(5, '0')}`));
		await load(h, many);
		let answered: RowRefused[] | null = null;
		void h.store.trashMany(many.map((r) => r.id)).then((refused) => (answered = refused));
		const after = h.store.rows;
		expect(after).toEqual([]);
		let rounds = 0;
		while (h.open('trash').length > 0) {
			expect(h.open('trash').length).toBeLessThanOrEqual(IN_FLIGHT_MAX);
			for (const c of h.open('trash')) c.resolve(undefined);
			await settle();
			rounds++;
		}
		expect(rounds).toBe(Math.ceil(10_000 / IN_FLIGHT_MAX));
		expect(answered).toEqual([]);
		expect(h.store.rows).toBe(after);
		expect(h.store.unsaved()).toBe(false);
	});
});
