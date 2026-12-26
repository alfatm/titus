/**
 * A row's page in real Chromium (D-052): the open page of a row with its properties under its title, over two fake rooms
 * of `#lib/test-support/fake-room` — the row's own and its database's — and `places` answered by a stand-in of the API.
 * What is asked here is what a member meets: the properties read from the database's document and the values from the
 * row's, a value written and taken back by the page's Ctrl+Z, a peer's value, nothing typed lost on leaving, the locks,
 * a database's room refused, and which page joins a second room. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';
import { page as browserPage, userEvent } from 'vitest/browser';

import '../../app.css';
import { api } from '#lib/api';
import type { DatabaseRow, Page, PagePlace } from '#lib/api/generated';
import { goto } from '$app/navigation';
import { panelShown } from '#lib/shell/row-panel.svelte';
import { DatabaseEdit } from '#lib/database/edit';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { clientFrame, editFrame, FakeSocket, STORED, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';

/** The navigation guards the views registered, newest last: SvelteKit's router is not here to call them. */
const guards = vi.hoisted(() => [] as ((navigation: unknown) => void)[]);
vi.mock('$app/navigation', () => ({
	beforeNavigate: (guard: (navigation: unknown) => void) => {
		guards.push(guard);
	},
	goto: vi.fn(async () => {}),
	replaceState: vi.fn()
}));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const MEMBER = 'u-1';
// a page id as the server draws it: a relation of the database to itself names it (D-064)
const DB = '0d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6';
/** Each test opens a row of its own: `places` keeps its answers for the whole tab. */
let rowCount = 0;

/** A page as the server answers it. */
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

/** A database's document with one text property, *Notes*. */
function databaseRoom(): { room: Y.Doc; notes: string; edit: DatabaseEdit } {
	const room = new Y.Doc();
	room.getText('title').insert(0, 'Tasks');
	const edit = new DatabaseEdit(room);
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	return { room, notes, edit };
}

/** A row's document titled `Row`, with `values` set. */
function rowRoom(values: Record<string, unknown> = {}): Y.Doc {
	const room = new Y.Doc();
	room.getText('title').insert(0, 'Row');
	for (const [key, value] of Object.entries(values)) room.getMap<unknown>('values').set(key, value);
	return room;
}

interface View {
	id: string;
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	/** The sockets opened so far, with the address each went to. */
	sockets: { url: string; socket: FakeSocket }[];
}

/** Sets the query client and the member on context, as the shell does, and renders the view under them. */
const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(LivePageView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const open: View[] = [];

/** The open page of a fresh row. `parent`: what `places` says stands above it — the database (a row), or an ordinary
 * page (no row); or `template`: the page is a row template of the database (D-060), with nothing above it. */
function mountRow(parent: 'database' | 'page' | 'template' = 'database'): View {
	rowCount += 1;
	// a page id as the server draws it: a relation's value names nothing else
	const id = `00000000-0000-4000-8000-${String(rowCount).padStart(12, '0')}`;
	const client = testQueryClient();
	const dbPage = pageOf(DB, 'Tasks', true, null);
	const above = parent === 'database' ? dbPage : pageOf('plain-1', 'Plain', false, null);
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.tree.queryKey(), queryFn: async () => [dbPage] }));
	vi.spyOn(api.pagesservice.templates, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.templates.queryKey(), queryFn: async () => [] }));
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.places, 'call').mockImplementation(async ({ ids }) =>
		ids.map(
			(one): PagePlace =>
				parent === 'template'
					? { page: { ...pageOf(one, 'Row', false, null), template: true, template_of: DB }, standing: true, above: [] }
					: { page: pageOf(one, 'Row', false, above.id), standing: true, above: [above] }
		)
	);
	vi.spyOn(api.databasesservice.rows, 'call').mockImplementation(async () => []);
	client.setQueryData(api.pagesservice.tree.queryKey(), [dbPage]);
	client.setQueryData(api.pagesservice.templates.queryKey(), []);
	const sockets: View['sockets'] = [];
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: {
			client,
			viewProps: {
				id,
				hash: '',
				deps: {
					open: (url: string) => {
						const socket = new FakeSocket();
						sockets.push({ url, socket });
						return socket;
					},
					check: async (): Promise<CheckAnswer> => 'retry',
					loc: { protocol: 'https:', host: 'test.example' }
				}
			}
		}
	});
	const view: View = { id, app, container, sockets };
	open.push(view);
	return view;
}

