/**
 * A row opened beside its database (D-053) in real Chromium: the database's page and the side panel as the shell lays
 * them out, over fake rooms of `#lib/test-support/fake-room` (every socket the page opens is one) and the API answered by
 * stand-ins. The router is a stand-in too: `goto` runs the views' navigation guards with one navigation, as SvelteKit
 * does, and the address it lands on opens, changes or closes the panel as the shell would. What is asked is what a
 * member meets: the panel opened and walked, what stays the page's, whose Ctrl+Z a key is, nothing typed lost, one
 * question a navigation, Escape, a card just made, a narrow window. Each test names the mutation it catches.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';
import { page as browserPage, userEvent } from 'vitest/browser';

import { goto } from '$app/navigation';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { api } from '#lib/api';
import type { DatabaseRow, Page, PagePlace } from '#lib/api/generated';
import LivePageView from '#lib/collab/LivePageView.svelte';
import { openDocument } from '#lib/collab/open-document.svelte';
import { openTitle } from '#lib/collab/open-title.svelte';
import { DatabaseEdit } from '#lib/database/edit';
import { provideMember } from '#lib/session/session.svelte';
import { clientFrame, FakeSocket, STORED, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import type { MenuEntry } from '#lib/ui/menu';
import { pageMenu } from './page-menu.svelte';
import RowPanel from './RowPanel.svelte';
import { panelRow, panelShown } from './row-panel.svelte';

/** The address, as `$app/state` reads it. */
const route = vi.hoisted(() => ({ url: new URL('https://test.example/') }));
vi.mock('$app/state', () => ({ page: route }));

/** The guards the views stand, each taken away with its view, as SvelteKit's are. */
const guards = vi.hoisted(() => new Set<(navigation: unknown) => void>());
/** What a navigation lands on: the shell's part, set by the harness. */
const landing = vi.hoisted(() => ({ land: (url: URL): void => void url }));
vi.mock('$app/navigation', async () => {
	const { onDestroy } = await import('svelte');
	return {
		beforeNavigate: (guard: (navigation: unknown) => void) => {
			guards.add(guard);
			onDestroy(() => guards.delete(guard));
		},
		goto: vi.fn(async (to: string | URL) => {
			const url = new URL(to, route.url);
			let cancelled = false;
			const navigation = { type: 'goto', willUnload: false, from: { url: route.url }, to: { url }, cancel: () => (cancelled = true) };
			for (const guard of [...guards]) guard(navigation);
			if (!cancelled) landing.land(url);
		}),
		replaceState: vi.fn()
	};
});

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const MEMBER = 'u-1';
const DB = 'db-1';
const ORIGIN = 'https://test.example';

