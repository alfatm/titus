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
import { ButtonEdit } from '#lib/database/buttons';
import { DatabaseEdit } from '#lib/database/edit';
import { TITLE } from '#lib/database/types';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { clientFrame, editFrame, FakeSocket, STORED, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';
import type { TrashedDeps } from './trashed-page.svelte';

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
function mountRow(parent: 'database' | 'page' | 'template' = 'database', trashed?: Partial<TrashedDeps>): View {
	// `trashed`: the row is opened in the trash, its newest version read through these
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
					: { page: pageOf(one, 'Row', false, above.id), standing: trashed === undefined, above: [above] }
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
				trashed,
				deps: {
					open: (url: string) => {
						const socket = new FakeSocket();
						sockets.push({ url, socket });
						return socket;
					},
					// a page opened in the trash: the room never opens, and the check says it is gone
					check: async (): Promise<CheckAnswer> => (trashed === undefined ? 'retry' : 'gone'),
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

describe("the layout of a row's page (D-070)", () => {
	/** A database with *Notes*, *B* and *C*, text all three. */
	function threeProps(): { room: Y.Doc; edit: DatabaseEdit; notes: string; b: string; c: string } {
		const { room, notes, edit } = databaseRoom();
		const b = edit.addProperty({ type: 'text', name: 'B' }) as string;
		const c = edit.addProperty({ type: 'text', name: 'C' }) as string;
		return { room, edit, notes, b, c };
	}

	const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-row-layout]');
	const grip = (prop: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-rl-grip="${CSS.escape(prop)}"]`);
	/** The names of a list of the page's properties. */
	const names = (v: View, selector: string): string[] => [...v.container.querySelectorAll(`${selector} dt`)].map(text);
	const place = (db: Y.Doc, prop: string): unknown => db.getMap<Y.Map<unknown>>('props').get(prop)?.get('place');

	afterEach(() => {
		localStorage.removeItem(`titus:db-sections:${MEMBER}:${DB}`);
	});

	async function openLayout(v: View): Promise<void> {
		await userEvent.click(v.container.querySelector('[data-row-layout-open]') as HTMLElement);
		await expect.poll(() => dialog()).not.toBeNull();
	}

	it('pins a property moved by keys in the dialog, its name above its value, and one Ctrl+Z takes back the last move', async () => {
		// Mutation caught: a step that does not cross from the first group into the pinned, the pinned not drawn in their own
		// line, the change written as more than one step of the database's undo (or under an origin it does not take), or
		// Ctrl+Z in the dialog handed to the page's own undo.
		const { room: db, notes, b, c } = threeProps();
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		await openLayout(v);
		grip(b)?.focus();
		await userEvent.keyboard('{ArrowUp}');
		await expect.poll(() => names(v, '[data-row-groups] > dl.list')).toEqual(['B', 'Notes', 'C']);
		await expect.poll(() => document.activeElement).toBe(grip(b));
		await userEvent.keyboard('{ArrowUp}');
		await expect.poll(() => names(v, '[data-row-pins]')).toEqual(['B']);
		expect(names(v, '[data-row-groups] > dl.list')).toEqual(['Notes', 'C']);
		expect(place(db, b)).toBeUndefined();
		await expect.poll(() => sentPlace(v, db, b)).toBe('pin');
		await expect.poll(() => document.activeElement).toBe(grip(b));

		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => v.container.querySelector('[data-row-pins]')).toBeNull();
		expect(names(v, '[data-row-groups] > dl.list')).toEqual(['B', 'Notes', 'C']);
		expect(text(titleEl(v))).toBe('Row');
		void notes;
		void c;
	});

	it('drags a property into the pinned in the dialog, and hides the names of the pinned by its switch', async () => {
		// Mutation caught: a drop above a group's head placed in the group before it, a drop index off by one, or the switch
		// of the names not read by the page.
		const { room: db, c } = threeProps();
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		await openLayout(v);
		const head = document.querySelector<HTMLElement>('[data-rl-group="pin"] [data-rl-head]') as HTMLElement;
		const from = grip(c) as HTMLElement;
		from.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, clientY: from.getBoundingClientRect().top + 2 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: head.getBoundingClientRect().bottom - 1 }));
		window.dispatchEvent(new PointerEvent('pointerup', {}));
		await expect.poll(() => names(v, '[data-row-pins]')).toEqual(['C']);
		const pinName = v.container.querySelector<HTMLElement>('[data-row-pins] dt') as HTMLElement;
		expect(getComputedStyle(pinName).width).not.toBe('1px');

		await userEvent.click(document.querySelector('[data-rl-switch="pinNames"]') as HTMLElement);
		await expect.poll(() => getComputedStyle(v.container.querySelector('[data-row-pins] dt') as HTMLElement).width).toBe('1px');
	});

	it('hides a property when empty and another always, both shown by N more, and Hide in a property\'s menu', async () => {
		// Mutation caught: *Hide when empty* hiding a value that holds something, *Always hide* showing one, *N more* not
		// opening what hides, or *Hide* of a property's menu writing anything but `always` on its entry.
		const { room: db, notes, b, c } = threeProps();
		const v = mountRow();
		await joinBoth(v, rowRoom({ [c]: { text: 'Kept' } }), db);
		await openLayout(v);
		await userEvent.selectOptions(document.querySelector(`[data-rl-shown="${notes}"]`) as HTMLSelectElement, 'empty');
		await userEvent.selectOptions(document.querySelector(`[data-rl-shown="${c}"]`) as HTMLSelectElement, 'empty');
		await userEvent.click(document.querySelector('[data-rl-close]') as HTMLElement);
		await expect.poll(() => dialog()).toBeNull();
		expect(names(v, '[data-row-groups] > dl.list')).toEqual(['B', 'C']);
		expect(text(v.container.querySelector('[data-row-more]'))).toBe('1 more property');

		await userEvent.click(nameEl(v, b) as HTMLElement);
		await userEvent.click(document.querySelector('[data-prop-hide-row]') as HTMLElement);
		await expect.poll(() => names(v, '[data-row-groups] > dl.list')).toEqual(['C']);
		await expect.poll(() => sentHide(v, db, b)).toBe('always');
		expect(text(v.container.querySelector('[data-row-more]'))).toBe('2 more properties');
		await userEvent.click(v.container.querySelector('[data-row-more]') as HTMLElement);
		expect(names(v, '[data-row-hidden]')).toEqual(['Notes', 'B']);
		expect(text(v.container.querySelector('[data-row-more]'))).toBe('Hide 2 properties');
	});

	it('adds a section, names it, moves a property into it by keys, folds it by its name, and deletes it with Undo', async () => {
		// Mutation caught: a section not written to the root map, its name not written on Enter, a step down from the first
		// group's last not reaching the section, a fold not hiding its lines or not kept in this browser, or a deletion
		// that offers no *Undo*.
		const { room: db, c } = threeProps();
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		await openLayout(v);
		await userEvent.click(document.querySelector('[data-rl-section-add]') as HTMLElement);
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.hasAttribute('data-rl-section-name')).toBe(true);
		await userEvent.keyboard('Details{Enter}');
		grip(c)?.focus();
		await userEvent.keyboard('{ArrowDown}');
		await userEvent.click(document.querySelector('[data-rl-close]') as HTMLElement);
		const section = v.container.querySelector<HTMLElement>('[data-row-section]');
		await expect.poll(() => text(section?.querySelector('.sec-hd') ?? null)).toBe('Details');
		expect(names(v, '[data-row-section]')).toEqual(['C']);
		expect(names(v, '[data-row-groups] > dl.list')).toEqual(['Notes', 'B']);

		const header = section?.querySelector<HTMLElement>('.sec-hd') as HTMLElement;
		await userEvent.click(header);
		await expect.poll(() => header.getAttribute('aria-expanded')).toBe('false');
		expect(valueEl(v, c)).toBeNull();
		expect(text(header)).toBe('Details 1');
		expect(localStorage.getItem(`titus:db-sections:${MEMBER}:${DB}`)).toContain('"');

		await openLayout(v);
		await userEvent.click(document.querySelector('[data-rl-section-delete]') as HTMLElement);
		await expect.poll(() => v.container.querySelector('[data-row-section]')).toBeNull();
		await expect.poll(() => names(v, '[data-row-groups] > dl.list')).toEqual(['C', 'Notes', 'B']);
		const said = toastStub.mock.calls.at(-1);
		expect(said?.[0]).toBe(m.db_deleted({ name: 'Details' }));
		(said?.[1] as { action: { run: () => void } }).action.run();
		await expect.poll(() => v.container.querySelector('[data-row-section]')).not.toBeNull();
	});

	it('keeps the keys in the dialog after a change draws the focused control anew: one Ctrl+Z after another, and after a section deleted', async () => {
		// Mutation caught: the focus not given back to a grip drawn in another group (the second Ctrl+Z lost), or lost with
		// the button of the section it deleted.
		const { room: db, c } = threeProps();
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		await openLayout(v);
		await userEvent.click(document.querySelector('[data-rl-section-add]') as HTMLElement);
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.hasAttribute('data-rl-section-name')).toBe(true);
		grip(c)?.focus();
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(() => names(v, '[data-row-section]')).toEqual(['C']);
		await expect.poll(() => document.activeElement).toBe(grip(c));

		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => names(v, '[data-row-groups] > dl.list')).toEqual(['Notes', 'B', 'C']);
		await expect.poll(() => document.activeElement).toBe(grip(c));
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => document.querySelector('[data-rl-section-delete]')).toBeNull();
		await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await expect.poll(() => document.querySelector('[data-rl-section-delete]')).not.toBeNull();

		await userEvent.click(document.querySelector('[data-rl-section-delete]') as HTMLElement);
		await expect.poll(() => document.querySelector('[data-rl-section-delete]')).toBeNull();
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => document.querySelector('[data-rl-section-delete]')).not.toBeNull();
	});

	it('moves a section by keys and by its grip, its properties with it, the focus kept on its grip, one Ctrl+Z a move', async () => {
		// Mutation caught: a section's grip not drawn or its keys not moving it, a move that leaves its properties behind,
		// the focus lost when the section is drawn in its new place (the next key goes past the dialog), a drop index off
		// by one, or a move written as more than one step of the database's undo.
		const { room: db, edit, b, c } = threeProps();
		const first = edit.addSection('First') as string;
		const second = edit.addSection('Second') as string;
		edit.placeOnRowPage(b, first, 0);
		edit.placeOnRowPage(c, second, 0);
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		await openLayout(v);
		const sectionGrip = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-rl-section-grip="${CSS.escape(id)}"]`);
		const order = (): string[] => [...v.container.querySelectorAll('[data-row-section]')].map((s) => text(s.querySelector('.sec-hd')));
		const inDialog = (): string[] => [...document.querySelectorAll<HTMLInputElement>('[data-rl-section-name]')].map((input) => input.value);
		expect(sectionGrip(second)?.getAttribute('aria-label')).toBe(m.db_rl_section_move({ name: 'Second' }));

		sectionGrip(second)?.focus();
		await userEvent.keyboard('{ArrowUp}');
		await expect.poll(inDialog).toEqual(['Second', 'First']);
		await expect.poll(order).toEqual(['Second', 'First']);
		expect(names(v, '[data-row-section]')).toEqual(['C', 'B']);
		await expect.poll(() => document.activeElement).toBe(sectionGrip(second));
		await userEvent.keyboard('{ArrowUp}');
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(inDialog).toEqual(['First', 'Second']);
		await expect.poll(() => document.activeElement).toBe(sectionGrip(second));
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(inDialog).toEqual(['Second', 'First']);

		const from = sectionGrip(first) as HTMLElement;
		const target = document.querySelector<HTMLElement>(`[data-rl-group="${CSS.escape(second)}"]`) as HTMLElement;
		from.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, clientY: from.getBoundingClientRect().top + 2 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: target.getBoundingClientRect().top + 2 }));
		window.dispatchEvent(new PointerEvent('pointerup', {}));
		await expect.poll(inDialog).toEqual(['First', 'Second']);
		await expect.poll(order).toEqual(['First', 'Second']);
		expect(names(v, '[data-row-section]')).toEqual(['B', 'C']);
	});

	it('a locked database shows its layout and offers no Layout', async () => {
		// Mutation caught: the layout read only where it may be changed, or *Layout* offered on a locked database.
		const { room: db, edit, b } = threeProps();
		edit.placeOnRowPage(b, 'pin', 0);
		db.getMap('page').set('locked', true);
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		expect(names(v, '[data-row-pins]')).toEqual(['B']);
		expect(v.container.querySelector('[data-row-layout-open]')).toBeNull();
	});

	it("keeps the sub-items' lines last, under the sections and what hides", async () => {
		// Mutation caught: the sub-items drawn before a section, or out of the group of properties.
		const { room: db, edit, b, c } = threeProps();
		edit.turnOnSubItems(DB, { parent: 'Parent item', children: 'Sub-items' });
		const section = edit.addSection('More') as string;
		edit.placeOnRowPage(c, section, 0);
		edit.setRowHide(b, 'always');
		const v = mountRow();
		await joinBoth(v, rowRoom(), db);
		await expect.poll(() => v.container.querySelector('[data-row-subs]')).not.toBeNull();
		const groups = v.container.querySelector('[data-row-groups]') as HTMLElement;
		expect(groups.lastElementChild?.hasAttribute('data-row-subs')).toBe(true);
		expect(groups.querySelector('[data-row-section]')).not.toBeNull();
		expect(groups.querySelector('[data-row-more]')).not.toBeNull();
	});
});

