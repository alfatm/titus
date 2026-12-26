/**
 * Dependencies between rows (D-065) as a member meets them in real Chromium, over the real rows' store with its calls
 * stood in for: turned on in the view's settings, the rows that follow moved with a bar or a cell in the same Ctrl+Z
 * step, a loop refused, an arrow taken apart and put back, the blocked mark, and *Blocked by…* from a row's menu. Each
 * test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import type { MenuItemData } from '#lib/ui/menu';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import { blockedByProperty, blockingProperty, depSettings } from '../dependencies';
import { DatabaseEdit, databaseUndo } from '../edit';
import { observeDatabase, readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import type { RelatedPage } from '../related.svelte';
import type { RowsCalls } from '../rows-api';
import type { Database, Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import ViewMenu from './ViewMenu.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = 'u-1';
const [A, B, C] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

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

/** Stand-ins of the rows' calls: each value recorded, none answered (they stay on their way). */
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

interface Mounted {
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	rows: PageRows;
	related: RelatedDatabases;
}

const open: Mounted[] = [];
const cleanups: Array<() => void> = [];

function mountView(doc: Y.Doc, rows: Row[]): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () => [{ id: ID, title: 'Tasks', icon: null, parent_id: null, database: true } as unknown as Page]
	}));
	const store = new PageRows(ID, fakeCalls(rows));
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no other database is related');
		},
		rows: () => {
			throw new Error('no other database is related');
		},
		own: { page: ownPage(doc), rows: store }
	});
	store.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows: store, related, today: new Date(2026, 11, 25, 12) } }
	});
	const one = { app, container, rows: store, related };
	open.push(one);
	return one;
}

