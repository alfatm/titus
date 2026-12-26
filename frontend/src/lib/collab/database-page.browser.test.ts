/**
 * A database's page in real Chromium: the open page with its view where the blocks would stand, over the fake room of
 * `#lib/test-support/fake-room` and the rows' calls answered by stand-ins of the API. What is asked here is what a
 * member meets: which page draws a view, that a cell typed is never lost (left, signed out, refused), Ctrl+Z, the
 * member's own filter and sorts, and the trash. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';
import { userEvent } from 'vitest/browser';

import { goto } from '$app/navigation';

import '../../app.css';
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { DatabaseRow, Page, RowValueInput, RowValuesSetInput } from '#lib/api/generated';
import { DatabaseEdit } from '#lib/database/edit';
import { readDatabase } from '#lib/database/read';
import { PageModel } from '#lib/editor/model/page';
import { clientFrame, FakeSocket, STORED, syncedFrame, editFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { anyUnsaved, signedInAgain } from '#lib/session/unsaved';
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

const ID = 'abc-123';
const MEMBER = 'u-1';
const TITLE = 'title';

/** A navigation as SvelteKit hands it to the guard, with `cancel` counted. */
function navigation(type: string, to: string): { cancelled: number; nav: unknown } {
	const out = { cancelled: 0, nav: {} as unknown };
	out.nav = {
		type,
		from: { url: new URL(`https://test.example/p/${ID}`) },
		to: { url: new URL(to, 'https://test.example') },
		cancel: () => {
			out.cancelled += 1;
		}
	};
	return out;
}

