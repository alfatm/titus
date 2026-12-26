// The rows' store (D-052) against fake calls answered by hand, under fake timers: the order of answers above all.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { ErrorCode } from '#lib/api/generated';
import { DatabaseRows, IN_FLIGHT_MAX } from './rows.svelte';
import type { RowsDeps } from './rows.svelte';
import { unknownRows } from './test-rows';
import type { Fault } from './rows-api';
import { TITLE } from './types';
import type { Field, Row, Value } from './types';

interface Call {
	kind: string;
	args: unknown[];
	done: boolean;
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

function harness() {
	const calls: Call[] = [];
	const refused: { what: string; fault: Fault; again: () => void }[] = [];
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
		now: () => Date.UTC(2026, 11, 26, 9),
		refused: (what, fault, again) => refused.push({ what, fault, again })
	};
	const store = new DatabaseRows(deps);
	const open = (kind?: string): Call[] => calls.filter((c) => !c.done && (kind === undefined || c.kind === kind));
	const take = (kind: string): Call => {
		const c = open(kind)[0];
		if (c === undefined) throw new Error(`no ${kind} on its way`);
		return c;
	};
	return { store, calls, refused, open, take };
}

type H = ReturnType<typeof harness>;

/** Let the answers' handlers run. */
async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function answer(c: Call, value?: unknown): Promise<void> {
	c.resolve(value);
	await settle();
}

async function fail(c: Call, error: unknown): Promise<void> {
	c.reject(error);
	await settle();
}

const lost = (): Error => new TypeError('Failed to fetch');
const code = (c: ErrorCode): RpcError => new RpcError(200, [{ code: c }]);

function R(id: string, position: string, values: Record<string, Value> = {}, over: Partial<Row> = {}): Row {
	return {
		id,
		title: '',
		icon: null,
		position,
		createdBy: 'm',
		createdAt: '2026-12-01T10:00:00.000Z',
		editedBy: 'm',
		editedAt: '2026-12-01T10:00:00.000Z',
		number: null,
		values: new Map(Object.entries(values)),
		...over
	};
}

const text = (id: string): Field => ({ id, name: id, type: 'text', options: [] });
const titleField: Field = { id: TITLE, name: '', type: 'title', options: [] };
const t = (s: string): Value => ({ text: s });

async function load(h: H, rows: Row[]): Promise<void> {
	h.store.ask(null);
	await answer(h.take('read'), rows);
}

const ids = (h: H): string[] => h.store.rows.map((r) => r.id);
const cell = (h: H, row: string, prop: string): Value | undefined => h.store.rows.find((r) => r.id === row)?.values.get(prop);
const sentValues = (c: Call): [string, Value | null][] => [...(c.args[1] as Map<string, Value | null>)];

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('reads', () => {
	// Mutation: rows kept in the order answered, or ties broken otherwise than by id; `loaded` never set.
	it('shows the rows in their own order, ties by id, once the first full read is answered', async () => {
		const h = harness();
		expect(h.store.loaded).toBe(false);
		await load(h, [R('b', 'a1'), R('c', 'a0'), R('a', 'a1')]);
		expect(ids(h)).toEqual(['c', 'a', 'b']);
		expect(h.store.loaded).toBe(true);
	});

	// Mutation: a second read started while one runs, asks not joined, null not taking in ids, past 500 ids still named.
	it('reads one at a time and asks together what was asked meanwhile', async () => {
		const h = harness();
		h.store.ask(['a']);
		h.store.ask(['b']);
		h.store.ask(['c']);
		expect(h.open('read')).toHaveLength(1);
		await answer(h.take('read'), []);
		expect(h.take('read').args[0]).toEqual(['b', 'c']);
		h.store.ask(['d']);
		h.store.ask(null);
		await answer(h.take('read'), []);
		expect(h.take('read').args[0]).toBeNull();
		await answer(h.take('read'), []);
		h.store.ask(['x']);
		h.store.ask(Array.from({ length: 501 }, (_, i) => `r${i}`));
		await answer(h.take('read'), []);
		expect(h.take('read').args[0]).toBeNull();
	});

	// Mutation: a named row not answered kept; a row missing from a full answer kept.
	it('takes a named row not answered, and a row missing from a full answer, as gone', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1'), R('c', 'a2')]);
		h.store.ask(['a', 'b']);
		await answer(h.take('read'), [R('b', 'a1')]);
		expect(ids(h)).toEqual(['b', 'c']);
		h.store.ask(null);
		await answer(h.take('read'), [R('c', 'a2')]);
		expect(ids(h)).toEqual(['c']);
	});

	// Mutation: a failed read clearing the rows, no fault said, no retry, a fixed wait, the next ask waiting for the timer.
	it('keeps what shows when a read fails and tries again after 2 s doubling, at once on the next ask', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.ask(null);
		await fail(h.take('read'), lost());
		expect(ids(h)).toEqual(['a']);
		expect(h.store.readFault).toBe('unsent');
		await vi.advanceTimersByTimeAsync(1999);
		expect(h.open('read')).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await fail(h.take('read'), lost());
		await vi.advanceTimersByTimeAsync(3999);
		expect(h.open('read')).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await fail(h.take('read'), code('internal_error'));
		expect(h.store.readFault).toBe('refused');
		h.store.ask(['z']);
		expect(h.take('read').args[0]).toBeNull();
		await answer(h.take('read'), [R('a', 'a0')]);
		expect(h.store.readFault).toBeNull();
	});
});

