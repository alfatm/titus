/**
 * The Chromium project (see `vitest.config.ts`): the sidebar sections' `⋯` menu, the "N more" row and the
 * Library's *Add to sidebar*, on the whole shell mounted the way `language-and-row-menu.browser.test.ts`
 * mounts it — the sections, the one `MenuHost`, the `ToastHost` and the `LibraryDialog` — over the real
 * `RpcClient` on a stand-in `fetch`. The settings store is one module for the file, so each test puts it
 * back to the defaults when it ends. Every test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage, userEvent } from 'vitest/browser';
import { createRawSnippet, mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import * as m from '#lib/paraglide/messages.js';
import type { Page, RecentPage } from '#lib/api/generated';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import '../../app.css';
import { closeExport, exportDialog } from '#lib/export/export-dialog.svelte';
import { closeLibrary, libraryDialog } from './library-dialog.svelte';
import { SHOW_DEFAULT, sideSections } from './side-sections.svelte';
import type { SectionKey } from './side-sections.svelte';
import Shell from './Shell.svelte';
import { goto } from '$app/navigation';

const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, editedMinute: string): Page {
	return {
		id,
		parent_id: null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: `Page ${id}`,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: `2026-12-17T08:${editedMinute}:00.000Z`
	};
}

/** Seven top-level pages in the server's order; their last edits put them, newest first, in `BY_EDIT`. */
const TREE: Page[] = [
	wire('p1', '03'),
	wire('p2', '07'),
	wire('p3', '01'),
	wire('p4', '05'),
	wire('p5', '02'),
	wire('p6', '06'),
	wire('p7', '04')
];
const BY_EDIT = ['p2', 'p6', 'p4', 'p7', 'p1', 'p5', 'p3'];
const FAVS: Page[] = [TREE[0]];
const RECENT: RecentPage[] = [{ page: TREE[1], opened_at: '2026-12-17T08:00:00.000Z' }];

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;

function mountShell(): void {
	const frame = ((anchor: unknown) => {
		setQueryClientContext(testQueryClient());
		provideMember(() => undefined);
		const render = Shell as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
		render(anchor, { children: createRawSnippet(() => ({ render: () => '<div></div>' })) });
	}) as unknown as Component;
	container = document.createElement('div');
	document.body.append(container);
	app = mount(frame, { target: container });
}

