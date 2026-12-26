/**
 * The page's own discussion under its title (D-035) in real Chromium, over the whole open page: the open threads of
 * the page as a whole, *Add comment* above the title, the new thread's field, its draft, its refusal and its undo, and
 * the page in the trash. The room is the fake of `#lib/test-support/fake-room`; the threads are seeded in the query
 * cache and the writes stubbed on the API. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import { api } from '#lib/api';
import type { CommentThread } from '#lib/api/generated';
import { clientFrame, FakeSocket, syncedFrame } from '#lib/test-support/fake-room';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import LivePageView from './LivePageView.svelte';
import type { CheckAnswer } from './live-page.svelte';
import type { TrashedDeps } from './trashed-page.svelte';
import { commentsOptions } from './comments.svelte';

vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: vi.fn(async () => {}) }));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

interface View {
	room: Y.Doc;
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	client: QueryClient;
	sockets: FakeSocket[];
	last: () => FakeSocket;
	handshake: (socket: FakeSocket) => void;
	title: () => HTMLElement | null;
}

/** The frame that sets the query client and the member on context, then renders the view under it (as
 * `LivePageView.browser.test.ts`). */
const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: 'u-1', name: 'U' }));
	(LivePageView as unknown as (anchor: unknown, props: Record<string, never>) => void)(
		anchor,
		props.viewProps as Record<string, never>
	);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const open: View[] = [];

function mountView(
	options: {
		roomTitle?: string;
		roomBlocks?: Array<{ id: string; text: string }>;
		check?: () => Promise<CheckAnswer>;
		trashed?: Partial<TrashedDeps>;
	} = {}
): View {
	const room = new Y.Doc();
	room.transact(() => {
		if (options.roomTitle !== undefined) room.getText('title').insert(0, options.roomTitle);
		if (options.roomBlocks !== undefined) {
			const map = room.getMap('blocks');
			options.roomBlocks.forEach((one, i) => {
				const block = new Y.Map<unknown>();
				block.set('type', 'p');
				block.set('pos', `a${i}`);
				block.set('html', new Y.Text(one.text));
				map.set(one.id, block);
			});
		}
	});
	const sockets: FakeSocket[] = [];
	const client = testQueryClient();
	// The tree holds the page, an ordinary one: what a page is has to be known before its blocks show.
	client.setQueryData(api.pagesservice.tree.queryKey(), [pageRow()]);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: {
			client,
			viewProps: {
				id: 'abc-123',
				hash: '',
				trashed: options.trashed,
				deps: {
					open: () => {
						const socket = new FakeSocket();
						sockets.push(socket);
						return socket;
					},
					check: options.check ?? (async (): Promise<CheckAnswer> => 'retry'),
					loc: { protocol: 'https:', host: 'test.example' }
				}
			}
		}
	});
	const view: View = {
		room,
		app,
		container,
		client,
		sockets,
		last: () => sockets[sockets.length - 1],
		handshake: (socket) => {
			const sync = clientFrame(socket.sent[0]);
			socket.serverSend(syncedFrame(room, sync.body));
		},
		title: () => container.querySelector<HTMLElement>('[data-edit="title"]')
	};
	open.push(view);
	return view;
}

