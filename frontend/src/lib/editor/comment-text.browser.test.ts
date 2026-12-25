/**
 * The Chromium project (see `vitest.config.ts`): a comment on selected text over the real editor (D-035) — its words
 * lit while the thread is open, a click on them opening that thread at the words with the caret left in the text,
 * the block's popover leading to a resolved one, the trash and a version, the marks a cut takes along and a copy
 * leaves behind (inside one editable or across several, before the page's threads are read, by a drop), a copy
 * without the yellow, and a new thread on selected words: the keys, the pending light, the
 * send, its refusal and the words followed through a peer's edits. The writes are stubs; the threads a `SvelteMap`
 * the stubs write to, as the page's query would. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import type { CommentOps, CommentResult, ThreadView } from './comments';
import { caretState, focusAt, syncInto } from './editor-test-utils';
import { marksOf } from './model/comment-marks';
import { PageModel } from './model/page';
import { htmlToText } from './model/sanitize';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import { cellKey } from './table-cell';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

// Every nav an editor sets is kept here: a block's own comments open through `nav.comments`.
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

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
/** A thread this page has not. */
const W = '33333333-3333-4333-8333-333333333333';
/** `x` marked by thread `t` (`U` by default), as the server writes it. */
const mk = (x: string, t = U): string => `<span data-comment="${t}">${x}</span>`;

const ME = 'u-1';
const OK: CommentResult = { ok: true };
const RESOLVED = { at: '2026-12-21T10:00:00.000Z', by: 'Ada' };

/** A thread on `blockId` about `quote` (null: on the block itself), holding one comment. */
function thread(id: string, blockId: string, quote: string | null, extra: Partial<ThreadView> = {}): ThreadView {
	const comments = [
		{ id: `c-${id}`, authorId: 'u-2', author: 'Grace', body: `about ${quote ?? 'the block'}`, mentions: [], createdAt: '2026-12-20T10:00:00.000Z', editedAt: null }
	];
	return { id, blockId, quote, resolved: null, comments, ...extra };
}

/** Writes that each answer `ok` and change nothing. */
function stubOps(): { [K in keyof CommentOps]: ReturnType<typeof vi.fn<CommentOps[K]>> } {
	return {
		create: vi.fn(async () => OK),
		createOnText: vi.fn(async () => ({ ok: true as const, thread: 't-new' })),
		reply: vi.fn(async () => OK),
		setBody: vi.fn(async () => OK),
		remove: vi.fn(async () => OK),
		setResolved: vi.fn(async () => OK),
		people: vi.fn(async () => [])
	};
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

interface Page {
	container: HTMLElement;
	model: PageModel;
	/** The page's document, for a peer's edit to reach. */
	doc: Y.Doc;
	ids: string[];
	threads: SvelteMap<string, readonly ThreadView[]>;
	nav: EditorNav;
	/** The editable of block or cell `key`. */
	edit: (key: string) => HTMLElement;
}

/** A page of `blocks`; `seed` names the threads by block id. `comments: false` mounts it as a version's preview. */
async function pageWith(
	blocks: NewBlock[],
	seed: (ids: string[]) => Array<[string, ThreadView[]]>,
	options: { ops?: CommentOps | null; readonly?: boolean; comments?: boolean; pageId?: string } = {}
): Promise<Page> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const threads = new SvelteMap<string, readonly ThreadView[]>(seed(ids));
	const ops = options.ops === undefined ? stubOps() : options.ops;
	const before = navs.length;
	const app = mount(PageEditor, {
		target: container,
		props: {
			model,
			undo,
			pageId: options.pageId ?? 'page-1',
			readonly: options.readonly ?? false,
			comments: options.comments === false ? undefined : { threads, me: ME, ops, drafts: new SvelteMap<string, string>() }
		}
	});
	editors.push({ app, undo, doc, container });
	await tick();
	return {
		container,
		model,
		doc,
		ids,
		threads,
		nav: navs[before] as EditorNav,
		edit: (key) => {
			const el = container.querySelector<HTMLElement>(`[data-edit="${CSS.escape(key)}"]`);
			if (el === null) throw new Error(`no editable ${key}`);
			return el;
		}
	};
}

/** The open popover, or null while none stands. */
const pop = (): HTMLElement | null => document.querySelector<HTMLElement>('.comments-pop');

/** The threads the popover shows, by id. */
const shownThreads = (): string[] =>
	[...(pop()?.querySelectorAll<HTMLElement>('[data-thread]') ?? [])].map((el) => el.getAttribute('data-thread') ?? '');

/** The lit marks under `el`, by thread. */
const lit = (el: ParentNode): string[] =>
	[...el.querySelectorAll<HTMLElement>('span.commented')].map((span) => span.getAttribute('data-comment') ?? '');

/** The mark of thread `t` under `el`. */
function markIn(el: ParentNode, t: string): HTMLElement {
	const found = [...el.querySelectorAll<HTMLElement>('span[data-comment]')].find(
		(span) => span.getAttribute('data-comment') === t
	);
	if (found === undefined) throw new Error(`no mark of ${t}`);
	return found;
}

/** The buttons of `scope` by their words. */
function buttons(scope: ParentNode, words: string): HTMLButtonElement[] {
	return [...scope.querySelectorAll<HTMLButtonElement>('button')].filter((one) => one.textContent?.trim() === words);
}

/** The document's selection over the characters `from..to` of `el`'s text. */
function selectChars(el: HTMLElement, from: number, to: number): void {
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	const range = document.createRange();
	let seen = 0;
	let started = false;
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const length = node.textContent?.length ?? 0;
		if (!started && from <= seen + length) {
			range.setStart(node, from - seen);
			started = true;
		}
		if (started && to <= seen + length) {
			range.setEnd(node, to - seen);
			break;
		}
		seen += length;
	}
	const selection = document.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

/** The document's selection from the character `from` of `el`'s text to the character `to` of `other`'s. */
function selectAcross(el: HTMLElement, from: number, other: HTMLElement, to: number): void {
	const point = (root: HTMLElement, at: number): [Node, number] => {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let seen = 0;
		for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
			const length = node.textContent?.length ?? 0;
			if (at <= seen + length) return [node, at - seen];
			seen += length;
		}
		throw new Error(`no character ${at}`);
	};
	const range = document.createRange();
	range.setStart(...point(el, from));
	range.setEnd(...point(other, to));
	const selection = document.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