function pageOf(id: string, title: string, database: boolean, parent: string | null): Page {
	return {
		id,
		parent_id: parent,
		position: 'a0',
		template: false,
		database,
		title,
		created_by: { id: MEMBER, name: 'U' },
		edited_by: { id: MEMBER, name: 'U' },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

function wireRow(id: string, title: string): DatabaseRow {
	return {
		id,
		title,
		position: `p-${id}`,
		number: 1,
		created_by: MEMBER,
		created_at: '2026-12-18T00:00:00.000Z',
		edited_by: MEMBER,
		edited_at: '2026-12-18T00:00:00.000Z',
		values: []
	};
}

/** The database's document: *Notes* and a *Status* property; `board`: shown as a board. */
function databaseRoom(board = false): { room: Y.Doc; notes: string; status: string; board: string | null } {
	const room = new Y.Doc();
	room.getText('title').insert(0, 'Tasks');
	const edit = new DatabaseEdit(room);
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const status = edit.addProperty({ type: 'status', name: 'Status' }) as string;
	const boardView = board ? edit.addView('board', 'Board') : null;
	return { room, notes, status, board: boardView };
}

function rowRoom(title: string): Y.Doc {
	const room = new Y.Doc();
	room.getText('title').insert(0, title);
	return room;
}

/** Every socket the views opened, with the address each went to. */
const sockets: { url: string; socket: FakeSocket }[] = [];

/** The sockets to page `id`'s room, oldest first. */
function socketsOf(id: string): FakeSocket[] {
	return sockets.filter((one) => one.url.endsWith(`/collab/${id}`)).map((one) => one.socket);
}

/** Open the room's socket and answer its `Sync`. */
async function join(socket: FakeSocket, room: Y.Doc): Promise<void> {
	socket.serverOpen();
	socket.serverSend(syncedFrame(room, clientFrame(socket.sent[0]).body));
	await tick();
}

/** The edits a socket sent and was not told were stored, answered stored. */
const acked = new WeakMap<FakeSocket, number>();
function storeAll(socket: FakeSocket): void {
	const edits = socket.sent.filter((message) => clientFrame(message).tag === 0x01).length;
	for (let i = acked.get(socket) ?? 0; i < edits; i++) socket.serverSend(STORED);
	acked.set(socket, edits);
}

const frame = ((anchor: unknown, props: { client: QueryClient; component: unknown; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(props.component as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; component: unknown; viewProps: Record<string, unknown> }>;

interface Harness {
	split: HTMLElement;
	page: ReturnType<typeof mount>;
	panel: ReturnType<typeof mount> | null;
	panelProps: { row: string; database: string } | null;
	client: QueryClient;
}

let harness: Harness | null = null;
let proxy: <T>(value: T) => T;
let firstPath = '/';

beforeAll(async () => {
	// `svelte/internal/client` ships no types; `proxy` is what the `$state` macro compiles to.
	// @ts-expect-error untyped internal module
	({ proxy } = (await import('svelte/internal/client')) as { proxy: <T>(value: T) => T });
	firstPath = location.pathname + location.search;
	await browserPage.viewport(1280, 800);
});

/** The database's page at `address`, the panel beside it when the address names a row, as the shell lays them out. */
async function mountAt(address: string, rows: DatabaseRow[]): Promise<Harness> {
	const client = testQueryClient();
	const dbPage = pageOf(DB, 'Tasks', true, null);
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.tree.queryKey(), queryFn: async () => [dbPage] }));
	vi.spyOn(api.pagesservice.templates, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.templates.queryKey(), queryFn: async () => [] }));
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.places, 'call').mockImplementation(async ({ ids }) =>
		ids.map((one): PagePlace => (one === DB ? { page: dbPage, standing: true, above: [] } : { page: pageOf(one, 'Row', false, DB), standing: true, above: [dbPage] }))
	);
	vi.spyOn(api.databasesservice.rows, 'call').mockImplementation(async () => rows.map((r) => ({ ...r })));
	vi.spyOn(api.databasesservice.createRows, 'call').mockImplementation(async (input) => {
		const made = input.rows.map((r) => wireRow(r.id, r.title ?? ''));
		rows.push(...made);
		return made;
	});
	client.setQueryData(api.pagesservice.tree.queryKey(), [dbPage]);
	client.setQueryData(api.pagesservice.templates.queryKey(), []);
	vi.stubGlobal(
		'WebSocket',
		function FakeWebSocket(url: string): FakeSocket {
			const socket = new FakeSocket();
			sockets.push({ url, socket });
			return socket;
		} as unknown as typeof WebSocket
	);

	const split = document.createElement('div');
	split.style.cssText = 'display:flex;position:relative;height:700px;width:1200px';
	const scroller = document.createElement('div');
	scroller.dataset.pageScroller = '';
	scroller.style.cssText = 'flex:1;min-width:0;overflow:auto';
	split.append(scroller);
	document.body.append(split);
	const h: Harness = {
		split,
		page: mount(frame, { target: scroller, props: { client, component: LivePageView, viewProps: { id: DB } } }),
		panel: null,
		panelProps: null,
		client
	};
	harness = h;
	landing.land = (url) => land(h, url);
	land(h, new URL(address, ORIGIN));
	await tick();
	return h;
}

/** The shell's part: the address landed on, and the panel opened, changed or closed by it. */
function land(h: Harness, url: URL): void {
	route.url = url;
	// The view that takes a title to select checks the browser's own address.
	history.replaceState(history.state, '', url.pathname + url.search);
	const row = panelRow(url);
	panelShown.database = row === null ? null : DB;
	panelShown.row = row;
	if (row === null) {
		if (h.panel !== null) void unmount(h.panel);
		h.panel = null;
		h.panelProps = null;
		return;
	}
	if (h.panelProps !== null) {
		h.panelProps.row = row;
		flushSync();
		return;
	}
	h.panelProps = proxy({ row, database: DB });
	h.panel = mount(frame, { target: h.split, props: { client: h.client, component: RowPanel, viewProps: h.panelProps } });
}

