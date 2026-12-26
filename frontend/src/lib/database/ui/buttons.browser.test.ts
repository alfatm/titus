/**
 * Buttons in real Chromium (D-071), over the real rows' store with its calls stood in for: one made in its editor and
 * pressed in a table, its writes one step of Ctrl+Z; a row added in another database and taken back by *Undo*; a
 * question refused; the keyboard; a fault in words; a creation refused and tried again; a card's button. In its editor: a
 * step's filter edited with how many rows pass, a page picked, a step dragged by its grip. Each test names the mutation it
 * catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import type { RelatedPage } from '../related.svelte';
import type { NewRow, RowsCalls } from '../rows-api';
import { TITLE } from '../types';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const opened = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('#lib/shell/row-panel.svelte', async (original) => ({ ...(await original<Record<string, unknown>>()), openInPanel: opened }));

const ID = 'db-1';
const OTHER = '00000000-0000-4000-8000-0000000000d2';
const MEMBER = '00000000-0000-4000-8000-0000000000aa';
const PLAN = '00000000-0000-4000-8000-0000000000e1';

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

/** Stand-ins of the rows' calls; what is made and trashed is recorded. Values sent are never answered: they show as
 * typed. `refuseFirst`: the first creation is refused. */
function fakeCalls(rows: Row[], refuseFirst = false) {
	const created: NewRow[][] = [];
	const trashed: string[] = [];
	let refused = !refuseFirst;
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: async (_after, made) => {
			created.push([...made]);
			if (!refused) {
				refused = true;
				throw new Error('refused');
			}
			return made.map((one) => ({ ...stored(one.id, one.title), values: new Map(one.values) }));
		},
		trash: async (row) => {
			trashed.push(row);
		},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
	return { calls, created, trashed };
}

function pageOf(doc: Y.Doc): RelatedPage {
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

interface Mounted {
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	rows: PageRows;
	related: RelatedDatabases;
	others: PageRows[];
}

const open: Mounted[] = [];

/** The view of `doc`; `other`, a second database a step may add rows to. */
function mountView(doc: Y.Doc, calls: RowsCalls, other?: { doc: Y.Doc; calls: RowsCalls }): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () =>
			[
				{ id: ID, title: 'Tasks', icon: null, parent_id: null, database: true },
				{ id: OTHER, title: 'Log', icon: null, parent_id: null, database: true },
				{ id: PLAN, title: 'Plan', icon: '📝', parent_id: null, database: false }
			] as unknown as Page[]
	}));
	const rows = new PageRows(ID, calls);
	const others: PageRows[] = [];
	const related = new RelatedDatabases(ID, {
		page: (target) => {
			if (other === undefined || target !== OTHER) throw new Error('no such database');
			return pageOf(other.doc);
		},
		rows: (target) => {
			if (other === undefined || target !== OTHER) throw new Error('no such database');
			const made = new PageRows(OTHER, other.calls);
			made.store.ask(null);
			others.push(made);
			return made;
		},
		own: { page: pageOf(doc), rows }
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } }
	});
	const one = { app, container, rows, related, others };
	open.push(one);
	return one;
}

/** *Tasks*: a checkbox *Done*, a select *Kind* with *Bug* and *Feature*, a text *Notes*, a button *Act*. */
function tasks() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	const feature = edit.addOption(kind, 'Feature') as string;
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const act = edit.addProperty({ type: 'button', name: 'Act' }) as string;
	const view = readDatabase(doc).views[0].id;
	return { doc, edit, buttons: edit.buttons(), done, kind, bug, feature, notes, act, view };
}

const shownRows = (v: Mounted): string[] => [...v.container.querySelectorAll<HTMLElement>('[role="row"][data-row]')].map((el) => el.dataset.row ?? '');
const valueOf = (v: Mounted, row: string, prop: string): Value | undefined => v.rows.store.stored(row, prop);
const buttonOf = (v: Mounted, row: string, prop: string): HTMLButtonElement | null => v.container.querySelector<HTMLButtonElement>(`[data-row="${row}"] [data-db-button="${prop}"]`);
const editor = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-button-editor]');
const ask = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-db-button-ask]');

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