/** What the clipboard holds, read by a paste into a field of its own. */
async function clipboardNow(user: ReturnType<typeof userEvent.setup>): Promise<{ html: string; text: string }> {
	const field = document.createElement('textarea');
	document.body.append(field);
	const held = { html: '', text: '' };
	field.addEventListener('paste', (event) => {
		held.html = event.clipboardData?.getData('text/html') ?? '';
		held.text = event.clipboardData?.getData('text/plain') ?? '';
		event.preventDefault();
	});
	try {
		field.focus();
		await user.paste();
		await expect.poll(() => held.text).not.toBe('');
	} finally {
		field.remove();
	}
	return held;
}

/** The threads of every mark on the page, blocks' and cells', in page order, one entry a mark. */
function marksOn(model: PageModel): string[] {
	return model.blocks().flatMap((one) => [
		...marksOf(one.html ?? ''),
		...(one.table?.rows.flatMap((row) => row.cells.flatMap((cell) => marksOf(cell.html))) ?? [])
	]);
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

/** A paragraph `a[bc]d` and a 1 × 2 table whose first cell holds `[x]` of `V` and a mark of `W`, nobody's. */
const LIT_PAGE: NewBlock[] = [
	{ type: 'p', indent: 0, html: `a${mk('bc')}d ${mk('zz', W)}` },
	{ type: 'table', indent: 0, table: { cols: [{}, {}], rows: [{ cells: [{ html: mk('x', V) }, { html: 'y' }] }] } }
];

describe('commented words', () => {
	it('a text is lit while its thread is open', async () => {
		// Mutations caught: the class stored; no repaint; the cell forgotten.
		const h = await pageWith(LIT_PAGE, ([a, t]) => [
			[a, [thread(U, a, 'bc')]],
			[t, [thread(V, t, 'x')]]
		]);
		const [a, t] = h.ids;
		const stored = (): Array<string | undefined> => [
			h.model.block(a)?.html,
			h.model.block(t)?.table?.rows[0]?.cells[0]?.html
		];
		const was = stored();
		const cell = h.container.querySelector<HTMLElement>(`[data-table="${CSS.escape(t)}"]`) as HTMLElement;
		expect(lit(h.edit(a))).toEqual([U]);
		expect(lit(cell)).toEqual([V]);
		expect(markIn(h.edit(a), W).hasAttribute('class')).toBe(false); // a thread the page has not is never lit

		h.threads.set(a, [thread(U, a, 'bc', { resolved: RESOLVED })]);
		h.threads.set(t, [thread(V, t, 'x', { resolved: RESOLVED })]);
		await expect.poll(() => lit(h.container)).toEqual([]);
		expect(markIn(h.edit(a), U).hasAttribute('class')).toBe(false); // no empty `class` left behind
		expect(markIn(cell, V).hasAttribute('class')).toBe(false);
		expect(stored()).toEqual(was);

		h.threads.set(a, [thread(U, a, 'bc')]);
		h.threads.set(t, [thread(V, t, 'x')]);
		await expect.poll(() => lit(h.container)).toEqual([U, V]);
		expect(stored()).toEqual(was);
	});

	it('a click on lit words opens their thread and leaves the caret', async () => {
		// Mutations caught: the focus taken; the outer thread opened.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('bc')}d` },
				{ type: 'p', indent: 0, html: `${mk(`o${mk('in')}u`, V)} ${mk(`p${mk('qr', W)}`, V)}` }
			],
			([a, b]) => [
				[a, [thread('t-block', a, null), thread(U, a, 'bc')]],
				[b, [thread(V, b, 'ou'), thread(U, b, 'in')]]
			]
		);
		const [a, b] = h.ids;
		const user = userEvent.setup();
		await user.click(markIn(h.edit(a), U));
		await expect.poll(pop).not.toBeNull();
		expect(shownThreads()).toEqual([U]); // the block's own thread is not shown at the words
		expect(pop()?.querySelector('.cm-quote')).toBeNull();
		expect(document.activeElement).toBe(h.edit(a));
		const [key, at] = caretState();
		expect(key).toBe(a);
		expect(at).toBeGreaterThanOrEqual(1);
		expect(at).toBeLessThanOrEqual(3);
		await user.keyboard('Q');
		await expect.poll(() => h.model.block(a)?.html?.includes('Q')).toBe(true);
		expect(document.activeElement).toBe(h.edit(a));

		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		const inner = h.edit(b).querySelectorAll<HTMLElement>('span[data-comment] span[data-comment]');
		await user.click(inner[0]); // `in`, marked by U inside V: the innermost wins
		await expect.poll(shownThreads).toEqual([U]);
		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		await user.click(inner[1]); // `qr`, marked by nobody's W inside V: climbed past
		await expect.poll(shownThreads).toEqual([V]);
	});

	it("a link's click is the link's, and a selection's end opens nothing", async () => {
		// Mutation caught: the order in `onPageClick`.
		const h = await pageWith(
			[{ type: 'p', indent: 0, html: `<a href="https://x.y">${mk('link')} text</a> and ${mk('words', V)}` }],
			([a]) => [[a, [thread(U, a, 'link'), thread(V, a, 'words')]]]
		);
		const [a] = h.ids;
		const user = userEvent.setup();
		await user.click(markIn(h.edit(a), U));
		await expect.poll(() => document.querySelector('.linkcard')).not.toBeNull();
		await settle(50);
		expect(pop()).toBeNull();

		const text = h.edit(a).textContent ?? '';
		const words = markIn(h.edit(a), V);
		selectChars(h.edit(a), 0, text.indexOf('words') + 2); // a drag ending on the mark
		words.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
		await settle(50);
		expect(pop()).toBeNull();
	});

	it('Escape from the reply field gives the caret back to the words', async () => {
		// Mutation caught: `before` missing.
		const h = await pageWith([{ type: 'p', indent: 0, html: `a${mk('bcdef')}g` }], ([a]) => [[a, [thread(U, a, 'bcdef')]]]);
		const [a] = h.ids;
		const user = userEvent.setup();
		await user.click(markIn(h.edit(a), U));
		await expect.poll(pop).not.toBeNull();
		const clicked = caretState();
		expect(clicked[0]).toBe(a);
		const field = pop()?.querySelector<HTMLTextAreaElement>('textarea.cm-input') as HTMLTextAreaElement;
		expect(field.placeholder).toBe(m.comments_reply());
		await user.click(field);
		await user.keyboard('a reply');
		expect(document.activeElement).toBe(field);
		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		expect(caretState()).toEqual(clicked);

		await user.click(markIn(h.edit(a), U));
		await expect.poll(() => pop()?.querySelector<HTMLTextAreaElement>('textarea.cm-input')?.value).toBe('a reply');
	});

	it("resolving at the words closes the popover, and the block's menu leads to the thread", async () => {
		// Mutation caught: a resolved thread nobody can reach.
		const ops = stubOps();
		let page: Page | null = null;
		ops.setResolved.mockImplementation(async (id: string, resolved: boolean) => {
			const held = page as Page;
			for (const [block, list] of [...held.threads]) {
				held.threads.set(block, list.map((one) => (one.id === id ? { ...one, resolved: resolved ? RESOLVED : null } : one)));
			}
			return OK;
		});
		const h = await pageWith([{ type: 'p', indent: 0, html: `a${mk('bc')}d` }], ([a]) => [[a, [thread(U, a, 'bc')]]], { ops });
		page = h;
		const [a] = h.ids;
		const user = userEvent.setup();
		await user.click(markIn(h.edit(a), U));
		await expect.poll(pop).not.toBeNull();
		await user.click(buttons(pop() as HTMLElement, m.comments_resolve())[0]);
		expect(ops.setResolved).toHaveBeenCalledWith(U, true);
		await expect.poll(pop).toBeNull();
		expect(lit(h.edit(a))).toEqual([]);

		h.nav.comments?.open(a, null);
		await expect.poll(pop).not.toBeNull();
		const box = pop() as HTMLElement;
		await expect.poll(() => box.querySelector<HTMLTextAreaElement>('textarea.cm-input')?.placeholder).toBe(m.comments_add());
		const toggle = buttons(box, m.comments_show_resolved({ count: 1 }));
		expect(toggle).toHaveLength(1);
		await user.click(toggle[0]);
		await expect.poll(() => box.querySelector(`[data-thread="${U}"] .cm-quote`)?.textContent).toBe('bc');
	});

	it('the trash shows and opens it, a version does not', async () => {
		// Mutation caught: the subscription after the read-only return.
		const blocks: NewBlock[] = [
			{ type: 'p', indent: 0, html: `a${mk('bc')}d` },
			{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: mk('x', V) }] }] } }
		];
		const seed = ([a, t]: string[]): Array<[string, ThreadView[]]> => [
			[a, [thread(U, a, 'bc')]],
			[t, [thread(V, t, 'x', { resolved: RESOLVED })]]
		];
		const trash = await pageWith(blocks, seed, { ops: null, readonly: true });
		const [a, t] = trash.ids;
		expect(lit(trash.container)).toEqual([U]);
		trash.threads.set(t, [thread(V, t, 'x')]); // reopened by someone: the read-only cell lights up
		await expect.poll(() => lit(trash.container)).toEqual([U, V]);
		const user = userEvent.setup();
		await user.click(markIn(trash.edit(a), U));
		await expect.poll(shownThreads).toEqual([U]);
		expect(pop()?.querySelector('textarea')).toBeNull();
		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();

		const version = await pageWith(blocks, seed, { readonly: true, comments: false });
		expect(version.container.querySelectorAll('span[data-comment]')).toHaveLength(2);
		expect(lit(version.container)).toEqual([]);
		await user.click(markIn(version.edit(version.ids[0]), U));
		await settle(50);
		expect(pop()).toBeNull();
	});
});

