/**
 * A database shown in another page (D-056) in real Chromium: an ordinary page holding database blocks, the side panel
 * beside it as the shell lays it out, over fake rooms of `#lib/test-support/fake-room` (every socket the page opens is
 * one) and the API answered by stand-ins. What is asked is what a member meets: the database joined only near the window
 * and once however many blocks show it, the view's keys and Ctrl+Z its own and the text's its own, the arrows and
 * Backspace passing the block, a cell typed holding the page, a row opened beside the page, a database in the trash.
 * Each test names the mutation it catches.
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
import type { DatabaseRow, Page, PagePlace, RowValuesSetInput } from '#lib/api/generated';
import { DatabaseEdit } from '#lib/database/edit';
import { readDatabase, viewsOf } from '#lib/database/read';
import { provideMember } from '#lib/session/session.svelte';
import { anyUnsaved } from '#lib/session/unsaved';
import RowPanel from '#lib/shell/RowPanel.svelte';
import { panelRow, panelShown } from '#lib/shell/row-panel.svelte';
import { clientFrame, editFrame, FakeSocket, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import LivePageView from './LivePageView.svelte';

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
const HOST = 'pg-1';
const DB = 'db-1';
const ORIGIN = 'https://test.example';
const SET = 'SETaaaaaaaaa';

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

function wireRow(id: string, title: string, values: DatabaseRow['values'] = []): DatabaseRow {
	return {
		id,
		title,
		position: `p-${id}`,
		number: 1,
		created_by: MEMBER,
		created_at: '2026-12-18T00:00:00.000Z',
		edited_by: MEMBER,
		edited_at: '2026-12-18T00:00:00.000Z',
		values
	};
}

/** The database's document: a *Notes* property, a board of its own, and a list of the block with `SET`. */
function databaseRoom(): { room: Y.Doc; notes: string } {
	const room = new Y.Doc();
	room.getText('title').insert(0, 'Tasks');
	const edit = new DatabaseEdit(room);
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	edit.addView('board', 'Own board');
	const block = new DatabaseEdit(room, SET);
	block.addView('list', 'Block list');
	return { room, notes };
}

/** The host page's document: `blocks` in order, each `{ type, text?, page?, set? }`. */
function hostRoom(blocks: Array<{ id: string; type: string; text?: string; page?: string; set?: string }>): Y.Doc {
	const room = new Y.Doc();
	room.getText('title').insert(0, 'Project');
	room.transact(() => {
		blocks.forEach((b, i) => {
			const map = new Y.Map<unknown>();
			room.getMap('blocks').set(b.id, map);
			map.set('type', b.type);
			map.set('pos', `a${i}`);
			map.set('html', new Y.Text(b.text ?? ''));
			if (b.page !== undefined) map.set('page', b.page);
			if (b.set !== undefined) map.set('set', b.set);
		});
	});
	return room;
}

/** Every socket the views opened, with the address each went to. */
const sockets: { url: string; socket: FakeSocket }[] = [];

function socketsOf(id: string): FakeSocket[] {
	return sockets.filter((one) => one.url.endsWith(`/collab/${id}`)).map((one) => one.socket);
}

async function join(socket: FakeSocket, room: Y.Doc): Promise<void> {
	socket.serverOpen();
	socket.serverSend(syncedFrame(room, clientFrame(socket.sent[0]).body));
	await tick();
}