afterEach(async () => {
	while (open.length > 0) {
		const one = open.pop() as Mounted;
		await unmount(one.app);
		one.container.remove();
		one.related.destroy();
		one.rows.destroy();
		for (const other of one.others) other.destroy();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
	opened.mockClear();
	localStorage.clear();
});

describe('a button', () => {
	it('is made in its editor and pressed in a table: its writes one step of Ctrl+Z, the row not opened', async () => {
		// Mutation: the editor not opened at once on a button with no step, a step or a set chosen there not written, a
		// press writing apart from one undo step (Ctrl+Z taking back one cell), or the press opening the row.
		const t = tasks();
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One'), stored('r2', 'Two')]).calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2']);
		await userEvent.click(v.container.querySelector(`[role="columnheader"][data-prop="${t.act}"]`) as HTMLElement);
		await expect.poll(editor).not.toBeNull();
		choose(editor()?.querySelector<HTMLSelectElement>('[data-btn-add-step]'), 'edit');
		await expect.poll(() => editor()?.querySelector('[data-btn-step]')).not.toBeNull();
		(editor()?.querySelector('[data-btn-add-set]') as HTMLButtonElement).click();
		flushSync();
		choose(editor()?.querySelector<HTMLSelectElement>(`[data-btn-set="${TITLE}"] [data-btn-set-prop]`), t.done);
		(editor()?.querySelector('[data-btn-add-set]') as HTMLButtonElement).click();
		flushSync();
		choose(editor()?.querySelector<HTMLSelectElement>(`[data-btn-set="${TITLE}"] [data-btn-set-prop]`), t.kind);
		await expect.poll(() => readDatabase(t.doc).properties.find((p) => p.id === t.act)?.button?.steps[0]).toMatchObject({
			kind: 'edit',
			target: { of: 'this' },
			sets: expect.arrayContaining([
				{ prop: t.done, to: { value: { check: true } } },
				{ prop: t.kind, to: { value: { options: [t.bug] } } }
			])
		});
		key(editor() as HTMLElement, 'Escape');
		key(document.querySelector('[data-property-menu]') as HTMLElement, 'Escape');
		await expect.poll(() => document.querySelector('[data-property-menu]')).toBeNull();

		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		(buttonOf(v, 'r1', t.act) as HTMLButtonElement).click();
		await expect.poll(() => valueOf(v, 'r1', t.done)).toEqual({ check: true });
		expect(valueOf(v, 'r1', t.kind)).toEqual({ options: [t.bug] });
		expect(valueOf(v, 'r2', t.done)).toBeUndefined();
		expect(opened).not.toHaveBeenCalled();

		key(v.container.querySelector('.db') as Element, 'z', { ctrlKey: true });
		await expect.poll(() => valueOf(v, 'r1', t.done)).toBeUndefined();
		expect(valueOf(v, 'r1', t.kind)).toBeUndefined();
	});

	it('adds a row in another database, said with *Undo*, which sends it to the trash', async () => {
		// Mutation: a row added in this database instead, made without the values its step sets, said with no *Undo*, or
		// *Undo* trashing nothing (or another row).
		const t = tasks();
		const log = new Y.Doc();
		const logEdit = new DatabaseEdit(log);
		const stage = logEdit.addProperty({ type: 'select', name: 'Stage' }) as string;
		const opened = logEdit.addOption(stage, 'Opened') as string;
		const step = t.buttons.addStep(t.act, { kind: 'add', db: OTHER }) as string;
		t.buttons.setStepSet(t.act, step, stage, { value: { options: [opened] } });
		t.buttons.setStepSet(t.act, step, TITLE, { value: { text: 'From {{#' + TITLE + '}}' } });
		const own = fakeCalls([stored('r1', 'One')]);
		const other = fakeCalls([]);
		const v = mountView(t.doc, own.calls, { doc: log, calls: other.calls });
		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		await expect.poll(() => v.related.state(OTHER)).toBe('ready');
		(buttonOf(v, 'r1', t.act) as HTMLButtonElement).click();
		await expect.poll(() => other.created.length).toBe(1);
		const [made] = other.created[0];
		expect(made.title).toBe('From One');
		expect(made.values.get(stage)).toEqual({ options: [opened] });
		expect(own.created).toEqual([]);
		await expect.poll(() => toasts().map((one) => one.text)).toContain(m.db_btn_made({ n: 1 }));
		const said = toasts().find((one) => one.text === m.db_btn_made({ n: 1 }));
		expect(said?.action?.label).toBe(m.toast_undo());
		said?.action?.run();
		await expect.poll(() => other.trashed).toEqual([made.id]);
	});

	it('asks first: refused, nothing after the question is written; agreed, the rest is', async () => {
		// Mutation: the question not asked, its *No* going on with the steps after it, the steps before it held back, or
		// its *Yes* writing nothing.
		const t = tasks();
		const first = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		t.buttons.setStepSet(t.act, first, t.done, { value: { check: true } });
		t.buttons.addStep(t.act, { kind: 'ask', text: 'Sure?', ok: 'Go', cancel: 'Stop' });
		const last = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		t.buttons.setStepSet(t.act, last, t.notes, { value: { text: 'asked' } });
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		(buttonOf(v, 'r1', t.act) as HTMLButtonElement).click();
		await expect.poll(ask).not.toBeNull();
		expect(ask()?.textContent).toContain('Sure?');
		expect(valueOf(v, 'r1', t.done)).toEqual({ check: true });
		// while it asks, the button is off and says so
		expect(buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('true');
		expect(buttonOf(v, 'r1', t.act)?.title).toBe(m.db_btn_off_running());
		const answer = (word: string): HTMLButtonElement => [...(ask()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === word) as HTMLButtonElement;
		await userEvent.click(answer('Stop'));
		await expect.poll(ask).toBeNull();
		expect(valueOf(v, 'r1', t.notes)).toBeUndefined();

		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		(buttonOf(v, 'r1', t.act) as HTMLButtonElement).click();
		await expect.poll(ask).not.toBeNull();
		await userEvent.click(answer('Go'));
		await expect.poll(() => valueOf(v, 'r1', t.notes)).toEqual({ text: 'asked' });
	});

	it('is pressed by Enter and Space on its cell, the row not opened', async () => {
		// Mutation: Enter beginning an edit of the cell (or opening the row) instead of pressing, Space doing nothing.
		const t = tasks();
		const step = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		t.buttons.setStepSet(t.act, step, t.done, { flip: true });
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		const cell = v.container.querySelector<HTMLElement>(`[data-row="r1"] [data-cell][data-prop="${t.act}"]`) as HTMLElement;
		cell.focus();
		key(cell, 'Enter');
		await expect.poll(() => valueOf(v, 'r1', t.done)).toEqual({ check: true });
		key(cell, ' ');
		await expect.poll(() => valueOf(v, 'r1', t.done)).toBeUndefined();
		expect(opened).not.toHaveBeenCalled();
		expect(document.querySelector('[data-cell-input]')).toBeNull();
	});

	it('offers no sort and no filter in its menu', async () => {
		// Mutation caught: *Sort* and *Filter* offered for a property that holds nothing, a press of them doing nothing.
		const t = tasks();
		// a button with no step opens on its editor, not on its menu
		t.buttons.addStep(t.act, { kind: 'ask' });
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		const head = (prop: string): HTMLElement | null => v.container.querySelector<HTMLElement>(`[role="columnheader"][data-prop="${prop}"]`);
		const said = (): string => document.body.textContent ?? '';
		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		await userEvent.click(head(t.act) as HTMLElement);
		await expect.poll(() => document.querySelector('[data-button-open]')).not.toBeNull();
		expect(said()).toContain(m.db_prop_hide());
		expect(said()).not.toContain(m.db_prop_sort_asc());
		expect(said()).not.toContain(m.db_prop_filter());
	});

	it('says in words why it does nothing, in its editor and when pressed', async () => {
		// Mutation: a step naming a deleted option shown as sound, its fault not said in the editor, or a press writing
		// the steps that are sound (half done) instead of nothing, with no word of why.
		const t = tasks();
		const step = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		t.buttons.setStepSet(t.act, step, t.done, { value: { check: true } });
		t.buttons.setStepSet(t.act, step, t.kind, { value: { options: [t.feature] } });
		t.edit.deleteOption(t.kind, t.feature);
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		(buttonOf(v, 'r1', t.act) as HTMLButtonElement).click();
		const why = m.db_btn_f_option({ name: 'Kind' });
		await expect.poll(() => toasts().map((one) => one.text)).toEqual([m.db_btn_refused({ n: 1, why })]);
		expect(valueOf(v, 'r1', t.done)).toBeUndefined();

		await userEvent.click(v.container.querySelector(`[role="columnheader"][data-prop="${t.act}"]`) as HTMLElement);
		await expect.poll(() => document.querySelector('[data-button-open]')).not.toBeNull();
		await userEvent.click(document.querySelector('[data-button-open]') as HTMLElement);
		await expect.poll(() => editor()?.querySelector('[data-btn-fault]')?.textContent).toBe(why);
	});

	it('makes a row the server refused again as the same row when tried again', async () => {
		// Mutation: *Try again* making a second row (a fresh id), or the refusal dropped with nothing to try again.
		const t = tasks();
		const step = t.buttons.addStep(t.act, { kind: 'add', db: null }) as string;
		t.buttons.setStepSet(t.act, step, TITLE, { value: { text: 'Made' } });
		const own = fakeCalls([stored('r1', 'One')], true);
		const v = mountView(t.doc, own.calls);
		await expect.poll(() => buttonOf(v, 'r1', t.act)?.getAttribute('aria-disabled')).toBe('false');
		(buttonOf(v, 'r1', t.act) as HTMLButtonElement).click();
		await expect.poll(() => v.container.querySelector('[data-refused]')).not.toBeNull();
		const again = [...(v.container.querySelector('[data-refused]')?.querySelectorAll('button') ?? [])].find((b) => b.textContent === m.db_cell_retry());
		again?.click();
		await expect.poll(() => own.created.length).toBe(2);
		expect(own.created[1].map((r) => r.id)).toEqual(own.created[0].map((r) => r.id));
		await expect.poll(() => shownRows(v).length).toBe(2);
	});

	it('on a card, presses without opening the card', async () => {
		// Mutation: a button left off a card (it holds no value), or its press opening the card.
		const t = tasks();
		t.edit.setKind(t.view, 'board');
		t.edit.setGroup(t.view, t.kind);
		const step = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		t.buttons.setStepSet(t.act, step, t.done, { value: { check: true } });
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One', { [t.kind]: { options: [t.bug] } })]).calls);
		const button = (): HTMLButtonElement | null => v.container.querySelector<HTMLButtonElement>(`[data-board-card][data-row="r1"] [data-db-button="${t.act}"]`);
		await expect.poll(() => button()?.getAttribute('aria-disabled')).toBe('false');
		await userEvent.click(button() as HTMLButtonElement);
		await expect.poll(() => valueOf(v, 'r1', t.done)).toEqual({ check: true });
		expect(opened).not.toHaveBeenCalled();
	});
});

describe('a button’s editor', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(async () => {
		closeMenu();
		if (host !== null) await unmount(host);
		host = null;
	});

	/** The editor of `t.act`, opened from its column's menu. */
	async function openEditor(v: Mounted, t: ReturnType<typeof tasks>): Promise<HTMLElement> {
		await expect.poll(() => shownRows(v).length).toBeGreaterThan(0);
		await userEvent.click(v.container.querySelector(`[role="columnheader"][data-prop="${t.act}"]`) as HTMLElement);
		await expect.poll(() => document.querySelector('[data-button-open]')).not.toBeNull();
		await userEvent.click(document.querySelector('[data-button-open]') as HTMLElement);
		await expect.poll(editor).not.toBeNull();
		return editor() as HTMLElement;
	}

	const stepsOf = (t: ReturnType<typeof tasks>) => readDatabase(t.doc).properties.find((p) => p.id === t.act)?.button?.steps ?? [];

	it('edits the filter of a database’s rows with the view’s filter editor, saying how many rows pass now', async () => {
		// Mutation: the filter not offered for a step on a database's rows, the count left out or counting every row
		// whatever the filter, or a condition made in the popover not written into the step.
		const t = tasks();
		const step = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'db', db: null, filter: null } }) as string;
		t.buttons.setStepSet(t.act, step, t.done, { value: { check: true } });
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One', { [t.kind]: { options: [t.bug] } }), stored('r2', 'Two', { [t.kind]: { options: [t.feature] } }), stored('r3', 'Three')]).calls);
		const box = await openEditor(v, t);
		const count = (): string | undefined => box.querySelector('[data-btn-filter-count]')?.textContent?.trim();
		await expect.poll(count).toBe(m.db_btn_rows_now({ n: 3 }));
		expect(box.querySelector('[data-btn-filter]')?.textContent?.trim()).toBe(m.db_btn_filter_none());
		await userEvent.click(box.querySelector('[data-btn-filter]') as HTMLElement);
		await expect.poll(() => document.querySelector('[data-btn-filter-popover]')).not.toBeNull();
		const pop = document.querySelector('[data-btn-filter-popover]') as HTMLElement;
		const add = [...pop.querySelectorAll('button')].find((b) => b.textContent?.trim() === m.db_filter_add()) as HTMLButtonElement;
		await userEvent.click(add);
		await expect.poll(() => pop.querySelector(`select[aria-label="${m.db_filter_property()}"]`)).not.toBeNull();
		choose(pop.querySelector<HTMLSelectElement>(`select[aria-label="${m.db_filter_property()}"]`), t.kind);
		const value = (): HTMLButtonElement | null => pop.querySelector<HTMLButtonElement>(`button[aria-label^="${m.db_filter_value()}"]`);
		await expect.poll(value).not.toBeNull();
		await userEvent.click(value() as HTMLButtonElement);
		const bug = (): HTMLButtonElement | undefined => [...pop.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent?.trim() === 'Bug');
		await expect.poll(bug).toBeDefined();
		await userEvent.click(bug() as HTMLButtonElement);
		await expect.poll(() => stepsOf(t)[0]).toMatchObject({ target: { of: 'db', db: null, filter: { op: 'and', items: [{ prop: t.kind, is: 'is', value: t.bug }] } } });
		await expect.poll(count).toBe(m.db_btn_rows_now({ n: 1 }));
		expect(box.querySelector('[data-btn-filter]')?.textContent?.trim()).toBe(m.db_btn_filter_some({ n: 1 }));
	});

	it('opens a page chosen by the app’s page picker, shown by its title and icon', async () => {
		// Mutation: *A page* not offered, the picker not opened when it is chosen, the page picked not written into the
		// step, or the step shown by the page's id instead of its title and icon.
		const t = tasks();
		t.buttons.addStep(t.act, { kind: 'open', target: { of: 'this' } });
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		const box = await openEditor(v, t);
		const select = (): HTMLSelectElement => box.querySelector<HTMLSelectElement>('[data-btn-open]') as HTMLSelectElement;
		const picker = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('input.menu-filter');
		const menuText = (): string => document.querySelector('.menu[data-slot="menu-content"]')?.textContent ?? '';
		// closed with none picked: the step stays as it was
		choose(select(), 'page');
		await expect.poll(menuText).toContain('Plan');
		await userEvent.keyboard('{Escape}');
		await expect.poll(picker).toBeNull();
		expect(stepsOf(t)[0]).toMatchObject({ kind: 'open', target: { of: 'this' } });
		expect(select().value).toBe('this');
		expect(editor()).not.toBeNull();

		choose(select(), 'page');
		await expect.poll(menuText).toContain('Plan');
		await userEvent.keyboard('Plan');
		await expect.poll(menuText).not.toContain('Log');
		expect(picker()).not.toBeNull();
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => stepsOf(t)[0]).toMatchObject({ kind: 'open', target: { of: 'page', page: PLAN } });
		await expect.poll(() => box.querySelector('[data-btn-page]')?.textContent).toContain('Plan');
		expect(box.querySelector('[data-btn-page]')?.textContent).toContain('📝');
		expect(box.querySelector('[data-btn-page]')?.textContent).not.toContain(PLAN);
		expect(editor()).toBe(box);
	});

	it('leaves the page where it is scrolled when a step is written', async () => {
		// Mutation: the view's tabs scrolled into sight again at each write of the database, which closes the picker open.
		const t = tasks();
		const step = t.buttons.addStep(t.act, { kind: 'open', target: { of: 'this' } }) as string;
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		await openEditor(v, t);
		const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
		t.buttons.setStep(t.act, step, { kind: 'open', target: { of: 'page', page: PLAN } });
		await expect.poll(() => editor()?.querySelector('[data-btn-page]')?.textContent).toContain('Plan');
		const tabs = scrolled.mock.instances.filter((el) => (el as unknown as Element).getAttribute('role') === 'tab');
		expect(tabs).toHaveLength(0);
	});

	it('moves a step dragged by its grip, and by ↑/↓ on the grip', async () => {
		// Mutation: a drop not written (the order unchanged), written one place off, or the grip's arrows moving nothing.
		const t = tasks();
		const a = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		const b = t.buttons.addStep(t.act, { kind: 'ask', text: 'Sure?', ok: '', cancel: '' }) as string;
		const c = t.buttons.addStep(t.act, { kind: 'edit', target: { of: 'this' } }) as string;
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		const box = await openEditor(v, t);
		await expect.poll(() => box.querySelectorAll('[data-btn-grip]').length).toBe(3);
		const pointer = (type: string, x: number, y: number, at: EventTarget = window): boolean =>
			at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
		const grip = box.querySelector<HTMLElement>(`[data-btn-step="${a}"] [data-btn-grip]`) as HTMLElement;
		const from = grip.getBoundingClientRect();
		const last = (box.querySelector(`[data-btn-step="${c}"]`) as HTMLElement).getBoundingClientRect();
		pointer('pointerdown', from.left + 4, from.top + 4, grip);
		pointer('pointermove', from.left + 4, from.top + 10);
		pointer('pointermove', last.left + 10, last.bottom - 2);
		pointer('pointerup', last.left + 10, last.bottom - 2);
		await expect.poll(() => stepsOf(t).map((one) => one.id)).toEqual([b, c, a]);
		await expect.poll(() => [...box.querySelectorAll<HTMLElement>('[data-btn-step]')].map((el) => el.dataset.btnStep)).toEqual([b, c, a]);

		key(box.querySelector(`[data-btn-step="${a}"] [data-btn-grip]`) as HTMLElement, 'ArrowUp');
		await expect.poll(() => stepsOf(t).map((one) => one.id)).toEqual([b, a, c]);
		key(box.querySelector(`[data-btn-step="${b}"] [data-btn-grip]`) as HTMLElement, 'ArrowDown');
		await expect.poll(() => stepsOf(t).map((one) => one.id)).toEqual([a, b, c]);
	});
});