describe('a read never puts an old value back', () => {
	// Mutation: a row written after the read began taken from that read (the old value shown again), or not read again.
	it('a read begun before a write and answered after it leaves the written value and reads the row again', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('old') })]);
		h.store.ask(['a']);
		const read = h.take('read');
		h.store.set([{ row: 'a', field: text('x'), value: t('new') }], unknownRows);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('new') }));
		await answer(read, [R('a', 'a0', { x: t('old') })]);
		expect(cell(h, 'a', 'x')).toEqual(t('new'));
		expect(h.store.unstored.size).toBe(0);
		expect(h.take('read').args[0]).toEqual(['a']);
	});

	// Mutation: a row made after a full read began dropped by that read's answer, or not read again.
	it('a full read begun before a creation does not take the new row away', async () => {
		const h = harness();
		await load(h, []);
		h.store.ask(null);
		const read = h.take('read');
		const [id] = h.store.create(null, [{ title: 'n', icon: null, values: new Map() }]);
		await answer(h.take('create'), [R(id, 'a0', {}, { title: 'n' })]);
		await answer(read, []);
		expect(ids(h)).toEqual([id]);
		expect(h.take('read').args[0]).toEqual([id]);
	});

	// Mutation: the write's answer taken whole (its older title or other values put over a newer read).
	it('merges a write answer for what it wrote, never whole', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('1'), y: t('1') }, { title: 'first' })]);
		h.store.set([{ row: 'a', field: text('x'), value: t('2') }], unknownRows);
		const write = h.take('setValues');
		h.store.ask(['a']);
		await answer(h.take('read'), [R('a', 'a0', { x: t('1'), y: t('other') }, { title: 'newer' })]);
		await answer(write, R('a', 'a0', { x: t('2'), y: t('1') }, { title: 'first', editedAt: '2026-12-26T09:00:00.000Z' }));
		const row = h.store.rows[0];
		expect(row.values.get('x')).toEqual(t('2'));
		expect(row.values.get('y')).toEqual(t('other'));
		expect(row.title).toBe('newer');
		expect(row.editedAt).toBe('2026-12-26T09:00:00.000Z');
	});

	// Mutation: a join's read answered in the middle of a write shows the old value, or the write's answer is dropped.
	it('a join in the middle of a write never shows the old value', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('old') })]);
		h.store.set([{ row: 'a', field: text('x'), value: t('new') }], unknownRows);
		const write = h.take('setValues');
		h.store.ask(null);
		await answer(h.take('read'), [R('a', 'a0', { x: t('old') })]);
		expect(cell(h, 'a', 'x')).toEqual(t('new'));
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('new'), fault: null });
		await answer(write, R('a', 'a0', { x: t('new') }));
		expect(cell(h, 'a', 'x')).toEqual(t('new'));
		expect(h.store.unstored.size).toBe(0);
	});
});