afterEach(async () => {
	closeMenu();
	for (const drop of cleanups.splice(0)) drop();
	while (open.length > 0) {
		const one = open.pop() as Mounted;
		await unmount(one.app);
		one.container.remove();
		one.related.destroy();
		one.rows.destroy();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
	localStorage.clear();
});

/** *Tasks*: a date *Due*, a checkbox *Done*, dependencies on; the view a timeline over *Due*, by day, when `timeline`. */
function tasks(timeline: boolean) {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const due = edit.addProperty({ type: 'date', name: 'Due' }) as string;
	const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
	const blk = edit.turnOnDependencies(ID, { blockedBy: 'Blocked by', blocking: 'Blocking' }) as string;
	const view = readDatabase(doc).views[0].id;
	if (timeline) {
		edit.setKind(view, 'timeline');
		edit.setDate(view, due);
		edit.setScale(view, 'day');
	}
	return { doc, edit, due, done, blk, view };
}

const toasts = (): Array<{ text: string; action?: { label: string; run: () => void } }> =>
	toastStub.mock.calls.map(([text, options]) => ({ text: text as string, action: (options as { action?: { label: string; run: () => void } } | undefined)?.action }));
const barOf = (v: Mounted, row: string): HTMLElement => v.container.querySelector(`[data-timeline-bar][data-row="${row}"]`) as HTMLElement;
const arrowOf = (v: Mounted, from: string, to: string): SVGGElement | null => v.container.querySelector(`[data-dep-arrows] [data-dep-from="${from}"][data-dep-to="${to}"]`);
const cellOf = (v: Mounted, row: string, prop: string): HTMLElement => v.container.querySelector(`[role="row"][data-row="${row}"] [data-cell][data-prop="${prop}"]`) as HTMLElement;
const options = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')].map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());

function pointer(type: string, x: number, y: number, at: EventTarget = window): void {
	at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
}

function middle(el: Element): [number, number] {
	const box = el.getBoundingClientRect();
	return [box.left + box.width / 2, box.top + box.height / 2];
}

function key(el: Element, k: string, more: KeyboardEventInit = {}): void {
	el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
	flushSync();
}

/** The menu's row labelled `label`, once the menu shows it. */
async function menuRow(label: string): Promise<MenuItemData> {
	await expect.poll(() => menuState.entries.some((e) => 'label' in e && e.label === label)).toBe(true);
	return menuState.entries.find((e) => 'label' in e && e.label === label) as MenuItemData;
}

const DAY = 36;

describe('dependencies in the view settings', () => {
	it('turns on a new pair hidden in every view, or a relation to itself that stands, each one step', async () => {
		// Mutation: *Turn on* making no pair, its properties shown in the views, the settings not offered once on, a
		// standing relation passed over for a new pair, or turning on taking more than one Ctrl+Z.
		for (const standing of [false, true]) {
			const doc = new Y.Doc();
			const edit = new DatabaseEdit(doc);
			edit.addProperty({ type: 'date', name: 'Due' });
			const rel = standing ? (edit.addRelation({ target: ID, name: 'Waits on' }) as string) : null;
			const state = new SvelteMap<string, unknown>([['db', readDatabase(doc)]]);
			const stop = observeDatabase(doc, () => state.set('db', readDatabase(doc)));
			const anchor = document.createElement('button');
			const target = document.createElement('div');
			document.body.append(anchor, target);
			const app = mount(ViewMenu, {
				target,
				props: {
					get database() {
						return state.get('db') as Database;
					},
					view: (state.get('db') as Database).views[0],
					edit,
					anchor,
					onclose: () => {},
					self: ID
				}
			});
			cleanups.push(() => {
				void unmount(app);
				stop();
				anchor.remove();
				target.remove();
			});
			await expect.poll(() => document.querySelector('[data-dep-on]')).not.toBeNull();
			if (rel !== null) {
				const from = document.querySelector('[data-dep-from]') as HTMLSelectElement;
				from.value = rel;
				from.dispatchEvent(new Event('change', { bubbles: true }));
			}
			const undo = databaseUndo(doc);
			(document.querySelector('[data-dep-on]') as HTMLElement).click();
			await tick();
			const db = readDatabase(doc);
			const held = blockedByProperty(db, ID);
			if (rel === null) {
				expect(held?.name).toBe(m.db_dep_blocked_name());
				const other = blockingProperty(db, held as NonNullable<typeof held>);
				expect(other?.name).toBe(m.db_dep_blocking_name());
				expect(db.views[0].columns.filter((c) => c.prop === held?.id || c.prop === other?.id).every((c) => c.hidden)).toBe(true);
			} else {
				expect(held?.id).toBe(rel);
			}
			await expect.poll(() => document.querySelector('[data-dep-shift]')).not.toBeNull();
			expect(document.querySelector('[data-dep-on]')).toBeNull();
			expect(depSettings(held as NonNullable<typeof held>)).toEqual({ shift: 'overlap', weekends: false });
			expect(undo.undoStack.length).toBe(1);
			for (const drop of cleanups.splice(0)) drop();
		}
	});
});

describe('dependencies on a timeline', () => {
	it('moves what waits for a dragged bar in the same step, said once, and one Ctrl+Z puts both back', async () => {
		// Mutation: the follower not moved, moved in a step of its own (Ctrl+Z taking back only one of them), moved by
		// the days dragged rather than to the day after, no message, or moved again by the undo.
		const t = tasks(true);
		const v = mountView(t.doc, [stored(A, 'Alpha', { [t.due]: { date: '2026-12-20', end: '2026-12-22' } }), stored(B, 'Beta', { [t.due]: { date: '2026-12-23', end: '2026-12-24' }, [t.blk]: { rows: [A] } })]);
		await expect.poll(() => barOf(v, A)).toBeTruthy();
		await expect.poll(() => arrowOf(v, A, B)).not.toBeNull();
		expect(arrowOf(v, A, B)?.hasAttribute('data-late')).toBe(false);
		const [x, y] = middle(barOf(v, A));
		pointer('pointerdown', x, y, barOf(v, A));
		pointer('pointermove', x + 10, y);
		pointer('pointermove', x + 2 * DAY, y);
		pointer('pointerup', x + 2 * DAY, y);
		flushSync();
		await expect.poll(() => v.rows.store.stored(A, t.due)).toEqual({ date: '2026-12-22', end: '2026-12-24' });
		expect(v.rows.store.stored(B, t.due)).toEqual({ date: '2026-12-25', end: '2026-12-26' });
		expect(toasts().map((one) => one.text)).toEqual([m.db_dep_moved({ n: 1 })]);
		key(v.container.querySelector('.db') as Element, 'z', { ctrlKey: true });
		await expect.poll(() => v.rows.store.stored(A, t.due)).toEqual({ date: '2026-12-20', end: '2026-12-22' });
		expect(v.rows.store.stored(B, t.due)).toEqual({ date: '2026-12-23', end: '2026-12-24' });
		expect(toasts()).toHaveLength(1);
	});

	it('refuses a link by the dot that would close a loop, and puts back an arrow taken apart on Undo', async () => {
		// Mutation: a loop made by the dot, its refusal unsaid, a press on an arrow keeping the link or saying nothing, or
		// *Undo* not bringing it back.
		const t = tasks(true);
		const v = mountView(t.doc, [stored(A, 'Alpha', { [t.due]: { date: '2026-12-20' } }), stored(B, 'Beta', { [t.due]: { date: '2026-12-22' }, [t.blk]: { rows: [A] } })]);
		await expect.poll(() => arrowOf(v, A, B)).not.toBeNull();
		const dot = v.container.querySelector(`[data-dep-dot="${B}"]`) as HTMLElement;
		const [x, y] = middle(dot);
		// the frame is narrower than the timeline: let go over the part of the track it shows
		const side = (v.container.querySelector('[data-database-timeline] .side') as HTMLElement).getBoundingClientRect().right;
		const ax = (side + window.innerWidth) / 2;
		const ay = middle(v.container.querySelector(`[data-timeline-row][data-row="${A}"] [data-track]`) as HTMLElement)[1];
		pointer('pointerdown', x, y, dot);
		pointer('pointermove', ax, ay);
		pointer('pointerup', ax, ay);
		flushSync();
		expect(toasts().map((one) => one.text)).toEqual([m.db_dep_loop()]);
		expect(v.rows.store.stored(A, t.blk)).toBeUndefined();

		arrowOf(v, A, B)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await expect.poll(() => v.rows.store.stored(B, t.blk)).toBeUndefined();
		const said = toasts()[1];
		expect(said.text).toBe(m.db_dep_unlinked({ from: 'Alpha', to: 'Beta' }));
		await expect.poll(() => arrowOf(v, A, B)).toBeNull();
		said.action?.run();
		await expect.poll(() => v.rows.store.stored(B, t.blk)).toEqual({ rows: [A] });
	});
});

describe('dependencies in a table', () => {
	it('moves what waits for a row when its date cell changes, and marks a row blocked until its blocker is done', async () => {
		// Mutation: a cell's paste moving nothing, the mark missing on a blocked row or standing on the row it waits for,
		// the mark not naming the blocker, or standing once the blocker is done.
		const t = tasks(false);
		const v = mountView(t.doc, [stored(A, 'Alpha', { [t.due]: { date: '2026-12-20' } }), stored(B, 'Beta', { [t.due]: { date: '2026-12-21' }, [t.blk]: { rows: [A] } })]);
		await expect.poll(() => cellOf(v, A, t.due)).toBeTruthy();
		const mark = (): HTMLElement | null => cellOf(v, B, 'title').querySelector('[data-blocked]');
		await expect.poll(() => mark()).not.toBeNull();
		expect(cellOf(v, A, 'title').querySelector('[data-blocked]')).toBeNull();
		expect(mark()?.getAttribute('aria-label')).toBe(m.db_dep_blocked({ items: 'Alpha' }));

		cellOf(v, A, t.due).focus();
		const data = new DataTransfer();
		data.setData('text/plain', '2026-12-22');
		cellOf(v, A, t.due).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
		await expect.poll(() => v.rows.store.stored(A, t.due)).toEqual({ date: '2026-12-22' });
		expect(v.rows.store.stored(B, t.due)).toEqual({ date: '2026-12-23' });

		v.rows.store.write([{ row: A, prop: t.done, was: undefined, now: { check: true } }]);
		await expect.poll(() => mark()).toBeNull();
	});

	it("opens *Blocked by…* from a row's menu, without the rows that would close a loop", async () => {
		// Mutation: the entry missing, the picker opened for another row or another property, or a row offered that
		// already waits for this one.
		const t = tasks(false);
		const v = mountView(t.doc, [stored(A, 'Alpha'), stored(B, 'Beta', { [t.blk]: { rows: [A] } }), stored(C, 'Gamma')]);
		await expect.poll(() => cellOf(v, A, 'title')).toBeTruthy();
		cellOf(v, A, 'title').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
		flushSync();
		(await menuRow(m.db_dep_menu())).action?.();
		await expect.poll(() => options()).toEqual(['Gamma']);
	});
});