const frame = ((anchor: unknown, props: { client: QueryClient; component: unknown; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(props.component as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; component: unknown; viewProps: Record<string, unknown> }>;

interface Harness {
	split: HTMLElement;
	scroller: HTMLElement;
	page: ReturnType<typeof mount>;
	panel: ReturnType<typeof mount> | null;
	panelProps: { row: string; database: string } | null;
	client: QueryClient;
	setValues: ReturnType<typeof vi.fn<(input: RowValuesSetInput) => Promise<DatabaseRow>>>;
}

let harness: Harness | null = null;
let proxy: <T>(value: T) => T;
let firstPath = '/';

beforeAll(async () => {
	// @ts-expect-error untyped internal module
	({ proxy } = (await import('svelte/internal/client')) as { proxy: <T>(value: T) => T });
	firstPath = location.pathname + location.search;
	await browserPage.viewport(1280, 800);
});

/** The host page at `/p/HOST`, its database's rows `rows`, as the shell lays it out. */
async function mountHost(rows: DatabaseRow[]): Promise<Harness> {
	const client = testQueryClient();
	const host = pageOf(HOST, 'Project', false, null);
	const db = pageOf(DB, 'Tasks', true, HOST);
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.tree.queryKey(), queryFn: async () => [host, db] }));
	vi.spyOn(api.pagesservice.templates, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.templates.queryKey(), queryFn: async () => [] }));
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.places, 'call').mockImplementation(async ({ ids }) =>
		ids.map((one): PagePlace => ({ page: pageOf(one, 'Row', false, DB), standing: true, above: [host, db] }))
	);
	vi.spyOn(api.databasesservice.rows, 'call').mockImplementation(async () => rows.map((r) => ({ ...r })));
	const setValues = vi.fn<(input: RowValuesSetInput) => Promise<DatabaseRow>>(async (input) => {
		const at = rows.findIndex((r) => r.id === input.id);
		const values = input.values.filter((v) => typeof v.text === 'string').map((v) => ({ property_id: v.property_id, text: v.text }));
		rows[at] = { ...rows[at], values };
		return rows[at];
	});
	vi.spyOn(api.databasesservice.setValues, 'call').mockImplementation((input) => setValues(input));
	client.setQueryData(api.pagesservice.tree.queryKey(), [host, db]);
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
	scroller.className = 'scroller';
	scroller.style.cssText = 'flex:1;min-width:0;overflow:auto';
	split.append(scroller);
	document.body.append(split);
	const h: Harness = {
		split,
		scroller,
		page: mount(frame, { target: scroller, props: { client, component: LivePageView, viewProps: { id: HOST } } }),
		panel: null,
		panelProps: null,
		client,
		setValues
	};
	harness = h;
	landing.land = (url) => land(h, url);
	land(h, new URL(`/p/${HOST}`, ORIGIN));
	await tick();
	return h;
}

/** The shell's part: the address landed on, and the panel opened, changed or closed by it. */
function land(h: Harness, url: URL): void {
	route.url = url;
	history.replaceState(history.state, '', url.pathname + url.search);
	const row = panelRow(url);
	panelShown.database = row === null ? null : HOST;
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
	h.panelProps = proxy({ row, database: HOST });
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
});

const inPage = (h: Harness, selector: string): HTMLElement | null => h.scroller.querySelector<HTMLElement>(selector);
const blockOf = (h: Harness, id: string): HTMLElement | null => inPage(h, `.blk[data-id="${id}"]`);
const txt = (h: Harness, id: string): HTMLElement => inPage(h, `.blk[data-id="${id}"] .txt`) as HTMLElement;
const cellOf = (h: Harness, row: string, prop: string): HTMLElement | null =>
	inPage(h, `[data-database-block] [data-row="${CSS.escape(row)}"] [data-cell][data-prop="${CSS.escape(prop)}"]`);

/** The host page joined over `room`, the database's room answered as it opens. */
async function openHost(h: Harness, room: Y.Doc): Promise<void> {
	await expect.poll(() => socketsOf(HOST).length).toBe(1);
	await join(socketsOf(HOST)[0], room);
}

async function joinDatabase(room: Y.Doc): Promise<void> {
	await expect.poll(() => socketsOf(DB).length).toBe(1);
	await join(socketsOf(DB)[0], room);
}