afterEach(async () => {
	const h = harness;
	harness = null;
	if (h !== null) {
		if (h.panel !== null) await unmount(h.panel);
		await unmount(h.page);
		h.split.remove();
	}
	panelShown.database = null;
	panelShown.row = null;
	sockets.length = 0;
	history.replaceState(history.state, '', firstPath);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.mocked(goto).mockClear();
	toastStub.mockReset();
	localStorage.clear();
	await browserPage.viewport(1280, 800);
});

const panelEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-row-panel]');
const inPanel = (selector: string): HTMLElement | null => panelEl()?.querySelector<HTMLElement>(selector) ?? null;
// What a row of the ⋯ says, whatever its kind.
const entryText = (one: MenuEntry): string => ('label' in one ? one.label : 'section' in one ? one.section : one.note);
const inPage = (h: Harness, selector: string): HTMLElement | null => h.split.querySelector<HTMLElement>(`[data-page-scroller] ${selector}`);
const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const rowEl = (h: Harness, row: string): HTMLElement | null => inPage(h, `[data-row="${row}"]`);
const lastGoto = (): string => {
	const calls = vi.mocked(goto).mock.calls;
	const to = calls.at(-1)?.[0];
	return to === undefined ? '' : new URL(to, ORIGIN).pathname + new URL(to, ORIGIN).search;
};

/** The database's page joined and its rows drawn. */
async function joinPage(h: Harness, room: Y.Doc, rows: string[]): Promise<void> {
	await expect.poll(() => socketsOf(DB)[0]).toBeDefined();
	await join(socketsOf(DB)[0], room);
	await expect.poll(() => [...h.split.querySelectorAll<HTMLElement>('[data-page-scroller] [role="row"][data-row]')].map((el) => el.dataset.row)).toEqual(rows);
}

/** The panel's row joined, and its database's room beside it. */
async function joinPanel(row: string, room: Y.Doc, db: Y.Doc): Promise<void> {
	await expect.poll(() => socketsOf(row).at(-1)).toBeDefined();
	await join(socketsOf(row).at(-1) as FakeSocket, room);
	await expect.poll(() => socketsOf(DB).length, { timeout: 3000 }).toBeGreaterThan(1);
	await join(socketsOf(DB).at(-1) as FakeSocket, db);
	await expect.poll(() => text(inPanel('[data-edit="title"]'))).toBe(room.getText('title').toString());
}

