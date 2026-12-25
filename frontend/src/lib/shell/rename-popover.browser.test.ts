/**
 * The Chromium project (see `vitest.config.ts`): *Rename* from the page row menu, offidia's popover at
 * the row — where it stands needs real layout, and the field's focus and selection a real browser. The
 * harness is `page-tree-drag.browser.test.ts`'s: the real `RpcClient` over a stand-in `fetch`,
 * `$app/navigation` and `$app/state` mocked, the menu host mounted. Each test names in a comment the
 * mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import type { Page } from '#lib/api/generated';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import PageTreeProbe from '#lib/test-support/PageTreeProbe.svelte';
import { openTitle } from '#lib/collab/open-title.svelte';
import { api } from '#lib/api';
import { folds } from './page-tree-folds.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());
const toastStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('#lib/ui/toast.svelte', async (original) => ({
	...(await original<typeof import('#lib/ui/toast.svelte')>()),
	toast: toastStub
}));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string; title?: string; icon?: string } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** The tree the stub answers: `t1` (with `k1`, `k2`; `g1` under `k1`) and `t2`, which has no icon. With
 * `t1` open and `k1` closed the rows read `t1 k1 k2 t2`. */
const TREE: Page[] = [
	wire('t1', { title: 'Top one', icon: '📄' }),
	wire('k1', { parent: 't1', title: '' }),
	wire('g1', { parent: 'k1', title: 'Deep down' }),
	wire('k2', { parent: 't1', title: 'Second child' }),
	wire('t2', { title: 'Top two' })
];
const IDS = ['t1', 'k1', 'k2', 'g1', 't2'];

/** The tree the stub currently answers; the header call edits it, the way the server would. */
let pages: Page[];
/** While true the header call fails, as a server that cannot be reached. */
let headerFails = false;

let app: ReturnType<typeof mount> | null = null;
let host: ReturnType<typeof mount> | null = null;
let container: HTMLDivElement | null = null;
let client: ReturnType<typeof testQueryClient> | null = null;

const rowIds = (): string[] =>
	[...document.querySelectorAll('.tnode')].map((row) => (row as HTMLElement).dataset.id ?? '');
const rowEl = (id: string): HTMLElement => {
	const row = document.querySelector<HTMLElement>(`.tnode[data-id="${id}"]`);
	if (row === null) throw new Error(`no row for ${id}`);
	return row;
};
const centerOf = (id: string): { x: number; y: number } => {
	const rect = rowEl(id).getBoundingClientRect();
	return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
};
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The open menu's row drawn with `label`, or null. */
function menuRow(label: string): HTMLElement | null {
	const box = menuBox();
	if (box === null) return null;
	return (
		[...box.querySelectorAll<HTMLElement>('.item')].find(
			(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === label
		) ?? null
	);
}
const popEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.rename-pop');
const fieldEl = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.rename-pop .rn-name');
const iconButton = (): HTMLElement | null =>
	document.querySelector<HTMLElement>(`.rename-pop [aria-label="${m.page_icon_change()}"]`);
const removeButton = (): HTMLElement | null =>
	document.querySelector<HTMLElement>(`.rename-pop [aria-label="${m.rename_icon_remove()}"]`);
const treeCalls = (): number =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/api/pages/tree')).length;
const headerBodies = (): Array<Record<string, unknown>> =>
	fetchStub.mock.calls
		.filter(([url]) => String(url).endsWith('/page/header/set'))
		.map(([, init]) => JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>);

/** A press on a box of its own, away from the tree and the popover: the press outside. */
async function pressOutside(): Promise<void> {
	const outside = document.createElement('div');
	outside.style.cssText = 'position: fixed; left: 100px; top: 400px; width: 40px; height: 40px';
	// Named: a click finds an unnamed element by its place among the body's children, which a menu still closing moves.
	outside.id = 'outside-press';
	document.body.append(outside);
	await userEvent.click(outside);
	outside.remove();
}

/** Right-click the middle of a row, pick *Rename*: the popover stands with its field focused. */
async function openRename(id: string): Promise<HTMLInputElement> {
	const at = centerOf(id);
	rowEl(id).dispatchEvent(
		new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y })
	);
	await expect.poll(() => menuRow(m.tree_rename()) !== null).toBe(true);
	const row = menuRow(m.tree_rename());
	if (row === null) throw new Error('no Rename row');
	await userEvent.click(row);
	await expect.poll(() => fieldEl() !== null && document.activeElement === fieldEl()).toBe(true);
	const field = fieldEl();
	if (field === null) throw new Error('no rename field');
	return field;
}

