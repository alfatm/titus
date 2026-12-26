/**
 * Many rows ticked and changed at once in real Chromium, over the real rows' store with its calls stood in for: ticks by
 * the checkbox, Shift and the keys, one the filter hides counted apart and left alone, the bar's acts on those shown, one
 * toast for a refusal of many rows. Beside them, whose Ctrl+Z is after a drag. Each test names the mutation it catches.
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
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import type { MenuItemData } from '#lib/ui/menu';
import { menuState } from '#lib/ui/menu-state.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import type { RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows, refusedManyText } from './DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const ID = 'db-1';
const MEMBER = 'u-1';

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

/** Stand-ins of the rows' calls, each act recorded by row; `refuse` says which rows' trash is refused, and how. */
function fakeCalls(rows: Row[], refuse: Map<string, RpcError> = new Map()) {
	const seen = { trash: [] as string[], restore: [] as string[], values: [] as string[] };
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: (row) => {
			seen.values.push(row);
			return new Promise<Row>(() => {});
		},
		setTitle: async (_row, title) => title,
		create: async () => [],
		trash: async (row) => {
			seen.trash.push(row);
			const no = refuse.get(row);
			if (no !== undefined) throw no;
		},
		restore: async (row) => void seen.restore.push(row),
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

function mountView(doc: Y.Doc, calls: RowsCalls, more: { readonly?: boolean } = {}): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	const rows = new PageRows(ID, calls);
	// no property of these names a database: nothing related is joined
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

/** *Tasks*: a checkbox *Done* and a select *Kind* with *Bug*. */
function tasks() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	const view = readDatabase(doc).views[0].id;
	return { doc, edit, done, kind, bug, view };
}

const shownRows = (v: Mounted): string[] => [...v.container.querySelectorAll<HTMLElement>('[role="row"][data-row]')].map((el) => el.dataset.row ?? '');
const tickOf = (v: Mounted, row: string): HTMLInputElement => v.container.querySelector<HTMLInputElement>(`[data-row="${row}"] [data-tick]`) as HTMLInputElement;
const bar = (v: Mounted): HTMLElement | null => v.container.querySelector<HTMLElement>('[data-rows-bar]');
const barButton = (v: Mounted, which: string): HTMLButtonElement | null => bar(v)?.querySelector<HTMLButtonElement>(`[data-rows-${which}]`) ?? null;

/** A press on a row's checkbox, with Shift when `shift`. */
function press(el: HTMLElement, shift = false): void {
	el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: shift }));
	flushSync();
}

function key(el: Element, k: string, more: KeyboardEventInit = {}): void {
	el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
	flushSync();
}

/** The toasts said, each with its action when it has one. */
const toasts = (): Array<{ text: string; action?: { label: string; run: () => void } }> =>
	toastStub.mock.calls.map(([text, options]) => ({ text: text as string, action: (options as { action?: { label: string; run: () => void } } | undefined)?.action }));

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