describe('opening a row beside its database', () => {
	it('a press on a row opens it in the panel, the address says so, the row is marked and the focus goes in', async () => {
		// Mutation caught: a row opened as its page (or not at all), the address not naming the row, the row in the panel
		// not marked in the view, or the focus left behind in the table.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}`, [wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await joinPage(h, db, ['r1', 'r2']);
		(inPage(h, '[data-row="r1"] .open') as HTMLElement).click();
		expect(lastGoto()).toBe(`/p/${DB}?row=r1`);
		expect(vi.mocked(goto).mock.calls.at(-1)?.[1]).toEqual({ replace: false, reset: false });
		await joinPanel('r1', rowRoom('One'), db);
		expect(rowEl(h, 'r1')?.getAttribute('aria-current')).toBe('true');
		expect(rowEl(h, 'r2')?.hasAttribute('aria-current')).toBe(false);
		expect(panelEl()?.contains(document.activeElement)).toBe(true);
	});

	it('an address naming a row opens the panel with it, and the row\'s menu opens it as a page', async () => {
		// Mutation caught: the row in the address read nowhere (a reload loses the panel), or *Open as page* opening the
		// panel again instead of the row's page.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r2`, [wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await joinPage(h, db, ['r1', 'r2']);
		await joinPanel('r2', rowRoom('Two'), db);
		expect(text(inPanel('[data-panel-position]'))).toBe('2 / 2');
		await userEvent.click(inPanel('[data-panel-page]') as HTMLElement);
		await expect.poll(() => lastGoto()).toBe('/p/r2');
	});

	it('previous and next walk the rows as the view shows them, its search left out, and the keys do too', async () => {
		// Mutation caught: the rows walked in their stored order or all of them (a row the search hides reached), the
		// position counted against all rows, the arrows enabled past the ends, or the keys deaf.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}`, [wireRow('r1', 'Alpha'), wireRow('r2', 'Beta'), wireRow('r3', 'Alpine')]);
		await joinPage(h, db, ['r1', 'r2', 'r3']);
		(inPage(h, '.db-search') as HTMLInputElement).focus();
		await userEvent.keyboard('Alp');
		await expect.poll(() => [...h.split.querySelectorAll<HTMLElement>('[data-page-scroller] [role="row"][data-row]')].map((el) => el.dataset.row)).toEqual(['r1', 'r3']);
		(inPage(h, '[data-row="r1"] .open') as HTMLElement).click();
		await joinPanel('r1', rowRoom('Alpha'), db);
		expect(text(inPanel('[data-panel-position]'))).toBe('1 / 2');
		expect((inPanel('[data-panel-previous]') as HTMLButtonElement).disabled).toBe(true);
		await userEvent.click(inPanel('[data-panel-next]') as HTMLElement);
		await expect.poll(() => lastGoto()).toBe(`/p/${DB}?row=r3`);
		expect(vi.mocked(goto).mock.calls.at(-1)?.[1]).toEqual({ replace: true, reset: false });
		await expect.poll(() => text(inPanel('[data-panel-position]'))).toBe('2 / 2');
		expect((inPanel('[data-panel-next]') as HTMLButtonElement).disabled).toBe(true);
		panelEl()?.focus();
		await userEvent.keyboard('{Control>}{Shift>}k{/Shift}{/Control}');
		await expect.poll(() => lastGoto()).toBe(`/p/${DB}?row=r1`);
	});
});

describe('the database locked meanwhile', () => {
	it('the panel still knows where its row stands', async () => {
		// Mutation caught: the view made afresh by the lock losing its rows to the one it replaces: previous and next dead.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await joinPage(h, db, ['r1', 'r2']);
		await joinPanel('r1', rowRoom('One'), db);
		expect(text(inPanel('[data-panel-position]'))).toBe('1 / 2');
		const lock = (pageMenu.entries?.() ?? []).find((one) => entryText(one) === m.page_lock());
		if (lock === undefined || !('action' in lock)) throw new Error('no lock row');
		lock.action?.();
		await expect.poll(() => inPage(h, '[data-database] [data-row="r1"]')).not.toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(text(inPanel('[data-panel-position]'))).toBe('1 / 2');
	});
});

describe('what stays the page\'s', () => {
	it("the window's title, the ⋯ and the search's document stay the database's while a row stands beside it", async () => {
		// Mutation caught: the panel's view claiming what is one a window — the tab's title, the topbar's ⋯ (its rows
		// doubled or the row's), the search's *In current page*.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		await expect.poll(() => document.title).toBe('Tasks');
		const before = (pageMenu.entries?.() ?? []).map(entryText);
		(inPage(h, '[data-row="r1"] .open') as HTMLElement).click();
		await joinPanel('r1', rowRoom('One'), db);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(document.title).toBe('Tasks');
		expect((pageMenu.entries?.() ?? []).map(entryText)).toEqual(before);
		expect(openTitle.id).toBe(DB);
		expect(openDocument.id).toBe(DB);
	});
});

