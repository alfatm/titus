/**
 * The Chromium project (see `vitest.config.ts`): a block's comments (D-035) over the real editor — the badge `💬 N`
 * beside `↩ N`, the popover it opens, sending, a refused send, editing and deleting one's own comment, Escape, a long
 * discussion, and a page whose threads can only be read. The writes are stubs; the threads a `SvelteMap` the stubs
 * write to, as the page's query would. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import type { CommentOps, CommentResult, CommentView, ThreadView } from './comments';
import { caretState, focusAt } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import type { BlockRefSource } from './page-ops';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

// Every nav an editor sets is kept here: a comment on a block without one opens through `nav.comments`.
const navs = vi.hoisted(() => [] as unknown[]);
vi.mock('./nav', async (importOriginal) => {
	const real = await importOriginal<typeof import('./nav')>();
	return {
		...real,
		setEditorNav: (nav: EditorNav) => {
			navs.push(nav);
			real.setEditorNav(nav);
		}
	};
});

const ME = 'u-1';
const OK: CommentResult = { ok: true };

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

let made = 0;

/** A comment by `authorId` (named after it). */
function comment(authorId: string, body: string): CommentView {
	made += 1;
	return {
		id: `c${made}`,
		authorId,
		author: authorId === ME ? 'Ada' : 'Grace',
		body,
		createdAt: '2026-12-20T10:00:00.000Z',
		editedAt: null
	};
}

/** A thread on `blockId` holding `comments`. */
function thread(id: string, blockId: string, comments: CommentView[], extra: Partial<ThreadView> = {}): ThreadView {
	return { id, blockId, quote: null, resolved: null, comments, ...extra };
}

/** Writes that each answer `ok` and change nothing. */
function stubOps(): { [K in keyof CommentOps]: ReturnType<typeof vi.fn<CommentOps[K]>> } {
	return {
		create: vi.fn(async () => OK),
		reply: vi.fn(async () => OK),
		setBody: vi.fn(async () => OK),
		remove: vi.fn(async () => OK),
		setResolved: vi.fn(async () => OK)
	};
}

interface Page {
	container: HTMLElement;
	a: string;
	b: string;
	threads: SvelteMap<string, readonly ThreadView[]>;
	nav: EditorNav;
	row: (id: string) => HTMLElement;
	badge: (id: string) => HTMLElement | null;
}

/** A page with blocks `a` and `b`; `seed` names the threads by block; the file's own `afterEach` tears it down. */
async function pageWith(
	seed: (a: string, b: string) => Array<[string, ThreadView[]]>,
	options: { ops?: CommentOps | null; readonly?: boolean; refs?: boolean; text?: string } = {}
): Promise<Page> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [a, b] = model.insert({}, [
		{ type: 'p', html: 'first', indent: 0 },
		{ type: 'p', html: options.text ?? 'second', indent: 0 }
	]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const threads = new SvelteMap<string, readonly ThreadView[]>(seed(a, b));
	const ops = options.ops === undefined ? stubOps() : options.ops;
	const blockRefs = new Map<string, readonly BlockRefSource[]>();
	if (options.refs === true) blockRefs.set(b, [{ pageId: 'p-a', title: 'Alpha', icon: null, blockId: 'x', text: '' }]);
	const before = navs.length;
	const app = mount(PageEditor, {
		target: container,
		props: { model, undo, pageId: 'page-1', readonly: options.readonly ?? false, blockRefs, comments: { threads, me: ME, ops } }
	});
	editors.push({ app, undo, doc, container });
	await tick();
	const row = (id: string): HTMLElement => {
		const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"]`);
		if (el === null) throw new Error(`no row for ${id}`);
		return el;
	};
	return {
		container,
		a,
		b,
		threads,
		nav: navs[before] as EditorNav,
		row,
		badge: (id) => row(id).querySelector<HTMLElement>('.cm-badge')
	};
}

/** The open popover, or null while none stands. */
const pop = (): HTMLElement | null => document.querySelector<HTMLElement>('.comments-pop');

