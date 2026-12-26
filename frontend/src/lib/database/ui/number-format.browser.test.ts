/**
 * A number as money (D-053) as a member meets it in real Chromium, over the real rows' store with its calls stood in
 * for: the format chosen in the property's menu, the currencies under a heading of their own, and the amount seen in a
 * cell and in the column's calculation. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import type { RelatedPage } from '../related.svelte';
import type { RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = 'u-1';
const [r1, r2] = ['1', '2'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

function stored(id: string, title: string, values: Record<string, Value> = {}): Row {
	return {
		id,
		title,
		icon: null,
		position: `a${id.slice(-1)}`,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: Number(id.slice(-1)),
		values: new Map(Object.entries(values))
	};
}

function fakeCalls(rows: Row[]): RowsCalls {
	return {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: () => new Promise(() => {}),
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
}

function ownPage(doc: Y.Doc): RelatedPage {
	return {
		doc,
		ready: true,
		status: { kind: 'synced' } as RelatedPage['status'],
		look: {},
		onRows: null,
		unsaved: () => false,
		reconnect() {},
		destroy() {}
	};
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(DatabaseView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const cleanups: Array<() => Promise<void> | void> = [];

function mountView(doc: Y.Doc, rowsHeld: Row[]) {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () => [{ id: ID, title: 'Costs', icon: null, parent_id: null, database: true } as unknown as Page]
	}));
	const rows = new PageRows(ID, fakeCalls(rowsHeld));
	const nothing = (): never => {
		throw new Error('no other database is related');
	};
	const related = new RelatedDatabases(ID, { page: nothing, rows: nothing, own: { page: ownPage(doc), rows } });
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } }
	});
	cleanups.push(async () => {
		await unmount(app);
		container.remove();
		related.destroy();
		rows.destroy();
	});
	return { container };
}

afterEach(async () => {
	for (const drop of cleanups.splice(0)) await drop();
	vi.restoreAllMocks();
	localStorage.clear();
});

const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('a number as money', () => {
	it('is chosen in the menu under the currencies, and shown in a cell and in the sum', async () => {
		// Mutation: the currencies left out of the select or not under their heading, a currency named without its sign,
		// the choice not stored, a cell or the sum shown without the currency's sign, a whole amount given decimals or
		// one with cents shown without them.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const cost = edit.addProperty({ type: 'number', name: 'Cost' }) as string;
		const [table] = readDatabase(doc).views;
		edit.setCalc(table.id, cost, 'sum');
		const v = mountView(doc, [stored(r1, 'One', { [cost]: { number: 1200.5 } }), stored(r2, 'Two', { [cost]: { number: 300 } })]);
		const cell = (row: string): HTMLElement | null => v.container.querySelector(`[data-row="${row}"] [data-cell][data-prop="${cost}"]`);
		const sum = (): HTMLElement | null => v.container.querySelector(`.tf[data-prop="${cost}"] b`);
		await expect.poll(() => text(cell(r1))).toBe('1200.5');

		await userEvent.click(v.container.querySelector(`[role="columnheader"][data-prop="${cost}"]`) as HTMLElement);
		const format = (): HTMLSelectElement | null | undefined =>
			[...document.querySelectorAll('[data-property-menu] label')].find((l) => text(l.querySelector('.lb')) === 'Number format')?.querySelector('select');
		await expect.poll(() => format()).toBeTruthy();
		const group = format()?.querySelector('optgroup');
		expect(group?.label).toBe('Currency');
		expect([...(group?.querySelectorAll('option') ?? [])].map((o) => o.text)).toEqual([
			'Ruble (₽)',
			'Dollar ($)',
			'Euro (€)',
			'Pound (£)',
			'Yen (¥)',
			'Yuan (¥)',
			'Won (₩)',
			'Tenge (₸)',
			'Lira (₺)',
			'Rupee (₹)',
			'Franc (CHF)'
		]);
		await userEvent.selectOptions(format() as HTMLSelectElement, 'usd');
		await expect.poll(() => readDatabase(doc).properties.find((p) => p.id === cost)?.format).toBe('usd');
		await expect.poll(() => text(cell(r1))).toBe('$1,200.50');
		expect(text(cell(r2))).toBe('$300');
		expect(text(sum())).toBe('$1,500.50');
	});
});