describe('two editors in one window', () => {
	it("Ctrl+Z in the panel takes back the row's text and nothing of the database; on the page's body one step only", async () => {
		// Mutation caught: a key answered by both editors (two steps for one press, the database's title taken back from
		// the panel), or one pressed on nothing in particular going to the page behind.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		await userEvent.click(inPage(h, '[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		await expect.poll(() => text(inPage(h, '[data-edit="title"]'))).toBe('Tasks!');
		(inPage(h, '[data-row="r1"] .open') as HTMLElement).click();
		await joinPanel('r1', rowRoom('One'), db);
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End} A');
		await expect.poll(() => text(inPanel('[data-edit="title"]'))).toBe('One A');
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => text(inPanel('[data-edit="title"]'))).toBe('One');
		expect(text(inPage(h, '[data-edit="title"]'))).toBe('Tasks!');

		await userEvent.keyboard('{End} B');
		await expect.poll(() => text(inPanel('[data-edit="title"]'))).toBe('One B');
		(document.activeElement as HTMLElement).blur();
		expect(document.activeElement).toBe(document.body);
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => text(inPanel('[data-edit="title"]'))).toBe('One');
		expect(text(inPage(h, '[data-edit="title"]'))).toBe('Tasks!');
	});

	it("Ctrl+Z in the page's title takes back its text and nothing of the row in the panel", async () => {
		// Mutation caught: the page's editor deaf to its own key while the panel stands, or the panel's answering it too.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		await joinPanel('r1', rowRoom('One'), db);
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End} A');
		await userEvent.click(inPage(h, '[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		await expect.poll(() => text(inPage(h, '[data-edit="title"]'))).toBe('Tasks!');
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => text(inPage(h, '[data-edit="title"]'))).toBe('Tasks');
		expect(text(inPanel('[data-edit="title"]'))).toBe('One A');
	});

	it("Ctrl+Z on a cell of the table takes back the cell and nothing of the row's text in the panel", async () => {
		// Mutation caught: the panel's editor answering a key pressed in the view behind (the row's text taken back with,
		// or instead of, the cell).
		const { room: db, notes } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One')]);
		const setValues = vi.spyOn(api.databasesservice.setValues, 'call').mockImplementation(async (input) => ({
			...wireRow('r1', 'One'),
			values: input.values.flatMap((v) => (typeof v.text === 'string' ? [{ property_id: v.property_id, text: v.text }] : []))
		}));
		await joinPage(h, db, ['r1']);
		await joinPanel('r1', rowRoom('One'), db);
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End} A');
		const cell = (): HTMLElement => inPage(h, `[data-row="r1"] [data-cell][data-prop="${notes}"]`) as HTMLElement;
		await userEvent.click(cell());
		await userEvent.keyboard('Hi{Enter}');
		await expect.poll(() => setValues.mock.calls.length).toBe(1);
		cell().focus();
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => setValues.mock.calls.length).toBe(2);
		expect(JSON.stringify(setValues.mock.calls[1][0])).not.toContain('Hi');
		expect(text(inPanel('[data-edit="title"]'))).toBe('One A');
	});
});