describe("a row's page at the side and at full width (D-070)", () => {
	afterEach(() => {
		localStorage.removeItem(`titus:db-side:${MEMBER}:${DB}`);
	});

	it('stands the groups at the side of a page 1200 px wide, folds them away and back, and under the title at 800', async () => {
		// Mutation caught: the side read from anything but the switch, a page narrower than 1000 px given the side, the fold
		// not hiding the groups or not offering them back under the title, the page's column not making room.
		const { room: db, edit, notes } = databaseRoom();
		edit.setRowSwitch('side', true);
		const v = mountRow();
		v.container.style.width = '1200px';
		await joinBoth(v, rowRoom(), db);
		await expect.poll(() => v.container.querySelector('[data-row-side]')).not.toBeNull();
		const groups = (): HTMLElement => v.container.querySelector('[data-row-groups]') as HTMLElement;
		const title = titleEl(v) as HTMLElement;
		expect(groups().getBoundingClientRect().left).toBeGreaterThanOrEqual(title.getBoundingClientRect().right);
		expect(valueEl(v, notes)).not.toBeNull();

		await userEvent.click(v.container.querySelector('[data-row-side-fold]') as HTMLElement);
		await expect.poll(() => v.container.querySelector('[data-row-side-show]')).not.toBeNull();
		expect(getComputedStyle(groups()).display).toBe('none');
		await userEvent.click(v.container.querySelector('[data-row-side-show]') as HTMLElement);
		await expect.poll(() => getComputedStyle(groups()).display).not.toBe('none');

		v.container.style.width = '800px';
		await expect.poll(() => v.container.querySelector('[data-row-side]')).toBeNull();
		expect(groups().getBoundingClientRect().top).toBeGreaterThan(title.getBoundingClientRect().bottom);
		expect(v.container.querySelector('[data-row-side-fold]')).toBeNull();
	});

	it("widens every row's page of the database by its switch, writing nothing into the row's document", async () => {
		// Mutation caught: the width read from the row's own look alone, the switch written into the row's document, or
		// the page not widened as the switch turns on.
		const { room: db } = databaseRoom();
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		const page = (): HTMLElement => v.container.querySelector('.page') as HTMLElement;
		expect(page().hasAttribute('data-wide')).toBe(false);
		await userEvent.click(v.container.querySelector('[data-row-layout-open]') as HTMLElement);
		await userEvent.click(document.querySelector('[data-rl-switch="wide"]') as HTMLElement);
		await expect.poll(() => page().hasAttribute('data-wide')).toBe(true);
		expect(sentDb(v, db).getMap('page').get('row_wide')).toBe(true);
		const rowCopy = new Y.Doc();
		Y.applyUpdate(rowCopy, Y.encodeStateAsUpdate(row));
		for (const message of (socketOf(v, v.id) as FakeSocket).sent) {
			const frame = clientFrame(message);
			if (frame.tag === 0x01) Y.applyUpdate(rowCopy, frame.body);
		}
		expect(rowCopy.getMap('page').toJSON()).toEqual({});
	});
});