/** The page row as `get`, `restore` and the tree answer one. */
function pageRow(title = 'Gone title') {
	return {
		id: 'abc-123',
		position: 'a0',
		template: false,
		database: false,
		title,
		created_by: { id: 'u-1', name: 'U' },
		edited_by: { id: 'u-1', name: 'U' },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

/** The deps of a gone page read: one version holds the title and the one block `a0`. */
function trashedDeps(): Partial<TrashedDeps> {
	const doc = new Y.Doc();
	doc.transact(() => {
		doc.getText('title').insert(0, 'Gone title');
		const block = new Y.Map<unknown>();
		block.set('type', 'p');
		block.set('pos', 'a0');
		block.set('html', new Y.Text('from the version'));
		doc.getMap('blocks').set('a0', block);
	});
	const bytes = Y.encodeStateAsUpdate(doc);
	let raw = '';
	for (const byte of bytes) raw += String.fromCharCode(byte);
	return {
		get: async () => pageRow(),
		history: {
			list: async () => ({
				versions: [
					{
						seq: 7,
						first_seq: 7,
						started_at: '2026-12-18T00:00:00.000Z',
						ended_at: '2026-12-18T00:00:00.000Z',
						authors: [{ id: 'u-1', name: 'U' }]
					}
				],
				next: null
			}),
			get: async () => ({ seq: 7, update: btoa(raw) })
		},
		restore: async () => pageRow('Restored page')
	};
}

/** A thread on `block` (null: the page as a whole) with one comment by Grace saying `body`. */
function wire(id: string, block: string | null, body: string, extra: Partial<CommentThread> = {}): CommentThread {
	return {
		id,
		block_id: block,
		comments: [
			{ id: `c-${id}`, author: { id: 'u-2', name: 'Grace' }, body, mentions: [], created_at: '2026-12-18T00:00:00.000Z' }
		],
		...extra
	};
}

function seedThreads(v: View, threads: CommentThread[]): void {
	v.client.setQueryData(commentsOptions('abc-123').queryKey, threads);
}

/** The view joined to its room. */
async function joined(v: View): Promise<void> {
	const socket = v.last();
	socket.serverOpen();
	v.handshake(socket);
	await expect.poll(() => v.title(), { timeout: 5000 }).not.toBeNull();
}

function discussion(v: View): HTMLElement | null {
	return v.container.querySelector<HTMLElement>('.page-discussion');
}

function threadIds(v: View): (string | null)[] {
	return [...v.container.querySelectorAll('.page-discussion [data-thread]')].map((el) => el.getAttribute('data-thread'));
}

/** The new thread's field, or null. */
function newField(v: View): HTMLTextAreaElement | null {
	return v.container.querySelector<HTMLTextAreaElement>(`.page-discussion textarea[aria-label="${m.comments_add()}"]`);
}

/** Whether the new thread's field stands and holds the focus. */
function fieldFocused(v: View): boolean {
	const field = newField(v);
	return field !== null && document.activeElement === field;
}

/** *Add comment* in the hover row above the title, or null. */
function addButton(v: View): HTMLButtonElement | null {
	const buttons = [...v.container.querySelectorAll<HTMLButtonElement>('.page-head .page-tools button')];
	return buttons.find((button) => button.textContent?.trim() === m.comments_add_page()) ?? null;
}

afterEach(() => {
	while (open.length > 0) {
		const view = open.pop() as View;
		void unmount(view.app);
		view.container.remove();
	}
	localStorage.clear(); // a draft typed and not sent is kept in this browser, and would show in the next test
	vi.restoreAllMocks();
});

describe("the page's discussion", () => {
	it("the page's open threads stand under its title, resolved ones do not", async () => {
		// Mutations caught: the resolved filter dropped; a block's thread among the page's; the discussion outside the
		// page head, or before the title; the new thread's field always shown.
		const v = mountView({ roomTitle: 'Plan', roomBlocks: [{ id: 'a', text: 'first' }] });
		seedThreads(v, [
			wire('t-1', null, 'about the page'),
			wire('t-2', 'a', 'about a block'),
			wire('t-3', null, 'settled', { resolved_at: '2026-12-19T00:00:00.000Z', resolved_by: { id: 'u-2', name: 'Grace' } }),
			wire('t-4', null, 'later')
		]);
		await joined(v);
		await expect.poll(() => threadIds(v), { timeout: 5000 }).toEqual(['t-1', 't-4']);
		const box = discussion(v) as HTMLElement;
		expect(box.closest('.page-head')).not.toBeNull();
		const title = v.title() as HTMLElement;
		expect(title.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(newField(v)).toBeNull();
	});

	it('Add comment opens the field, and sending closes it', async () => {
		// Mutations caught: the field always shown, or never focused; a `block_id` sent for the page's thread; the field
		// left open after the send; *Add comment* after *Backlinks N*.
		const v = mountView({ roomTitle: 'Plan' });
		v.client.setQueryData(api.pagesservice.backlinks.queryKey({ id: 'abc-123' }), {
			links: [{ page: { ...pageRow('Elsewhere'), id: 'other-1' }, block_id: 'b-1', text: 'see abc' }],
			total: 1,
			pages: 1
		});
		seedThreads(v, []);
		const create = vi
			.spyOn(api.commentsservice.create, 'call')
			.mockImplementation(async () => wire('t-new', null, 'hello'));
		await joined(v);
		await expect.poll(() => addButton(v)).not.toBeNull();
		const tools = [...v.container.querySelectorAll('.page-head .page-tools button')];
		const backlinks = v.container.querySelector('.page-tools .bl-tool');
		expect(backlinks).not.toBeNull();
		expect(tools.indexOf(addButton(v) as HTMLButtonElement)).toBeLessThan(tools.indexOf(backlinks as Element));
		expect(discussion(v)).toBeNull();

		addButton(v)?.click();
		await expect.poll(() => newField(v)).not.toBeNull();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		await userEvent.fill(newField(v) as HTMLTextAreaElement, 'hello');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => threadIds(v)).toEqual(['t-new']);
		expect(create).toHaveBeenCalledTimes(1);
		const sent = create.mock.calls[0]?.[0];
		expect(sent).toEqual({ page_id: 'abc-123', body: 'hello' });
		expect(sent !== undefined && 'block_id' in sent).toBe(false);
		expect(newField(v)).toBeNull();
	});

	it('a field left blank closes, a written one stays', async () => {
		// Mutation caught: a draft lost with the focus or with Escape; a blank field left standing.
		const v = mountView({ roomTitle: 'Plan' });
		seedThreads(v, []);
		await joined(v);
		await expect.poll(() => addButton(v)).not.toBeNull();

		addButton(v)?.click();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		v.title()?.focus();
		await expect.poll(() => newField(v)).toBeNull();

		addButton(v)?.click();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		await userEvent.fill(newField(v) as HTMLTextAreaElement, 'half a thought');
		v.title()?.focus();
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(newField(v)?.value).toBe('half a thought');

		newField(v)?.focus();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => newField(v)).toBeNull();
		addButton(v)?.click();
		await expect.poll(() => newField(v)?.value).toBe('half a thought');
	});

	it("Ctrl+Z in the field is the field's", async () => {
		// Mutation caught: the page's undo answering for the field (its `beforeinput` not stopped in the discussion).
		const v = mountView({ roomTitle: 'Plan', roomBlocks: [{ id: 'a', text: 'first' }] });
		seedThreads(v, []);
		await joined(v);
		const blockText = (): HTMLElement | null => v.container.querySelector<HTMLElement>('.blk[data-id="a"] [data-edit="a"]');
		await expect.poll(blockText, { timeout: 5000 }).not.toBeNull();
		const editable = blockText() as HTMLElement;
		editable.focus();
		const range = document.createRange();
		range.selectNodeContents(editable);
		range.collapse(false);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		document.execCommand('insertText', false, ' typed');
		await tick();
		expect(editable.textContent).toBe('first typed');

		addButton(v)?.click();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		await userEvent.fill(newField(v) as HTMLTextAreaElement, 'note');
		const undo = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true });
		newField(v)?.dispatchEvent(undo);
		await tick();
		expect(undo.defaultPrevented).toBe(false);
		expect(editable.textContent).toBe('first typed');
	});

	it('a refused send keeps the text', async () => {
		// Mutation caught: the field emptied, or its draft dropped, before the answer.
		const v = mountView({ roomTitle: 'Plan' });
		seedThreads(v, []);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(api.commentsservice.create, 'call').mockImplementation(async () => {
			throw new TypeError('network down');
		});
		await joined(v);
		await expect.poll(() => addButton(v)).not.toBeNull();
		addButton(v)?.click();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		await userEvent.fill(newField(v) as HTMLTextAreaElement, 'keep me');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => discussion(v)?.querySelector('[role="alert"]')?.textContent).toBe(m.comments_failed_send());
		expect(newField(v)?.value).toBe('keep me');
	});

	it('what is typed while a send is under way stays', async () => {
		// Mutation caught: the draft dropped once the send is answered, whatever it holds by then.
		const v = mountView({ roomTitle: 'Plan' });
		seedThreads(v, []);
		let answer: (thread: CommentThread) => void = () => {};
		const create = vi.spyOn(api.commentsservice.create, 'call').mockImplementation(
			() =>
				new Promise<CommentThread>((resolve) => {
					answer = resolve;
				})
		);
		await joined(v);
		await expect.poll(() => addButton(v)).not.toBeNull();
		addButton(v)?.click();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		await userEvent.fill(newField(v) as HTMLTextAreaElement, 'first');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => create.mock.calls.length).toBe(1);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => newField(v)).toBeNull();
		addButton(v)?.click();
		await expect.poll(() => fieldFocused(v)).toBe(true);
		await userEvent.fill(newField(v) as HTMLTextAreaElement, 'second');
		answer(wire('t-new', null, 'first'));
		await expect.poll(() => threadIds(v)).toEqual(['t-new']);
		await tick();
		expect(newField(v)?.value).toBe('second');
	});

	it('in the trash it is read only', async () => {
		// Mutation caught: `ops` handed to the trash's discussion, or kept on the live page once it went to the trash.
		const trashed = mountView({ check: async () => 'gone', trashed: trashedDeps() });
		seedThreads(trashed, [wire('t-1', null, 'about the page')]);
		trashed.last().serverClose(1006); // never opened: `check()` decides, and answers `gone`
		await expect.poll(() => threadIds(trashed), { timeout: 5000 }).toEqual(['t-1']);
		expect(discussion(trashed)?.querySelector('textarea')).toBeNull();
		expect(discussion(trashed)?.querySelector('button')).toBeNull();
		expect(addButton(trashed)).toBeNull();

		const v = mountView({ roomTitle: 'Plan', trashed: trashedDeps() });
		seedThreads(v, [wire('t-1', null, 'about the page')]);
		await joined(v);
		await expect.poll(() => discussion(v)?.querySelector('textarea')).not.toBeNull(); // the reply field, while it stands
		expect(addButton(v)).not.toBeNull();
		v.last().serverClose(4404); // the room says: this page is in the trash
		await expect.poll(() => addButton(v), { timeout: 5000 }).toBeNull();
		expect(threadIds(v)).toEqual(['t-1']);
		expect(discussion(v)?.querySelector('textarea')).toBeNull();
		expect(discussion(v)?.querySelector('button')).toBeNull();
	});
});
