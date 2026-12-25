/**
 * The Chromium project (see `vitest.config.ts`): naming a member in a comment's field — the list an `@` opens under
 * the field, a pick by Enter and by a press, Escape in each of the three places a field stands (a block's popover, the
 * page's discussion under its title, the panel of every comment), and the edit of a comment that names a member. The
 * components are mounted alone, the writes and the member list stubbed. Each test names in a comment the mutation it
 * catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import CommentsPanel from '#lib/collab/CommentsPanel.svelte';
import PageDiscussion from '#lib/collab/PageDiscussion.svelte';
import CommentPopover from './CommentPopover.svelte';
import type { CommentOps, CommentResult, CommentView, ThreadView } from './comments';
import type { MentionPerson } from './page-ops';

const ME = 'u-1';
const OK: CommentResult = { ok: true };
const ADA: MentionPerson = { id: ME, name: 'Ada', email: null };
const GRACE: MentionPerson = { id: 'u-2', name: 'Grace', email: 'grace@x.y' };

const mounted: Array<{ app: ReturnType<typeof mount>; nodes: HTMLElement[] }> = [];

/** Writes that each answer `ok`, and the member list. */
function stubOps(): { [K in keyof CommentOps]: ReturnType<typeof vi.fn<CommentOps[K]>> } {
	return {
		create: vi.fn(async () => OK),
		createOnText: vi.fn(async () => ({ ok: true as const, thread: 't-new' })),
		reply: vi.fn(async () => OK),
		setBody: vi.fn(async () => OK),
		remove: vi.fn(async () => OK),
		setResolved: vi.fn(async () => OK),
		people: vi.fn(async () => [ADA, GRACE])
	};
}

/** One comment of mine. */
function mine(id: string, body: string, mentions: CommentView['mentions'] = []): CommentView {
	return { id, authorId: ME, author: 'Ada', body, mentions, createdAt: '2026-12-20T10:00:00.000Z', editedAt: null };
}

/** `component` mounted with `props` into a fresh container; the file's `afterEach` takes it down. */
function mountAlone<P extends Record<string, unknown>>(component: Component<P>, props: P, nodes: HTMLElement[] = []) {
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(component, { target: container, props });
	mounted.push({ app, nodes: [container, ...nodes] });
	return container;
}

/** Block `b`'s popover, open over `threads`. */
async function popover(ops: CommentOps, threads: ThreadView[] = []): Promise<{ onclose: ReturnType<typeof vi.fn> }> {
	const anchor = document.createElement('div');
	anchor.style.cssText = 'position: fixed; top: 40px; left: 40px; width: 20px; height: 20px';
	document.body.append(anchor);
	const onclose = vi.fn();
	mountAlone(
		CommentPopover,
		{ target: { blockId: 'b', anchor }, threads, me: ME, ops, drafts: new SvelteMap<string, string>(), onclose },
		[anchor]
	);
	await expect.poll(() => document.querySelector('.comments-pop')).not.toBeNull();
	return { onclose };
}

/** The comment field under `scope`. */
function fieldIn(scope: string): HTMLTextAreaElement | null {
	return document.querySelector<HTMLTextAreaElement>(`${scope} textarea.cm-input`);
}

/** The popover's first field takes the focus: a popover mounted open gives none itself. */
async function focusPopoverField(): Promise<void> {
	await expect.poll(() => fieldIn('.comments-pop')).not.toBeNull();
	await userEvent.click(fieldIn('.comments-pop') as HTMLTextAreaElement);
	await expect.poll(() => document.activeElement === fieldIn('.comments-pop')).toBe(true);
}

/** The list of members standing open, or null. */
const listbox = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="listbox"]');

/** The names the list shows. */
const names = (): string[] =>
	[...document.querySelectorAll('[role="option"] .cm-person-name')].map((one) => one.textContent ?? '');

/** Everything mounted taken down. */
function takeDown(): void {
	while (mounted.length > 0) {
		const one = mounted.pop() as (typeof mounted)[number];
		void unmount(one.app);
		for (const node of one.nodes) node.remove();
	}
}

