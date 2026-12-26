/**
 * Relations as a member meets them in real Chromium (D-055), over the real rows' store with its calls stood in for: a
 * relation of a database to itself, so its related rows are its own and no other page is joined. The picker picks and
 * makes a row, the cell shows its rows as links that open beside the page, *Relation* is made with its other side, and a
 * filter picks a related row from the picker's list. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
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
import type { Database, Filter, Row, Value } from '../types';
import type { RelatedPick } from './cell-ask';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import FilterPopover from './FilterPopover.svelte';
import { wordsOf } from './labels';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const openInPanel = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('#lib/shell/row-panel.svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('#lib/shell/row-panel.svelte')>()), openInPanel }));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HOST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER = 'u-1';
const [r1, r2, r3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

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

/** Stand-ins of the rows' calls: each value and creation recorded, none answered (they stay on their way). */
function fakeCalls(rows: Row[]) {
	const seen = { values: [] as Array<{ row: string; values: unknown }>, created: [] as unknown[] };
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: (row, values) => {
			seen.values.push({ row, values });
			return new Promise<Row>(() => {});
		},
		setTitle: async (_row, title) => title,
		create: (...args: unknown[]) => {
			seen.created.push(args);
			return new Promise(() => {});
		},
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
	return { calls, seen };
}

/** The database's own page, as the related databases read a relation to itself. */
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

const open: Array<{ app: ReturnType<typeof mount>; container: HTMLElement; rows: PageRows; related: RelatedDatabases }> = [];

function mountView(doc: Y.Doc, calls: RowsCalls, host?: string) {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () => [{ id: ID, title: 'Tasks', icon: null, parent_id: null, database: true } as unknown as Page]
	}));
	const rows = new PageRows(ID, calls);
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no other database is related');
		},
		rows: () => {
			throw new Error('no other database is related');
		},
		own: { page: ownPage(doc), rows }
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, host, today: new Date(2026, 11, 25, 12) } }
	});
	const one = { app, container, rows, related };
	open.push(one);
	return one;
}

afterEach(async () => {
	while (open.length > 0) {
		const one = open.pop();
		if (one === undefined) break;
		await unmount(one.app);
		one.container.remove();
		one.related.destroy();
		one.rows.destroy();
	}
	for (const el of document.querySelectorAll('[data-filter-host]')) el.remove();
	vi.restoreAllMocks();
	toastStub.mockReset();
	openInPanel.mockClear();
	localStorage.clear();
});

const cellOf = (container: HTMLElement, row: string, prop: string): HTMLElement =>
	container.querySelector<HTMLElement>(`[data-row="${row}"] [data-cell][data-prop="${prop}"]`) as HTMLElement;