/** A paste of `html` into `el`, as another app's clipboard would bring it. */
function pasteHtml(el: HTMLElement, html: string, text: string): void {
	const dt = new DataTransfer();
	dt.setData('text/html', html);
	dt.setData('text/plain', text);
	el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
}

describe('commented words on the clipboard', () => {
	it('cut and pasted, the words keep their thread; copied, they do not', async () => {
		// Mutations caught: the marks counted after the paste changed the page; one path not wired.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('bc')}d` },
				{ type: 'p', indent: 0, html: 'xy' },
				{ type: 'table', indent: 0, table: { cols: [{}, {}], rows: [{ cells: [{ html: `e${mk('fg', V)}h` }, { html: 'ij' }] }] } },
				{ type: 'p', indent: 0, html: 'last' }
			],
			([a, , t]) => [
				[a, [thread(U, a, 'bc')]],
				[t, [thread(V, t, 'fg')]]
			]
		);
		const [a, b, t, last] = h.ids;
		const user = userEvent.setup();
		const all = (): string[] => h.model.blocks().flatMap((one) => [
			...marksOf(one.html ?? ''),
			...(one.table?.rows.flatMap((row) => row.cells.flatMap((cell) => marksOf(cell.html))) ?? [])
		]);

		// in a block: copied, the copy goes without the mark; cut, the mark goes along. The selection reaches past the
		// mark: one whose both ends stand inside the mark's text leaves it out of the browser's copy (TODO.md).
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 0, 4);
		await user.copy();
		await focusAt(user, h.edit(b), 1);
		await user.paste();
		await expect.poll(() => h.model.block(b)?.html).toBe('xabcdy');
		expect(h.model.block(a)?.html).toBe(`a${mk('bc')}d`);

		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 0, 4);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe('');
		await focusAt(user, h.edit(b), 1);
		await user.paste();
		await expect.poll(() => h.model.block(b)?.html).toBe(`xa${mk('bc')}dabcdy`);
		expect(all()).toEqual([U, V]);

		// in a cell
		const cells = h.container.querySelectorAll<HTMLElement>(`[data-table="${CSS.escape(t)}"]`);
		const second = cellKey(t, cells[1].dataset.row ?? '', cells[1].dataset.col ?? '');
		const cellHtml = (i: number): string | undefined => h.model.block(t)?.table?.rows[0]?.cells[i]?.html;
		await focusAt(user, cells[0], 1);
		selectChars(cells[0], 0, 4);
		await user.copy();
		await focusAt(user, h.edit(second), 1);
		await user.paste();
		await expect.poll(() => cellHtml(1)).toBe('iefghj');
		await focusAt(user, cells[0], 1);
		selectChars(cells[0], 0, 4);
		await user.cut();
		await expect.poll(() => cellHtml(0)).toBe('');
		await focusAt(user, h.edit(second), 1);
		await user.paste();
		await expect.poll(() => cellHtml(1)).toBe(`ie${mk('fg', V)}hefghj`);
		expect(all().sort()).toEqual([U, V].sort());

		// whole blocks through the selection's sink
		h.nav.selection?.select([b]);
		await tick();
		await user.copy();
		h.nav.selection?.select([last]);
		await tick();
		await user.paste();
		await expect.poll(() => h.model.blocks().length).toBe(5);
		expect(h.model.blocks()[4]?.html).toBe('xabcdabcdy'); // the copy without the mark
		h.nav.selection?.select([b]);
		await tick();
		await user.cut();
		await expect.poll(() => h.model.blocks().length).toBe(4);
		expect(all()).toEqual([V]);
		h.nav.selection?.select([last]);
		await tick();
		await user.paste();
		await expect.poll(() => h.model.blocks().length).toBe(5);
		expect(h.model.blocks().map((one) => one.html ?? '').filter((html) => html.includes('data-comment'))).toEqual([
			`xa${mk('bc')}dabcdy`
		]);

		// a mark of a thread this page has not
		await focusAt(user, h.edit(last), 4);
		pasteHtml(h.edit(last), `<p>${mk('nobody', W)}</p>`, 'nobody');
		await expect.poll(() => h.model.block(last)?.html).toBe('lastnobody');
	});

	it('words cut across blocks keep their thread; copied, the copy goes without it', async () => {
		// Mutations caught: a copy across editables left to the browser (its HTML read as plain text on a paste, the
		// mark lost); a part left out, or the parts joined in one paragraph; the bold dropped from a part; the cut
		// deleting only the part in the editable the selection began in (the other part pasted a second time).
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('bc')}d` },
				{ type: 'p', indent: 0, html: '<b>x</b>y' },
				{ type: 'p', indent: 0, html: 'last' }
			],
			([a]) => [[a, [thread(U, a, 'bc')]]]
		);
		const [a, b, last] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectAcross(h.edit(a), 0, h.edit(b), 1);
		await user.copy();
		expect(await clipboardNow(user)).toEqual({ html: `<p>a${mk('bc')}d</p><p><b>x</b></p>`, text: 'abcd\nx' });
		await focusAt(user, h.edit(last), 4);
		await user.paste();
		await expect.poll(() => h.model.blocks().length).toBe(4);
		expect(marksOn(h.model)).toEqual([U]); // the copy without the mark

		await focusAt(user, h.edit(a), 1);
		selectAcross(h.edit(a), 0, h.edit(b), 1);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe('');
		expect(h.model.block(b)?.html).toBe('y');
		const pasted = h.model.blocks().length;
		await focusAt(user, h.edit(last), 0);
		await user.paste();
		await expect.poll(() => h.model.blocks().length).toBe(pasted + 2);
		expect(marksOn(h.model)).toEqual([U]); // the mark went along, once
		expect(h.model.blocks().some((one) => (one.html ?? '').includes(`a${mk('bc')}d`))).toBe(true);
	});

	it('words cut across blocks, marked or not, leave each block exactly without its part, in one undo step', async () => {
		// Mutations caught: an unmarked cut across blocks left to the browser (only the first block's part deleted,
		// the rest pasted a second time); a part left standing in a block after the first; a block between emptied
		// whole kept as an empty row, or one removed whose subtree keeps something (a closed toggle's hidden child);
		// a block that is no text (a divider) taken; the first or the last block removed or joined; the cut written
		// as one step per block (one Ctrl+Z bringing back only a part); the caret left elsewhere than where the
		// selection began (its start forwards, the last block's start backwards).
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: 'abc' },
				{ type: 'h2', indent: 0, html: '<b>mid</b>' },
				{ type: 'divider', indent: 0 },
				{ type: 'p', indent: 0, html: 'par' },
				{ type: 'p', indent: 1, html: 'kid' },
				{ type: 'toggle', indent: 0, html: 'tog', open: false },
				{ type: 'p', indent: 1, html: 'hid' },
				{ type: 'p', indent: 0, html: 'xyz' }
			],
			() => []
		);
		const [a, mid, rule, par, kid, tog, hid, last] = h.ids;
		const htmls = (): string[] => h.model.blocks().map((one) => `${one.id === rule ? '-' : (one.html ?? '')}`);
		const start = htmls();
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectAcross(h.edit(a), 1, h.edit(last), 2);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe('a');
		expect(h.model.blocks().map((one) => one.id)).toEqual([a, rule, tog, hid, last]);
		expect(h.model.block(tog)?.html).toBe('');
		expect(h.model.block(hid)?.html).toBe('hid');
		expect(h.model.block(last)?.html).toBe('z');
		expect(caretState()).toEqual([a, 1]);
		expect(await clipboardNow(user)).toEqual({
			html: '<p>bc</p><p><b>mid</b></p><p>par</p><p>kid</p><p>tog</p><p>xy</p>',
			text: 'bc\nmid\npar\nkid\ntog\nxy'
		});
		expect(h.model.block(mid)).toBeUndefined();
		expect(h.model.block(par)).toBeUndefined();
		expect(h.model.block(kid)).toBeUndefined();

		await focusAt(user, h.edit(a), 1);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(htmls).toEqual(start);

		// backwards: the selection began in the last block, and the caret stays there
		const [node, at] = [h.edit(last).firstChild as Node, 2];
		document.getSelection()?.setBaseAndExtent(node, at, h.edit(a).firstChild as Node, 1);
		await user.cut();
		await expect.poll(() => h.model.block(last)?.html).toBe('z');
		expect(caretState()).toEqual([last, 0]);
	});

	it("words cut before the page's comments are read keep their thread; a mark still standing or not cut does not", async () => {
		// Mutations caught: the threads the cut took not counted before the read (the pasted words losing their
		// thread); counted on another page (a mark entering a page it does not belong to); a cut thread whose mark
		// still stands let go (one thread in two places); a mark nobody cut kept.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('bc')}d ${mk('efg', V)}` },
				{ type: 'p', indent: 0, html: 'xy' }
			],
			() => [] // the page's threads are not read
		);
		const [a, b] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 0, 4);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe(` ${mk('efg', V)}`);

		const other = await pageWith([{ type: 'p', indent: 0, html: 'mn' }], () => [], { pageId: 'page-2' });
		const [o] = other.ids;
		await focusAt(user, other.edit(o), 1);
		await user.paste();
		await expect.poll(() => other.model.block(o)?.html).toBe('mabcdn');

		await focusAt(user, h.edit(b), 1);
		await user.paste();
		await expect.poll(() => h.model.block(b)?.html).toBe(`xa${mk('bc')}dy`);

		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 2, 3); // `f`, inside the mark: `e` and `g` keep it
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe(` ${mk('eg', V)}`);
		await focusAt(user, h.edit(b), 0);
		await user.paste();
		await expect.poll(() => h.model.block(b)?.html).toBe(`fxa${mk('bc')}dy`);

		await focusAt(user, h.edit(b), 0);
		pasteHtml(h.edit(b), `<p>${mk('nobody', W)}</p>`, 'nobody');
		await expect.poll(() => h.model.block(b)?.html).toBe(`nobodyfxa${mk('bc')}dy`);
	});

	it('commented words dragged with Ctrl go in without their mark; moved, they take it along', async () => {
		// Mutations caught: a copy by drop left to the browser (the mark put a second time); a move taken for a copy (the
		// words copied, or their mark dropped); the copy's text or bold lost with the mark; a move left to the browser
		// (Chromium writes it back as computed styles: the bold lost); the moved words not deleted where they stood.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('b<b>c</b>')}d words` },
				{ type: 'p', indent: 0, html: 'other words' }
			],
			([a]) => [[a, [thread(U, a, 'bc')]]]
		);
		const [a, b] = h.ids;
		const user = userEvent.setup();
		/** Drag the selection of block `from`, which holds the mark, to the end of block `to`'s line. */
		const drag = async (from: string, to: string): Promise<void> => {
			const box = h.edit(to).getBoundingClientRect();
			const options = { targetPosition: { x: box.width - 4, y: box.height / 2 }, steps: 8, force: true };
			await user.dragAndDrop(markIn(h.edit(from), U), h.edit(to), options as never);
		};
		/** Select the words `abcd` of block `key`. */
		const selectWords = (key: string): void => {
			const at = (h.edit(key).textContent ?? '').indexOf('abcd');
			selectChars(h.edit(key), at, at + 4);
		};
		const textOf = (key: string): string => htmlToText(h.model.block(key)?.html ?? '');

		// copied into another block
		await focusAt(user, h.edit(a), 1);
		selectWords(a);
		await user.keyboard('{Control>}');
		await drag(a, b);
		await user.keyboard('{/Control}');
		await expect.poll(() => h.model.block(b)?.html).toBe('other wordsab<b>c</b>d');
		expect(h.model.block(a)?.html).toBe(`a${mk('b<b>c</b>')}d words`);
		expect(marksOn(h.model)).toEqual([U]);

		// moved within its block: the bold too
		selectWords(a);
		await drag(a, a);
		await expect.poll(() => textOf(a).trim().endsWith('abcd')).toBe(true);
		expect(marksOn(h.model)).toEqual([U]);
		expect(markIn(h.edit(a), U).textContent).toBe('bc');
		expect(h.model.block(a)?.html).toContain(mk('b<b>c</b>'));

		// moved into another block: the bold too, the words once
		selectWords(a);
		await drag(a, b);
		await expect.poll(() => h.model.block(a)?.html).not.toContain('data-comment');
		expect(marksOn(h.model)).toEqual([U]);
		expect(markIn(h.edit(b), U).textContent).toBe('bc');
		expect(textOf(b).replace(/\s/g, '')).toBe('otherwordsabcdabcd');
		expect(h.model.block(b)?.html).toContain(`a${mk('b<b>c</b>')}d`);
		expect(textOf(a).replace(/\s/g, '')).toBe('words');
	});

	it('words dropped from elsewhere as a move leave the selection standing here alone', async () => {
		// Mutation caught: every move taken for a move of the selection (words dragged in from another window deleting
		// whatever happened to be selected in the page).
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: 'mine' },
				{ type: 'p', indent: 0, html: 'target' }
			],
			() => []
		);
		const [a, b] = h.ids;
		selectAcross(h.edit(a), 0, h.edit(a), 4);
		const dt = new DataTransfer();
		dt.setData('text/html', '<b>foreign</b>');
		dt.setData('text/plain', 'foreign');
		Object.defineProperty(dt, 'dropEffect', { value: 'move' }); // a made transfer keeps `none`
		const box = h.edit(b).getBoundingClientRect();
		const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: box.left + 5, clientY: box.top + box.height / 2 });
		h.edit(b).dispatchEvent(drop);
		expect(drop.dataTransfer?.dropEffect).toBe('move');
		expect(drop.defaultPrevented).toBe(false);
		expect(h.model.block(a)?.html).toBe('mine');
	});

	it('the selection being exactly the marked words, in a block and in a cell', async () => {
		// Mutations caught: the browser's own copy left to drop the mark; the copy's marks not filtered on paste.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('bc')}d` },
				{ type: 'p', indent: 0, html: 'xy' },
				{ type: 'table', indent: 0, table: { cols: [{}, {}], rows: [{ cells: [{ html: `e${mk('fg', V)}h` }, { html: 'ij' }] }] } }
			],
			([a, , t]) => [
				[a, [thread(U, a, 'bc')]],
				[t, [thread(V, t, 'fg')]]
			]
		);
		const [a, b, t] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.copy();
		await focusAt(user, h.edit(b), 1);
		await user.paste();
		await expect.poll(() => h.model.block(b)?.html).toBe('xbcy');
		expect(h.model.block(a)?.html).toBe(`a${mk('bc')}d`);
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe('ad');
		await focusAt(user, h.edit(b), 1);
		await user.paste();
		await expect.poll(() => h.model.block(b)?.html).toBe(`x${mk('bc')}bcy`);

		const cells = h.container.querySelectorAll<HTMLElement>(`[data-table="${CSS.escape(t)}"]`);
		const cellHtml = (i: number): string | undefined => h.model.block(t)?.table?.rows[0]?.cells[i]?.html;
		await focusAt(user, cells[0], 1);
		selectChars(cells[0], 1, 3);
		await user.copy();
		await focusAt(user, cells[1], 1);
		await user.paste();
		await expect.poll(() => cellHtml(1)).toBe('ifgj');
		await focusAt(user, cells[0], 1);
		selectChars(cells[0], 1, 3);
		await user.cut();
		await expect.poll(() => cellHtml(0)).toBe('eh');
		await focusAt(user, cells[1], 1);
		await user.paste();
		await expect.poll(() => cellHtml(1)).toBe(`i${mk('fg', V)}fgj`);
	});

	it('commented words pasted over themselves keep their thread; a mark that still stands elsewhere does not go along', async () => {
		// Mutations caught: the marks inside the words a paste replaces counted as standing (the copy pasted over them
		// losing its thread, in a block and in a cell); a mark with a character outside the selection, or in another
		// editable, let go (one thread in two places); own blocks pasted beside a selection, which stays, keeping a
		// mark that stands in it.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('bc')}d` },
				{ type: 'p', indent: 0, html: 'xy' },
				{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: `e${mk('fg', V)}h` }] }] } }
			],
			([a, , t]) => [
				[a, [thread(U, a, 'bc')]],
				[t, [thread(V, t, 'fg')]]
			]
		);
		const [a, b, t] = h.ids;
		const user = userEvent.setup();
		const cell = h.container.querySelector<HTMLElement>(`[data-table="${CSS.escape(t)}"]`) as HTMLElement;
		const cellHtml = (): string | undefined => h.model.block(t)?.table?.rows[0]?.cells[0]?.html;
		const lets = (thread: string): boolean | undefined => h.nav.comments?.pasteMarks()(thread);

		// which marks a paste over the selection may keep
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3); // exactly the marked words
		expect(lets(U)).toBe(true);
		selectChars(h.edit(a), 0, 4); // around them
		expect(lets(U)).toBe(true);
		selectChars(h.edit(a), 2, 4); // `b` stays
		expect(lets(U)).toBe(false);
		selectChars(h.edit(a), 2, 2); // a caret
		expect(lets(U)).toBe(false);
		await focusAt(user, h.edit(b), 0);
		selectChars(h.edit(b), 0, 2); // other words
		expect(lets(U)).toBe(false);
		await focusAt(user, cell, 1);
		selectChars(cell, 1, 3);
		expect(lets(V)).toBe(true);
		expect(lets(U)).toBe(false);

		// own blocks pasted beside the marked words, which stay: the copy goes without the mark
		h.nav.selection?.select([a]);
		await tick();
		await user.copy();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.paste();
		await expect.poll(() => h.model.blocks().length).toBe(4);
		expect(h.model.blocks().map((one) => one.html ?? '')).toEqual([`a${mk('bc')}d`, 'abcd', 'xy', '']);

		// the copy pasted over a selection holding all of the marked words keeps the mark, in a block and in a cell
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.copy();
		selectChars(h.edit(a), 0, 3);
		await user.paste();
		await expect.poll(() => h.model.block(a)?.html).toBe(`${mk('bc')}d`);
		await focusAt(user, cell, 1);
		selectChars(cell, 1, 3);
		await user.copy();
		selectChars(cell, 0, 3);
		await user.paste();
		await expect.poll(() => cellHtml()).toBe(`${mk('fg', V)}h`);
	});

	it('commented words pasted into a caption go in with their formatting, without the mark', async () => {
		// Mutation caught: a caption left to the browser's own paste (the mark kept by the sanitiser, a thread in two
		// places); the words or their bold dropped with the mark.
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: `a${mk('<b>bc</b>')}d` },
				{ type: 'image', indent: 0, html: 'caption', src: PNG }
			],
			([a]) => [[a, [thread(U, a, 'bc')]]]
		);
		const [a, img] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe('ad');
		await focusAt(user, h.edit(img), 1);
		await user.paste();
		await expect.poll(() => h.model.block(img)?.html).toBe('c<b>bc</b>aption');
	});

	it('a mark from another page goes, and its text and bold stay', async () => {
		// Mutations caught: a foreign mark inserted by the browser's own paste; the text or its bold lost with it.
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: 'xy' },
				{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: 'ij' }] }] } }
			],
			() => []
		);
		const [b, t] = h.ids;
		const cell = h.container.querySelector<HTMLElement>(`[data-table="${CSS.escape(t)}"]`) as HTMLElement;
		const user = userEvent.setup();
		// as a page writes it (`white-space: pre-wrap`: read as plain text), and as plain HTML (read as blocks)
		const asPage = `<span style="white-space: pre-wrap;">${mk('<b>bo</b>ld', W)}</span>`;
		const asHtml = `<p>${mk('<b>ne</b>w', W)}</p>`;
		await focusAt(user, h.edit(b), 1);
		pasteHtml(h.edit(b), asPage, 'bold');
		await expect.poll(() => h.model.block(b)?.html).toBe('x<b>bo</b>ldy');
		pasteHtml(h.edit(b), asHtml, 'new');
		await expect.poll(() => h.model.block(b)?.html).toBe('x<b>bo</b>ld<b>ne</b>wy');
		await focusAt(user, cell, 1);
		pasteHtml(cell, asPage, 'bold');
		await expect.poll(() => h.model.block(t)?.table?.rows[0]?.cells[0]?.html).toBe('i<b>bo</b>ldj');
	});

	it('a cut undone in one step gives the text and its mark back', async () => {
		// Mutations caught: the cut merged into the typing before it; the mark lost from the step.
		const h = await pageWith([{ type: 'p', indent: 0, html: `a${mk('bc')}d` }], ([a]) => [[a, [thread(U, a, 'bc')]]]);
		const [a] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 4);
		await user.keyboard('Z');
		await expect.poll(() => h.model.block(a)?.html).toBe(`a${mk('bc')}dZ`);
		selectChars(h.edit(a), 1, 3);
		await user.cut();
		await expect.poll(() => h.model.block(a)?.html).toBe('adZ');
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(a)?.html).toBe(`a${mk('bc')}dZ`);
		await expect.poll(() => lit(h.edit(a))).toEqual([U]);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(a)?.html).toBe(`a${mk('bc')}d`);
	});

	it('a copy the browser writes carries no yellow', async () => {
		// Mutation caught: `data-copying` set too late, or never cleared.
		const h = await pageWith([{ type: 'p', indent: 0, html: `a${mk('bc')}d` }], ([a]) => [[a, [thread(U, a, 'bc')]]], {
			ops: null,
			readonly: true
		});
		const [a] = h.ids;
		const user = userEvent.setup();
		selectChars(h.edit(a), 0, 4); // a read-only page: the copy is the browser's own
		await user.copy();
		const field = document.createElement('textarea');
		document.body.append(field);
		let html = '';
		const read = (event: ClipboardEvent): void => {
			html = event.clipboardData?.getData('text/html') ?? '';
			event.preventDefault();
		};
		field.addEventListener('paste', read);
		try {
			field.focus();
			await user.paste();
			await expect.poll(() => html).not.toBe('');
		} finally {
			field.remove();
		}
		expect(html).toContain('bc');
		expect(html).toContain('data-comment');
		expect(html).not.toMatch(/255, 212, 0|255, 196, 0/);
		await settle(20);
		expect(h.container.querySelector('[data-copying]')).toBeNull();
		const mark = markIn(h.edit(a), U);
		expect(mark.className).toBe('commented');
		expect(getComputedStyle(mark).backgroundColor).toBe('rgba(255, 212, 0, 0.16)');
	});
});