describe('writes', () => {
	// Mutation: a cell shown only once stored; cells of one row sent apart; a value set again before its turn sent twice.
	it('shows at once, sends a row waiting cells in one call, and only the last value of a cell set again', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('1') }], unknownRows);
		expect(cell(h, 'a', 'x')).toEqual(t('1'));
		const first = h.take('setValues');
		h.store.set([{ row: 'a', field: text('y'), value: t('y') }], unknownRows);
		h.store.set([{ row: 'a', field: text('z'), value: t('z1') }], unknownRows);
		h.store.set([{ row: 'a', field: text('z'), value: t('z2') }], unknownRows);
		expect(h.open('setValues')).toHaveLength(1);
		await answer(first, R('a', 'a0', { x: t('1') }));
		expect(sentValues(h.take('setValues'))).toEqual([
			['y', t('y')],
			['z', t('z2')]
		]);
	});

	// Mutation: the first answer clearing a newer value set while it was on its way, or the newer one never sent.
	it('sends a cell set again while on its way after it, and the first answer does not touch what shows', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('0') })]);
		h.store.set([{ row: 'a', field: text('x'), value: t('1') }], unknownRows);
		const first = h.take('setValues');
		h.store.set([{ row: 'a', field: text('x'), value: t('2') }], unknownRows);
		await answer(first, R('a', 'a0', { x: t('1') }));
		expect(cell(h, 'a', 'x')).toEqual(t('2'));
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('2'), fault: null });
		const second = h.take('setValues');
		expect(sentValues(second)).toEqual([['x', t('2')]]);
		await answer(second, R('a', 'a0', { x: t('2') }));
		expect(h.store.unstored.size).toBe(0);
	});

	// Mutation: a cell set back to what is stored still sent; one whose send got no answer dropped (the server may hold it).
	it('drops a cell set back to what is stored before anything of it went, and only then', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('0') }), R('b', 'a1', { x: t('0') })]);
		h.store.set([{ row: 'a', field: text('y'), value: t('busy') }], unknownRows);
		const busy = h.take('setValues');
		h.store.set([{ row: 'a', field: text('x'), value: t('1') }], unknownRows);
		h.store.set([{ row: 'a', field: text('x'), value: t('0') }], unknownRows);
		expect(h.store.unstored.get('a')?.has('x')).toBe(false);
		await answer(busy, R('a', 'a0', { x: t('0'), y: t('busy') }));
		expect(h.open('setValues')).toHaveLength(0);
		h.store.set([{ row: 'b', field: text('x'), value: t('1') }], unknownRows);
		await fail(h.take('setValues'), lost());
		h.store.set([{ row: 'b', field: text('x'), value: t('0') }], unknownRows);
		expect(h.store.unstored.get('b')?.get('x')?.value).toEqual(t('0'));
		await vi.advanceTimersByTimeAsync(2000);
		expect(sentValues(h.take('setValues'))).toEqual([['x', t('0')]]);
	});

	// Mutation: rows written one after another, or more than six requests at once.
	it('writes different rows side by side, at most six at once', async () => {
		const h = harness();
		const rows = Array.from({ length: 8 }, (_, i) => R(`r${i}`, `a${i}`));
		await load(h, rows);
		h.store.set(rows.map((r) => ({ row: r.id, field: text('x'), value: t(r.id) })), unknownRows);
		expect(h.open('setValues')).toHaveLength(IN_FLIGHT_MAX);
		await answer(h.take('setValues'), R('r0', 'a0', { x: t('r0') }));
		expect(h.open('setValues')).toHaveLength(IN_FLIGHT_MAX);
		expect(h.open('setValues').map((c) => c.args[0])).toContain('r6');
	});

	// Mutation: the title sent by setValues, beside the cells instead of after them, or its stored form not shown.
	it('sends the title by setTitle in the row line, after the cells set before it', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', {}, { title: 'old' })]);
		h.store.set([
			{ row: 'a', field: text('x'), value: t('v') },
			{ row: 'a', field: titleField, value: t('new  title') }
		], unknownRows);
		expect(h.store.rows[0].title).toBe('new  title');
		expect(h.open('setTitle')).toHaveLength(0);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('v') }));
		const title = h.take('setTitle');
		expect(title.args).toEqual(['a', 'new  title']);
		await answer(title, 'new title');
		expect(h.store.rows[0].title).toBe('new title');
		expect(h.store.unstored.size).toBe(0);
	});

	// Mutation: `set` writing through without `toStore` (a multi-select loses its unseen options), answering an unchanged
	// cell, or writing the row's own facts or the other side of a relation, which holds nothing (D-055).
	it('stores each value through toStore and answers only what changed', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { m: { options: ['o1', 'dead'] }, x: t('same') })]);
		const multi: Field = { id: 'm', name: 'm', type: 'multi_select', options: [{ id: 'o1', name: 'o1' }] };
		const made: Field = { id: 'c', name: 'c', type: 'created_at', options: [] };
		const back: Field = { id: 'b', name: 'b', type: 'relation', options: [], target: 'a', mirror: 'rel' };
		const changes = h.store.set([
			{ row: 'a', field: multi, value: null },
			{ row: 'a', field: text('x'), value: t('same') },
			{ row: 'a', field: made, value: t('x') },
			{ row: 'a', field: back, value: { rows: ['a'] } }
		], unknownRows);
		expect(changes).toEqual([{ row: 'a', prop: 'm', was: { options: ['o1', 'dead'] }, now: { options: ['dead'] } }]);
		expect(sentValues(h.take('setValues'))).toEqual([['m', { options: ['dead'] }]]);
	});

	// Mutation: an undo's writes passed through `toStore`, or `stored` answering the stored value under a typed one.
	it('writes an undo raw, and answers the value as shown', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { m: { options: ['o1', 'dead'] } })]);
		h.store.write([{ row: 'a', prop: 'm', was: { options: ['o1', 'dead'] }, now: { options: ['o1'] } }]);
		expect(h.store.stored('a', 'm')).toEqual({ options: ['o1'] });
		expect(sentValues(h.take('setValues'))).toEqual([['m', { options: ['o1'] }]]);
		expect(h.store.stored('a', TITLE)).toBeUndefined();
	});
});