describe('rows ticked', () => {
	it('keeps a row the filter hides ticked and counted apart, trashes only those shown, and Undo brings all of them back', async () => {
		// Mutation: Shift ticking one row instead of the run between, a row filtered away dropped from the ticks or
		// trashed with the others, the trash button's number counting the hidden one, a toast a row, Undo restoring only
		// some of them.
		const t = tasks();
		const { calls, seen } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two', { [t.done]: { check: true } }), stored('r3', 'Three'), stored('r4', 'Four')]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2', 'r3', 'r4']);
		expect(bar(v)).toBeNull();

		press(tickOf(v, 'r1'));
		press(tickOf(v, 'r3'), true);
		await expect.poll(() => bar(v)?.querySelector('[data-rows-count]')?.textContent).toBe(m.db_ticks_count({ n: '3' }));
		expect(['r1', 'r2', 'r3', 'r4'].map((r) => v.container.querySelector(`[role="row"][data-row="${r}"]`)?.getAttribute('aria-selected'))).toEqual(['true', 'true', 'true', 'false']);

		t.edit.saveFilters(t.view, { op: 'and', items: [{ prop: t.done, is: 'unchecked' }] }, []);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r3', 'r4']);
		expect(bar(v)?.querySelector('[data-rows-count]')?.textContent).toBe(`${m.db_ticks_count({ n: '3' })}, ${m.db_ticks_hidden({ n: '1' })}`);
		expect(barButton(v, 'trash')?.getAttribute('aria-label')).toBe(m.db_ticks_trash_of({ n: '2' }));

		barButton(v, 'trash')?.click();
		await expect.poll(() => shownRows(v)).toEqual(['r4']);
		await expect.poll(() => seen.trash).toEqual(['r1', 'r3']);
		expect(toasts().map((one) => one.text)).toEqual([m.db_rows_trashed({ n: 2 })]);
		// the hidden one stays ticked: no act reaches it
		expect(bar(v)?.querySelector('[data-rows-count]')?.textContent).toBe(`${m.db_ticks_count({ n: '1' })}, ${m.db_ticks_hidden({ n: '1' })}`);
		expect(barButton(v, 'trash')?.disabled).toBe(true);

		toasts()[0].action?.run();
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r3', 'r4']);
		await expect.poll(() => seen.restore).toEqual(['r1', 'r3']);
		await expect.poll(() => v.rows.unsaved()).toBe(false);
	});

	it('says a refusal of many rows once, with its count and each reason, and tries again those alone', async () => {
		// Mutation: a toast a refused row, a reason left out of the message, *Try again* sending every row again, the
		// header's tick ticking nothing.
		const t = tasks();
		const refuse = new Map([
			['r1', new RpcError(200, [{ code: 'page_locked' }])],
			['r2', new RpcError(200, [{ code: 'internal_error' }])]
		]);
		const { calls, seen } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two'), stored('r3', 'Three')], refuse);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2', 'r3']);
		press(v.container.querySelector<HTMLElement>('[data-tick-all]') as HTMLElement);
		await expect.poll(() => barButton(v, 'trash')?.getAttribute('aria-label')).toBe(m.db_ticks_trash_of({ n: '3' }));

		barButton(v, 'trash')?.click();
		const said = refusedManyText('trash', [
			{ row: 'r1', fault: 'locked' },
			{ row: 'r2', fault: 'refused' }
		]);
		await expect.poll(() => toasts().length).toBe(2);
		expect(toasts()[1].text).toBe(said);
		expect(said).toContain(m.db_fault_locked());
		expect(said).toContain(m.db_fault_refused());
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2']);

		refuse.clear();
		toasts()[1].action?.run();
		await expect.poll(() => shownRows(v)).toEqual([]);
		expect(seen.trash.slice(3)).toEqual(['r1', 'r2']);
	});

	it('ticks by Shift+Space on a cell, Escape clears; a range made clears the ticks, and a tick drops the range', async () => {
		// Mutation: Shift+Space ticking the checkbox cell's value or nothing, Escape leaving the ticks, a range and ticks
		// standing at once.
		const t = tasks();
		const { calls } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two')]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2']);
		const done = v.container.querySelector<HTMLElement>(`[data-row="r1"] [data-cell][data-prop="${t.done}"]`) as HTMLElement;
		done.focus();
		key(done, ' ', { shiftKey: true });
		await expect.poll(() => bar(v)).not.toBeNull();
		expect(v.container.querySelector('[role="row"][data-row="r1"]')?.getAttribute('aria-selected')).toBe('true');
		expect(v.rows.store.rows[0].values.has(t.done)).toBe(false);

		key(done, 'Escape');
		await expect.poll(() => bar(v)).toBeNull();

		key(done, ' ', { shiftKey: true });
		await expect.poll(() => bar(v)).not.toBeNull();
		key(done, 'ArrowDown', { shiftKey: true });
		await expect.poll(() => bar(v)).toBeNull();
		await expect.poll(() => v.container.querySelectorAll('.td.sel').length).toBe(2);

		press(tickOf(v, 'r2'));
		await expect.poll(() => bar(v)).not.toBeNull();
		expect(v.container.querySelectorAll('.td.sel').length).toBe(0);
	});

	it('sets a property in every ticked row shown, one step that Ctrl+Z takes back whole', async () => {
		// Mutation: the value written into the first row alone, a row not ticked written, each row its own step of undo.
		const t = tasks();
		const { calls, seen } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two'), stored('r3', 'Three')]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2', 'r3']);
		press(tickOf(v, 'r1'));
		press(tickOf(v, 'r3'));
		await expect.poll(() => barButton(v, 'set')).not.toBeNull();
		barButton(v, 'set')?.click();
		await expect.poll(() => menuState.entries.length).toBeGreaterThan(0);
		const kind = menuState.entries.find((e) => 'label' in e && e.label === 'Kind') as MenuItemData;
		kind.action?.();
		const bug = async (): Promise<HTMLElement | undefined> =>
			[...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')].find((o) => o.textContent?.includes('Bug'));
		await expect.poll(bug).toBeDefined();
		(await bug())?.click();
		const kinds = (): Array<Value | undefined> => v.rows.store.rows.map((r) => r.values.get(t.kind));
		await expect.poll(kinds).toEqual([{ options: [t.bug] }, undefined, { options: [t.bug] }]);
		await expect.poll(() => [...seen.values].sort()).toEqual(['r1', 'r3']);

		key(v.container.querySelector('.db') as Element, 'z', { ctrlKey: true });
		await expect.poll(kinds).toEqual([undefined, undefined, undefined]);
	});

	it('ticks the lines of a list by their checkbox and Shift+Space, and a board ticks nothing', async () => {
		// Mutation: the checkbox's press opening the row, Shift+Space on a line doing nothing, ticks left standing on a
		// board, where no row shows them.
		const t = tasks();
		t.edit.setKind(t.view, 'list');
		const { calls } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two')]);
		const v = mountView(t.doc, calls);
		const lines = (): string[] => [...v.container.querySelectorAll<HTMLElement>('[data-list-row]')].map((el) => el.dataset.row ?? '');
		await expect.poll(lines).toEqual(['r1', 'r2']);
		const opened = vi.spyOn(window, 'open');
		press(v.container.querySelector<HTMLElement>('[data-list-row][data-row="r1"] [data-tick]') as HTMLElement);
		const line = v.container.querySelector<HTMLElement>('[data-list-row][data-row="r2"]') as HTMLElement;
		line.focus();
		key(line, ' ', { shiftKey: true });
		await expect.poll(() => barButton(v, 'links')?.getAttribute('aria-label')).toBe(m.db_ticks_links_of({ n: '2' }));
		expect([...v.container.querySelectorAll('.lr[aria-selected="true"]')]).toHaveLength(2);
		expect(opened).not.toHaveBeenCalled();
		expect(location.search).not.toContain('row=');

		t.edit.setKind(t.view, 'board');
		await expect.poll(() => v.container.querySelector('[data-list-row]')).toBeNull();
		expect(bar(v)).toBeNull();
	});

	it('in the trash, ticks rows for *Copy links* alone', async () => {
		// Mutation: the trash's view offering an act that writes, or no ticks there at all.
		const t = tasks();
		const { calls } = fakeCalls([stored('r1', 'One'), stored('r2', 'Two')]);
		const v = mountView(t.doc, calls, { readonly: true });
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2']);
		press(tickOf(v, 'r2'));
		await expect.poll(() => bar(v)).not.toBeNull();
		expect(barButton(v, 'links')).not.toBeNull();
		for (const act of ['set', 'duplicate', 'trash']) expect(barButton(v, act)).toBeNull();
	});
});