/** The page as the tree answers it. */
function pageRow(database: boolean): Page {
	return {
		id: ID,
		position: 'a0',
		template: false,
		database,
		title: 'Tasks',
		created_by: { id: MEMBER, name: 'U' },
		edited_by: { id: MEMBER, name: 'U' },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

/** A row as the server answers it, its values as they were sent. */
function wireRow(id: string, title = '', values: RowValueInput[] = []): DatabaseRow {
	return {
		id,
		title,
		position: `p-${id}`,
		number: 1,
		created_by: MEMBER,
		created_at: '2026-12-18T00:00:00.000Z',
		edited_by: MEMBER,
		edited_at: '2026-12-18T00:00:00.000Z',
		values: values.filter((v) => v.text !== undefined && v.text !== null).map((v) => ({ property_id: v.property_id, text: v.text }))
	};
}

/** A database's document with one text property, *Notes*, and one block left from before it was a database. */
function databaseDoc(title: string): { doc: Y.Doc; notes: string } {
	const doc = new Y.Doc();
	doc.getText('title').insert(0, title);
	const notes = new DatabaseEdit(doc).addProperty({ type: 'text', name: 'Notes' }) as string;
	const block = new Y.Map<unknown>();
	block.set('type', 'p');
	block.set('pos', 'a0');
	block.set('html', new Y.Text('a block'));
	doc.getMap('blocks').set('a0', block);
	return { doc, notes };
}

/** A promise answered from outside. */
function later<T>(): { promise: Promise<T>; answer: (value: T) => void } {
	let answer: (value: T) => void = () => {};
	const promise = new Promise<T>((resolve) => (answer = resolve));
	return { promise, answer };
}

/** The server's rows, and what it was sent. */
interface Server {
	rows: DatabaseRow[];
	setValues: Mock<(input: RowValuesSetInput) => Promise<DatabaseRow>>;
}

/** Stand-ins for the rows' calls: rows read from `server.rows`, values stored into it, rows made, titles set. */
function serve(rows: DatabaseRow[]): Server {
	const server: Server = { rows, setValues: vi.fn<(input: RowValuesSetInput) => Promise<DatabaseRow>>() };
	server.setValues.mockImplementation(async (input) => {
		const at = server.rows.findIndex((r) => r.id === input.id);
		const was = server.rows[at];
		const kept = was.values.filter((v) => !input.values.some((n) => n.property_id === v.property_id));
		const next = { ...was, values: [...kept, ...wireRow(was.id, was.title, input.values).values] };
		server.rows[at] = next;
		return next;
	});
	vi.spyOn(api.databasesservice.rows, 'call').mockImplementation(async () => server.rows.map((r) => ({ ...r })));
	vi.spyOn(api.databasesservice.setValues, 'call').mockImplementation((input) => server.setValues(input));
	vi.spyOn(api.databasesservice.createRows, 'call').mockImplementation(async (input) => {
		const made = input.rows.map((r) => wireRow(r.id, r.title ?? '', r.values ?? []));
		server.rows.push(...made);
		return made;
	});
	vi.spyOn(api.pagesservice.setHeader, 'call').mockImplementation(async (input) => {
		const at = server.rows.findIndex((r) => r.id === input.id);
		server.rows[at] = { ...server.rows[at], title: input.title ?? '' };
		return { ...pageRow(false), id: input.id, title: input.title ?? '' };
	});
	return server;
}

interface View {
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	room: Y.Doc;
	socket: () => FakeSocket;
	/** Every socket the page opened, the first its own room's. */
	sockets: FakeSocket[];
}

/** Sets the query client and the member on context, as the shell does, and renders the view under them. */
const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(LivePageView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const open: View[] = [];

/** The open page `ID` over `room`. `kind`: what the tree says it is; `pending` and `failing` stand for a tree and
 * templates that never answer or fail, so nothing tells what the page is. */
function mountPage(
	room: Y.Doc,
	kind: boolean | 'pending' | 'failing',
	more: { check?: () => Promise<CheckAnswer>; trashed?: Partial<TrashedDeps>; id?: string; pages?: Page[] } = {}
): View {
	const client = testQueryClient();
	const never = (): Promise<never> => new Promise<never>(() => {});
	const fail = async (): Promise<never> => {
		throw new Error('no answer');
	};
	const pages = more.pages ?? (typeof kind === 'boolean' ? [pageRow(kind)] : []);
	const treeAnswer = typeof kind === 'boolean' ? async () => pages : kind === 'pending' ? never : fail;
	const templatesAnswer = typeof kind === 'boolean' ? async () => [] : kind === 'pending' ? never : fail;
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.tree.queryKey(), queryFn: treeAnswer }));
	vi.spyOn(api.pagesservice.templates, 'queryOptions').mockImplementation(() => ({ queryKey: api.pagesservice.templates.queryKey(), queryFn: templatesAnswer }));
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	if (typeof kind === 'boolean') client.setQueryData(api.pagesservice.tree.queryKey(), pages);
	const sockets: FakeSocket[] = [];
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: {
			client,
			viewProps: {
				id: more.id ?? ID,
				hash: '',
				trashed: more.trashed,
				deps: {
					open: () => {
						const socket = new FakeSocket();
						sockets.push(socket);
						return socket;
					},
					check: more.check ?? (async (): Promise<CheckAnswer> => 'retry'),
					loc: { protocol: 'https:', host: 'test.example' }
				}
			}
		}
	});
	const view: View = { app, container, room, socket: () => sockets[sockets.length - 1], sockets };
	open.push(view);
	return view;
}

/** Open the room's socket and answer its `Sync`. */
async function join(v: View): Promise<void> {
	await tick();
	const socket = v.socket();
	socket.serverOpen();
	const sync = clientFrame(socket.sent[0]);
	socket.serverSend(syncedFrame(v.room, sync.body));
	await tick();
}

const cellOf = (v: View, row: string, prop: string): HTMLElement | null =>
	v.container.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"] [data-cell][data-prop="${CSS.escape(prop)}"]`);
const shownRows = (v: View): string[] => [...v.container.querySelectorAll<HTMLElement>('[role="row"][data-row]')].map((el) => el.dataset.row ?? '');
const statusOf = (v: View): string => v.container.querySelector('[data-status-line]')?.textContent ?? '';

const buttons: HTMLElement[] = [];

/** Somewhere outside the page to put the focus. */
function outside(): HTMLButtonElement {
	const button = document.createElement('button');
	button.textContent = 'outside';
	document.body.append(button);
	buttons.push(button);
	return button;
}