describe('not stored', () => {
	// Mutation: an unsent cell dropped or not marked, sent again at a fixed wait, not at once on a join or on resend.
	it('keeps an unsent cell marked and sends it again after 2 s doubling, at once on a join and on resend', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		await fail(h.take('setValues'), lost());
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('v'), fault: 'unsent' });
		expect(cell(h, 'a', 'x')).toEqual(t('v'));
		await vi.advanceTimersByTimeAsync(1999);
		expect(h.open('setValues')).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await fail(h.take('setValues'), lost());
		await vi.advanceTimersByTimeAsync(3999);
		expect(h.open('setValues')).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await fail(h.take('setValues'), code('internal_error'));
		expect(h.store.unstored.get('a')?.get('x')?.fault).toBe('refused');
		h.store.retry('a', 'x');
		await fail(h.take('setValues'), lost());
		h.store.ask(null);
		await fail(h.take('setValues'), lost());
		h.store.resend();
		await answer(h.take('setValues'), R('a', 'a0', { x: t('v') }));
		expect(h.store.unstored.size).toBe(0);
	});

	// Mutation: a signed-out cell sent again by the timer or a join, or not on resend.
	it('keeps a cell refused for want of a session until resend', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		await fail(h.take('setValues'), code('unauthorized'));
		expect(h.store.unstored.get('a')?.get('x')?.fault).toBe('signed-out');
		await vi.advanceTimersByTimeAsync(60_000);
		h.store.ask(null);
		expect(h.open('setValues')).toHaveLength(0);
		h.store.resend();
		expect(h.open('setValues')).toHaveLength(1);
	});

	// Mutation: only the refused row held back, a creation or a *Try again* sent meanwhile, what waited not sent on resend.
	it('sends nothing of any row once refused for want of a session, until resend', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		await fail(h.take('setValues'), code('unauthorized'));
		h.store.set([{ row: 'b', field: text('x'), value: t('w') }], unknownRows);
		h.store.retry('a', 'x');
		h.store.create(null, [{ title: 'new', icon: null, values: new Map() }]);
		expect(h.open('setValues')).toHaveLength(0);
		expect(h.open('create')).toHaveLength(0);
		expect(h.store.unstored.get('b')?.get('x')?.fault).toBe('signed-out');
		h.store.resend();
		expect(h.open('setValues')).toHaveLength(2);
		expect(h.open('create')).toHaveLength(1);
	});

	// Mutation: a refused cell sent again unasked, a refusal stopping the row's other cells, typing over it keeping the mark.
	it('keeps a refused cell marked until retry or a new value, and a refusal stops no other cell', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('1') }], unknownRows);
		const first = h.take('setValues');
		h.store.set([{ row: 'a', field: text('y'), value: t('2') }], unknownRows);
		await fail(first, code('page_locked'));
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('1'), fault: 'locked' });
		const second = h.take('setValues');
		expect(sentValues(second)).toEqual([['y', t('2')]]);
		await answer(second, R('a', 'a0', { y: t('2') }));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.open('setValues')).toHaveLength(0);
		h.store.set([{ row: 'a', field: text('x'), value: t('3') }], unknownRows);
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('3'), fault: null });
		await fail(h.take('setValues'), code('page_locked'));
		h.store.retry('a');
		await answer(h.take('setValues'), R('a', 'a0', { x: t('3'), y: t('2') }));
		expect(h.store.unstored.size).toBe(0);
	});

	// Mutation: a refused batch marking every cell, or its cells never sent again one by one.
	it('sends a batch refused as invalid again one cell at a time, so only the one at fault is marked', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([
			{ row: 'a', field: text('x'), value: t('ok') },
			{ row: 'a', field: text('y'), value: t('bad') }
		], unknownRows);
		await fail(h.take('setValues'), code('value_invalid'));
		const one = h.take('setValues');
		expect(sentValues(one)).toEqual([['x', t('ok')]]);
		await answer(one, R('a', 'a0', { x: t('ok') }));
		const two = h.take('setValues');
		expect(sentValues(two)).toEqual([['y', t('bad')]]);
		await fail(two, code('value_invalid'));
		expect(h.store.unstored.get('a')).toEqual(new Map([['y', { value: t('bad'), fault: 'invalid' }]]));
		expect(h.open('setValues')).toHaveLength(0);
	});

	// Mutation: giving up keeping the typed value shown, or leaving it unstored.
	it('gives up to what is stored', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('stored') })]);
		h.store.set([{ row: 'a', field: text('x'), value: t('typed') }], unknownRows);
		await fail(h.take('setValues'), code('page_locked'));
		h.store.giveUp('a', 'x');
		expect(cell(h, 'a', 'x')).toEqual(t('stored'));
		expect(h.store.unstored.size).toBe(0);
		expect(h.store.unsaved()).toBe(false);
	});

	// Mutation: a row gone with a typed cell taken away (what was typed lost), its cells not marked, or kept after giving up.
	it('keeps a row gone with a typed cell, marked gone, until it is given up', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		await fail(h.take('setValues'), code('page_locked'));
		h.store.ask(null);
		await answer(h.take('read'), [R('b', 'a1')]);
		expect(ids(h)).toEqual(['a', 'b']);
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('v'), fault: 'gone' });
		h.store.giveUp('a');
		expect(ids(h)).toEqual(['b']);
		expect(h.store.unsaved()).toBe(false);
	});
});