/** The last socket opened to page `pageId`'s room. */
function socketOf(v: View, pageId: string): FakeSocket | undefined {
	return v.sockets.findLast((one) => one.url.endsWith(`/collab/${pageId}`))?.socket;
}

/** Open the room's socket and answer its `Sync`. */
async function join(socket: FakeSocket, room: Y.Doc): Promise<void> {
	socket.serverOpen();
	socket.serverSend(syncedFrame(room, clientFrame(socket.sent[0]).body));
	await tick();
}

/** Both rooms joined, the row's first, and the properties drawn. */
async function joinBoth(v: View, row: Y.Doc, db: Y.Doc): Promise<void> {
	await expect.poll(() => socketOf(v, v.id)).toBeDefined();
	await join(socketOf(v, v.id) as FakeSocket, row);
	await expect.poll(() => socketOf(v, DB), { timeout: 3000 }).toBeDefined();
	await join(socketOf(v, DB) as FakeSocket, db);
	await expect.poll(() => v.container.querySelector('[data-row-props]')).not.toBeNull();
}

/** The row's values as the room would hold them after every edit the tab sent. */
function sentValues(socket: FakeSocket, room: Y.Doc): unknown {
	const copy = new Y.Doc();
	Y.applyUpdate(copy, Y.encodeStateAsUpdate(room));
	for (const message of socket.sent) {
		const frame = clientFrame(message);
		if (frame.tag === 0x01) Y.applyUpdate(copy, frame.body);
	}
	return copy.getMap('values').toJSON();
}

/** The edits of the tab stored so far, by socket. */
const acked = new WeakMap<FakeSocket, number>();

/** The room stores every edit the tab has sent and not yet heard stored: the tab sends the next one only then. Answers
 * the row's values as the room then holds them. */
function storeAll(socket: FakeSocket, room: Y.Doc): unknown {
	const edits = socket.sent.filter((message) => clientFrame(message).tag === 0x01).length;
	for (let i = acked.get(socket) ?? 0; i < edits; i++) socket.serverSend(STORED);
	acked.set(socket, edits);
	return sentValues(socket, room);
}

/** A peer's edit of `room`, sent down `socket` and kept in the room. */
function peerEdit(room: Y.Doc, socket: FakeSocket, change: (peer: Y.Doc) => void): void {
	const peer = new Y.Doc();
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(room));
	change(peer);
	const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(room));
	Y.applyUpdate(room, update);
	socket.serverSend(editFrame(update));
}

const valueEl = (v: View, prop: string): HTMLElement | null => v.container.querySelector<HTMLElement>(`[data-value="${CSS.escape(prop)}"]`);
const nameEl = (v: View, prop: string): HTMLElement | null => v.container.querySelector<HTMLElement>(`[data-name="${CSS.escape(prop)}"]`);
const titleEl = (v: View): HTMLElement | null => v.container.querySelector<HTMLElement>('[data-edit="title"]');
const field = (): HTMLInputElement | HTMLTextAreaElement | null =>
	document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-cell-input] input, [data-cell-input] textarea');