afterEach(async () => {
	while (open.length > 0) {
		const view = open.pop() as View;
		await unmount(view.app);
		view.container.remove();
	}
	for (const button of buttons.splice(0)) button.remove();
	vi.restoreAllMocks();
	toastStub.mockReset();
	localStorage.clear();
});

describe('which page draws a view', () => {
	it('a database draws its view where the blocks would stand, and no blocks', async () => {
		// Mutation caught: the body snippet ignored (the blocks drawn under the title of a database), or the view drawn
		// beside them.
		const { doc } = databaseDoc('Tasks');
		serve([wireRow('r1', 'One')]);
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		expect(v.container.querySelector('[data-page-body] .db')).not.toBeNull();
		expect(v.container.querySelector('.blk')).toBeNull();
		expect(v.container.querySelector('[data-edit="title"]')?.textContent).toBe('Tasks');
	});

	it('an ordinary page draws its blocks and no view', async () => {
		// Mutation caught: the kind read the wrong way round, or a view drawn over a page the tree calls ordinary.
		const { doc } = databaseDoc('Notes page');
		const v = mountPage(doc, false);
		await join(v);
		await expect.poll(() => v.container.querySelector('.blk[data-id="a0"]')).not.toBeNull();
		expect(v.container.querySelector('[data-page-body]')).toBeNull();
		expect(v.container.querySelector('.db')).toBeNull();
	});

	it('while nothing tells what the page is, neither blocks nor a view stand; a read that fails says so', async () => {
		// Mutation caught: the blocks drawn while the kind is unknown (typed into, then swapped for a view), or a failed
		// read of the tree left silent.
		const { doc } = databaseDoc('Tasks');
		const waiting = mountPage(doc, 'pending');
		await join(waiting);
		expect(waiting.container.querySelector('[data-edit="title"]')).not.toBeNull();
		expect(waiting.container.querySelector('.blk')).toBeNull();
		expect(waiting.container.querySelector('.db')).toBeNull();
		expect(waiting.container.querySelector('[data-kind-failed]')).toBeNull();

		const failed = mountPage(databaseDoc('Tasks').doc, 'failing');
		await join(failed);
		await expect.poll(() => failed.container.querySelector('[data-kind-failed]')?.textContent?.trim(), { timeout: 5000 }).toBe(m.db_kind_unknown_failed());
		expect(failed.container.querySelector('.blk')).toBeNull();
	});
});