describe('creation', () => {
	// Mutation: a new row shown only once made, placed outside its neighbours, its id not sent, the server's position not
	// taken.
	it('shows a new row at once between its neighbours and takes the server position', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a2')]);
		const [id] = h.store.create('a', [{ title: 'n', icon: null, values: new Map([['x', t('v')]]) }]);
		expect(ids(h)).toEqual(['a', id, 'b']);
		const made = h.store.rows[1];
		expect(made.position > 'a0' && made.position < 'a2').toBe(true);
		expect(made.values.get('x')).toEqual(t('v'));
		const c = h.take('create');
		expect(c.args[0]).toBe('a');
		expect((c.args[1] as { id: string }[]).map((r) => r.id)).toEqual([id]);
		await answer(c, [R(id, 'a1', { x: t('v') }, { title: 'n' })]);
		expect(h.store.rows[1].position).toBe('a1');
		expect(h.store.unsaved()).toBe(false);
	});

	// Mutation: creations sent side by side, past 200 rows in one request, the parts not standing after one another.
	it('sends creations one after another, in parts of 200', async () => {
		const h = harness();
		await load(h, []);
		const many = h.store.create(null, Array.from({ length: 450 }, () => ({ title: '', icon: null, values: new Map() })));
		h.store.create(null, [{ title: 'later', icon: null, values: new Map() }]);
		expect(h.open('create')).toHaveLength(1);
		const first = h.take('create');
		expect(first.args[0]).toBeNull();
		expect((first.args[1] as unknown[]).length).toBe(200);
		await answer(first, many.slice(0, 200).map((id, i) => R(id, `a${String(i).padStart(3, '0')}1`)));
		const second = h.take('create');
		expect(second.args[0]).toBe(many[199]);
		expect((second.args[1] as unknown[]).length).toBe(200);
	});

	// Mutation: a creation cut by its count of rows alone (200 long rows in one request, which the server refuses whole).
	it('cuts a creation by the server’s body limit too', async () => {
		const h = harness();
		await load(h, []);
		const long = new Map([['x', t('w'.repeat(15_000))]]);
		const many = h.store.create(null, Array.from({ length: 200 }, () => ({ title: '', icon: null, values: long })));
		const first = h.take('create');
		const sent = (first.args[1] as unknown[]).length;
		expect(sent).toBeLessThan(200);
		await answer(first, many.slice(0, sent).map((id, i) => R(id, `a${String(i).padStart(3, '0')}1`)));
		const second = h.take('create');
		expect(second.args[0]).toBe(many[sent - 1]);
	});

	// Mutation: a creation with no answer dropped, sent under new ids, or sent again at once.
	it('sends a creation with no answer again under the same ids, by the retry timing', async () => {
		const h = harness();
		await load(h, []);
		const [id] = h.store.create(null, [{ title: '', icon: null, values: new Map() }]);
		await fail(h.take('create'), lost());
		expect(ids(h)).toEqual([id]);
		expect(h.open('create')).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(2000);
		expect((h.take('create').args[1] as { id: string }[])[0].id).toBe(id);
	});

	// Mutation: a cell typed in a row not yet made sent before it is made.
	it('holds the cells of a row not yet made until it is', async () => {
		const h = harness();
		await load(h, []);
		const [id] = h.store.create(null, [{ title: '', icon: null, values: new Map() }]);
		h.store.set([{ row: id, field: text('x'), value: t('v') }], unknownRows);
		expect(h.open('setValues')).toHaveLength(0);
		await answer(h.take('create'), [R(id, 'a0')]);
		expect(h.take('setValues').args[0]).toBe(id);
	});

	// Mutation: a refused creation keeping its rows, not told, `again` losing what was typed or drawing new ids, a later
	// creation still standing after the refused row.
	it('takes refused rows away and makes them anew with what was typed meanwhile', async () => {
		const h = harness();
		await load(h, [R('z', 'a0')]);
		const [a] = h.store.create('z', [{ title: 'A', icon: null, values: new Map([['x', t('1')]]) }]);
		const [b] = h.store.create(a, [{ title: 'B', icon: null, values: new Map() }]);
		h.store.set([
			{ row: a, field: text('y'), value: t('typed') },
			{ row: a, field: titleField, value: t('A2') }
		], unknownRows);
		await fail(h.take('create'), code('database_full'));
		expect(ids(h)).toEqual(['z', b]);
		expect(h.refused.map((r) => [r.what, r.fault])).toEqual([['create', 'full']]);
		const later = h.take('create');
		expect(later.args[0]).toBe('z');
		await answer(later, [R(b, 'a1')]);
		h.refused[0].again();
		const anew = h.take('create');
		expect(anew.args[0]).toBe('z');
		const [row] = anew.args[1] as { id: string; title: string; values: Map<string, Value> }[];
		expect(row.id).toBe(a);
		expect(row.title).toBe('A2');
		expect([...row.values]).toEqual([
			['x', t('1')],
			['y', t('typed')]
		]);
		expect(ids(h)).toContain(a);
	});
});