/** The database's document as the room would hold it after the tab sent every edit, each stored as it comes. */
function sentDb(v: View, db: Y.Doc): Y.Doc {
	const socket = socketOf(v, DB) as FakeSocket;
	storeAll(socket, db);
	const copy = new Y.Doc();
	Y.applyUpdate(copy, Y.encodeStateAsUpdate(db));
	for (const message of socket.sent) {
		const frame = clientFrame(message);
		if (frame.tag === 0x01) Y.applyUpdate(copy, frame.body);
	}
	return copy;
}

function sentPlace(v: View, db: Y.Doc, prop: string): unknown {
	return sentDb(v, db).getMap<Y.Map<unknown>>('props').get(prop)?.get('place');
}

function sentHide(v: View, db: Y.Doc, prop: string): unknown {
	return sentDb(v, db).getMap<Y.Map<unknown>>('props').get(prop)?.get('hide');
}

describe("a button on a row's page (D-071)", () => {
	const LOG = '0d1e2f3a-4b5c-4d6e-8f70-0000000000d2';
	const OTHER_ROW = '0d1e2f3a-4b5c-4d6e-8f70-0000000000a1';

	const buttonEl = (v: View, prop: string): HTMLButtonElement | null => v.container.querySelector<HTMLButtonElement>(`[data-db-button="${CSS.escape(prop)}"]`);

	/** A row as the server answers it. */
	function wireRow(id: string, title: string, values: DatabaseRow['values'] = []): DatabaseRow {
		return { id, title, position: `a-${id}`, number: 1, created_by: MEMBER, created_at: '2026-12-18T00:00:00.000Z', edited_by: MEMBER, edited_at: '2026-12-18T00:00:00.000Z', values };
	}

	it("writes the row's values, its title and what an automation sets as one step of the page's Ctrl+Z", async () => {
		// Mutation caught: a press on a row's page drawn off or written through the rows' store (`setValues`), the title
		// left out, the automations not run, or the cells written as several steps of the page's undo.
		const { room: db, notes, edit } = databaseRoom();
		const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
		const auto = edit.addAutomation('Noted', done, { value: { check: true } }) as string;
		edit.setTrigger(auto, { prop: notes });
		const prop = edit.addProperty({ type: 'button', name: 'Close' }) as string;
		const buttons = new ButtonEdit(db);
		const step = buttons.addStep(prop, { kind: 'edit' }) as string;
		buttons.setStepSet(prop, step, notes, { value: { text: 'Pressed' } });
		buttons.setStepSet(prop, step, TITLE, { value: { text: 'Closed' } });
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		const rowSocket = socketOf(v, v.id) as FakeSocket;
		const setValues = vi.spyOn(api.databasesservice.setValues, 'call');

		await userEvent.click(buttonEl(v, prop) as HTMLElement);
		await expect.poll(() => storeAll(rowSocket, row)).toEqual({ [notes]: { text: 'Pressed' }, [done]: { check: true } });
		expect(text(titleEl(v))).toBe('Closed');
		expect(setValues).not.toHaveBeenCalled();
		// the press reads no database's rows: the row's page opened no room beside the database's
		expect(v.sockets.map((one) => one.url.split('/').at(-1))).toEqual([v.id, DB]);

		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => storeAll(rowSocket, row)).toEqual({});
		expect(text(titleEl(v))).toBe('Row');
	});

	it('changes a related row from here, said with Undo, which takes it back', async () => {
		// Mutation caught: the other rows a press changes written into this row's document or not at all, said with no
		// Undo, or its Undo taking back nothing.
		const { room: db, notes, edit } = databaseRoom();
		const self = edit.addRelation({ target: DB, name: 'Linked' }) as string;
		const prop = edit.addProperty({ type: 'button', name: 'Touch' }) as string;
		const buttons = new ButtonEdit(db);
		buttons.addStep(prop, { kind: 'edit', target: { of: 'rel', prop: self } });
		const step = buttons.addStep(prop, { kind: 'edit', target: { of: 'rel', prop: self } }) as string;
		buttons.setStepSet(prop, step, notes, { value: { text: 'Touched' } });
		const row = rowRoom({ [self]: { rows: [OTHER_ROW] } });
		const v = mountRow();
		vi.spyOn(api.databasesservice.rows, 'call').mockImplementation(async () => [wireRow(OTHER_ROW, 'Other'), wireRow(v.id, 'Row')]);
		// the server stores what is sent: the row answers with it
		const setValues = vi.spyOn(api.databasesservice.setValues, 'call').mockImplementation(async ({ id, values }) => wireRow(id, 'Other', values as DatabaseRow['values']));
		await joinBoth(v, row, db);
		await expect.poll(() => buttonEl(v, prop)?.getAttribute('aria-disabled')).toBe('false');

		await userEvent.click(buttonEl(v, prop) as HTMLElement);
		await expect.poll(() => setValues.mock.calls.length).toBe(1);
		expect(setValues.mock.calls[0][0]).toEqual({ id: OTHER_ROW, values: [{ property_id: notes, text: 'Touched' }] });
		expect(sentValues(socketOf(v, v.id) as FakeSocket, row)).toEqual({ [self]: { rows: [OTHER_ROW] } });
		await expect.poll(() => toastStub.mock.calls.find((call) => call[0] === m.db_btn_changed({ n: 1 }))).toBeDefined();
		const said = toastStub.mock.calls.find((call) => call[0] === m.db_btn_changed({ n: 1 }));
		(said?.[1] as { action: { run: () => void } }).action.run();
		await expect.poll(() => setValues.mock.calls.length).toBe(2);
		expect(setValues.mock.calls[1][0].values).toEqual([{ property_id: notes }]);
	});

	it('reads a database only a button names when pressed, off while it is read, and its row added is trashed by Undo', async () => {
		// Mutation caught: a database a button names read as the row's page opens, the button not off while it is read, the
		// row not made there, or the *Undo* of the toast trashing nothing.
		const { room: db, edit } = databaseRoom();
		const prop = edit.addProperty({ type: 'button', name: 'Log it' }) as string;
		new ButtonEdit(db).addStep(prop, { kind: 'add', db: LOG });
		const row = rowRoom();
		const v = mountRow();
		const create = vi.spyOn(api.databasesservice.createRows, 'call').mockImplementation(async ({ rows }) => rows.map((one) => wireRow(one.id, one.title ?? '')));
		const trash = vi.spyOn(api.pagesservice.delete, 'call').mockImplementation(async () => ({}) as never);
		await joinBoth(v, row, db);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(socketOf(v, LOG)).toBeUndefined();

		await userEvent.click(buttonEl(v, prop) as HTMLElement);
		await expect.poll(() => socketOf(v, LOG)).toBeDefined();
		expect(buttonEl(v, prop)?.title).toBe(m.db_btn_off_reading());
		expect(buttonEl(v, prop)?.getAttribute('aria-disabled')).toBe('true');
		expect(create).not.toHaveBeenCalled();
		const log = new Y.Doc();
		log.getText('title').insert(0, 'Log');
		await join(socketOf(v, LOG) as FakeSocket, log);
		await expect.poll(() => create.mock.calls.length).toBe(1);
		expect(create.mock.calls[0][0].database_id).toBe(LOG);
		await expect.poll(() => toastStub.mock.calls.find((call) => call[0] === m.db_btn_made({ n: 1 }))).toBeDefined();
		const said = toastStub.mock.calls.find((call) => call[0] === m.db_btn_made({ n: 1 }));
		(said?.[1] as { action: { run: () => void } }).action.run();
		await expect.poll(() => trash.mock.calls.map((call) => call[0].id)).toEqual([create.mock.calls[0][0].rows[0].id]);
	});

	it('asks first: answered no, nothing after the question is written', async () => {
		// Mutation caught: the steps after a question written though it was refused, or the question never asked on a page.
		const { room: db, notes, edit } = databaseRoom();
		const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
		const prop = edit.addProperty({ type: 'button', name: 'Archive' }) as string;
		const buttons = new ButtonEdit(db);
		const first = buttons.addStep(prop, { kind: 'edit' }) as string;
		buttons.setStepSet(prop, first, notes, { value: { text: 'Asked' } });
		buttons.addStep(prop, { kind: 'ask', text: 'Sure?', cancel: 'No' });
		const last = buttons.addStep(prop, { kind: 'edit' }) as string;
		buttons.setStepSet(prop, last, done, { value: { check: true } });
		const row = rowRoom();
		const v = mountRow();
		await joinBoth(v, row, db);
		const rowSocket = socketOf(v, v.id) as FakeSocket;

		await userEvent.click(buttonEl(v, prop) as HTMLElement);
		await expect.poll(() => document.querySelector('[data-db-button-ask]')).not.toBeNull();
		expect(document.querySelector('[data-db-button-ask]')?.textContent).toContain('Sure?');
		expect(storeAll(rowSocket, row)).toEqual({ [notes]: { text: 'Asked' } });
		await userEvent.click(browserPage.getByRole('button', { name: 'No' }));
		await expect.poll(() => document.querySelector('[data-db-button-ask]')).toBeNull();
		await expect.poll(() => buttonEl(v, prop)?.getAttribute('aria-disabled')).toBe('false');
		expect(storeAll(rowSocket, row)).toEqual({ [notes]: { text: 'Asked' } });
	});

	it('is off on a locked row and in the trash, saying why', async () => {
		// Mutation caught: a button pressed on a locked row or on the trash's version, or off with no reason given.
		const { room: db, notes, edit } = databaseRoom();
		const prop = edit.addProperty({ type: 'button', name: 'Close' }) as string;
		const buttons = new ButtonEdit(db);
		const step = buttons.addStep(prop, { kind: 'edit' }) as string;
		buttons.setStepSet(prop, step, notes, { value: { text: 'Pressed' } });
		const row = rowRoom();
		row.getMap('page').set('locked', true);
		const v = mountRow();
		await joinBoth(v, row, db);
		expect(buttonEl(v, prop)?.title).toBe(m.db_btn_off_locked());
		// a button holds no value: no *Empty* beside it
		expect(text(valueEl(v, prop))).toBe('Close');
		buttonEl(v, prop)?.click();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(sentValues(socketOf(v, v.id) as FakeSocket, row)).toEqual({});

		// the trash's version of a row
		const version = rowRoom();
		const bytes = Y.encodeStateAsUpdate(version);
		let raw = '';
		for (const byte of bytes) raw += String.fromCharCode(byte);
		const gone = mountRow('database', {
			get: async () => pageOf('x', 'Row', false, DB),
			history: {
				list: async () => ({ versions: [{ seq: 7, first_seq: 7, started_at: '2026-12-18T00:00:00.000Z', ended_at: '2026-12-18T00:00:00.000Z', authors: [{ id: MEMBER, name: 'U' }] }], next: null }),
				get: async () => ({ seq: 7, update: btoa(raw) })
			}
		});
		await expect.poll(() => socketOf(gone, gone.id)).toBeDefined();
		(socketOf(gone, gone.id) as FakeSocket).serverClose(1006);
		await expect.poll(() => socketOf(gone, DB), { timeout: 5000 }).toBeDefined();
		await join(socketOf(gone, DB) as FakeSocket, db);
		await expect.poll(() => buttonEl(gone, prop)).not.toBeNull();
		expect(buttonEl(gone, prop)?.title).toBe(m.db_btn_off_trash());
		expect(buttonEl(gone, prop)?.getAttribute('aria-disabled')).toBe('true');
	});
});