describe('nothing typed is lost', () => {
	it('next with an edit not stored waits for it, then goes, asking nothing', async () => {
		// Mutation caught: the row left before its edit was stored, or a question asked of an edit about to be stored.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await joinPage(h, db, ['r1', 'r2']);
		await joinPanel('r1', rowRoom('One'), db);
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => true);
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		const rowSocket = socketsOf('r1').at(-1) as FakeSocket;
		await expect.poll(() => rowSocket.sent.some((message) => clientFrame(message).tag === 0x01)).toBe(true);
		const calls = vi.mocked(goto).mock.calls.length;
		await userEvent.click(inPanel('[data-panel-next]') as HTMLElement);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(vi.mocked(goto).mock.calls.length).toBe(calls);
		storeAll(rowSocket);
		await expect.poll(() => lastGoto()).toBe(`/p/${DB}?row=r2`);
		expect(ask).not.toHaveBeenCalled();
	});

	it('next with a dead socket asks once, after the wait, and a second press meanwhile does nothing', async () => {
		// Mutation caught: no question (the edit goes with the row), a question before the wait, the guard asking a
		// second time after `leave` was answered, or a second press starting a second wait.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await joinPage(h, db, ['r1', 'r2']);
		await joinPanel('r1', rowRoom('One'), db);
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => true);
		const rowSocket = socketsOf('r1').at(-1) as FakeSocket;
		rowSocket.serverClose(1006);
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		const calls = vi.mocked(goto).mock.calls.length;
		await userEvent.click(inPanel('[data-panel-next]') as HTMLElement);
		await userEvent.click(inPanel('[data-panel-next]') as HTMLElement);
		await new Promise((resolve) => setTimeout(resolve, 1000));
		expect(ask).not.toHaveBeenCalled();
		await expect.poll(() => lastGoto(), { timeout: 4000 }).toBe(`/p/${DB}?row=r2`);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(vi.mocked(goto).mock.calls.length).toBe(calls + 1);
	});

	it('Open as page with both views holding something asks one question, and a later navigation its own', async () => {
		// Mutation caught: the page behind asking again after the panel's question was answered, or that answer standing
		// on for a navigation it was not given to.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		await joinPanel('r1', rowRoom('One'), db);
		for (const socket of [...socketsOf('r1'), ...socketsOf(DB)]) socket.serverClose(1006);
		await userEvent.click(inPage(h, '[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => true);
		await userEvent.click(inPanel('[data-panel-page]') as HTMLElement);
		await expect.poll(() => lastGoto(), { timeout: 4000 }).toBe('/p/r1');
		expect(ask).toHaveBeenCalledTimes(1);
		const later = { type: 'goto', willUnload: false, from: { url: route.url }, to: { url: new URL('/p/elsewhere', ORIGIN) }, cancel: () => {} };
		for (const guard of [...guards]) guard(later);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it('Back with both views holding something asks one question', async () => {
		// Mutation caught: each view asking its own question for one navigation, or the panel's guard deaf because the
		// path stays the database's.
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		await joinPanel('r1', rowRoom('One'), db);
		await userEvent.click(inPage(h, '[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		await userEvent.click(inPanel('[data-edit="title"]') as HTMLElement);
		await userEvent.keyboard('{End}!');
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => false);
		let cancelled = 0;
		const navigation = {
			type: 'popstate',
			willUnload: false,
			from: { url: route.url },
			to: { url: new URL('/p/elsewhere', ORIGIN) },
			cancel: () => (cancelled += 1)
		};
		for (const guard of [...guards]) guard(navigation);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(cancelled).toBeGreaterThan(0);
	});
});

describe('Escape and the focus', () => {
	it("Escape in an open value editor closes the editor, not the panel; on the panel's box it closes the panel", async () => {
		// Mutation caught: Escape closing the panel over an editor that took it (what was typed in it lost with the
		// row), or deaf when nothing took it; the focus not given back to the row as the panel closes.
		const { room: db, notes } = databaseRoom();
		const h = await mountAt(`/p/${DB}?row=r1`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		await joinPanel('r1', rowRoom('One'), db);
		await expect.poll(() => inPanel(`[data-value="${notes}"]`)).not.toBeNull();
		await userEvent.click(inPanel(`[data-value="${notes}"]`) as HTMLElement);
		await expect.poll(() => inPanel('[data-cell-input] input, [data-cell-input] textarea')).not.toBeNull();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => inPanel('[data-cell-input] input, [data-cell-input] textarea')).toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(panelEl()).not.toBeNull();
		expect(lastGoto()).toBe('');
		panelEl()?.focus();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => panelEl()).toBeNull();
		expect(lastGoto()).toBe(`/p/${DB}`);
		await expect.poll(() => rowEl(h, 'r1')?.contains(document.activeElement)).toBe(true);
	});

	it('a card just made on a board opens in the panel with its title focused', async () => {
		// Mutation caught: a new card opened as its page, or in the panel with the focus on the box instead of the title.
		const { room: db, board } = databaseRoom(true);
		const h = await mountAt(`/p/${DB}?v=${board}`, []);
		await expect.poll(() => socketsOf(DB)[0]).toBeDefined();
		await join(socketsOf(DB)[0], db);
		await expect.poll(() => inPage(h, '[data-database-board] button.add')).not.toBeNull();
		(inPage(h, '[data-database-board] button.add') as HTMLElement).click();
		await expect.poll(() => panelRow(route.url)).not.toBeNull();
		const row = panelRow(route.url) as string;
		await join(socketsOf(row).at(-1) as FakeSocket, rowRoom(''));
		await expect.poll(() => document.activeElement === inPanel('[data-edit="title"]')).toBe(true);
	});

	it('in a window with no room for it, a row opens as its page', async () => {
		// Mutation caught: the panel squeezed into a narrow window.
		await browserPage.viewport(700, 800);
		const { room: db } = databaseRoom();
		const h = await mountAt(`/p/${DB}`, [wireRow('r1', 'One')]);
		await joinPage(h, db, ['r1']);
		(inPage(h, '[data-row="r1"] .open') as HTMLElement).click();
		await expect.poll(() => lastGoto()).toBe('/p/r1');
	});
});