describe('another member at the same moment', () => {
	// Mutation: a write's answer laid over a read that was answered while it was on its way, and the row not read again:
	// the other member's later value never shows, and an undo writes over it.
	it('reads a row again when a read of it was answered before our own write', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('0') })]);
		h.store.set([{ row: 'a', field: text('x'), value: t('mine') }], unknownRows);
		h.store.ask(['a']);
		await answer(h.take('read'), [R('a', 'a0', { x: t('theirs') })]);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('mine') }));
		await answer(h.take('read'), [R('a', 'a0', { x: t('theirs') })]);
		expect(cell(h, 'a', 'x')).toEqual(t('theirs'));
		expect(h.open()).toHaveLength(0);
	});

	// Mutation: a read of a row still being made skipped for good: what another member wrote in it never shows.
	it('reads a new row again when a read of it was answered before its creation', async () => {
		const h = harness();
		await load(h, []);
		const [id] = h.store.create(null, [{ title: 'n', icon: null, values: new Map() }]);
		h.store.ask([id]);
		await answer(h.take('read'), [R(id, 'a0', { x: t('theirs') }, { title: 'n' })]);
		await answer(h.take('create'), [R(id, 'a0', {}, { title: 'n' })]);
		await answer(h.take('read'), [R(id, 'a0', { x: t('theirs') }, { title: 'n' })]);
		expect(cell(h, id, 'x')).toEqual(t('theirs'));
	});

	// Mutation: what was typed in a row that left kept marked once the row is back, so it is never stored.
	it('sends what was typed in a gone row once the row is back', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		await fail(h.take('setValues'), code('page_trashed'));
		h.store.ask(['a']);
		await answer(h.take('read'), []);
		expect(h.store.unstored.get('a')?.get('x')?.fault).toBe('gone');
		h.store.ask(['a']);
		await answer(h.take('read'), [R('a', 'a0')]);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('v') }));
		expect(h.store.unsaved()).toBe(false);
		expect(cell(h, 'a', 'x')).toEqual(t('v'));
	});
});

