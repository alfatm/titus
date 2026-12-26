// The rows' store against a small fake server (D-052): acts applied at random moments, answers delivered late and in any
// order, some lost after being applied, another member's changes, each change followed by the server's word. Once
// everything is delivered the store shows exactly what the server holds, nothing is unstored, and every value that left
// `unstored` was one the server held.

import { generateKeyBetween } from 'fractional-indexing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { ErrorCode } from '#lib/api/generated';
import { DatabaseRows } from './rows.svelte';
import type { RowsDeps } from './rows.svelte';
import { unknownRows } from './test-rows';
import type { NewRow } from './rows-api';
import { TITLE } from './types';
import type { Field, Row, Value } from './types';
import { sameValue } from './values';

/** mulberry32: a small seeded generator. */
function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

interface ServerRow {
	id: string;
	position: string;
	title: string;
	values: Map<string, Value>;
}

interface Request {
	kind: string;
	applied: boolean;
	ok: boolean;
	result: unknown;
	resolve(v: unknown): void;
	reject(e: unknown): void;
}

const PROPS = ['p1', 'p2', 'p3'];
const key = (v: Value | null | undefined): string => (v === null || v === undefined ? '∅' : JSON.stringify(v));

async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function run(seed: number): Promise<void> {
	const random = rng(seed);
	const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
	const standing = new Map<string, ServerRow>();
	/** Rows out of the database: in the trash, or moved out by another member. */
	const away = new Map<string, ServerRow>();
	/** Rows whose typed cells may leave unstored: trashed by this member, or refused as they were made. */
	const givenUp = new Set<string>();
	const refusal = (code: ErrorCode): { ok: boolean; result: unknown } => ({ ok: false, result: new RpcError(200, [{ code }]) });
	const missing = (row: string): { ok: boolean; result: unknown } => refusal(away.has(row) ? 'page_trashed' : 'not_found');
	/** Every value each cell ever held on the server, by `row/prop`. */
	const held = new Map<string, Set<string>>();
	/** The rows the server ever held: each cell of one held nothing before it held a value. */
	const existed = new Set<string>();
	const hold = (row: string, prop: string, v: Value | null | undefined): void => {
		const k = `${row}/${prop}`;
		if (!held.has(k)) held.set(k, new Set([key(undefined)]));
		held.get(k)?.add(key(v));
	};
	const pending: Request[] = [];
	const words: string[][] = [];

	const ordered = (rows: Iterable<ServerRow> = standing.values()): ServerRow[] =>
		[...rows].sort((a, b) =>
			a.position === b.position ? (a.id < b.id ? -1 : 1) : a.position < b.position ? -1 : 1
		);
	const toRow = (r: ServerRow): Row => ({
		id: r.id,
		title: r.title,
		icon: null,
		position: r.position,
		createdBy: 'm',
		createdAt: 'c',
		editedBy: 'm',
		editedAt: 'e',
		number: null,
		values: new Map(r.values)
	});
	/** A key after the row `after` (unknown or null: first) among the rows but `self`, those away too: they keep their keys. */
	const keyAfter = (after: string | null, self?: string): string => {
		const rows = ordered([...standing.values(), ...away.values()]).filter((r) => r.id !== self);
		const i = after === null ? -1 : rows.findIndex((r) => r.id === after);
		return generateKeyBetween(i < 0 ? null : rows[i].position, rows[i + 1]?.position ?? null);
	};

	const apply: Record<string, (...args: never[]) => { ok: boolean; result: unknown }> = {
		read: (ids: readonly string[] | null) => ({
			ok: true,
			result: ordered()
				.filter((r) => ids === null || ids.includes(r.id))
				.map(toRow)
		}),
		setValues: (row: string, values: ReadonlyMap<string, Value | null>) => {
			const r = standing.get(row);
			if (r === undefined) return missing(row);
			for (const [p, v] of values) {
				if (v === null) r.values.delete(p);
				else r.values.set(p, v);
				hold(row, p, v);
			}
			words.push([row]);
			return { ok: true, result: toRow(r) };
		},
		setTitle: (row: string, title: string) => {
			const r = standing.get(row);
			if (r === undefined) return missing(row);
			r.title = title;
			hold(row, TITLE, title === '' ? null : { text: title });
			words.push([row]);
			return { ok: true, result: title };
		},
		create: (after: string | null, rows: readonly NewRow[]) => {
			// Sent again after another member trashed one of them: refused whole, what was typed in them handed to `refused`.
			if (rows.some((n) => away.has(n.id))) {
				for (const n of rows) givenUp.add(n.id);
				return refusal('page_trashed');
			}
			let prev = after;
			const out: Row[] = [];
			for (const n of rows) {
				let r = standing.get(n.id);
				if (r === undefined) {
					r = { id: n.id, position: keyAfter(prev), title: n.title, values: new Map(n.values) };
					standing.set(n.id, r);
					existed.add(n.id);
					for (const [p, v] of n.values) hold(n.id, p, v);
					hold(n.id, TITLE, n.title === '' ? null : { text: n.title });
				}
				prev = n.id;
				out.push(toRow(r));
			}
			words.push(rows.map((r) => r.id));
			return { ok: true, result: out };
		},
		trash: (row: string) => {
			const r = standing.get(row);
			if (r === undefined) return missing(row);
			standing.delete(row);
			away.set(row, r);
			words.push([row]);
			return { ok: true, result: undefined };
		},
		place: (row: string, after: string | null) => {
			const r = standing.get(row);
			if (r === undefined) return missing(row);
			r.position = keyAfter(after, row);
			words.push([row]);
			return { ok: true, result: r.position };
		}
	};

	const call =
		(kind: string) =>
		(...args: unknown[]): Promise<never> =>
			new Promise((resolve, reject) => {
				const req: Request = {
					kind,
					applied: false,
					ok: true,
					result: undefined,
					resolve: resolve as (v: unknown) => void,
					reject
				};
				// Applied when the server gets to it: kept with its arguments.
				(req as Request & { args: unknown[] }).args = args;
				pending.push(req);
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
		refused: () => {}
	};
	const doApply = (req: Request): void => {
		const out = apply[req.kind](...((req as Request & { args: never[] }).args as never[]));
		req.applied = true;
		req.ok = out.ok;
		req.result = out.result;
	};
	const deliver = (req: Request, lose: boolean): void => {
		pending.splice(pending.indexOf(req), 1);
		if (lose) req.reject(new TypeError('Failed to fetch'));
		else if (req.ok) req.resolve(req.result);
		else req.reject(req.result);
	};

	for (let i = 0; i < 6; i++) {
		const id = `s${i}`;
		existed.add(id);
		const position = keyAfter(ordered().at(-1)?.id ?? null);
		standing.set(id, { id, position, title: `T${i}`, values: new Map([['p1', { text: `v${i}` }]]) });
		hold(id, 'p1', { text: `v${i}` });
		hold(id, TITLE, { text: `T${i}` });
	}

	const store = new DatabaseRows(deps);
	const fields: Field[] = [
		...PROPS.map((id): Field => ({ id, name: id, type: 'text', options: [] })),
		{ id: TITLE, name: '', type: 'title', options: [] }
	];
	let before = store.unstored;
	/** Cells that left `unstored`: the value they held then, and the value shown once they left. A cell set again by the
	 * member to what is stored leaves with the value it was set to, which is the one judged. */
	const left: { cell: string; value: string; shown: string; ownSet: boolean }[] = [];
	let setCell = '';
	const check = (): void => {
		for (const [row, cells] of before) {
			for (const [prop, u] of cells) {
				if (store.unstored.get(row)?.has(prop)) continue;
				const cell = `${row}/${prop}`;
				left.push({ cell, value: key(u.value), shown: key(store.stored(row, prop)), ownSet: cell === setCell });
			}
		}
		before = store.unstored;
		setCell = '';
	};

	const bringBack = (r: ServerRow): void => {
		away.delete(r.id);
		standing.set(r.id, r);
		words.push([r.id]);
	};
	/** Another member writes in every cell of `r`. */
	const overwrite = (r: ServerRow): void => {
		for (const prop of PROPS) {
			const v = { text: `o${other++}` };
			r.values.set(prop, v);
			hold(r.id, prop, v);
		}
		words.push([r.id]);
	};
	const readOf = (): Request | undefined => pending.find((one) => one.kind === 'read');
	store.ask(null);
	let other = 0;
	for (let step = 0; step < 400; step++) {
		const roll = random();
		if (roll < 0.25) {
			const rows = store.rows;
			if (rows.length > 0) {
				const value = random() < 0.2 ? null : { text: `x${Math.floor(random() * 4)}` };
				const row = pick(rows).id;
				const field = pick(fields);
				setCell = `${row}/${field.id}`;
				store.set([{ row, field, value }], unknownRows);
			}
		} else if (roll < 0.3) {
			const after = random() < 0.3 || store.rows.length === 0 ? null : pick(store.rows).id;
			store.create(
				after,
				Array.from({ length: 1 + Math.floor(random() * 2) }, () => ({
					title: 'n',
					icon: null,
					values: new Map([['p2', { text: 'new' }]])
				}))
			);
		} else if (roll < 0.34) {
			if (store.rows.length > 1) store.place(pick(store.rows).id, random() < 0.3 ? null : pick(store.rows).id);
		} else if (roll < 0.36) {
			if (store.rows.length > 3) {
				const id = pick(store.rows).id;
				givenUp.add(id);
				store.trash(id);
			}
		} else if (roll < 0.55) {
			const fresh = pending.filter((r) => !r.applied);
			if (fresh.length > 0) {
				const req = pick(fresh);
				// Lost before it reached the server: never applied.
				if (random() < 0.05) deliver(req, true);
				else doApply(req);
			}
		} else if (roll < 0.75) {
			const done = pending.filter((r) => r.applied);
			if (done.length > 0) deliver(pick(done), random() < 0.15);
		} else if (roll < 0.85) {
			if (words.length > 0) {
				const [ids] = words.splice(Math.floor(random() * words.length), 1);
				store.ask(random() < 0.1 ? null : ids);
			}
		} else if (roll < 0.93) {
			const rows = [...standing.values()];
			const what = random();
			if (what < 0.2 && away.size > 0) bringBack(pick([...away.values()]));
			else if (rows.length > 0) {
				const r = pick(rows);
				if (what < 0.3 && rows.length > 3) {
					standing.delete(r.id);
					away.set(r.id, r);
				} else if (what < 0.4) {
					r.position = keyAfter(random() < 0.3 ? null : pick(rows).id, r.id);
				} else if (what < 0.5) {
					r.title = `O${other++}`;
					hold(r.id, TITLE, { text: r.title });
				} else {
					const prop = pick(PROPS);
					const v = { text: `o${other++}` };
					r.values.set(prop, v);
					hold(r.id, prop, v);
				}
				words.push([r.id]);
			}
		} else {
			await vi.advanceTimersByTimeAsync(Math.floor(random() * 8000));
		}
		await settle();
		check();
	}

	// Every row back, everything delivered, nothing lost any more; what was refused while its row was away, and no read
	// told of, is asked for again.
	for (let round = 0; round < 200; round++) {
		for (const r of [...away.values()]) bringBack(r);
		for (const row of store.unstored.keys()) store.retry(row);
		while (pending.length > 0 || words.length > 0) {
			// The words and the reads they bring, before the answers to what was sent: the late order of the two.
			if (random() < 0.5) {
				for (const req of pending) if (!req.applied) doApply(req);
				if (standing.size > 0) overwrite(pick([...standing.values()]));
				for (const ids of words.splice(0)) store.ask(ids);
				await settle();
				for (let read = readOf(); read !== undefined; read = readOf()) {
					if (!read.applied) doApply(read);
					deliver(read, false);
					await settle();
					check();
				}
			}
			for (const req of [...pending]) {
				if (!req.applied) doApply(req);
				deliver(req, false);
			}
			await settle();
			check();
			for (const ids of words.splice(0)) store.ask(ids);
			await settle();
			check();
		}
		if (vi.getTimerCount() === 0 && away.size === 0 && store.unstored.size === 0) break;
		await vi.advanceTimersByTimeAsync(30_000);
		await settle();
		check();
	}

	// Judged at the end: a row's creation may land after a cell of it was set back to what it is made with.
	for (const l of left) {
		const judged = l.ownSet ? l.shown : l.value;
		const row = l.cell.slice(0, l.cell.lastIndexOf('/'));
		if (givenUp.has(row)) continue;
		const ever = held.get(l.cell) ?? (existed.has(row) ? new Set([key(undefined)]) : undefined);
		expect(ever?.has(judged), `${l.cell} = ${judged} left unstored, never held`).toBe(true);
	}
	expect(store.unstored.size).toBe(0);
	expect(store.unsaved()).toBe(false);
	const want = ordered();
	expect(store.rows.map((r) => r.id)).toEqual(want.map((r) => r.id));
	for (const [i, r] of store.rows.entries()) {
		const s = want[i];
		expect(r.position).toBe(s.position);
		expect(r.title).toBe(s.title);
		expect(r.values.size, `values of ${r.id}`).toBe(s.values.size);
		for (const [p, v] of s.values) expect(sameValue(r.values.get(p), v), `${r.id}/${p}`).toBe(true);
	}
	store.destroy();
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('the rows store against a fake server', () => {
	// Mutation: any of the rules of the store broken in a way some order of answers shows: an old value put back by a
	// read, a write's answer taken whole, a lost write not sent again, a cell dropped before it was stored.
	it('ends showing what the server holds, with nothing unstored and nothing dropped that was never held', async () => {
		const seeds = [1, 2, 3, 4, Math.floor(Math.random() * 2 ** 31)];
		for (const seed of seeds) {
			try {
				await run(seed);
			} catch (error) {
				throw new Error(`seed ${seed}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
		}
	});
});