const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The open menu's row labels, in place; [] while none stands. */
function menuLabels(): string[] {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.item .lb')].map((lb) => lb.firstChild?.textContent?.trim() ?? '');
}
function menuRow(label: string): HTMLElement | null {
	const box = menuBox();
	if (box === null) return null;
	return (
		[...box.querySelectorAll<HTMLElement>('.item')].find(
			(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === label
		) ?? null
	);
}
/** The section names the sidebar's heads show, top to bottom. */
function headNames(): string[] {
	return [...(container?.querySelectorAll<HTMLElement>('.side-scroll .side-label .sl-name') ?? [])].map(
		(one) => one.textContent?.trim() ?? ''
	);
}
/** The head named `name`, or null. */
function head(name: string): HTMLElement | null {
	return (
		[...(container?.querySelectorAll<HTMLElement>('.side-scroll .side-label') ?? [])].find(
			(one) => one.querySelector('.sl-name')?.textContent?.trim() === name
		) ?? null
	);
}
/** Opens the `⋯` menu of the head named `name`, once that head stands. */
async function openSectionMenuOf(name: string): Promise<void> {
	await expect.poll(() => head(name) !== null).toBe(true);
	const button = head(name)!.querySelector<HTMLElement>(`button[aria-label="${m.side_section_menu()}"]`);
	if (button === null) throw new Error(`no section menu on ${name}`);
	button.click();
	await expect.poll(() => menuLabels().length).toBeGreaterThan(0);
}
/** Picks `label` in the open menu, then `sub` in the submenu it opens. */
async function pick(label: string, sub?: string): Promise<void> {
	await expect.poll(() => menuRow(label) !== null).toBe(true);
	menuRow(label)!.click();
	if (sub === undefined) return;
	await expect.poll(() => menuRow(sub) !== null).toBe(true);
	menuRow(sub)!.click();
}
const treeIds = (): string[] =>
	[...(container?.querySelectorAll<HTMLElement>('.tree .tnode[data-id]') ?? [])].map((one) => one.dataset.id ?? '');

describe('the sidebar sections’ menu', () => {
	beforeEach(async () => {
		await browserPage.viewport(1280, 800);
		await expect.poll(() => window.innerWidth).toBe(1280);
		localStorage.clear();
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: FAVS });
			if (path.endsWith('/api/pages/recent')) return envelope({ data: RECENT });
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			if (path.endsWith('/api/pages/under')) return envelope({ data: { page: TREE[0], above: [], pages: [], total: 0 } });
			return envelope({ data: [] });
		});
	});

	afterEach(async () => {
		closeMenu();
		closeLibrary();
		if (app !== null) await unmount(app);
		app = null;
		container?.remove();
		container = null;
		// Back to the defaults: every section shown, the default counts and sort, the default order.
		const keys: SectionKey[] = ['favorites', 'recent', 'pages'];
		for (const key of keys) {
			sideSections.setHidden(key, false);
			sideSections.setShow(key, SHOW_DEFAULT[key]);
		}
		sideSections.setPagesSort('manual');
		keys.forEach((key, at) => {
			for (let step = 0; step < keys.length && sideSections.order.indexOf(key) > at; step++) {
				sideSections.move(key, -1, sideSections.order);
			}
		});
		localStorage.clear();
	});

	it('the ⋯ menu lists New page from template and Sort only on Pages, then Show, Move up, Move down and Hide', async () => {
		// Mutation: *Sort* or *New page from template…* on every section or on none; the rows out of offidia's order;
		// *Move up* enabled on the first shown section, or *Move down* on the last.
		mountShell();
		await openSectionMenuOf(m.tree_section_pages());
		expect(menuLabels()).toEqual([
			m.db_new_database(),
			m.tpl_new_page(),
			m.side_sort(),
			m.side_show(),
			m.tree_move_up(),
			m.tree_move_down(),
			m.side_hide()
		]);
		expect(menuRow(m.tree_move_down())?.hasAttribute('data-disabled')).toBe(true);
		expect(menuRow(m.tree_move_up())?.hasAttribute('data-disabled')).toBe(false);
		closeMenu();
		await openSectionMenuOf(m.side_section_favorites());
		expect(menuLabels()).toEqual([m.side_show(), m.tree_move_up(), m.tree_move_down(), m.side_hide()]);
		expect(menuRow(m.tree_move_up())?.hasAttribute('data-disabled')).toBe(true);
		expect(menuRow(m.tree_move_down())?.hasAttribute('data-disabled')).toBe(false);
	});

	it('New database makes an empty database with three empty rows, opens it, and the tree marks it', async () => {
		// Mutation: the rows not made (the database opens empty) or made in three requests; the database opened before
		// its rows were asked for; the page not opened; its row in the tree wearing no mark, or one a screen reader is
		// not told of.
		const made: Page = { ...wire('db1', '08'), title: '', database: true };
		let created = false;
		const answer = fetchStub.getMockImplementation() as (url: unknown) => Promise<Response>;
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/databases/database/create')) {
				created = true;
				return envelope({ data: made });
			}
			if (path.endsWith('/api/databases/rows/create')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/tree')) return envelope({ data: created ? [...TREE, made] : TREE });
			return answer(url);
		});
		const sent = (end: string): Array<Record<string, unknown>> =>
			fetchStub.mock.calls
				.filter(([url]) => String(url).endsWith(end))
				.map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
		mountShell();
		await openSectionMenuOf(m.tree_section_pages());
		await pick(m.db_new_database());
		await expect.poll(() => vi.mocked(goto).mock.calls.at(-1)?.[0]).toBe('/p/db1');
		expect(sent('/api/databases/database/create')).toEqual([expect.objectContaining({ title: '', views: [] })]);
		const rows = sent('/api/databases/rows/create');
		expect(rows).toHaveLength(1);
		expect(rows[0].database_id).toBe('db1');
		expect(rows[0].rows).toEqual([expect.objectContaining({ title: '' }), expect.objectContaining({ title: '' }), expect.objectContaining({ title: '' })]);
		const mark = async (): Promise<string | null> =>
			container?.querySelector('.tree .tnode[data-id="db1"] [role="img"]')?.getAttribute('aria-label') ?? null;
		await expect.poll(mark).toBe(m.db_mark());
	});

	it('New database whose rows are refused leaves the database, says so, and opens it', async () => {
		// Mutation: a refused first rows taking the database back, or said by no toast; the page left unopened.
		const made: Page = { ...wire('db2', '08'), title: '', database: true };
		const answer = fetchStub.getMockImplementation() as (url: unknown) => Promise<Response>;
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/databases/database/create')) return envelope({ data: made });
			if (path.endsWith('/api/databases/rows/create')) {
				return { ok: false, status: 400, json: async () => ({ errors: [{ code: 'database_full', message: 'full' }] }) } as Response;
			}
			return answer(url);
		});
		mountShell();
		await openSectionMenuOf(m.tree_section_pages());
		await pick(m.db_new_database());
		await expect.poll(() => vi.mocked(goto).mock.calls.at(-1)?.[0]).toBe('/p/db2');
		await expect
			.poll(() => document.querySelector('[data-slot="toast"]')?.textContent ?? '')
			.toContain(m.db_rows_start_failed({ fault: m.db_fault_full() }));
		expect(fetchStub.mock.calls.some(([url]) => String(url).includes('/delete'))).toBe(false);
	});

	it('while a section’s menu is open its ⋯ stays shown and says so, and lets go when the menu closes', async () => {
		// Mutation: no `aria-expanded` on the head’s ⋯ (a screen reader is not told the menu is out); the
		// head’s buttons hidden once the pointer and the focus have gone into the menu, as before; the mark
		// left on after the menu closed, or set on every section’s ⋯ at once.
		mountShell();
		// a pointer an earlier test left over a head shows its buttons too: it goes off the sidebar first
		await userEvent.hover(document.body, { position: { x: 1200, y: 700 }, force: true });
		for (const name of [m.side_section_favorites(), m.side_section_recent(), m.tree_section_pages()]) {
			await openSectionMenuOf(name);
			const dots = head(name)!.querySelector<HTMLElement>(`button[aria-label="${m.side_section_menu()}"]`)!;
			await expect.poll(() => dots.getAttribute('aria-expanded')).toBe('true');
			expect(getComputedStyle(dots.parentElement!).opacity).toBe('1');
			const others = [...container!.querySelectorAll<HTMLElement>(`.side-label button[aria-label="${m.side_section_menu()}"]`)];
			expect(others.filter((one) => one.getAttribute('aria-expanded') === 'true')).toEqual([dots]);
			closeMenu();
			await expect.poll(() => dots.getAttribute('aria-expanded')).toBe('false');
			await expect.poll(() => getComputedStyle(dots.parentElement!).opacity).toBe('0');
		}
	});

	it('Show 5 on Pages draws five top-level rows and “2 more”, which opens the Library on Pages', async () => {
		// Mutation: the limit not applied to the tree (seven rows), the count of the rest wrong, the row
		// missing, or opening the Library on the tab it last showed rather than on Pages.
		libraryDialog.tab = 'favorites';
		mountShell();
		await expect.poll(() => treeIds().length).toBe(7);
		await openSectionMenuOf(m.tree_section_pages());
		await pick(m.side_show(), '5');
		await expect.poll(() => treeIds()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
		const more = container!.querySelector<HTMLElement>('.side-more');
		expect(more?.textContent?.trim()).toBe(m.side_more({ n: 2 }));
		more!.click();
		await expect.poll(() => libraryDialog.open).toBe(true);
		expect(libraryDialog.tab).toBe('pages');
	});

	it('Move down on Favorites puts it after Recent', async () => {
		// Mutation: `move` placing the section before its neighbour, or walking the stored order with the
		// wrong step; the sidebar drawing the sections in a fixed order rather than the store's.
		mountShell();
		await expect
			.poll(() => headNames())
			.toEqual([m.side_section_favorites(), m.side_section_recent(), m.tree_section_pages()]);
		await openSectionMenuOf(m.side_section_favorites());
		await pick(m.tree_move_down());
		await expect
			.poll(() => headNames())
			.toEqual([m.side_section_recent(), m.side_section_favorites(), m.tree_section_pages()]);
	});

	it('Hide removes the section, says so, and the Library’s Add to sidebar brings it back', async () => {
		// Mutation: a hidden section still drawn; the toast left out or naming another section; the
		// Library's pin toggling another tab's section, or showing *Hide* over a hidden one.
		mountShell();
		await openSectionMenuOf(m.side_section_favorites());
		await pick(m.side_hide());
		await expect.poll(() => head(m.side_section_favorites())).toBeNull();
		await expect
			.poll(() => document.querySelector('[data-slot="toast"]')?.textContent ?? '')
			.toContain(m.side_hidden_toast({ name: m.side_section_favorites() }));
		libraryDialog.tab = 'favorites';
		libraryDialog.open = true;
		const pin = (): HTMLElement | null => document.querySelector<HTMLElement>('.library-dialog .lib-pin');
		await expect.poll(() => pin()?.textContent?.trim()).toBe(m.side_add());
		pin()!.click();
		await expect.poll(() => pin()?.textContent?.trim()).toBe(m.side_hide());
		closeLibrary();
		await expect.poll(() => head(m.side_section_favorites()) !== null).toBe(true);
	});

	it('with Pages hidden, a right-click on a Favorites row opens the page menu, Rename, Move to… and Export… working', async () => {
		// Mutation: the tree unmounted with its section (the browser's own menu, no page menu); a headless tree
		// that still draws its head or rows; its rename popover or *Move to…* picker anchored on a row that is
		// not drawn (nothing opens); *Export…* opening the dialog on another page.
		mountShell();
		await openSectionMenuOf(m.tree_section_pages());
		await pick(m.side_hide());
		await expect.poll(() => head(m.tree_section_pages())).toBeNull();
		expect(treeIds()).toEqual([]);
		const favRow = (): HTMLElement | null => container!.querySelector<HTMLElement>('.tnode[data-fav][data-id="p1"]');
		await expect.poll(() => favRow() !== null).toBe(true);
		const rightClick = (): boolean => {
			const box = favRow()!.getBoundingClientRect();
			return !favRow()!.dispatchEvent(
				new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 5 })
			);
		};
		expect(rightClick()).toBe(true); // the browser's own menu kept away
		await expect.poll(() => menuRow(m.tree_rename()) !== null).toBe(true);
		expect(menuRow(m.tree_move_to()) !== null && menuRow(m.tree_export()) !== null).toBe(true);
		menuRow(m.tree_rename())!.click();
		await expect.poll(() => document.querySelector('.rename-pop .rn-name') !== null).toBe(true);
		(document.activeElement as HTMLElement | null)?.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		await expect.poll(() => document.querySelector('.rename-pop .rn-name')).toBeNull();
		rightClick();
		await pick(m.tree_move_to());
		await expect.poll(() => document.querySelector('.menu-filter') !== null).toBe(true);
		closeMenu();
		rightClick();
		await pick(m.tree_export());
		await expect.poll(() => exportDialog.open).toBe(true);
		expect(exportDialog.pageId).toBe('p1');
		closeExport();
	});

	it('Recently edited orders the Pages rows by their last edit, newest first', async () => {
		// Mutation: the sort left out, oldest first, or by title; the stored sort not read by the tree.
		mountShell();
		await expect.poll(() => treeIds()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
		await openSectionMenuOf(m.tree_section_pages());
		await pick(m.side_sort(), m.side_sort_edited());
		await expect.poll(() => treeIds()).toEqual(BY_EDIT);
		expect(sideSections.pagesSort).toBe('edited');
	});
});
