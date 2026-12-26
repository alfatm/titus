/**
 * Automations in real Chromium (D-069), over the real rows' store with its calls stood in for: one made from the bar
 * and acting on a cell in the same step of Ctrl+Z, and not on that undo; on a card dragged into another group; on a row
 * made by *New*; the list's fault in words and its delete with *Undo*. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { readAutomations } from '../automations';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import type { NewRow, RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const ID = 'db-1';
const MEMBER = '00000000-0000-4000-8000-0000000000aa';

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

/** Stand-ins of the rows' calls; what is made is recorded. Values sent are never answered: they show as typed. */
function fakeCalls(rows: Row[]) {
	const created: NewRow[] = [];
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: async (_after, made) => {
			created.push(...made);
			return made.map((one) => ({ ...stored(one.id, one.title), values: new Map(one.values) }));
		},
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
	return { calls, created };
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

function mountView(doc: Y.Doc, calls: RowsCalls): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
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
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } }
	});
	const one = { app, container, rows };
	open.push(one);
	return one;
}

/** *Tasks*: a checkbox *Done*, a select *Kind* with *Bug* and *Feature*, a text *Notes*. */
function tasks() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	const feature = edit.addOption(kind, 'Feature') as string;
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const view = readDatabase(doc).views[0].id;
	return { doc, edit, done, kind, bug, feature, notes, view };
}

const shownRows = (v: Mounted): string[] => [...v.container.querySelectorAll<HTMLElement>('[role="row"][data-row]')].map((el) => el.dataset.row ?? '');
const valueOf = (v: Mounted, row: string, prop: string): Value | undefined => v.rows.store.stored(row, prop);
const menu = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-automations]');

function key(el: Element, k: string, more: KeyboardEventInit = {}): void {
	el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
	flushSync();
}

function choose(select: HTMLSelectElement | null | undefined, value: string): void {
	if (select === null || select === undefined) throw new Error('no select');
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
	flushSync();
}

const toasts = (): Array<{ text: string; action?: { label: string; run: () => void } }> =>
	toastStub.mock.calls.map(([text, options]) => ({ text: text as string, action: (options as { action?: { label: string; run: () => void } } | undefined)?.action }));

/** Pick option `name` of the select cell `prop` of `row` in the table. */
async function pickCell(v: Mounted, row: string, prop: string, name: string): Promise<void> {
	const cell = v.container.querySelector<HTMLElement>(`[data-row="${row}"] [data-cell][data-prop="${prop}"]`) as HTMLElement;
	cell.focus();
	key(cell, 'Enter');
	const option = (): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')].find((o) => o.textContent?.includes(name));
	await expect.poll(option).toBeDefined();
	option()?.click();
	flushSync();
}

