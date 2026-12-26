/**
 * Templates of a database's rows in the view (D-060), in real Chromium over the real rows' store with its calls and the
 * templates' calls stood in for: the list beside *New*, a template set as default and used by *New* and the table's
 * *+ New*, *Empty row*, *Save as template* in a row's ⋯, a template gone said with *Empty row*. Each test names the
 * mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { Page } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import type { MenuItemData } from '#lib/ui/menu';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import { readRowTemplate } from '../row-templates';
import type { NewRow, RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const openInPanel = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('#lib/shell/row-panel.svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('#lib/shell/row-panel.svelte')>()), openInPanel }));

const ID = '11111111-1111-4111-8111-1111111111db';
const MEMBER = 'u-1';
const BUG = '11111111-1111-4111-8111-1111111111b1';
const IDEA = '11111111-1111-4111-8111-1111111111b2';

function stored(id: string, title: string, values: Record<string, Value> = {}): Row {
	return {
		id,
		title,
		icon: null,
		position: `a${id}`,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: null,
		values: new Map(Object.entries(values))
	};
}

function template(id: string, title: string): Page {
	return {
		id,
		position: 'a0',
		title,
		icon: null,
		template: true,
		template_of: ID,
		database: false,
		created_by: { id: MEMBER, name: 'U' },
		created_at: '2026-12-26T00:00:00.000Z',
		edited_by: { id: MEMBER, name: 'U' },
		edited_at: '2026-12-26T00:00:00.000Z'
	};
}

/** Stand-ins of the rows' calls, each creation recorded; `fromTemplate` answers as `answer` says. */
function fakeCalls(rows: Row[], answer: (row: NewRow, template: string) => Promise<Row> = async (row) => stored(row.id, '')) {
	const seen = { created: [] as NewRow[], fromTemplate: [] as Array<{ row: NewRow; template: string; after: string | null }> };
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: async (_after, made) => {
			seen.created.push(...made);
			return made.map((one) => stored(one.id, one.title));
		},
		createFromTemplate: async (after, row, tpl) => {
			seen.fromTemplate.push({ row, template: tpl, after });
			return answer(row, tpl);
		},
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
	return { calls, seen };
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(DatabaseView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

interface Mounted {
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	rows: PageRows;
}

const open: Mounted[] = [];

/** The view over `doc`, its templates those `templates` holds when asked. */
function mountView(doc: Y.Doc, calls: RowsCalls, templates: Page[], more: { locked?: boolean } = {}): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.databasesservice.rowTemplates, 'queryOptions').mockImplementation((input) => ({
		queryKey: api.databasesservice.rowTemplates.queryKey(input),
		queryFn: async () => templates.map((one) => ({ ...one }))
	}));
	const rows = new PageRows(ID, calls);
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no related page');
		},
		rows: () => {
			throw new Error('no related rows');
		}
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12), ...more } }
	});
	const one = { app, container, rows };
	open.push(one);
	return one;
}

/** *Tasks*: a select *Kind* with *Bug*. */
function tasks() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	return { doc, edit, kind, bug };
}

const shownRows = (v: Mounted): string[] => [...v.container.querySelectorAll<HTMLElement>('[role="row"][data-row]')].map((el) => el.dataset.row ?? '');
const list = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-row-templates]');
const listed = (): string[] => [...(list()?.querySelectorAll<HTMLElement>('[data-template-pick]') ?? [])].map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());

function openList(v: Mounted): void {
	v.container.querySelector<HTMLButtonElement>('[data-new-more]')?.click();
	flushSync();
}

/** The row's menu, as a right press on its first cell opens it. */
function rowMenu(v: Mounted, row: string): void {
	v.container.querySelector(`[role="row"][data-row="${row}"] [data-cell]`)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
	flushSync();
}

function key(el: Element, k: string): void {
	el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
	flushSync();
}