describe('acts on whole rows', () => {
	// Mutation: a trash whose first answer was lost, or that another member made first, told as refused with the row back.
	it('takes a row already in the trash as trashed', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1')]);
		h.store.trash('a');
		await fail(h.take('trash'), lost());
		await vi.advanceTimersByTimeAsync(2000);
		await fail(h.take('trash'), code('page_trashed'));
		expect(ids(h)).toEqual(['b']);
		expect(h.refused).toEqual([]);
		expect(h.store.unsaved()).toBe(false);
	});

	// Mutation: a place sent while the row it stands after is not made yet, which the server refuses.
	it('waits with a place until the row it stands after is made, and follows it when that is refused', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1')]);
		const [made] = h.store.create('b', [{ title: '', icon: null, values: new Map() }]);
		h.store.place('a', made);
		expect(ids(h)).toEqual(['b', made, 'a']);
		expect(h.open('place')).toHaveLength(0);
		await fail(h.take('create'), code('database_full'));
		expect(h.take('place').args).toEqual(['a', 'b']);
	});

	// Mutation: a row trashed before its creation was refused offered to be made again.
	it('does not offer again a new row trashed meanwhile', async () => {
		const h = harness();
		await load(h, []);
		const [made] = h.store.create(null, [{ title: '', icon: null, values: new Map() }]);
		h.store.trash(made);
		await fail(h.take('create'), code('database_full'));
		expect(h.refused).toEqual([]);
		expect(h.store.unsaved()).toBe(false);
	});

	// Mutation: a trash sent before a cell typed earlier, the row shown until trashed, a refused trash leaving it hidden
	// or untold.
	it('trashes after the cells typed before, hides at once, and brings the row back when refused', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		h.store.trash('a');
		expect(ids(h)).toEqual(['b']);
		expect(h.open('trash')).toHaveLength(0);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('v') }));
		await fail(h.take('trash'), code('page_locked'));
		expect(ids(h)).toEqual(['a', 'b']);
		expect(h.refused.map((r) => [r.what, r.fault])).toEqual([['trash', 'locked']]);
		h.refused[0].again();
		await answer(h.take('trash'));
		expect(ids(h)).toEqual(['b']);
		expect(h.store.unsaved()).toBe(false);
	});

	// Mutation: the wait kept at its longest after an outage is over.
	it('waits 2 s again after a write was stored', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('1') }], unknownRows);
		await fail(h.take('setValues'), lost());
		await vi.advanceTimersByTimeAsync(2000);
		await fail(h.take('setValues'), lost());
		await vi.advanceTimersByTimeAsync(4000);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('1') }));
		h.store.set([{ row: 'a', field: text('x'), value: t('2') }], unknownRows);
		await fail(h.take('setValues'), lost());
		await vi.advanceTimersByTimeAsync(2000);
		expect(h.open('setValues')).toHaveLength(1);
	});

	// Mutation: a trash keeping the row's refused cells, a trash with no answer dropped instead of sent again.
	it('gives up refused cells of a trashed row, and sends a trash with no answer again', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		await fail(h.take('setValues'), code('page_locked'));
		h.store.trash('a');
		expect(h.store.unstored.size).toBe(0);
		await fail(h.take('trash'), lost());
		expect(ids(h)).toEqual([]);
		await vi.advanceTimersByTimeAsync(2000);
		await answer(h.take('trash'));
		h.store.restore('a');
		expect(ids(h)).toEqual(['a']);
		await fail(h.take('restore'), code('internal_error'));
		expect(ids(h)).toEqual([]);
		expect(h.refused.map((r) => r.what)).toEqual(['restore']);
	});

	// Mutation: a place shown only once answered, the server's position not taken, a refused place leaving the row moved.
	it('moves a row at once and back when refused', async () => {
		const h = harness();
		await load(h, [R('a', 'a0'), R('b', 'a1'), R('c', 'a2')]);
		h.store.place('c', null);
		expect(ids(h)).toEqual(['c', 'a', 'b']);
		const p = h.take('place');
		expect(p.args).toEqual(['c', null]);
		await answer(p, 'Zz');
		expect(h.store.rows[0].position).toBe('Zz');
		h.store.place('a', 'b');
		expect(ids(h)).toEqual(['c', 'b', 'a']);
		await fail(h.take('place'), code('internal_error'));
		expect(ids(h)).toEqual(['c', 'a', 'b']);
		expect(h.refused.map((r) => [r.what, r.fault])).toEqual([['place', 'refused']]);
	});

	// Mutation: a copy sent before a cell typed earlier, sent again unasked after no answer, or its refusal untold.
	it('copies after the cells typed before, and never sends a copy again unasked', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		const copied = h.store.copy('a');
		expect(h.open('copy')).toHaveLength(0);
		await answer(h.take('setValues'), R('a', 'a0', { x: t('v') }));
		await answer(h.take('copy'), 'c1');
		expect(await copied).toBe('c1');
		const lostCopy = h.store.copy('a');
		await fail(h.take('copy'), lost());
		expect(await lostCopy).toBeNull();
		expect(h.refused.map((r) => [r.what, r.fault])).toEqual([['copy', 'unsent']]);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.open('copy')).toHaveLength(0);
		expect(h.store.unsaved()).toBe(false);
	});
});