afterEach(async () => {
	while (open.length > 0) {
		const one = open.pop() as Mounted;
		await unmount(one.app);
		one.container.remove();
		one.rows.destroy();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
	localStorage.clear();
});

describe('automations', () => {
	it('go back from one to the list, the focus on it, and open again with its name', async () => {
		// Mutation: the name field read once it is gone, which stops the menu at the first step back.
		const t = tasks();
		t.edit.addAutomation('First', t.done, { value: { check: true } });
		const { calls } = fakeCalls([stored('r1', 'One')]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		(v.container.querySelector('[data-automations-open]') as HTMLButtonElement).click();
		await expect.poll(menu).not.toBeNull();
		(menu()?.querySelector('[data-auto-new]') as HTMLButtonElement).click();
		await expect.poll(() => menu()?.querySelector('[data-auto-name]')).not.toBeNull();
		(menu()?.querySelector('[data-auto-back]') as HTMLButtonElement).click();
		await expect.poll(() => menu()?.querySelectorAll('[data-automation]').length).toBe(2);
		await expect.poll(() => document.activeElement?.closest('[data-automation]')).not.toBeNull();
		const first = [...(menu()?.querySelectorAll<HTMLElement>('[data-automation]') ?? [])].find((el) => el.textContent?.includes('First'));
		first?.querySelector<HTMLButtonElement>('button')?.click();
		await expect.poll(() => menu()?.querySelector<HTMLInputElement>('[data-auto-name]')?.value).toBe('First');
	});

	it('are made from the bar, act on a cell in the same step of Ctrl+Z, and not on that undo', async () => {
		// Mutation: the bar's button missing or not counting those that act, the editor's choices not written, the
		// automation's write sent apart from the cell (its own undo step), or an undo setting the automations off again.
		const t = tasks();
		const { calls } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two')]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2']);
		const button = v.container.querySelector<HTMLButtonElement>('[data-automations-open]') as HTMLButtonElement;
		expect(button.getAttribute('aria-label')).toBe(m.db_auto_title());
		button.click();
		await expect.poll(menu).not.toBeNull();
		expect(menu()?.textContent).toContain(m.db_auto_empty());
		(menu()?.querySelector('[data-auto-new]') as HTMLButtonElement).click();
		await expect.poll(() => menu()?.querySelector('[data-auto-name]')).not.toBeNull();
		await expect.poll(() => document.activeElement?.hasAttribute('data-auto-name')).toBe(true);
		const name = menu()?.querySelector<HTMLInputElement>('[data-auto-name]') as HTMLInputElement;
		name.value = 'Bugs are done';
		name.dispatchEvent(new Event('input', { bubbles: true }));
		key(name, 'Enter');
		choose(menu()?.querySelector<HTMLSelectElement>('[data-auto-when]'), 'edited');
		choose(menu()?.querySelector<HTMLSelectElement>('[data-auto-when-prop]'), t.kind);
		await expect.poll(() => menu()?.querySelector('[data-auto-when-to]')).not.toBeNull();
		choose(menu()?.querySelector<HTMLSelectElement>('[data-auto-when-to]'), t.bug);
		(menu()?.querySelector('[data-auto-add-set]') as HTMLButtonElement).click();
		flushSync();
		// the first set is *Done* ticked; the one added sets *Kind*, turned to *Notes* and its value typed
		choose(menu()?.querySelector<HTMLSelectElement>(`[data-auto-set="${t.kind}"] [data-auto-set-prop]`), t.notes);
		await expect.poll(() => menu()?.querySelector(`[data-auto-set="${t.notes}"] [data-auto-set-mode]`)).not.toBeNull();
		choose(menu()?.querySelector<HTMLSelectElement>(`[data-auto-set="${t.notes}"] [data-auto-set-mode]`), 'value');
		const field = async (): Promise<HTMLInputElement | null> => document.querySelector<HTMLInputElement>('[data-cell-input] .cf');
		await expect.poll(field).not.toBeNull();
		const input = (await field()) as HTMLInputElement;
		// the value's editor stands over its button, though it is drawn inside the menu
		const over = (input.closest('[data-cell-input]') as HTMLElement).getBoundingClientRect();
		const under = (menu()?.querySelector(`[data-auto-set="${t.notes}"] [data-auto-value]`) as HTMLElement).getBoundingClientRect();
		expect([Math.round(over.left - under.left), Math.round(over.top - under.top)]).toEqual([0, 0]);
		input.value = 'triaged';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		key(input, 'Enter');
		const [auto] = readAutomations(t.doc, readDatabase(t.doc));
		await expect.poll(() => readAutomations(t.doc, readDatabase(t.doc))[0]?.sets.length).toBe(2);
		expect(readAutomations(t.doc, readDatabase(t.doc))[0]).toMatchObject({
			name: 'Bugs are done',
			on: { prop: t.kind, to: t.bug },
			fault: null,
			sets: [
				{ prop: t.done, to: { value: { check: true } } },
				{ prop: t.notes, to: { value: { text: 'triaged' } } }
			]
		});
		expect(auto.id).toBeTruthy();
		// the menu still stands after the value's editor closed
		expect(menu()).not.toBeNull();
		key(menu() as HTMLElement, 'Escape');
		await expect.poll(menu).toBeNull();
		await expect.poll(() => button.getAttribute('aria-label')).toBe(m.db_auto_title_n({ n: 1 }));

		await pickCell(v, 'r1', t.kind, 'Bug');
		await expect.poll(() => valueOf(v, 'r1', t.kind)).toEqual({ options: [t.bug] });
		expect(valueOf(v, 'r1', t.done)).toEqual({ check: true });
		expect(valueOf(v, 'r1', t.notes)).toEqual({ text: 'triaged' });
		expect(valueOf(v, 'r2', t.done)).toBeUndefined();

		key(v.container.querySelector('.db') as Element, 'Escape');
		key(v.container.querySelector('.db') as Element, 'z', { ctrlKey: true });
		await expect.poll(() => valueOf(v, 'r1', t.kind)).toBeUndefined();
		expect(valueOf(v, 'r1', t.done)).toBeUndefined();
		expect(valueOf(v, 'r1', t.notes)).toBeUndefined();
	});

	it('act on a card dragged into another group of a board', async () => {
		// Mutation: a drop's value written past the automations (straight into the store), so the card's move sets
		// nothing off.
		const t = tasks();
		t.edit.setKind(t.view, 'board');
		t.edit.setGroup(t.view, t.kind);
		const a = t.edit.addAutomation('Feature', t.done, { value: { check: true } }) as string;
		t.edit.setTrigger(a, { prop: t.kind, to: t.feature });
		const { calls } = fakeCalls([stored('r1', 'One', { [t.kind]: { options: [t.bug] } })]);
		const v = mountView(t.doc, calls);
		const card = (): HTMLElement | null => v.container.querySelector<HTMLElement>('[data-board-card][data-row="r1"]');
		await expect.poll(card).not.toBeNull();
		const target = v.container.querySelector<HTMLElement>(`[data-col="${t.feature}"]`) as HTMLElement;
		const pointer = (type: string, x: number, y: number, at: EventTarget = window): boolean =>
			at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
		const from = (card() as HTMLElement).getBoundingClientRect();
		const to = target.getBoundingClientRect();
		pointer('pointerdown', from.left + 20, from.top + 10, card() as HTMLElement);
		pointer('pointermove', from.left + 30, from.top + 20);
		pointer('pointermove', to.left + to.width / 2, to.top + 40);
		flushSync();
		pointer('pointerup', to.left + to.width / 2, to.top + 40);
		flushSync();
		await expect.poll(() => valueOf(v, 'r1', t.kind)).toEqual({ options: [t.feature] });
		expect(valueOf(v, 'r1', t.done)).toEqual({ check: true });
	});

	it('set the values a row is made with by *New*, over the filter’s', async () => {
		// Mutation: a row added made without what its automations set, or the filter's value standing over theirs.
		const t = tasks();
		t.edit.addAutomation('New', t.kind, { value: { options: [t.feature] } });
		t.edit.saveFilters(t.view, { op: 'and', items: [{ prop: t.kind, is: 'is', value: t.bug }] }, []);
		const { calls, created } = fakeCalls([]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => v.container.querySelector('[data-new]')).not.toBeNull();
		(v.container.querySelector('[data-new]') as HTMLButtonElement).click();
		await expect.poll(() => created.length).toBe(1);
		expect(created[0].values.get(t.kind)).toEqual({ options: [t.feature] });
	});

	it('say a fault in words in the list, and a delete says so with *Undo*', async () => {
		// Mutation: an automation at fault dropped from the list or shown as acting, the count counting it, a delete
		// with no *Undo*, or *Undo* not bringing it back.
		const t = tasks();
		const a = t.edit.addAutomation('Notes', t.notes, { value: { text: 'x' } }) as string;
		t.edit.setTrigger(a, { prop: t.done });
		t.edit.setType(t.notes, 'number');
		const { calls } = fakeCalls([stored('r1', 'One')]);
		const v = mountView(t.doc, calls);
		const button = (): HTMLButtonElement => v.container.querySelector<HTMLButtonElement>('[data-automations-open]') as HTMLButtonElement;
		await expect.poll(() => button()?.getAttribute('aria-label')).toBe(m.db_auto_title());
		button().click();
		await expect.poll(menu).not.toBeNull();
		const item = (): HTMLElement | null => menu()?.querySelector<HTMLElement>(`[data-automation="${a}"]`) ?? null;
		expect(item()?.querySelector('[data-auto-fault]')?.textContent).toBe(m.db_auto_fault_retyped({ name: 'Notes' }));
		(item()?.querySelector('[data-auto-delete]') as HTMLButtonElement).click();
		await expect.poll(item).toBeNull();
		expect(toasts().map((one) => one.text)).toEqual([m.db_deleted({ name: 'Notes' })]);
		toasts()[0].action?.run();
		await expect.poll(item).not.toBeNull();
	});
});