/** The menu's row labelled `label`, once the menu shows it. */
async function menuRow(label: string): Promise<MenuItemData> {
	await expect.poll(() => menuState.entries.some((e) => 'label' in e && e.label === label)).toBe(true);
	return menuState.entries.find((e) => 'label' in e && e.label === label) as MenuItemData;
}

afterEach(async () => {
	closeMenu();
	while (open.length > 0) {
		const one = open.pop() as Mounted;
		await unmount(one.app);
		one.container.remove();
		one.rows.destroy();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
	openInPanel.mockClear();
	localStorage.clear();
});

describe('the list beside New', () => {
	it('lists the templates with the default marked, walks by the arrows, and says so when there are none', async () => {
		// Mutation: the list not read when it opens, *Default* on every template or on none, ↓ not moving or not wrapping,
		// offidia's sentence missing for none, *New template* offered on a locked database.
		const t = tasks();
		t.edit.setRowTemplate(IDEA);
		const { calls } = fakeCalls([stored('r1', 'One')]);
		const v = mountView(t.doc, calls, [template(BUG, 'Bug report'), template(IDEA, 'Idea')]);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		openList(v);
		await expect.poll(() => listed()).toEqual(['Bug report', `Idea ${m.db_tpl_default()}`]);
		expect(list()?.querySelectorAll('[data-template-default]')).toHaveLength(1);
		expect(list()?.querySelector('[data-template-new]')).not.toBeNull();
		const items = [...(list()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
		await expect.poll(() => document.activeElement).toBe(items[0]);
		key(items[0], 'ArrowDown');
		expect(document.activeElement).toBe(items[1]);
		key(items[1], 'ArrowUp');
		key(items[0], 'ArrowUp');
		expect(document.activeElement).toBe(items.at(-1));

		await unmount(v.app);
		open.pop();
		v.container.remove();
		v.rows.destroy();
		const none = mountView(tasks().doc, fakeCalls([]).calls, [], { locked: true });
		openList(none);
		await expect.poll(() => list()?.querySelector('[data-row-templates-none]')?.textContent).toBe(m.db_tpl_none());
		expect(list()?.querySelector('[data-template-new]')).toBeNull();
		expect(list()?.querySelector('[data-template-empty]')).not.toBeNull();
	});

	it('sets a template as default from its ⋯, and New and the table’s + New then start from it with the view’s values', async () => {
		// Mutation: *Set as default* not written into the database's document, *New* or *+ New* making an empty row while
		// a default stands, the filter's value not sent with it, Ctrl+Z not taking the default back.
		const t = tasks();
		const { calls, seen } = fakeCalls([stored('r1', 'One')]);
		const v = mountView(t.doc, calls, [template(BUG, 'Bug report')]);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		openList(v);
		await expect.poll(() => listed()).toEqual(['Bug report']);
		list()?.querySelector<HTMLButtonElement>(`[data-template-more="${BUG}"]`)?.click();
		flushSync();
		(await menuRow(m.db_tpl_set_default())).action?.();
		expect(readRowTemplate(t.doc)).toBe(BUG);

		// a filter on *Kind* is *Bug*: a row made here starts with it
		t.edit.saveFilters(readDatabase(t.doc).views[0]?.id ?? '', { op: 'and', items: [{ prop: t.kind, is: 'is', value: t.bug }] }, []);
		v.container.querySelector<HTMLButtonElement>('[data-new]')?.click();
		await expect.poll(() => seen.fromTemplate.length).toBe(1);
		expect(seen.fromTemplate[0].template).toBe(BUG);
		expect([...seen.fromTemplate[0].row.values]).toEqual([[t.kind, { options: [t.bug] }]]);
		expect(seen.created).toEqual([]);

		// the new row's title is being typed: left as it is
		await expect.poll(() => document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement).toBe(true);
		key(document.activeElement as Element, 'Escape');
		v.container.querySelector<HTMLButtonElement>('[data-line] button.add')?.click();
		await expect.poll(() => seen.fromTemplate.length).toBe(2);
		expect(seen.created).toEqual([]);

		// Ctrl+Z in the view takes the default back, the filter saved after it first
		v.container.querySelector('.db')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
		v.container.querySelector('.db')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
		await expect.poll(() => readRowTemplate(t.doc)).toBeNull();
	});

	it('makes an empty row from Empty row though a default stands, and a template’s row from a pick', async () => {
		// Mutation: *Empty row* using the default, a pick making the default's row instead of the one picked.
		const t = tasks();
		t.edit.setRowTemplate(BUG);
		const { calls, seen } = fakeCalls([]);
		const v = mountView(t.doc, calls, [template(BUG, 'Bug report'), template(IDEA, 'Idea')]);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		openList(v);
		await expect.poll(() => listed().length).toBe(2);
		list()?.querySelector<HTMLButtonElement>('[data-template-empty]')?.click();
		await expect.poll(() => seen.created.length).toBe(1);
		expect(seen.fromTemplate).toEqual([]);
		expect(list()).toBeNull();

		openList(v);
		await expect.poll(() => listed().length).toBe(2);
		list()?.querySelector<HTMLButtonElement>(`[data-template-pick="${IDEA}"]`)?.click();
		await expect.poll(() => seen.fromTemplate.map((one) => one.template)).toEqual([IDEA]);
	});

	it('says a template gone, tries it again, and makes the row empty only when asked', async () => {
		// Mutation: a row made empty unasked when its template is gone, the line saying the row's own fault, *Empty row*
		// missing from it or sending the template again.
		const t = tasks();
		t.edit.setRowTemplate(BUG);
		const { calls, seen } = fakeCalls([], async () => {
			throw new RpcError(200, [{ code: 'page_trashed' }]);
		});
		const v = mountView(t.doc, calls, [template(BUG, 'Bug report')]);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		v.container.querySelector<HTMLButtonElement>('[data-new]')?.click();
		await expect.poll(() => v.container.querySelector('[data-refused] span')?.textContent).toBe(m.db_tpl_gone());
		expect(seen.created).toEqual([]);
		expect(v.rows.unsaved()).toBe(true);
		v.container.querySelector<HTMLButtonElement>('[data-refused] button')?.click();
		await expect.poll(() => seen.fromTemplate.length).toBe(2);
		await expect.poll(() => v.container.querySelector('[data-refused-plain]')).not.toBeNull();
		v.container.querySelector<HTMLButtonElement>('[data-refused-plain]')?.click();
		await expect.poll(() => seen.created.length).toBe(1);
		expect(seen.created[0].id).toBe(seen.fromTemplate[0].row.id);
		await expect.poll(() => v.rows.unsaved()).toBe(false);
	});
});

describe('Save as template', () => {
	it('is in a row’s ⋯ and makes a template of the row, and is not offered on a locked database', async () => {
		// Mutation: the entry missing, the template made empty instead of from the row, or offered under the lock.
		const made = vi.spyOn(api.databasesservice.createRowTemplate, 'call').mockImplementation(async (input) => template(input.id, 'One'));
		const t = tasks();
		const { calls } = fakeCalls([stored('r1', 'One')]);
		const v = mountView(t.doc, calls, []);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		rowMenu(v, 'r1');
		(await menuRow(m.tpl_save_as())).action?.();
		await expect.poll(() => made.mock.calls.length).toBe(1);
		expect(made.mock.calls[0][0]).toMatchObject({ database_id: ID, from: 'r1' });
		await expect.poll(() => toastStub.mock.calls.map(([text]) => text)).toContain(m.db_tpl_saved({ name: 'One' }));
		closeMenu();

		await unmount(v.app);
		open.pop();
		v.container.remove();
		v.rows.destroy();
		const locked = mountView(tasks().doc, fakeCalls([stored('r1', 'One')]).calls, [], { locked: true });
		await expect.poll(() => shownRows(locked)).toEqual(['r1']);
		rowMenu(locked, 'r1');
		await menuRow(m.tree_duplicate());
		expect(menuState.entries.some((e) => 'label' in e && e.label === m.tpl_save_as())).toBe(false);
	});
});