const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(async () => {
	while (open.length > 0) {
		const view = open.pop() as View;
		await unmount(view.app);
		view.container.remove();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
});

describe("a row's page", () => {
	it("shows the row's properties under its title, named by its database's document, valued by its own", async () => {
		// Mutation caught: the properties read from anything but the database's document (no line, or the wrong names),
		// the values from anything but the row's, or the head drawn somewhere other than under the title.
		const { room: db, notes } = databaseRoom();
		const row = rowRoom({ [notes]: { text: 'Hello' } });
		const v = mountRow();
		await joinBoth(v, row, db);
		const list = v.container.querySelector('.page-head [data-row-props] dl');
		expect([...(list?.querySelectorAll('dt') ?? [])].map(text)).toEqual(['Notes']);
		expect(text(valueEl(v, notes))).toBe('Hello');
		expect(text(titleEl(v))).toBe('Row');
	});

	it('writes a value into the row\'s document, and Ctrl+Z takes it back, then the text typed before it', async () => {
		// Mutation caught: a value written anywhere but the row's own document (a `setValues` call, the database's
		// document), a value no step of the page's undo, steps taken back out of the order made, or the focus moved off the
		// value by its undo.
		const { room: db, notes } = databaseRoom();
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		const rowSocket = socketOf(v, v.id) as FakeSocket;
		const setValues = vi.spyOn(api.databasesservice.setValues, 'call');

		await userEvent.click(titleEl(v) as HTMLElement);
		await userEvent.keyboard('{End} one');
		await expect.poll(() => text(titleEl(v))).toBe('Row one');
		await userEvent.click(valueEl(v, notes) as HTMLElement);
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('Hi{Enter}');
		await expect.poll(() => storeAll(rowSocket, row)).toEqual({ [notes]: { text: 'Hi' } });
		expect(setValues).not.toHaveBeenCalled();
		expect(sentValues(socketOf(v, DB) as FakeSocket, db)).toEqual({});
		await expect.poll(() => document.activeElement).toBe(valueEl(v, notes));

		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => text(valueEl(v, notes))).toBe(m.db_value_empty());
		expect(text(titleEl(v))).toBe('Row one');
		expect(document.activeElement).toBe(valueEl(v, notes));
		await expect.poll(() => storeAll(rowSocket, row)).toEqual({});

		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => text(titleEl(v))).toBe('Row');
		expect(text(valueEl(v, notes))).toBe(m.db_value_empty());
	});

	it('writes what an automation sets in the same transaction as the value, one step of Ctrl+Z (D-069)', async () => {
		// Mutation caught: the automations left out of a value written on a row's page, or their write a transaction (and an
		// undo step) of its own.
		const { room: db, notes, edit } = databaseRoom();
		const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
		const auto = edit.addAutomation('Noted', done, { value: { check: true } }) as string;
		edit.setTrigger(auto, { prop: notes });
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		const rowSocket = socketOf(v, v.id) as FakeSocket;
		await userEvent.click(valueEl(v, notes) as HTMLElement);
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('Hi{Enter}');
		await expect.poll(() => storeAll(rowSocket, row)).toEqual({ [notes]: { text: 'Hi' }, [done]: { check: true } });
		expect(rowSocket.sent.filter((message) => clientFrame(message).tag === 0x01)).toHaveLength(1);

		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => storeAll(rowSocket, row)).toEqual({});
	});

	it("shows a value a peer writes into the row", async () => {
		// Mutation caught: the values read once as the page opens, deaf to the row's document after.
		const { room: db, notes } = databaseRoom();
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		peerEdit(row, socketOf(v, v.id) as FakeSocket, (peer) => peer.getMap<unknown>('values').set(notes, { text: 'From Bob' }));
		await expect.poll(() => text(valueEl(v, notes))).toBe('From Bob');
	});

	it('left with an editor of a value open, writes it before the question, and the question is asked', async () => {
		// Mutation caught: the row's head not settled before the leave is weighed — nothing unsaved is seen, nobody is
		// asked, and what was typed goes with the page.
		const { room: db, notes } = databaseRoom();
		const row = rowRoom();
		const v = mountRow();
		const guard = guards[guards.length - 1];
		await joinBoth(v, row, db);
		const rowSocket = socketOf(v, v.id) as FakeSocket;
		await userEvent.click(valueEl(v, notes) as HTMLElement);
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('draft');
		expect(sentValues(rowSocket, row)).toEqual({});
		let writtenBeforeAsked = false;
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => {
			writtenBeforeAsked = text(valueEl(v, notes)) === 'draft';
			return false;
		});
		let cancelled = 0;
		guard({
			type: 'link',
			from: { url: new URL(`https://test.example/p/${v.id}`) },
			to: { url: new URL('https://test.example/p/other') },
			cancel: () => (cancelled += 1)
		});
		expect(ask).toHaveBeenCalledTimes(1);
		expect(writtenBeforeAsked).toBe(true);
		expect(cancelled).toBe(1);
		await expect.poll(() => sentValues(rowSocket, row)).toEqual({ [notes]: { text: 'draft' } });
	});
});

