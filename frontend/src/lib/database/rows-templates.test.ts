// A row made from a row template in the rows' store (D-060), against fake calls answered by hand under fake timers: it
// shows at once with the view's values and no title, goes through the store's one line of creations, and a refusal,
// a lost answer and a title typed meanwhile take the store's own ways.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { ErrorCode } from '#lib/api/generated';
import { DatabaseRows } from './rows.svelte';
import type { RowsDeps } from './rows.svelte';
import type { Fault, NewRow } from './rows-api';
import { TITLE } from './types';
import type { Field, Row, Value } from './types';
import { unknownRows } from './test-rows';

interface Call {
	kind: string;
	args: unknown[];
	done: boolean;
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

function harness() {
	const calls: Call[] = [];
	const refused: { what: string; fault: Fault; again: () => void; plain?: () => void }[] = [];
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
		createFromTemplate: call('fromTemplate'),
		trash: call('trash'),
		restore: call('restore'),
		copy: call('copy'),
		place: call('place'),
		now: () => Date.UTC(2026, 11, 26, 9),
		refused: (what, fault, again, plain) => refused.push({ what, fault, again, plain })
	};
	const store = new DatabaseRows(deps);
	const open = (kind: string): Call[] => calls.filter((c) => !c.done && c.kind === kind);
	const take = (kind: string): Call => {
		const c = open(kind)[0];
		if (c === undefined) throw new Error(`no ${kind} on its way`);
		return c;
	};
	return { store, calls, refused, open, take };
}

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

const titleField: Field = { id: TITLE, name: '', type: 'title', options: [] };
const TPL = 'tpl-1';
const status = { options: ['doing'] };

async function loaded(): Promise<ReturnType<typeof harness>> {
	const h = harness();
	h.store.ask(null);
	await answer(h.take('read'), [R('a', 'a0')]);
	return h;
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('a row made from a template', () => {
	it('shows at once with the view’s values and no title, sends them over the template’s, and stands as answered', async () => {
		const h = await loaded();
		const id = h.store.createFrom(TPL, 'a', { title: '', icon: '📄', values: new Map([['st', status]]) });
		expect(id).not.toBeNull();
		const shown = h.store.rows.find((r) => r.id === id);
		expect(shown?.values.get('st')).toEqual(status);
		expect(shown?.icon).toBe('📄');
		const c = h.take('fromTemplate');
		expect(c.args[0]).toBe('a');
		expect((c.args[1] as NewRow).id).toBe(id);
		expect([...(c.args[1] as NewRow).values]).toEqual([['st', status]]);
		expect(c.args[2]).toBe(TPL);
		expect(h.open('create')).toEqual([]);
		expect(h.store.made(id ?? '')).toBe(false);
		await answer(c, R(id ?? '', 'a1', { st: status, note: { text: 'from the template' } }, { number: 2 }));
		expect(h.store.made(id ?? '')).toBe(true);
		expect(h.store.rows.find((r) => r.id === id)?.values.get('note')).toEqual({ text: 'from the template' });
		expect(h.store.unsaved()).toBe(false);
	});

	it('writes a title typed meanwhile once it stands, never in the template’s call', async () => {
		const h = await loaded();
		const id = h.store.createFrom(TPL, null, { title: '', icon: null, values: new Map() }) ?? '';
		h.store.set([{ row: id, field: titleField, value: { text: 'Bug 1' } }], unknownRows);
		expect(h.store.rows.find((r) => r.id === id)?.title).toBe('Bug 1');
		expect(h.open('setTitle')).toEqual([]);
		await answer(h.take('fromTemplate'), R(id, 'a1'));
		const c = h.take('setTitle');
		expect(c.args).toEqual([id, 'Bug 1']);
	});

	it('sends a creation with no answer again under the same id, and holds the page unsaved meanwhile', async () => {
		const h = await loaded();
		const id = h.store.createFrom(TPL, 'a', { title: '', icon: null, values: new Map() }) ?? '';
		await fail(h.take('fromTemplate'), lost());
		expect(h.store.unsaved()).toBe(true);
		expect(h.open('fromTemplate')).toEqual([]);
		await vi.advanceTimersByTimeAsync(2000);
		const again = h.take('fromTemplate');
		expect((again.args[1] as NewRow).id).toBe(id);
		expect(again.args[2]).toBe(TPL);
		await answer(again, R(id, 'a1'));
		expect(h.store.rows.filter((r) => r.id === id)).toHaveLength(1);
		expect(h.refused).toEqual([]);
	});

	it('refused because the template is gone: said, tried again from it, or made empty only when asked', async () => {
		const h = await loaded();
		const id = h.store.createFrom(TPL, 'a', { title: '', icon: null, values: new Map([['st', status]]) }) ?? '';
		h.store.set([{ row: id, field: titleField, value: { text: 'Typed' } }], unknownRows);
		await fail(h.take('fromTemplate'), code('page_trashed'));
		expect(h.store.rows.some((r) => r.id === id)).toBe(false);
		expect(h.refused).toHaveLength(1);
		const said = h.refused[0];
		expect(said.fault).toBe('trashed');
		expect(said.plain).toBeDefined();
		expect(h.open('create')).toEqual([]);
		// *Try again*: from the template, under the same id, the title typed kept
		said.again();
		const again = h.take('fromTemplate');
		expect((again.args[1] as NewRow).id).toBe(id);
		expect(h.store.rows.find((r) => r.id === id)?.title).toBe('Typed');
		await fail(again, code('not_found'));
		// *Empty row*: the same row made with no template, what was typed with it
		h.refused[1].plain?.();
		const plain = h.take('create');
		const rows = plain.args[1] as NewRow[];
		expect(rows.map((r) => [r.id, r.title, [...r.values]])).toEqual([[id, 'Typed', [['st', status]]]]);
		expect(h.open('fromTemplate')).toEqual([]);
	});

	it('refused for another reason offers no empty row', async () => {
		const h = await loaded();
		h.store.createFrom(TPL, 'a', { title: '', icon: null, values: new Map() });
		await fail(h.take('fromTemplate'), code('database_full'));
		expect(h.refused.map((r) => [r.fault, r.plain])).toEqual([['full', undefined]]);
	});

	it('goes after the creations before it, in the store’s one line', async () => {
		const h = await loaded();
		const [plain] = h.store.create('a', [{ title: 'first', icon: null, values: new Map() }]);
		const made = h.store.createFrom(TPL, plain, { title: '', icon: null, values: new Map() }) ?? '';
		expect(h.open('fromTemplate')).toEqual([]);
		await answer(h.take('create'), [R(plain, 'a1', {}, { title: 'first' })]);
		const c = h.take('fromTemplate');
		expect(c.args[0]).toBe(plain);
		expect((c.args[1] as NewRow).id).toBe(made);
	});
});