describe('a cell typed is never lost', () => {
	it('is written, the line says Saving… while it is on its way, and the cell shows what was stored', async () => {
		// Mutation caught: the status line deaf to the rows (*Saved* while a cell is on its way), or the cell showing
		// what was typed as stored before the server took it.
		const { doc, notes } = databaseDoc('Tasks');
		const server = serve([wireRow('r1', 'One')]);
		const answer = later<DatabaseRow>();
		server.setValues.mockImplementationOnce(async () => answer.promise);
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('Hello{Enter}');
		await expect.poll(() => statusOf(v)).toContain(m.page_status_saving());
		expect(server.setValues).toHaveBeenCalledWith({ id: 'r1', values: [{ property_id: notes, text: 'Hello' }] });
		expect(anyUnsaved()).toBe(true);
		answer.answer(wireRow('r1', 'One', [{ property_id: notes, text: 'Hello' }]));
		await expect.poll(() => statusOf(v)).toContain(m.page_status_saved());
		expect(cellOf(v, 'r1', notes)?.textContent).toContain('Hello');
		expect(anyUnsaved()).toBe(false);
	});

	it('left with its editor open, it is written before the question, and the question is asked', async () => {
		// Mutation caught: the open editor not settled before the leave is weighed — nothing unsaved is seen, nobody is
		// asked, and the draft goes with the page.
		const { doc, notes } = databaseDoc('Tasks');
		const server = serve([wireRow('r1', 'One')]);
		server.setValues.mockImplementationOnce(async () => new Promise<never>(() => {}));
		const v = mountPage(doc, true);
		const guard = guards[guards.length - 1];
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('draft');
		expect(server.setValues).not.toHaveBeenCalled();
		let sentBeforeAsked = false;
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => {
			sentBeforeAsked = server.setValues.mock.calls.length === 1;
			return false;
		});
		const leave = navigation('link', '/p/other');
		guard(leave.nav);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(sentBeforeAsked).toBe(true);
		expect(server.setValues).toHaveBeenCalledWith({ id: 'r1', values: [{ property_id: notes, text: 'draft' }] });
		expect(leave.cancelled).toBe(1);
	});

	it('left or locked while it holds what is no number, it stays open, and the question is asked', async () => {
		// Mutation caught: the editor taken down by the leave guard or by a lock, what was typed gone unsaid; or an open
		// editor not counted by the guard.
		const { doc } = databaseDoc('Tasks');
		const num = new DatabaseEdit(doc).addProperty({ type: 'number', name: 'N' }) as string;
		const server = serve([wireRow('r1', 'One')]);
		const v = mountPage(doc, true);
		const guard = guards[guards.length - 1];
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', num)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', num) as HTMLElement);
		await userEvent.keyboard('12,5 kg');
		const field = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('[data-cell-input] input');
		const ask = vi.spyOn(window, 'confirm').mockImplementation(() => false);
		const leave = navigation('link', '/p/other');
		guard(leave.nav);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(leave.cancelled).toBe(1);
		expect(field()?.value).toBe('12,5 kg');
		// another member locks the page: the lock is drawn once the editor closes
		const before = Y.encodeStateVector(doc);
		new PageModel(doc).setLocked(true);
		v.socket().serverSend(editFrame(Y.encodeStateAsUpdate(doc, before)));
		await tick();
		expect(field()?.value).toBe('12,5 kg');
		expect(server.setValues).not.toHaveBeenCalled();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => field()).toBeNull();
		await expect.poll(() => v.container.querySelector('[data-edit="title"]')?.getAttribute('contenteditable')).not.toBe('true');
	});

	it('refused for a session ended, no other row goes either until signed in again', async () => {
		// Mutation caught: only the refused row held back, the others sent under whatever session the browser holds next.
		const { doc, notes } = databaseDoc('Tasks');
		const server = serve([wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		server.setValues.mockRejectedValueOnce(new RpcError(401, [{ code: 'unauthorized', message: 'signed out' }]));
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('A{Enter}');
		await expect.poll(() => cellOf(v, 'r1', notes)?.querySelector('[data-fault]') ?? null).not.toBeNull();
		await userEvent.click(cellOf(v, 'r2', notes) as HTMLElement);
		await userEvent.keyboard('B{Enter}');
		await expect.poll(() => cellOf(v, 'r2', notes)?.querySelector('[data-fault]') ?? null).not.toBeNull();
		expect(server.setValues).toHaveBeenCalledTimes(1);
		signedInAgain();
		await expect.poll(() => server.rows.map((r) => r.values.map((x) => x.text))).toEqual([['A'], ['B']]);
	});

	it('refused for a session ended, it is kept, and goes again once signed in', async () => {
		// Mutation caught: the page's sign-in hook not resending the rows — the cell waits forever, or is dropped.
		const { doc, notes } = databaseDoc('Tasks');
		const server = serve([wireRow('r1', 'One')]);
		server.setValues.mockRejectedValueOnce(new RpcError(401, [{ code: 'unauthorized', message: 'signed out' }]));
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('Kept{Enter}');
		await expect.poll(() => server.setValues.mock.calls.length).toBe(1);
		await tick();
		expect(anyUnsaved()).toBe(true);
		expect(cellOf(v, 'r1', notes)?.textContent).toContain('Kept');
		signedInAgain();
		await expect.poll(() => server.setValues.mock.calls.length).toBe(2);
		expect(server.setValues.mock.calls[1][0]).toEqual({ id: 'r1', values: [{ property_id: notes, text: 'Kept' }] });
		await expect.poll(() => anyUnsaved()).toBe(false);
	});

	it('refused by the server, it says why in words, and Try again sends it again', async () => {
		// Mutation caught: the fault told by a code or a colour alone, or *Try again* not reaching the store.
		const { doc, notes } = databaseDoc('Tasks');
		const server = serve([wireRow('r1', 'One')]);
		server.setValues.mockRejectedValueOnce(new RpcError(400, [{ code: 'value_invalid', message: 'bad' }]));
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('Odd{Enter}');
		const cell = (): HTMLElement => cellOf(v, 'r1', notes) as HTMLElement;
		await expect.poll(() => cell().hasAttribute('aria-describedby')).toBe(true);
		expect(document.getElementById(cell().getAttribute('aria-describedby') ?? '')?.textContent).toContain(m.db_fault_invalid());
		expect(anyUnsaved()).toBe(true);
		await userEvent.click(cell().querySelector('[data-fault]') as HTMLElement);
		const pop = (): HTMLElement | null => document.querySelector('[data-fault-pop]');
		await expect.poll(() => pop()).not.toBeNull();
		await userEvent.click([...(pop()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === m.db_cell_retry()) as HTMLElement);
		await expect.poll(() => server.setValues.mock.calls.length).toBe(2);
		await expect.poll(() => anyUnsaved()).toBe(false);
	});
});

describe('Ctrl+Z, and what this member sees', () => {
	it('takes back a property renamed, then the cell typed before it', async () => {
		// Mutation caught: a cell's change not recorded for Ctrl+Z (the second press does nothing), or the keys not
		// heard by the view.
		const { doc, notes } = databaseDoc('Tasks');
		const server = serve([wireRow('r1', 'One'), wireRow('r2', 'Two')]);
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('Hello{Enter}');
		await expect.poll(() => server.setValues.mock.calls.length).toBe(1);

		const header = (): HTMLElement => v.container.querySelector<HTMLElement>(`[role="columnheader"][data-prop="${CSS.escape(notes)}"]`) as HTMLElement;
		await userEvent.click(header());
		const name = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>(`[data-property-menu] input[aria-label="${m.db_prop_name()}"]`);
		await expect.poll(() => name()).not.toBeNull();
		await userEvent.clear(name() as HTMLInputElement);
		await userEvent.type(name() as HTMLInputElement, 'Remarks{Enter}');
		await expect.poll(() => header().textContent).toContain('Remarks');
		await userEvent.keyboard('{Escape}');

		await userEvent.click(cellOf(v, 'r2', notes) as HTMLElement);
		await userEvent.keyboard('{Escape}'); // a press opens the cell's editor: Escape leaves the focus on the cell
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => header().textContent).toContain('Notes');
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => server.setValues.mock.calls.length).toBe(2);
		expect(server.setValues.mock.calls[1][0]).toEqual({ id: 'r1', values: [{ property_id: notes }] });
	});

	it("in the view's search box and in a cell's field is the field's, never the title's", async () => {
		// Mutation caught: the browser's own undo of a field reaching the page's (the title goes back, for everyone).
		const { doc, notes } = databaseDoc('Tasks');
		serve([wireRow('r1', 'One')]);
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		const title = (): HTMLElement => v.container.querySelector('[data-edit="title"]') as HTMLElement;
		await userEvent.click(title());
		await userEvent.keyboard('{End} more');
		await expect.poll(() => title().textContent).toBe('Tasks more');
		const search = v.container.querySelector('.db-search') as HTMLInputElement;
		search.focus();
		await userEvent.keyboard('One{Control>}z{/Control}');
		await tick();
		expect(title().textContent).toBe('Tasks more');
		expect(search.value).not.toBe('One');
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('abc{Control>}z{/Control}');
		await tick();
		expect(title().textContent).toBe('Tasks more');
	});

	it("a board's new card opens though another cell is refused, and nothing opens later", async () => {
		// Mutation caught: the card waiting for everything unsaved in the store, then opened when that cell is given up.
		const { doc, notes } = databaseDoc('Tasks');
		const edit = new DatabaseEdit(doc);
		const kind = edit.addProperty({ type: 'select', name: 'S' }) as string;
		edit.addView('table', 'T');
		edit.setGroup(edit.addView('board', 'B') as string, kind);
		const server = serve([wireRow('r1', 'One')]);
		server.setValues.mockRejectedValueOnce(new RpcError(400, [{ code: 'value_invalid', message: 'bad' }]));
		vi.mocked(goto).mockClear();
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => cellOf(v, 'r1', notes)).not.toBeNull();
		await userEvent.click(cellOf(v, 'r1', notes) as HTMLElement);
		await userEvent.keyboard('Odd{Enter}');
		await expect.poll(() => cellOf(v, 'r1', notes)?.querySelector('[data-fault]') ?? null).not.toBeNull();
		const tab = [...v.container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.includes('B')) as HTMLElement;
		await userEvent.click(tab);
		const add = (): HTMLElement | null => v.container.querySelector<HTMLElement>('button.add[data-item^="n:"]');
		await expect.poll(add).not.toBeNull();
		await userEvent.click(add() as HTMLElement);
		await expect.poll(() => vi.mocked(goto).mock.calls.map((c) => c[0])).toEqual([`/p/${server.rows.at(-1)?.id}`]);
		expect(server.rows).toHaveLength(2);
	});

	it('a filter of the member’s own hides rows for them alone; a row they make shows until the focus leaves it', async () => {
		// Mutation caught: the view's shared filter shown instead of the member's own, the filter written into the
		// shared document, or a row just made hidden at once by the filter it does not meet.
		const { doc, notes } = databaseDoc('Tasks');
		localStorage.setItem(
			`titus:db-view:${MEMBER}:${ID}:default`,
			JSON.stringify({ filter: { op: 'and', items: [{ prop: notes, is: 'not_empty' }] }, sorts: [] })
		);
		serve([wireRow('r1', 'One', [{ property_id: notes, text: 'x' }]), wireRow('r2', 'Two')]);
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		expect(doc.getMap('views').size).toBe(0);

		await userEvent.click(v.container.querySelector('.db-new') as HTMLElement);
		await expect.poll(() => shownRows(v).length).toBe(2);
		const made = shownRows(v).find((r) => r !== 'r1') as string;
		expect(shownRows(v)[0]).toBe(made); // *New* in the bar makes the row first
		await userEvent.keyboard('{Escape}');
		outside().focus();
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
	});

	it('the row being edited stays where it stood though the sort would move it, and moves once the focus leaves', async () => {
		// Mutation caught: the held row sorted at once (the row jumps from under the member as they type), or kept in
		// place after the focus left.
		const { doc, notes } = databaseDoc('Tasks');
		localStorage.setItem(`titus:db-view:${MEMBER}:${ID}:default`, JSON.stringify({ filter: null, sorts: [{ prop: TITLE }] }));
		serve([wireRow('r1', 'Alpha'), wireRow('r2', 'Beta'), wireRow('r3', 'Gamma')]);
		const v = mountPage(doc, true);
		await join(v);
		await expect.poll(() => shownRows(v)).toEqual(['r1', 'r2', 'r3']);
		await userEvent.click(cellOf(v, 'r1', TITLE) as HTMLElement);
		await userEvent.keyboard('Zeta{Tab}');
		await expect.poll(() => document.activeElement === cellOf(v, 'r1', notes)).toBe(true);
		await tick();
		expect(cellOf(v, 'r1', TITLE)?.textContent).toContain('Zeta');
		expect(shownRows(v)).toEqual(['r1', 'r2', 'r3']);
		outside().focus();
		await expect.poll(() => shownRows(v)).toEqual(['r2', 'r3', 'r1']);
	});
});