describe("a row template's page", () => {
	it('says whose template it is, and shows the properties a template holds: no other side, no ID', async () => {
		// Mutation caught: the banner left out or naming no database (or no link to it), the properties read from no
		// database (a template taken for a plain page), or the other side of a relation or the *ID* shown on a template.
		const { room: db, notes, edit } = databaseRoom();
		const projects = edit.addRelation({ target: '00000000-0000-4000-8000-000000000001', name: 'Projects' }) as string;
		edit.addRelation({ target: '00000000-0000-4000-8000-000000000002', name: 'Back', mirror: projects });
		edit.addProperty({ type: 'row_number', name: 'ID' });
		const row = rowRoom({ [notes]: { text: 'Steps' } });
		const v = mountRow('template');
		await joinBoth(v, row, db);
		const line = v.container.querySelector('[data-row-template-line]');
		expect(text(line)).toBe(m.db_tpl_banner({ db: 'Tasks' }));
		expect(line?.querySelector('a')?.getAttribute('href')).toBe(`/p/${DB}`);
		const list = v.container.querySelector('.page-head [data-row-props] dl');
		expect([...(list?.querySelectorAll('dt') ?? [])].map(text)).toEqual(['Notes', 'Projects']);
		expect(text(valueEl(v, notes))).toBe('Steps');
		expect(v.container.querySelector('[data-template-line]')).toBeNull();
	});

	it("a row's page has no such line", async () => {
		// Mutation caught: the banner drawn on every page that has a database's properties, rows included.
		const { room: db } = databaseRoom();
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		expect(v.container.querySelector('[data-row-template-line]')).toBeNull();
	});
});

describe('the locks of a row and of its database', () => {
	it('a locked database offers no property menu, and its row still takes values', async () => {
		// Mutation caught: the database's lock not read from its own document (the names open a menu that changes a locked
		// database, *Add a property* offered), or the row's values held by the database's lock.
		const { room: db, notes } = databaseRoom();
		db.getMap('page').set('locked', true);
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		expect(nameEl(v, notes)).toBeNull();
		expect(v.container.querySelector('[data-row-props] button.add')).toBeNull();
		await userEvent.click(valueEl(v, notes) as HTMLElement);
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('Still{Enter}');
		await expect.poll(() => sentValues(socketOf(v, v.id) as FakeSocket, row)).toEqual({ [notes]: { text: 'Still' } });
	});

	it('a locked row writes nothing', async () => {
		// Mutation caught: the row's lock not handed to its head — a press opens an editor, Delete clears, a value is sent.
		const { room: db, notes } = databaseRoom();
		const row = rowRoom({ [notes]: { text: 'Kept' } });
		row.getMap('page').set('locked', true);
		const v = mountRow();
		await joinBoth(v, row, db);
		await userEvent.click(valueEl(v, notes) as HTMLElement);
		expect(field()).toBeNull();
		valueEl(v, notes)?.focus();
		await userEvent.keyboard('{Enter}{Delete}');
		expect(field()).toBeNull();
		expect(valueEl(v, notes)?.getAttribute('aria-readonly')).toBe('true');
		expect(sentValues(socketOf(v, v.id) as FakeSocket, row)).toEqual({ [notes]: { text: 'Kept' } });
	});
});

describe("the database's room beside the row's", () => {
	it("refused, it says the properties cannot be shown, and the row's text stays writable", async () => {
		// Mutation caught: the row's text held up by its database's room, a quiet line before the wait or none after it,
		// or a refused room left silent.
		const row = rowRoom();
		const v = mountRow();
		await expect.poll(() => socketOf(v, v.id)).toBeDefined();
		await join(socketOf(v, v.id) as FakeSocket, row);
		await expect.poll(() => socketOf(v, DB), { timeout: 3000 }).toBeDefined();
		expect(v.container.querySelector('[data-row-props-reading]')).toBeNull();
		await expect.poll(() => v.container.querySelector('[data-row-props-reading]'), { timeout: 4000 }).not.toBeNull();
		const dbSocket = socketOf(v, DB) as FakeSocket;
		dbSocket.serverOpen();
		dbSocket.serverClose(1003);
		await expect.poll(() => text(v.container.querySelector('[data-row-props-failed]'))).toBe(m.db_row_props_failed());
		expect(v.container.querySelector('[data-row-props]')).toBeNull();
		await userEvent.click(titleEl(v) as HTMLElement);
		await userEvent.keyboard('{End}!');
		await expect.poll(() => text(titleEl(v))).toBe('Row!');
	});

	it('a page that is no row opens no second socket', async () => {
		// Mutation caught: the second room joined for any page outside the tree, not only for one under a database.
		const row = rowRoom();
		const v = mountRow('page');
		await expect.poll(() => socketOf(v, v.id)).toBeDefined();
		await join(socketOf(v, v.id) as FakeSocket, row);
		await expect.poll(() => v.container.querySelector('.blk, [data-edit="title"]')).not.toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(v.sockets.map((one) => one.url)).toEqual([`wss://test.example/v1/collab/${v.id}`]);
		expect(v.container.querySelector('[data-row-props], [data-row-props-reading], [data-row-props-failed]')).toBeNull();
	});

	it('closes with the page', async () => {
		// Mutation caught: the database's room left open after the row's page is gone.
		const { room: db } = databaseRoom();
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		const dbSocket = socketOf(v, DB) as FakeSocket;
		expect(dbSocket.closeCode).toBeNull();
		open.splice(open.indexOf(v), 1);
		await unmount(v.app);
		v.container.remove();
		expect(dbSocket.closeCode).not.toBeNull();
	});
});