const COMMENT = '{Control>}{Shift>}m{/Shift}{/Control}';
/** A thread made by a comment on selected words. */
const N = '44444444-4444-4444-8444-444444444444';

/** What the pending light covers now, or null while nothing is lit. */
function pendingText(): string | null {
	const light = CSS.highlights.get('comment-pending');
	if (light === undefined) return null;
	const [range] = [...light] as AbstractRange[];
	return range instanceof Range ? range.toString() : null;
}

/** The comment field focused now, or null. */
function focusedField(): HTMLTextAreaElement | null {
	const el = document.activeElement;
	return el instanceof HTMLTextAreaElement && el.classList.contains('cm-input') ? el : null;
}

/** A `createOnText` that answers `result` after asking for the range, each range it got kept in `asked`; made, the
 * thread `N` stands in `threads` first, as the page's answer would have it. */
function textOps(
	h: { threads: SvelteMap<string, readonly ThreadView[]> } | null,
	result: () => Awaited<ReturnType<CommentOps['createOnText']>>
): { ops: ReturnType<typeof stubOps>; asked: unknown[]; page: (p: Page) => void } {
	const ops = stubOps();
	const asked: unknown[] = [];
	let held = h;
	ops.createOnText.mockImplementation(async (blockId, _body, range) => {
		asked.push(range());
		const answer = result();
		if (answer.ok && held !== null) held.threads.set(blockId, [thread(answer.thread, blockId, 'bc')]);
		return answer;
	});
	return { ops, asked, page: (p) => (held = p) };
}