describe("a gallery's cards", () => {
	it("asks a card's preview again once its page's cover, changed in the row's page of this tab, is stored, and once", async () => {
		// Mutations: the preview asked again only at the next reading of the rows (the card keeps no cover until then), asked
		// on the edit rather than on its `Stored` (the server would answer the old page), or asked more than once a change.
		// The side panel holds this same view of the row's page, mounted here beside the database's.
		const ROW = 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f';
		const { doc } = databaseDoc('Tasks');
		const views = new DatabaseEdit(doc);
		views.addView('gallery', 'G');
		views.deleteView(readDatabase(doc).views[0].id); // the table written beside it: the gallery alone stands
		serve([wireRow(ROW, 'First')]);
		const covers = new Map<string, string>();
		const asked = vi.spyOn(api.databasesservice.rowPreviews, 'call').mockImplementation(async (input) =>
			input.ids.map((id) => ({ id, text: '', cover: covers.get(id) }))
		);
		const pages = [pageRow(true), { ...pageRow(false), id: ROW, parent_id: ID, title: 'First' }];
		const db = mountPage(doc, true, { pages });
		await join(db);
		await expect.poll(() => asked.mock.calls.map(([input]) => input.ids)).toEqual([[ROW]]);
		const card = (): HTMLElement | null => db.container.querySelector<HTMLElement>(`[data-gallery-card] [data-preview]`);
		await expect.poll(() => card()?.dataset.preview).toBe('box');

		const rowRoom = new Y.Doc();
		rowRoom.getText('title').insert(0, 'First');
		const row = mountPage(rowRoom, true, { id: ROW, pages });
		await tick();
		const own = row.sockets[0];
		own.serverOpen();
		own.serverSend(syncedFrame(rowRoom, clientFrame(own.sent[0]).body));
		await expect.poll(() => row.container.querySelector('[data-add-cover]')).not.toBeNull();
		await userEvent.click(row.container.querySelector('[data-add-cover]') as HTMLElement);
		await expect.poll(() => own.sent.length).toBe(2);
		const edit = clientFrame(own.sent[1]);
		expect(edit.tag).toBe(1);
		Y.applyUpdate(rowRoom, edit.body, 'room');
		covers.set(ROW, rowRoom.getMap('page').get('cover') as string);
		await tick();
		expect(asked).toHaveBeenCalledTimes(1); // in flight: the server does not hold the cover yet
		own.serverSend(STORED);
		await expect.poll(() => card()?.dataset.preview).toBe('fill');
		expect(asked.mock.calls.map(([input]) => input.ids)).toEqual([[ROW], [ROW]]);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(asked).toHaveBeenCalledTimes(2);
	});
});