const options = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')];
const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('a relation in a view', () => {
	it('picks a related row, makes one by its title, shows them as links, and opens one beside the page', async () => {
		// Mutation: the picker listing no rows or another database's, a press writing the whole list from before (a row
		// another member added meanwhile undone), *Create* making nothing or not choosing what it made, the cell showing
		// ids instead of titles or no link, a plain press on a link leaving the page instead of opening the row beside it.
		const doc = new Y.Doc();
		const rel = new DatabaseEdit(doc).addRelation({ target: ID, name: 'Parent' }) as string;
		const { calls, seen } = fakeCalls([stored(r1, 'Alpha'), stored(r2, 'Beta'), stored(r3, 'Gamma')]);
		const v = mountView(doc, calls);
		await expect.poll(() => cellOf(v.container, r1, rel)).toBeTruthy();

		// a press on the cell opens its editor
		await userEvent.click(cellOf(v.container, r1, rel));
		await expect.poll(() => options().map(text)).toEqual(['Alpha', 'Beta', 'Gamma']);
		expect(seen.values).toEqual([]);
		await userEvent.click(options()[1]);
		await expect.poll(() => seen.values.length).toBe(1);
		expect(v.rows.store.stored(r1, rel)).toEqual({ rows: [r2] });

		// another member's change lands while the picker stands: the next press starts from it
		v.rows.store.write([{ row: r1, prop: rel, was: { rows: [r2] }, now: { rows: [r2, r3] } }]);
		flushSync();
		await userEvent.keyboard('Delta');
		await expect.poll(() => options().map(text)).toEqual(['Create «Delta»']);
		await userEvent.click(options()[0]);
		await expect.poll(() => seen.created.length).toBe(1);
		const made = v.rows.store.rows.find((row) => row.title === 'Delta');
		expect(made).toBeDefined();
		expect(v.rows.store.stored(r1, rel)).toEqual({ rows: [r2, r3, made?.id] });
		await userEvent.keyboard('{Escape}');

		const links = (): HTMLAnchorElement[] => [...cellOf(v.container, r1, rel).querySelectorAll<HTMLAnchorElement>('a[data-related-row]')];
		await expect.poll(() => links().map(text)).toEqual(['Beta', 'Gamma', 'Delta']);
		expect(links()[0].getAttribute('href')).toBe(`/p/${r2}`);
		links()[0].click();
		expect(openInPanel).toHaveBeenCalledWith(ID, r2, { title: false });
	});

	it('opens a related row beside the page that holds the database', async () => {
		// Mutation: the row opened beside its own database, which leaves the page being read.
		const doc = new Y.Doc();
		const rel = new DatabaseEdit(doc).addRelation({ target: ID, name: 'Parent' }) as string;
		const { calls } = fakeCalls([stored(r1, 'Alpha', { [rel]: { rows: [r2] } }), stored(r2, 'Beta')]);
		const v = mountView(doc, calls, HOST);
		const link = (): HTMLAnchorElement | null => cellOf(v.container, r1, rel)?.querySelector<HTMLAnchorElement>('a[data-related-row]') ?? null;
		await expect.poll(() => text(link())).toBe('Beta');
		link()?.click();
		expect(openInPanel).toHaveBeenCalledWith(HOST, r2, { title: false });
	});

	it('makes a relation and its other side, named after the database and after this one', async () => {
		// Mutation: *Relation* not offered among the types, the databases not listed or this one not first as *This
		// database*, the relation not named after the database picked, the other side not made, made pointing at another
		// relation, or made without being asked.
		const doc = new Y.Doc();
		const { calls } = fakeCalls([stored(r1, 'Alpha')]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.container.querySelector('[aria-label="Add a property"]')).toBeTruthy();
		await userEvent.click(v.container.querySelector('[aria-label="Add a property"]') as HTMLElement);
		const relation = (): HTMLElement | undefined => options().find((one) => text(one) === 'Relation');
		await expect.poll(() => relation()).toBeTruthy();
		await userEvent.click(relation() as HTMLElement);
		await expect.poll(() => options().map(text)).toEqual(['This database']);
		await userEvent.click(options()[0]);
		const name = document.querySelector<HTMLInputElement>('[data-relation-name]') as HTMLInputElement;
		expect(name.value).toBe('Tasks');
		await userEvent.click(document.querySelector('[data-relation-other]') as HTMLElement);
		await expect.poll(() => document.querySelector<HTMLInputElement>('[data-relation-other-name]')?.value).toBe('Tasks');
		await userEvent.click(document.querySelector('[data-relation-make]') as HTMLElement);

		await expect.poll(() => readDatabase(doc).properties.length).toBe(2);
		const [made, other] = readDatabase(doc).properties;
		expect(made).toMatchObject({ type: 'relation', name: 'Tasks', target: ID });
		expect(made.mirror).toBeUndefined();
		expect(other).toMatchObject({ type: 'relation', name: 'Tasks', target: ID, mirror: made.id });
		expect(toastStub).not.toHaveBeenCalled();
	});
});

describe("a relation's filter", () => {
	it('picks a related row from the rows found by title, and says it by its title', async () => {
		// Mutation: the related rows not offered (an option list of a relation is empty), found by case, picked by its
		// title instead of its id, or the chip saying the id.
		const target = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
		const doc = new Y.Doc();
		const rel = new DatabaseEdit(doc).addRelation({ target, name: 'Project' }) as string;
		const database = readDatabase(doc);
		const rows = [stored(r1, 'Launch'), stored(r2, 'Lunch'), stored(r3, '')];
		const words = {
			...wordsOf([], new Date(2026, 11, 25, 12), 'en'),
			row: (t: string, id: string) => {
				const row = rows.find((one) => one.id === id);
				return t === target && row !== undefined ? { title: row.title, icon: null } : undefined;
			}
		};
		const related: RelatedPick = { rows: () => rows, state: () => 'ready', create: () => null, unseen: () => 0 };
		const state = new SvelteMap<string, Filter | null>([['filter', { op: 'and', items: [{ prop: rel, is: 'has' }] }]]);
		const changes: Array<Filter | null> = [];
		const host = document.createElement('div');
		host.dataset.filterHost = '';
		document.body.append(host);
		const app = mount(FilterPopover, {
			target: host,
			props: {
				get filter() {
					return state.get('filter') ?? null;
				},
				database: database as Database,
				words,
				members: [],
				related,
				onchange: (next: Filter | null) => {
					changes.push(next);
					state.set('filter', next);
				}
			}
		});
		flushSync();
		await userEvent.click(host.querySelector('button[aria-expanded]') as HTMLElement);
		const list = (): HTMLElement => host.querySelector('[data-filter-related]') as HTMLElement;
		expect([...list().querySelectorAll('[role="radio"]')].map(text)).toEqual(['Launch', 'Lunch', 'Untitled']);
		await userEvent.type(list().querySelector('input') as HTMLInputElement, 'LAUN');
		await expect.poll(() => [...list().querySelectorAll('[role="radio"]')].map(text)).toEqual(['Launch']);
		await userEvent.click(list().querySelector('[role="radio"]') as HTMLElement);
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: rel, is: 'has', value: r1 }] });
		await expect.poll(() => text(host.querySelector('button[aria-expanded]'))).toBe('Launch');
		await unmount(app);
	});
});