/** The focused element when it is a comment field, else null. */
function focusedField(): HTMLTextAreaElement | null {
	const el = document.activeElement;
	return el instanceof HTMLTextAreaElement && el.classList.contains('cm-input') ? el : null;
}

/** The buttons of the popover by their words. */
function buttons(scope: ParentNode, words: string): HTMLButtonElement[] {
	return [...scope.querySelectorAll<HTMLButtonElement>('button')].filter((one) => one.textContent?.trim() === words);
}

/** Open block `id`'s comments through its badge and wait for the popover. */
async function openThrough(user: ReturnType<typeof userEvent.setup>, h: Page, id: string): Promise<HTMLElement> {
	await user.click(h.badge(id) as HTMLElement);
	await expect.poll(pop).not.toBeNull();
	return pop() as HTMLElement;
}

afterEach(() => {
	vi.restoreAllMocks();
	document.getSelection()?.removeAllRanges();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe("a block's comments", () => {
	it("the badge counts a block's open comments, left of ↩ N, in one row", async () => {
		// Mutations caught: two absolute badges on top of each other; the order.
		const h = await pageWith(
			(_a, b) => [
				[
					b,
					[
						thread('t1', b, [comment(ME, 'one'), comment('u-2', 'two')]),
						thread('t2', b, [comment(ME, 'old')], { resolved: { at: '2026-12-21T10:00:00.000Z', by: 'Ada' } })
					]
				]
			],
			{ refs: true }
		);
		const badge = h.badge(h.b) as HTMLElement;
		expect(badge.querySelector('span')?.textContent).toBe('2');
		expect(badge.getAttribute('aria-label')).toBe(m.comments_badge({ count: 2 }));
		const refs = h.row(h.b).querySelector<HTMLElement>('.refs-badge') as HTMLElement;
		expect(badge.compareDocumentPosition(refs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const badgeBox = badge.getBoundingClientRect();
		const refsBox = refs.getBoundingClientRect();
		const middle = (box: DOMRect): number => box.top + box.height / 2;
		expect(Math.abs(middle(badgeBox) - middle(refsBox))).toBeLessThan(1); // one row: the two stand on one line
		expect(refsBox.left).toBeGreaterThanOrEqual(badgeBox.right);
		const text = h.row(h.b).querySelector<HTMLElement>('.txt') as HTMLElement;
		expect(badgeBox.left).toBeGreaterThan(text.getBoundingClientRect().right);
		expect(h.badge(h.a)).toBeNull();
	});

	it('Enter sends, and the thread shows with its reply field focused', async () => {
		// Mutations caught: Shift+Enter sending; the field emptied before the answer.
		const ops = stubOps();
		let page: Page | null = null;
		let answer: (result: CommentResult) => void = () => {};
		ops.reply.mockImplementation(
			(threadId: string, body: string) =>
				new Promise<CommentResult>((resolve) => {
					answer = (result) => {
						const held = page as Page;
						const list = held.threads.get(held.b) ?? [];
						held.threads.set(
							held.b,
							list.map((one) => (one.id === threadId ? { ...one, comments: [...one.comments, comment(ME, body)] } : one))
						);
						resolve(result);
					};
				})
		);
		ops.create.mockImplementation(async (blockId: string, body: string) => {
			(page as Page).threads.set(blockId, [thread('t-new', blockId, [comment(ME, body)])]);
			return OK;
		});
		const h = await pageWith((_a, b) => [[b, [thread('t1', b, [comment('u-2', 'first words')])]]], { ops });
		page = h;
		const user = userEvent.setup();
		const box = await openThrough(user, h, h.b);
		await expect.poll(focusedField).not.toBeNull();
		const field = focusedField() as HTMLTextAreaElement;
		expect(field.closest('[data-thread="t1"]')).not.toBeNull();
		expect(field.placeholder).toBe(m.comments_reply());

		await user.keyboard('one{Shift>}{Enter}{/Shift}two');
		expect(ops.reply).not.toHaveBeenCalled(); // Shift+Enter breaks the line
		await user.keyboard('{Enter}');
		expect(ops.reply).toHaveBeenCalledTimes(1);
		expect(ops.reply).toHaveBeenCalledWith('t1', 'one\ntwo');
		expect(field.value).toBe('one\ntwo'); // kept until the answer
		answer(OK);
		await expect.poll(() => field.value).toBe('');
		await expect.poll(() => box.querySelectorAll('[data-thread="t1"] .cm-text').length).toBe(2);

		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		h.nav.comments?.open(h.a, null);
		await expect.poll(pop).not.toBeNull();
		await expect.poll(() => focusedField()?.placeholder).toBe(m.comments_add());
		await user.keyboard('new thread{Enter}');
		expect(ops.create).toHaveBeenCalledWith(h.a, 'new thread');
		await expect.poll(() => focusedField()?.closest('[data-thread="t-new"]') ?? null).not.toBeNull();
		expect(focusedField()?.placeholder).toBe(m.comments_reply());
		expect(pop()).not.toBeNull(); // the popover stays, showing the thread
	});

	it('a refused send keeps what was typed and says so', async () => {
		// Mutations caught: the text cleared on failure; a double send.
		const ops = stubOps();
		ops.reply.mockResolvedValue({ ok: false, reason: 'failed' });
		const h = await pageWith((_a, b) => [[b, [thread('t1', b, [comment('u-2', 'words')])]]], { ops });
		const user = userEvent.setup();
		const box = await openThrough(user, h, h.b);
		await expect.poll(focusedField).not.toBeNull();
		await user.keyboard('keep me{Enter}');
		await expect.poll(() => box.querySelector('[role="alert"]')?.textContent).toBe(m.comments_failed_send());
		expect(focusedField()?.value).toBe('keep me');
		await user.keyboard('!');
		expect(box.querySelector('[role="alert"]')).toBeNull(); // the next keystroke takes the line down

		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		await openThrough(user, h, h.b);
		await expect.poll(() => focusedField()?.value).toBe('keep me!');

		let answer: (result: CommentResult) => void = () => {};
		ops.reply.mockReset();
		ops.reply.mockImplementation(() => new Promise<CommentResult>((resolve) => (answer = resolve)));
		await user.keyboard('{Enter}');
		await user.keyboard('{Enter}');
		expect(ops.reply).toHaveBeenCalledTimes(1);
		expect(focusedField()?.readOnly).toBe(true);
		answer(OK);
		await expect.poll(() => focusedField()?.value).toBe('');
	});

	it('only the author sees Edit and Delete, and everyone Resolve', async () => {
		// Mutation caught: the check on the thread's author, or missing.
		const ops = stubOps();
		const theirs = comment('u-2', 'their words');
		const mine = comment(ME, 'my words');
		const h = await pageWith((_a, b) => [[b, [thread('t1', b, [theirs, mine])]]], { ops });
		const user = userEvent.setup();
		const box = await openThrough(user, h, h.b);
		const theirRow = box.querySelector<HTMLElement>(`[data-comment="${theirs.id}"]`) as HTMLElement;
		const myRow = box.querySelector<HTMLElement>(`[data-comment="${mine.id}"]`) as HTMLElement;
		expect(buttons(theirRow, m.comments_edit())).toHaveLength(0);
		expect(buttons(theirRow, m.comments_delete())).toHaveLength(0);
		expect(buttons(theirRow, m.comments_resolve())).toHaveLength(1); // on the thread's first comment, anyone's
		expect(buttons(myRow, m.comments_resolve())).toHaveLength(0);

		await user.click(buttons(myRow, m.comments_edit())[0]);
		await expect.poll(() => focusedField()?.value).toBe('my words');
		await user.keyboard(' changed');
		await user.click(buttons(myRow, m.comments_save())[0]);
		expect(ops.setBody).toHaveBeenCalledWith(mine.id, 'my words changed');

		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await expect.poll(() => buttons(myRow, m.comments_delete()).length).toBe(1);
		await user.click(buttons(myRow, m.comments_delete())[0]);
		expect(ask).toHaveBeenCalledWith(m.comments_delete_confirm());
		expect(ops.remove).not.toHaveBeenCalled();
		ask.mockReturnValue(true);
		await user.click(buttons(myRow, m.comments_delete())[0]);
		expect(ops.remove).toHaveBeenCalledWith(mine.id);
	});

	it('Escape cancels an edit, then closes and gives the caret back', async () => {
		// Mutations caught: the key reaching the block; the caret lost to the textarea.
		const mine = comment(ME, 'my words');
		const h = await pageWith((_a, b) => [[b, [thread('t1', b, [mine])]]]);
		const user = userEvent.setup();
		await focusAt(user, h.row(h.b).querySelector<HTMLElement>('.txt') as HTMLElement, 2);
		expect(caretState()).toEqual([h.b, 2]);
		const box = await openThrough(user, h, h.b);
		await user.click(buttons(box, m.comments_edit())[0]);
		await expect.poll(() => focusedField()?.value).toBe('my words');

		await user.keyboard('{Escape}');
		expect(pop()).not.toBeNull();
		await expect.poll(() => box.querySelector(`[data-comment="${mine.id}"] .cm-input`)).toBeNull();
		expect(box.querySelector(`[data-comment="${mine.id}"] .cm-text`)?.textContent).toBe('my words');

		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		expect(caretState()).toEqual([h.b, 2]);
		expect(h.container.querySelector('[data-selected]')).toBeNull();
	});

	it('a long discussion scrolls and squeezes no row', async () => {
		// Mutation caught: `flex: none` dropped.
		const many = Array.from({ length: 30 }, (_, i) => comment(i % 2 === 0 ? ME : 'u-2', `line ${i}\nand its second line`));
		const h = await pageWith((_a, b) => [[b, [thread('t1', b, many.slice(0, 15)), thread('t2', b, many.slice(15))]]]);
		const user = userEvent.setup();
		const box = await openThrough(user, h, h.b);
		await expect.poll(() => box.querySelectorAll('.cm-text').length).toBe(30);
		expect(box.getBoundingClientRect().height).toBeLessThanOrEqual(420);
		expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
		for (const child of box.children) {
			const el = child as HTMLElement;
			expect(el.scrollHeight).toBeLessThanOrEqual(el.clientHeight + 1);
		}
		for (const text of box.querySelectorAll<HTMLElement>('.cm-text')) {
			expect(text.scrollHeight).toBeLessThanOrEqual(text.clientHeight + 1);
			expect(text.getBoundingClientRect().height).toBeGreaterThan(30); // both lines shown
		}
	});

	it('without ops the threads are read and nothing can be written', async () => {
		// Mutation caught: the composer or *Reopen* on a trashed page.
		const h = await pageWith(
			(_a, b) => [
				[
					b,
					[
						thread('t1', b, [comment(ME, 'still open')]),
						thread('t2', b, [comment(ME, 'settled')], { resolved: { at: '2026-12-21T10:00:00.000Z', by: 'Ada' } })
					]
				]
			],
			{ ops: null, readonly: true }
		);
		expect(h.badge(h.b)?.querySelector('span')?.textContent).toBe('1');
		const user = userEvent.setup();
		const box = await openThrough(user, h, h.b);
		expect(box.querySelector('.cm-text')?.textContent).toBe('still open');
		const toggle = buttons(box, m.comments_show_resolved({ count: 1 }));
		expect(toggle).toHaveLength(1);
		await user.click(toggle[0]);
		await expect.poll(() => box.querySelector('[data-thread="t2"] .cm-text')?.textContent).toBe('settled');
		expect(box.querySelector('[data-thread="t2"] .cm-resolved')?.textContent?.trim()).toContain('Ada');
		expect(box.querySelector('textarea')).toBeNull();
		const writes = [...box.querySelectorAll<HTMLButtonElement>('button')].filter((one) => !one.classList.contains('cm-toggle'));
		expect(writes).toHaveLength(0); // no Send, Resolve, Reopen, Edit or Delete
		expect(h.nav.comments?.writable()).toBe(false);
		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
	});
});