describe('renaming a page from the row menu', () => {
	beforeEach(async () => {
		localStorage.clear();
		for (const id of IDS) {
			const open = folds.isOpen(id);
			if (open) folds.toggle(id);
		}
		folds.openAll(['t1']);
		pages = TREE.map((one) => ({ ...one }));
		fetchStub.mockReset();
		toastStub.mockReset();
		headerFails = false;
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			const path = String(url);
			// A fresh array each call: react-query notices a new answer by value.
			const fresh = (): Page[] => pages.map((one) => ({ ...one }));
			if (path.endsWith('/api/pages/tree')) return envelope({ data: fresh() });
			if (path.endsWith('/page/header/set')) {
				if (headerFails) throw new TypeError('Failed to fetch');
				const body = JSON.parse(String((init as { body: string }).body)) as {
					id: string;
					title?: string;
					icon?: string;
				};
				const renamed = pages.find((one) => one.id === body.id);
				if (renamed === undefined) return envelope({ errors: [{ code: 'page_not_found' }] });
				if (body.title !== undefined) renamed.title = body.title;
				if (body.icon !== undefined) renamed.icon = body.icon === '' ? null : body.icon;
				return envelope({ data: { ...renamed } });
			}
			throw new Error(`unexpected request: ${path}`);
		});
		container = document.createElement('div');
		document.body.append(container);
		client = testQueryClient();
		app = mount(PageTreeProbe, { target: container, props: { client } });
		host = mount(MenuHost, { target: document.body });
		await expect.poll(rowIds).toEqual(['t1', 'k1', 'k2', 't2']);
	});

	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
		if (app !== null) void unmount(app);
		app = null;
		if (container !== null) container.remove();
		container = null;
	});

	it('Rename opens the popover at the row with the whole title selected', async () => {
		// Mutation caught: the field not selected (typing would add to the title rather than replace
		// it); the popover at the menu's point when the row is there.
		const field = await openRename('t1');
		const pop = popEl();
		if (pop === null) throw new Error('no rename popover');
		await expect
			.poll(() => Math.abs(pop.getBoundingClientRect().top - rowEl('t1').getBoundingClientRect().bottom))
			.toBeLessThanOrEqual(8);
		expect(document.activeElement).toBe(field);
		expect(field.value).toBe('Top one');
		expect(field.selectionStart).toBe(0);
		expect(field.selectionEnd).toBe(7);
	});

	it('Enter writes the new title once and the tree refetches', async () => {
		// Mutation caught: no write; two writes (Enter and the close it causes both applying).
		await openRename('t1');
		const trees = treeCalls();
		await userEvent.keyboard('Plan');
		await userEvent.keyboard('{Enter}');
		await expect.poll(headerBodies).toStrictEqual([{ id: 't1', title: 'Plan' }]);
		await expect.poll(() => popEl()).toBeNull();
		await expect.poll(treeCalls).toBeGreaterThan(trees);
		await expect.poll(() => rowEl('t1').querySelector('.tt')?.textContent?.trim()).toBe('Plan');
		expect(headerBodies()).toHaveLength(1);
	});

	it('Esc closes and writes nothing', async () => {
		// Mutation caught: Esc applying the typed title.
		await openRename('t1');
		await userEvent.keyboard('Plan');
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => popEl()).toBeNull();
		expect(headerBodies()).toEqual([]);
	});

	it('a press outside applies, and an unchanged title writes nothing', async () => {
		// Mutation caught: an outside press cancelling; a write for an unchanged title.
		await openRename('t2');
		await userEvent.keyboard('Plan');
		await pressOutside();
		await expect.poll(() => popEl()).toBeNull();
		await expect.poll(headerBodies).toStrictEqual([{ id: 't2', title: 'Plan' }]);
		await expect.poll(() => rowEl('t2').querySelector('.tt')?.textContent?.trim()).toBe('Plan');
		await openRename('t2');
		await pressOutside();
		await expect.poll(() => popEl()).toBeNull();
		expect(headerBodies()).toHaveLength(1);
	});

	it('a picked icon is written at once and the popover stays', async () => {
		// Mutation caught: the icon held until the close; ✕ offered with nothing to remove.
		await openRename('t2');
		expect(removeButton()).toBeNull();
		const trigger = iconButton();
		if (trigger === null) throw new Error('no icon button');
		await userEvent.click(trigger);
		await expect.poll(() => document.querySelector('.ep .emoji-grid button') !== null).toBe(true);
		const first = document.querySelector<HTMLElement>('.ep .emoji-grid button');
		if (first === null) throw new Error('no emoji');
		const emoji = first.textContent?.trim() ?? '';
		await userEvent.click(first);
		await expect.poll(headerBodies).toStrictEqual([{ id: 't2', icon: emoji }]);
		await expect.poll(() => document.querySelector('.ep')).toBeNull();
		expect(popEl()).not.toBeNull();
		await expect.poll(() => iconButton()?.textContent?.trim()).toBe(emoji);
		const remove = removeButton();
		if (remove === null) throw new Error('no Remove icon button');
		await userEvent.click(remove);
		await expect.poll(headerBodies).toStrictEqual([
			{ id: 't2', icon: emoji },
			{ id: 't2', icon: '' }
		]);
		await expect.poll(() => removeButton()).toBeNull();
		expect(popEl()).not.toBeNull();
	});

	it('the popover closes with nothing written when its page leaves the tree', async () => {
		// Mutation caught: the effect that lets the target go when its page is gone dropped (the popover stays
		// over a page another member trashed, and its close writes a title into a page that is no more).
		await openRename('t2');
		await userEvent.keyboard('Plan');
		pages = pages.filter((one) => one.id !== 't2');
		await client?.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
		await expect.poll(() => popEl()).toBeNull();
		await expect.poll(rowIds).toEqual(['t1', 'k1', 'k2']);
		expect(headerBodies()).toEqual([]);
	});

	it("an IME's Enter is the IME's, and the field starts from the title this tab holds open", async () => {
		// Mutation caught: the `isComposing` / `keyCode 229` guard dropped (the Enter that commits a composed word
		// closes the popover and writes half a title); the field starting from the tree's stale copy of a title
		// this tab is typing, so the popover undoes the tab's edits.
		openTitle.id = 't1';
		openTitle.title = 'Top one, retyped';
		try {
			const field = await openRename('t1');
			expect(field.value).toBe('Top one, retyped');
			field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
			const legacy = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
			Object.defineProperty(legacy, 'keyCode', { value: 229 });
			field.dispatchEvent(legacy);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(popEl()).not.toBeNull();
			expect(headerBodies()).toEqual([]);
			await userEvent.keyboard('{Enter}');
			await expect.poll(() => popEl()).toBeNull();
			expect(headerBodies()).toEqual([]); // the live title, unchanged: nothing to write
		} finally {
			openTitle.id = null;
			openTitle.title = '';
		}
	});

	it('a failed icon write says so, and the popover stays on the old icon', async () => {
		// Mutation caught: the icon's failure only logged (the member believes the icon changed); the title's
		// toast used for it (*Could not rename* naming a title nobody typed); the failed icon shown as written.
		headerFails = true;
		await openRename('t1');
		const trigger = iconButton();
		if (trigger === null) throw new Error('no icon button');
		await userEvent.click(trigger);
		await expect.poll(() => document.querySelector('.ep .emoji-grid button') !== null).toBe(true);
		const first = document.querySelector<HTMLElement>('.ep .emoji-grid button');
		if (first === null) throw new Error('no emoji');
		await userEvent.click(first);
		await expect.poll(() => toastStub.mock.calls).toEqual([[m.toast_icon_failed()]]);
		expect(popEl()).not.toBeNull();
		expect(iconButton()?.textContent?.trim()).toBe('📄');
	});

	it('a failed title write says so with the typed title, and Try again sends it again', async () => {
		// Mutation caught: a failure only logged (the typed title lost with nothing on screen); a toast
		// without the title; Try again sending nothing.
		headerFails = true;
		await openRename('t1');
		await userEvent.keyboard('Plan');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => toastStub.mock.calls.length).toBe(1);
		const [message, options] = toastStub.mock.calls[0] as [string, { action: { label: string; run: () => void } }];
		expect(message).toBe(m.toast_rename_failed({ title: 'Plan' }));
		expect(options.action.label).toBe(m.session_try_again());
		headerFails = false;
		options.action.run();
		await expect.poll(() => rowEl('t1').querySelector('.tt')?.textContent?.trim()).toBe('Plan');
		await expect.poll(() => fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/page/header/set')).length).toBe(2);
	});
});