describe("a row's page with sub-items", () => {
	/** A row as the server answers it, naming `parent` by `prop` and ticked `done` when asked. */
	function wireRow(id: string, title: string, values: DatabaseRow['values'] = []): DatabaseRow {
		return { id, title, position: `a-${id}`, number: 1, created_by: MEMBER, created_at: '2026-12-18T00:00:00.000Z', edited_by: MEMBER, edited_at: '2026-12-18T00:00:00.000Z', values };
	}

	const [ROOT, MIDDLE, FIRST, SECOND, ELSEWHERE] = ['a0', 'a1', 'c1', 'c2', 'c3'].map((one) => `${one}000000-0000-4000-8000-000000000000`);

	it('shows its parents as a path, its sub-items with how many are done, and makes one with + Add sub-item', async () => {
		// Mutation caught: the path drawn leaf first or missing a level, done counted from the wrong rows, a sub-item that is
		// not this row's listed, the new row not naming this row as its parent, or its page not opened once stored.
		const { room: db, edit } = databaseRoom();
		const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
		const parent = edit.turnOnSubItems(DB, { parent: 'Parent item', children: 'Sub-items' }) as string;
		const row = rowRoom({ [parent]: { rows: [MIDDLE] } });
		const v = mountRow();
		const under = (id: string, check = false): DatabaseRow['values'] => [{ property_id: parent, rows: [id] }, ...(check ? [{ property_id: done, checked: true }] : [])];
		vi.spyOn(api.databasesservice.rows, 'call').mockImplementation(async () => [
			wireRow(ROOT, 'Root'),
			wireRow(MIDDLE, 'Middle', under(ROOT)),
			wireRow(v.id, 'Row', under(MIDDLE)),
			wireRow(FIRST, 'First', under(v.id, true)),
			wireRow(SECOND, 'Second', under(v.id)),
			wireRow(ELSEWHERE, 'Elsewhere', under(ROOT))
		]);
		const create = vi.spyOn(api.databasesservice.createRows, 'call').mockImplementation(async ({ rows }) =>
			rows.map((one) => wireRow(one.id, one.title ?? '', (one.values ?? []).map((value) => ({ property_id: value.property_id, rows: value.rows }))))
		);
		await joinBoth(v, row, db);
		await expect.poll(() => v.container.querySelector('[data-row-subs]')).not.toBeNull();
		const path = v.container.querySelector('[data-sub-path]');
		expect([...(path?.querySelectorAll('[data-sub-link]') ?? [])].map(text)).toEqual(['Root', 'Middle']);
		expect(text(v.container.querySelector('[data-sub-done]'))).toBe('1/2 done (50%)');
		const kids = [...v.container.querySelectorAll<HTMLElement>('[data-sub-child]')];
		expect(kids.map((one) => one.dataset.subChild)).toEqual([FIRST, SECOND]);
		expect(kids.map((one) => one.hasAttribute('data-done'))).toEqual([true, false]);
		expect(kids[0].querySelector('a')?.getAttribute('href')).toBe(`/p/${FIRST}`);

		(v.container.querySelector('[data-sub-add-page]') as HTMLElement).click();
		await expect.poll(() => create.mock.calls.length).toBe(1);
		const sent = create.mock.calls[0][0];
		expect(sent.after_id).toBe(SECOND);
		expect(sent.rows[0].values).toEqual([{ property_id: parent, rows: [v.id] }]);
		await expect.poll(() => vi.mocked(goto).mock.calls.at(-1)?.[0]).toBe(`/p/${sent.rows[0].id}`);

		// beside its database, the next one opens in the panel in this row's place
		await browserPage.viewport(1280, 800);
		Object.assign(panelShown, { database: DB, row: v.id });
		try {
			(v.container.querySelector('[data-sub-add-page]') as HTMLElement).click();
			await expect.poll(() => create.mock.calls.length).toBe(2);
			await expect.poll(() => String(vi.mocked(goto).mock.calls.at(-1)?.[0])).toContain(`row=${create.mock.calls[1][0].rows[0].id}`);
		} finally {
			Object.assign(panelShown, { database: null, row: null });
		}
	});
});