describe('a database shown in a page', () => {
	it('is joined only once its block comes near the window, its place keeping a height meanwhile', async () => {
		// Mutation caught: the database joined as the page opens (every block of a long page joins its room at once), the
		// observer never joining it, or the place left without a height while it is read (the page jumps).
		const { room } = databaseRoom();
		const filler = Array.from({ length: 80 }, (_, i) => ({ id: `f${i}`, type: 'p', text: `Line ${i}` }));
		const host = hostRoom([...filler, { id: 'dbk', type: 'database', page: DB }]);
		const h = await mountHost([wireRow('r1', 'One')]);
		await openHost(h, host);
		await expect.poll(() => blockOf(h, 'dbk')).not.toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(socketsOf(DB)).toHaveLength(0);
		const box = inPage(h, '[data-database-block]') as HTMLElement;
		expect(box.offsetHeight).toBeGreaterThanOrEqual(200);
		h.scroller.scrollTop = h.scroller.scrollHeight;
		await joinDatabase(room);
		await expect.poll(() => inPage(h, '[data-database-block] [data-row="r1"]')).not.toBeNull();
		expect(inPage(h, '[data-database-block] .dbb-name')).toHaveProperty('value', 'Tasks');
	});

	it('two blocks of one database join it once, each showing the views of its own place', async () => {
		// Mutation caught: each block joining the database's room and reading its rows on its own, or a block with a
		// `set` showing the database's own views (or the other way round).
		const { room } = databaseRoom();
		const host = hostRoom([
			{ id: 'dbk', type: 'database', page: DB },
			{ id: 'd2', type: 'database', page: DB, set: SET }
		]);
		const h = await mountHost([wireRow('r1', 'One')]);
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => h.scroller.querySelectorAll('[data-database-block] .db').length).toBe(2);
		expect(socketsOf(DB)).toHaveLength(1);
		// read once as it is joined and once more as its room says so, as the database's own page reads it; not once a block
		expect(api.databasesservice.rows.call).toHaveBeenCalledTimes(2);
		const tabs = (id: string): string => blockOf(h, id)?.querySelector('.db-bar')?.textContent ?? '';
		expect(tabs('dbk')).toContain('Own board');
		expect(tabs('dbk')).not.toContain('Block list');
		expect(tabs('d2')).toContain('Block list');
		expect(tabs('d2')).not.toContain('Own board');
	});

	it('a cell typed and taken back with Ctrl+Z leaves the text alone, and the text\'s Ctrl+Z leaves the cell', async () => {
		// Mutation caught: the page's editor answering Ctrl+Z pressed in the view (the text taken back instead of the
		// cell), or the view's undo hearing a key pressed in the text.
		const { room, notes } = databaseRoom();
		const host = hostRoom([
			{ id: 'b1', type: 'p', text: '' },
			{ id: 'dbk', type: 'database', page: DB }
		]);
		const h = await mountHost([wireRow('r1', 'One')]);
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => cellOf(h, 'r1', notes)).not.toBeNull();
		await userEvent.click(txt(h, 'b1'));
		await userEvent.keyboard('Hello');
		await expect.poll(() => txt(h, 'b1').textContent).toBe('Hello');
		await userEvent.click(cellOf(h, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('Note{Enter}');
		await expect.poll(() => h.setValues.mock.calls.length).toBe(1);
		await expect.poll(() => cellOf(h, 'r1', notes)?.textContent).toContain('Note');
		(cellOf(h, 'r1', notes) as HTMLElement).focus();
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.setValues.mock.calls.length).toBe(2);
		expect(h.setValues.mock.calls[1]?.[0]).toEqual({ id: 'r1', values: [{ property_id: notes }] });
		expect(txt(h, 'b1').textContent).toBe('Hello');
		await userEvent.click(txt(h, 'b1'));
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => txt(h, 'b1').textContent).toBe('');
		expect(h.setValues).toHaveBeenCalledTimes(2);
	});

	it('the arrows pass the block and Backspace beside it selects it', async () => {
		// Mutation caught: the database block left out of `SELECTED_FIRST` (Backspace after it merges into nothing or
		// deletes it), or an editable inside the view taken for the block's own (the caret falls into the table).
		const { room } = databaseRoom();
		const host = hostRoom([
			{ id: 'b1', type: 'p', text: 'Above' },
			{ id: 'dbk', type: 'database', page: DB },
			{ id: 'b3', type: 'p', text: 'Below' }
		]);
		const h = await mountHost([wireRow('r1', 'One')]);
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => inPage(h, '[data-database-block] [data-row="r1"]')).not.toBeNull();
		await userEvent.click(txt(h, 'b1'));
		await userEvent.keyboard('{End}{ArrowDown}');
		await expect.poll(() => document.activeElement).toBe(txt(h, 'b3'));
		await userEvent.keyboard('{Home}{Backspace}');
		await expect.poll(() => [...h.scroller.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.dataset.id)).toEqual(['dbk']);
		expect(txt(h, 'b3').textContent).toBe('Below');
		await userEvent.click(inPage(h, '[data-database-block] .db-bar') as HTMLElement);
		expect(h.scroller.querySelector('.blk[data-selected]')).toBeNull();
	});

	it('a cell typed and not stored holds the page', async () => {
		// Mutation caught: the page's gate deaf to the databases its blocks show (a cell on its way lost to a sign-out or
		// a navigation unasked).
		const { room, notes } = databaseRoom();
		const host = hostRoom([{ id: 'dbk', type: 'database', page: DB }]);
		const h = await mountHost([wireRow('r1', 'One')]);
		h.setValues.mockImplementation(() => new Promise<never>(() => {}));
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => cellOf(h, 'r1', notes)).not.toBeNull();
		expect(anyUnsaved()).toBe(false);
		await userEvent.click(cellOf(h, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('kept{Enter}');
		await expect.poll(() => h.setValues.mock.calls.length).toBe(1);
		expect(anyUnsaved()).toBe(true);
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => false);
		await goto('/p/other');
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('a row opens in the panel beside the page, walked in the block\'s order, and closing it leaves the page', async () => {
		// Mutation caught: the row opened beside the database's own page (`/p/<database>?row=`, the page left), the
		// panel's next walking nothing (the block's rows never handed to it), or the address left naming the row.
		const { room } = databaseRoom();
		const host = hostRoom([{ id: 'dbk', type: 'database', page: DB }]);
		const h = await mountHost([wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => inPage(h, '[data-database-block] [data-row="r1"] .open')).not.toBeNull();
		(inPage(h, '[data-database-block] [data-row="r1"] .open') as HTMLElement).click();
		const asked = (): string => {
			const to = vi.mocked(goto).mock.calls.at(-1)?.[0];
			const url = to === undefined ? null : new URL(to, ORIGIN);
			return url === null ? '' : url.pathname + url.search;
		};
		await expect.poll(asked).toBe(`/p/${HOST}?row=r1`);
		await expect.poll(() => document.querySelector('[data-row-panel]')).not.toBeNull();
		await expect.poll(() => document.querySelector('[data-panel-position]')?.textContent?.trim()).toBe('1 / 2');
		(document.querySelector('[data-panel-close]') as HTMLElement).click();
		await expect.poll(() => document.querySelector('[data-row-panel]')).toBeNull();
		expect(route.url.pathname + route.url.search).toBe(`/p/${HOST}`);
		expect(blockOf(h, 'dbk')).not.toBeNull();
	});

	it('of two blocks, the panel walks the rows of the one the row was opened from', async () => {
		// Mutation caught: the rows of whichever block kept them last walked, the claim naming the view and not its rows.
		const { room } = databaseRoom();
		const block = new DatabaseEdit(room, SET);
		for (const view of viewsOf(readDatabase(room), SET).views) block.saveFilters(view.id, null, [{ prop: 'title', desc: true }]);
		const host = hostRoom([
			{ id: 'dbk', type: 'database', page: DB },
			{ id: 'd2', type: 'database', page: DB, set: SET }
		]);
		const h = await mountHost([wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => h.scroller.querySelectorAll('[data-database-block] [data-row="r1"]').length).toBe(2);
		(blockOf(h, 'dbk')?.querySelector('[data-row="r1"] .open') as HTMLElement).click();
		await expect.poll(() => document.querySelector('[data-panel-position]')?.textContent?.trim()).toBe('1 / 2');
	});

	it('locked by another member while a cell holds what is no number, it stays open until it is given up', async () => {
		// Mutation caught: the view made afresh as the lock lands, the open editor and what was typed in it gone with it.
		const { room } = databaseRoom();
		const count = new DatabaseEdit(room).addProperty({ type: 'number', name: 'Count' }) as string;
		const h = await mountHost([wireRow('r1', 'One')]);
		await openHost(h, hostRoom([{ id: 'dbk', type: 'database', page: DB }]));
		await joinDatabase(room);
		await expect.poll(() => cellOf(h, 'r1', count)).not.toBeNull();
		await userEvent.click(cellOf(h, 'r1', count) as HTMLElement);
		await userEvent.keyboard('12 apples');
		const field = document.activeElement as HTMLInputElement;
		expect(field.value).toBe('12 apples');
		const before = Y.encodeStateVector(room);
		room.getMap('page').set('locked', true);
		socketsOf(DB)[0].serverSend(editFrame(Y.encodeStateAsUpdate(room, before)));
		await expect.poll(() => inPage(h, '[data-database-block] .dbb-link')).not.toBeNull();
		await tick();
		expect(field.isConnected).toBe(true);
		expect(field.value).toBe('12 apples');
		field.focus();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => field.isConnected).toBe(false);
		expect(h.setValues).not.toHaveBeenCalled();
	});

	it('a database in the trash says so in words, with its link', async () => {
		// Mutation caught: a gone database drawn as an empty table, or nothing said and no way to it.
		const { room } = databaseRoom();
		const host = hostRoom([{ id: 'dbk', type: 'database', page: DB }]);
		const h = await mountHost([]);
		await openHost(h, host);
		await joinDatabase(room);
		socketsOf(DB)[0].serverClose(4404);
		await expect.poll(() => inPage(h, '[data-db-block-gone]')?.textContent).toBe(m.db_block_gone());
		expect(inPage(h, '[data-database-block] .dbb-link')?.getAttribute('href')).toBe(`/p/${DB}`);
		expect(inPage(h, '[data-database-block] .db')).toBeNull();
	});
});

describe('a database made and linked from the slash menu', () => {
	let menus: ReturnType<typeof mount> | null = null;
	afterEach(async () => {
		closeMenu();
		if (menus !== null) await unmount(menus);
		menus = null;
	});

	/** Click the open menu's row whose hint reads `hint`. */
	async function pickByHint(hint: string): Promise<void> {
		const row = (): HTMLElement | undefined =>
			[...document.querySelectorAll<HTMLElement>('[data-slot="menu-content"] .item')].find(
				(one) => one.querySelector('small')?.textContent?.trim() === hint
			);
		await expect.poll(() => row() !== undefined).toBe(true);
		(row() as HTMLElement).click();
	}

	it('/board makes a database under the page as a board by its status, places its block and puts the focus in its name', async () => {
		// Mutation caught: the database made at the top level or before the page's last child; a board made with no
		// status (it would group by nothing) or with rows; the block placed before the database is made, or naming
		// another; the focus left in the text, so the name typed next lands in the page.
		menus = mount(MenuHost, { target: document.body });
		const made = 'db-new-1';
		const created = vi.spyOn(api.databasesservice.create, 'call').mockImplementation(async () => pageOf(made, '', true, HOST));
		const rowsMade = vi.spyOn(api.databasesservice.createRows, 'call').mockImplementation(async () => []);
		const room = new Y.Doc();
		const host = hostRoom([{ id: 'b1', type: 'p', text: '' }]);
		const h = await mountHost([]);
		vi.spyOn(api.pagesservice.tree, 'call').mockImplementation(async () => [pageOf(HOST, 'Project', false, null), pageOf(DB, 'Tasks', true, HOST)]);
		await openHost(h, host);
		await expect.poll(() => blockOf(h, 'b1')).not.toBeNull();
		await userEvent.click(txt(h, 'b1'));
		await userEvent.keyboard('/board');
		await pickByHint(m.slash_db_board_hint());
		await expect.poll(() => created.mock.calls.length).toBe(1);
		const input = created.mock.calls[0]?.[0];
		expect(input?.parent_id).toBe(HOST);
		expect(input?.after_id).toBe(DB);
		expect(input?.title).toBe('');
		expect(input?.properties).toHaveLength(1);
		const status = input?.properties[0];
		expect(status?.type).toBe('status');
		expect(status?.options?.map((one) => one.group)).toEqual(['todo', 'doing', 'done']);
		expect(input?.views).toEqual([expect.objectContaining({ kind: 'board', group: status?.id })]);
		expect(rowsMade).not.toHaveBeenCalled();
		await expect.poll(() => inPage(h, `[data-database-block="${made}"]`)).not.toBeNull();
		expect(blockOf(h, 'b1')).toBeNull();
		await expect.poll(() => socketsOf(made).length).toBe(1);
		const shape = new DatabaseEdit(room);
		shape.addProperty({ type: 'status', name: 'Status', statusNames: { todo: 'A', doing: 'B', done: 'C' } });
		await join(socketsOf(made)[0], room);
		await expect.poll(() => document.activeElement?.classList.contains('dbb-name') === true).toBe(true);
		expect(inPage(h, `[data-database-block="${made}"]`)?.contains(document.activeElement)).toBe(true);
		expect(vi.mocked(goto)).not.toHaveBeenCalled();
	});

	it('a linked view shows a table of its own and writes nothing into the database', async () => {
		// Mutation caught: a block with a fresh `set` showing the database's own views (or another block's), or a view
		// written into the database the moment the block shows (every linked view would change the database's history).
		const { room } = databaseRoom();
		const host = hostRoom([{ id: 'lk', type: 'database', page: DB, set: 'FRESHaaaaaaa' }]);
		const h = await mountHost([wireRow('r1', 'One')]);
		await openHost(h, host);
		await joinDatabase(room);
		await expect.poll(() => inPage(h, '[data-database-block] [data-row="r1"]')).not.toBeNull();
		const bar = blockOf(h, 'lk')?.querySelector('.db-bar')?.textContent ?? '';
		expect(bar).toContain(m.db_kind_table());
		expect(bar).not.toContain('Own board');
		expect(bar).not.toContain('Block list');
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(socketsOf(DB)[0].sent.filter((frame) => clientFrame(frame).tag === 0x01)).toEqual([]);
	});
});