describe('the store as a whole', () => {
	// Mutation: an answer or a timer applied after destroy.
	it('applies no answer and keeps no timer after destroy', async () => {
		const h = harness();
		await load(h, [R('a', 'a0', { x: t('0') })]);
		h.store.set([{ row: 'a', field: text('x'), value: t('1') }], unknownRows);
		const write = h.take('setValues');
		h.store.ask(null);
		const read = h.take('read');
		h.store.destroy();
		await fail(write, lost());
		await fail(read, lost());
		expect(vi.getTimerCount()).toBe(0);
		expect(h.store.unstored.get('a')?.get('x')).toEqual({ value: t('1'), fault: null });
		expect(h.store.readFault).toBeNull();
	});

	// Mutation: whoever waits for a copy left waiting for good once the page is left.
	it('answers a copy asked for with none after destroy', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		const copy = h.store.copy('a');
		h.store.destroy();
		await expect(copy).resolves.toBeNull();
	});

	// Mutation: rows rebuilt on every change (the table redrawing them all), or the order sorted again for one cell.
	it('keeps unchanged rows the same objects, and one cell change over 10 000 rows sorts nothing', async () => {
		const h = harness();
		const many = Array.from({ length: 10_000 }, (_, i) => {
			const n = String(i).padStart(5, '0');
			return R(`r${n}`, `a${n}1`);
		});
		await load(h, many);
		const before = h.store.rows;
		const sort = vi.spyOn(Array.prototype, 'sort');
		const started = performance.now();
		h.store.set([{ row: 'r05000', field: text('x'), value: t('v') }], unknownRows);
		const took = performance.now() - started;
		sort.mockRestore();
		expect(sort).not.toHaveBeenCalled();
		expect(took).toBeLessThan(500);
		const after = h.store.rows;
		expect(after[4999]).toBe(before[4999]);
		expect(after[5001]).toBe(before[5001]);
		expect(after[5000]).not.toBe(before[5000]);
		h.store.ask(['r00001']);
		await answer(h.take('read'), [R('r00001', 'a000011')]);
		expect(h.store.rows[1]).toBe(before[1]);
	});

	// Mutation: a failed request left without a handler (an unhandled rejection).
	it('lets no failure escape as an unhandled rejection', async () => {
		const seen: unknown[] = [];
		const listener = (e: unknown): void => {
			seen.push(e);
		};
		// The node process: the client types know no `process`.
		type On = (event: string, listener: (reason: unknown) => void) => void;
		const node = (globalThis as unknown as { process: { on: On; off: On } }).process;
		node.on('unhandledRejection', listener);
		try {
			const h = harness();
			await load(h, [R('a', 'a0')]);
			h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
			await fail(h.take('setValues'), new Error('boom'));
			h.store.place('a', null);
			await fail(h.take('place'), new Error('boom'));
			void h.store.copy('a');
			await fail(h.take('copy'), new Error('boom'));
			h.store.create(null, [{ title: '', icon: null, values: new Map() }]);
			await fail(h.take('create'), new Error('boom'));
			h.store.ask(null);
			await fail(h.take('read'), new Error('boom'));
			await vi.advanceTimersByTimeAsync(0);
			vi.useRealTimers();
			await new Promise((r) => setTimeout(r, 0));
		} finally {
			node.off('unhandledRejection', listener);
		}
		expect(seen).toEqual([]);
	});

	// Mutation: `unsaved` blind to a cell on its way, a refused one, or an act not answered.
	it('holds as unsaved any cell not stored and any act not answered', async () => {
		const h = harness();
		await load(h, [R('a', 'a0')]);
		expect(h.store.unsaved()).toBe(false);
		h.store.set([{ row: 'a', field: text('x'), value: t('v') }], unknownRows);
		expect(h.store.unsaved()).toBe(true);
		await fail(h.take('setValues'), code('page_locked'));
		expect(h.store.unsaved()).toBe(true);
		h.store.giveUp('a');
		h.store.place('a', null);
		expect(h.store.unsaved()).toBe(true);
		await answer(h.take('place'), 'Zz');
		expect(h.store.unsaved()).toBe(false);
	});
});