describe('in the trash', () => {
	it("the version's view stands read-only over the rows the server answers", async () => {
		// Mutation caught: the trash's version drawn with the blocks, or its view taking typing and *New*.
		const version = databaseDoc('Gone title');
		const bytes = Y.encodeStateAsUpdate(version.doc);
		let raw = '';
		for (const byte of bytes) raw += String.fromCharCode(byte);
		const server = serve([wireRow('r1', 'One')]);
		const v = mountPage(new Y.Doc(), true, {
			check: async () => 'gone',
			trashed: {
				get: async () => pageRow(true),
				history: {
					list: async () => ({
						versions: [{ seq: 7, first_seq: 7, started_at: '2026-12-18T00:00:00.000Z', ended_at: '2026-12-18T00:00:00.000Z', authors: [{ id: MEMBER, name: 'U' }] }],
						next: null
					}),
					get: async () => ({ seq: 7, update: btoa(raw) })
				},
				restore: async () => pageRow(true)
			}
		});
		await tick();
		v.socket().serverClose(1006);
		await expect.poll(() => v.container.querySelector('.trash-banner'), { timeout: 5000 }).not.toBeNull();
		await expect.poll(() => shownRows(v)).toEqual(['r1']);
		expect(v.container.querySelector('[data-page-body] .db')).not.toBeNull();
		expect(v.container.querySelector('.blk')).toBeNull();
		expect(v.container.querySelector('.db-new')).toBeNull();
		await userEvent.click(cellOf(v, 'r1', version.notes) as HTMLElement);
		await userEvent.keyboard('x{Enter}');
		expect(document.querySelector('[data-cell-input]')).toBeNull();
		expect(server.setValues).not.toHaveBeenCalled();
	});
});