afterEach(() => {
	vi.restoreAllMocks();
	takeDown();
});

describe('a comment names a member', () => {
	it('picking a member and sending names them', async () => {
		// Mutation caught: Enter sending with the list open; the members asked at every keystroke; the label sent as
		// text instead of the member.
		const ops = stubOps();
		await popover(ops);
		await focusPopoverField();
		const field = fieldIn('.comments-pop') as HTMLTextAreaElement;
		await userEvent.keyboard('@gr');
		await expect.poll(names).toEqual(['Grace']);
		expect(listbox()?.getAttribute('aria-label')).toBe(m.comments_people());
		expect(field.getAttribute('aria-expanded')).toBe('true');
		expect(field.getAttribute('aria-activedescendant')).toBe(document.querySelector('[role="option"]')?.id);
		expect(ops.people).toHaveBeenCalledTimes(1);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => field.value).toBe('@Grace ');
		expect(listbox()).toBeNull();
		expect(ops.create).not.toHaveBeenCalled();
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => ops.create.mock.calls.length).toBe(1);
		expect(ops.create).toHaveBeenCalledWith('b', '@[u-2]');
	});

	it('ArrowDown and ArrowUp walk the list round its ends, and Enter names the member walked to', async () => {
		// Mutation caught: the arrows not taken by the open list (the caret moves, Enter names the first member), or the
		// walk stopping at an end instead of going round (ArrowUp from the first row would stay on it).
		const ops = stubOps();
		await popover(ops);
		await focusPopoverField();
		const field = fieldIn('.comments-pop') as HTMLTextAreaElement;
		await userEvent.keyboard('@');
		await expect.poll(names).toEqual(['Ada', 'Grace']);
		const active = (): string | null => field.getAttribute('aria-activedescendant');
		const rows = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => row.id);
		expect(active()).toBe(rows[0]);
		await userEvent.keyboard('{ArrowUp}');
		await expect.poll(active).toBe(rows[1]);
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(active).toBe(rows[0]);
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(active).toBe(rows[1]);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => field.value).toBe('@Grace ');
	});

	it('Escape closes the list, then the popover', async () => {
		// Mutation caught: the window's capture handler first — the first Escape closing the popover, the new thread's
		// field or the panel instead of the list alone.
		const inPopover = stubOps();
		const { onclose } = await popover(inPopover);
		await focusPopoverField();
		await userEvent.keyboard('@g');
		await expect.poll(listbox).not.toBeNull();
		await userEvent.keyboard('{Escape}');
		await expect.poll(listbox).toBeNull();
		expect(onclose).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(fieldIn('.comments-pop'));
		expect(fieldIn('.comments-pop')?.value).toBe('@g');
		await userEvent.keyboard('r'); // the same `@`: Escape gave it up
		await tick();
		expect(listbox()).toBeNull();
		await userEvent.keyboard('{Escape}');
		expect(onclose).toHaveBeenCalledWith('key');
		takeDown();

		// Under the title: the new thread's field.
		mountAlone(PageDiscussion, { threads: [], me: ME, ops: stubOps(), drafts: new SvelteMap<string, string>(), composing: true });
		await expect.poll(() => fieldIn('.pd-new')).not.toBeNull();
		await userEvent.click(fieldIn('.pd-new') as HTMLTextAreaElement);
		await userEvent.keyboard('@g');
		await expect.poll(listbox).not.toBeNull();
		await userEvent.keyboard('{Escape}');
		await expect.poll(listbox).toBeNull();
		expect(fieldIn('.pd-new')?.value).toBe('@g');
		expect(document.activeElement).toBe(fieldIn('.pd-new'));
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => fieldIn('.pd-new')).toBeNull();
		takeDown();

		// In the panel: a reply field.
		const panelClose = vi.fn();
		const pageThread: ThreadView = { id: 't-p', blockId: null, quote: null, resolved: null, comments: [mine('c-p', 'hello')] };
		mountAlone(CommentsPanel, {
			open: true,
			model: null,
			threads: [pageThread],
			me: ME,
			ops: stubOps(),
			drafts: new SvelteMap<string, string>(),
			pages: undefined,
			onclose: panelClose,
			ongo: vi.fn()
		});
		await expect.poll(() => fieldIn('.comments-panel')).not.toBeNull();
		await userEvent.click(fieldIn('.comments-panel') as HTMLTextAreaElement);
		await userEvent.keyboard('@g');
		await expect.poll(listbox).not.toBeNull();
		await userEvent.keyboard('{Escape}');
		await expect.poll(listbox).toBeNull();
		expect(panelClose).not.toHaveBeenCalled();
		expect(fieldIn('.comments-panel')?.value).toBe('@g');
		await userEvent.keyboard('{Escape}');
		expect(panelClose).toHaveBeenCalledTimes(1);
	});

	it('a press on a member keeps the comment open', async () => {
		// Mutation caught: the blur closing the list before the click — the press taking the focus out of the field,
		// so nothing is picked and the popover closes.
		const ops = stubOps();
		const { onclose } = await popover(ops);
		await focusPopoverField();
		await userEvent.keyboard('hi @');
		await expect.poll(names).toEqual(['Ada', 'Grace']);
		const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
			one.textContent?.includes('Grace')
		) as HTMLElement;
		await userEvent.click(row);
		await expect.poll(() => fieldIn('.comments-pop')?.value).toBe('hi @Grace ');
		expect(listbox()).toBeNull();
		expect(onclose).not.toHaveBeenCalled();
		expect(document.querySelector('.comments-pop')).not.toBeNull();
		expect(document.activeElement).toBe(fieldIn('.comments-pop'));
		const field = fieldIn('.comments-pop') as HTMLTextAreaElement;
		expect([field.selectionStart, field.selectionEnd]).toEqual([10, 10]); // the caret after the space
	});

	it('an edit shows the name, and saving it unchanged writes nothing', async () => {
		// Mutations caught: the id shown in the field or the text; the name sent as text once a word is added.
		const ops = stubOps();
		const own = mine('c-1', 'hi @[u-2]', [{ id: 'u-2', name: 'Grace Hopper' }]);
		await popover(ops, [{ id: 't-1', blockId: 'b', quote: null, resolved: null, comments: [own] }]);
		const text = (): HTMLElement | null => document.querySelector<HTMLElement>('.comments-pop .cm-text');
		await expect.poll(() => text()?.textContent).toBe('hi @Grace Hopper');
		expect(text()?.querySelector('.cm-person')?.textContent).toBe('@Grace Hopper');
		const edit = (): HTMLButtonElement =>
			[...document.querySelectorAll<HTMLButtonElement>('.comments-pop button')].find(
				(one) => one.textContent?.trim() === m.comments_edit()
			) as HTMLButtonElement;
		const save = (): HTMLButtonElement =>
			[...document.querySelectorAll<HTMLButtonElement>('.comments-pop button')].find(
				(one) => one.textContent?.trim() === m.comments_save()
			) as HTMLButtonElement;
		const editField = (): HTMLTextAreaElement | null =>
			document.querySelector<HTMLTextAreaElement>('.comments-pop .cm-c textarea.cm-input');

		await userEvent.click(edit());
		await expect.poll(() => editField()?.value).toBe('hi @Grace Hopper');
		await userEvent.click(save());
		await expect.poll(editField).toBeNull();
		expect(ops.setBody).not.toHaveBeenCalled();

		await userEvent.click(edit());
		await expect.poll(() => document.activeElement === editField()).toBe(true);
		await userEvent.keyboard(' ok');
		await userEvent.click(save());
		await expect.poll(() => ops.setBody.mock.calls.length).toBe(1);
		expect(ops.setBody).toHaveBeenCalledWith('c-1', 'hi @[u-2] ok');
	});
});