describe('a comment on selected words', () => {
	afterEach(() => {
		CSS.highlights.clear();
	});

	it('Ctrl+Shift+M comments on the selected words', async () => {
		// Mutations caught: the block commented; the document written by the browser.
		const t = textOps(null, () => ({ ok: true, thread: N }));
		const h = await pageWith([{ type: 'p', indent: 0, html: 'abcd' }], () => [], { ops: t.ops });
		t.page(h);
		const [a] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.keyboard(COMMENT);
		await expect.poll(() => focusedField()?.placeholder).toBe(m.comments_add());
		expect(pendingText()).toBe('bc');
		expect(shownThreads()).toEqual([]);
		expect(h.model.block(a)?.html).toBe('abcd');
		expect(h.edit(a).innerHTML).toBe('abcd');

		await user.keyboard('why{Enter}');
		expect(t.ops.createOnText).toHaveBeenCalledWith(a, 'why', expect.any(Function));
		expect(t.asked).toEqual([{ start: 1, end: 3, text: 'bc' }]);
		expect(t.ops.create).not.toHaveBeenCalled();
		await expect.poll(shownThreads).toEqual([N]);
		await expect.poll(() => focusedField()?.closest('[data-thread]')?.getAttribute('data-thread')).toBe(N);
		expect(focusedField()?.placeholder).toBe(m.comments_reply());
		expect(pendingText()).toBeNull();
	});

	it('in a cell the range names its row and column', async () => {
		// Mutation caught: the cell's text looked for in the table's own.
		const t = textOps(null, () => ({ ok: true, thread: N }));
		const h = await pageWith(
			[{ type: 'table', indent: 0, table: { cols: [{}, {}], rows: [{ cells: [{ html: 'zz' }, { html: 'abcd' }] }] } }],
			() => [],
			{ ops: t.ops }
		);
		t.page(h);
		const [tbl] = h.ids;
		const cells = h.container.querySelectorAll<HTMLElement>(`[data-table="${CSS.escape(tbl)}"]`);
		const cell = cells[1];
		const user = userEvent.setup();
		await focusAt(user, cell, 1);
		selectChars(cell, 1, 3);
		await user.keyboard(COMMENT);
		await expect.poll(() => focusedField()?.placeholder).toBe(m.comments_add());
		expect(pendingText()).toBe('bc');
		await user.keyboard('why{Enter}');
		expect(t.asked).toEqual([{ row: cell.dataset.row, col: cell.dataset.col, start: 1, end: 3, text: 'bc' }]);
		expect(t.ops.createOnText).toHaveBeenCalledWith(tbl, 'why', expect.any(Function));
		await expect.poll(shownThreads).toEqual([N]);
	});

	it('without a selection, in code and in a caption it comments on the block', async () => {
		// Mutation caught: the block's own comment lost where no words can be commented on.
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const ops = stubOps();
		const h = await pageWith(
			[
				{ type: 'p', indent: 0, html: 'abcd' },
				{ type: 'code', indent: 0, text: 'let x = 1' },
				{ type: 'image', indent: 0, html: 'caption', src: PNG }
			],
			() => [],
			{ ops }
		);
		const [p, code, img] = h.ids;
		const user = userEvent.setup();
		const cases: Array<[string, () => void]> = [
			[p, () => undefined], // a bare caret
			[code, () => selectChars(h.edit(code), 1, 4)],
			[img, () => selectChars(h.edit(img), 1, 4)]
		];
		for (const [id, pick] of cases) {
			await focusAt(user, h.edit(id), 1);
			pick();
			await user.keyboard(COMMENT);
			await expect.poll(() => focusedField()?.placeholder).toBe(m.comments_add());
			expect(pendingText()).toBeNull();
			await user.keyboard(`on ${id}{Enter}`);
			expect(ops.create).toHaveBeenLastCalledWith(id, `on ${id}`);
			await user.keyboard('{Escape}');
			await expect.poll(pop).toBeNull();
		}
		expect(ops.createOnText).not.toHaveBeenCalled();
	});

	it('a thread whose answer comes late keeps its popover open', async () => {
		// Mutation caught: the popover closed when the threads' answer still lacks the thread a turn after it was made
		// (`notArrived` dropped: the thread and its mark stand, and the member is left with no popover).
		const ops = stubOps();
		const h = await pageWith([{ type: 'p', indent: 0, html: 'abcd' }], () => [], { ops });
		const [a] = h.ids;
		ops.createOnText.mockImplementation(async (blockId) => {
			setTimeout(() => h.threads.set(blockId, [thread(N, blockId, 'bc')]), 200);
			return { ok: true, thread: N };
		});
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.keyboard(COMMENT);
		await expect.poll(focusedField).not.toBeNull();
		await user.keyboard('why{Enter}');
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(pop()).not.toBeNull(); // the answer has not come yet
		await expect.poll(shownThreads).toEqual([N]);
		expect(pop()).not.toBeNull();

		h.threads.set(a, []); // a later answer without it: the thread is gone
		await expect.poll(pop).toBeNull();
	});

	it('refused, the comment and its words stay', async () => {
		// Mutation caught: the text lost with the refusal.
		const t = textOps(null, () => ({ ok: false, reason: 'changed' }));
		const h = await pageWith([{ type: 'p', indent: 0, html: 'abcd' }], () => [], { ops: t.ops });
		const [a] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.keyboard(COMMENT);
		await expect.poll(focusedField).not.toBeNull();
		await user.keyboard('why{Enter}');
		await expect.poll(() => pop()?.querySelector('[role="alert"]')?.textContent).toBe(m.comments_failed_changed());
		expect(focusedField()?.value).toBe('why');
		expect(pendingText()).toBe('bc');
		await user.keyboard('{Enter}');
		expect(t.ops.createOnText).toHaveBeenCalledTimes(2);
		expect(t.asked).toEqual([
			{ start: 1, end: 3, text: 'bc' },
			{ start: 1, end: 3, text: 'bc' }
		]);

		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		expect(document.activeElement).toBe(h.edit(a));
		expect(document.getSelection()?.toString()).toBe('bc');
		expect(pendingText()).toBeNull();

		selectChars(h.edit(a), 0, 2);
		await user.keyboard(COMMENT);
		await expect.poll(focusedField).not.toBeNull();
		expect(focusedField()?.value).toBe('why'); // one draft for the page's words
		expect(pendingText()).toBe('ab');
	});

	it('a peer typing before the words moves them, one deleting them says so', async () => {
		// Mutation caught: the range frozen at the selection.
		const t = textOps(null, () => ({ ok: false, reason: 'changed' }));
		const h = await pageWith([{ type: 'p', indent: 0, html: 'abcd' }], () => [], { ops: t.ops });
		const [a] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(a), 1);
		selectChars(h.edit(a), 1, 3);
		await user.keyboard(COMMENT);
		await expect.poll(focusedField).not.toBeNull();
		await user.keyboard('why');

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(h.doc));
		const other = new PageModel(peer);
		other.setText(a, 'Xabcd');
		syncInto(peer, h.doc);
		await expect.poll(() => h.edit(a).textContent).toBe('Xabcd');
		await expect.poll(pendingText).toBe('bc');
		await user.keyboard('{Enter}');
		expect(t.asked).toEqual([{ start: 2, end: 4, text: 'bc' }]);

		other.setText(a, 'Xad');
		syncInto(peer, h.doc);
		await expect.poll(() => h.edit(a).textContent).toBe('Xad');
		await expect.poll(pendingText).toBeNull();
		expect(focusedField()?.value).toBe('why');
		await user.keyboard('{Enter}');
		expect(t.asked).toEqual([{ start: 2, end: 4, text: 'bc' }, null]);
		expect(focusedField()?.value).toBe('why');
		peer.destroy();
	});

	it("the browser's own one-line paste is an undo step of its own, in a text block and in a code block", async () => {
		// Mutation caught: `insertFromPaste` written as a keystroke, joining the typing run before it (one Ctrl+Z taking
		// both). It stands in this file for its clipboard: the browser has one for every test page, and files run side by
		// side, so the real copy and paste are used in this file alone.
		const h = await pageWith(
			[
				{ type: 'p', html: 'ab', indent: 0 },
				{ type: 'p', html: 'copy', indent: 0 },
				{ type: 'code', text: 'k', indent: 0 }
			],
			() => []
		);
		const [a, src, code] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.edit(src), 0);
		selectChars(h.edit(src), 0, 4);
		await user.copy();
		// the format bar stands over a selection: gone with it, it no longer covers the blocks above
		document.getSelection()?.collapseToEnd();
		await expect.poll(() => h.container.querySelector('.fmtbar')).toBeNull();
		for (const [key, read, typed] of [
			[a, () => h.model.block(a)?.html, 'ab'],
			[code, () => h.model.block(code)?.text, 'k']
		] as const) {
			await focusAt(user, h.edit(key), typed.length);
			await user.keyboard('e');
			await user.paste();
			await expect.poll(read).toBe(`${typed}ecopy`);
			await user.keyboard('{Control>}z{/Control}');
			await expect.poll(read).toBe(`${typed}e`);
			await user.keyboard('{Control>}z{/Control}');
			await expect.poll(read).toBe(typed);
		}
	});
});