describe('a drag in the view', () => {
	it('leaves the focus in the view though the column dragged was drawn anew, so Ctrl+Z puts the column back', async () => {
		// Mutation: the focus not taken back after the drag.
		const t = tasks();
		const v = mountView(t.doc, fakeCalls([stored('r1', 'One')]).calls);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		const heads = (): HTMLElement[] => [...v.container.querySelectorAll<HTMLElement>('[role="columnheader"][data-prop]')];
		const order = (): string[] => heads().map((el) => el.dataset.prop ?? '');
		const before = order();
		expect(before).toEqual(['title', t.done, t.kind]);
		const pointer = (type: string, at: EventTarget, x: number, y: number): boolean =>
			at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }));
		const [, done, kind] = heads();
		const from = done.getBoundingClientRect();
		const to = kind.getBoundingClientRect();
		const y = from.top + from.height / 2;
		done.focus();
		pointer('pointerdown', done, from.left + 20, y);
		pointer('pointermove', window, from.left + 40, y);
		pointer('pointermove', window, to.right - 5, y);
		pointer('pointerup', window, to.right - 5, y);
		await expect.poll(order).toEqual(['title', t.kind, t.done]);
		await expect.poll(() => v.container.querySelector('.db')?.contains(document.activeElement)).toBe(true);
		key(document.activeElement as Element, 'z', { ctrlKey: true });
		await expect.poll(order).toEqual(before);
	});
});
