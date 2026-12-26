/**
 * The Chromium project (see `vitest.config.ts`): the workspace menu's *Language* submenu, and the page
 * menu on the Favorites and Recent rows. The whole shell mounts the way `ShortcutHelp.browser.test.ts`
 * mounts it — the tree that answers the row menu stands beside the sections that ask it for one, and
 * the one `MenuHost` renders it — over the real `RpcClient` on a stand-in `fetch`. `setLocale` is a spy
 * over the real runtime (its default reload would carry the test page away) and every test names in a
 * comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage, userEvent } from 'vitest/browser';
import { createRawSnippet, mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { Page, RecentPage } from '#lib/api/generated';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import '../../app.css';
import FavoritesSection from './FavoritesSection.svelte';
import Shell from './Shell.svelte';

const fetchStub = vi.hoisted(() => vi.fn());
const setLocaleSpy = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});
// The real runtime keeps everything but `setLocale`: the current locale reads as the browser's, and a
// pick lands on the spy instead of reloading the page out from under the test.
vi.mock('#lib/paraglide/runtime.js', async () => {
	const actual = (await vi.importActual('#lib/paraglide/runtime.js')) as object;
	return { ...actual, setLocale: setLocaleSpy };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { title?: string; icon?: string } = {}): Page {
	return {
		id,
		parent_id: null,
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

/** The tree: `p1` first and `p2` after, both top-level. The favourite is `p1`, the recent page `p2`. */
const TREE: Page[] = [wire('p1', { title: 'First' }), wire('p2', { title: 'Second' })];
const FAVS: Page[] = [wire('p1', { title: 'First' })];
const RECENT: RecentPage[] = [{ page: wire('p2', { title: 'Second' }), opened_at: '2026-12-17T08:00:00.000Z' }];

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;

/** The shell with its sidebar: Favorites and Recent rows, the page tree, and the workspace name. */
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
	return [...box.querySelectorAll<HTMLElement>('.item .lb')].map(
		(lb) => lb.firstChild?.textContent?.trim() ?? ''
	);
}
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
const workspaceButton = (): HTMLElement => {
	const button = [...(container?.querySelectorAll('button') ?? [])].find(
		(one) => one.textContent?.trim() === m.shell_workspace_name()
	);
	if (button === undefined) throw new Error('no workspace button');
	return button;
}
/** A right-click at the element, thrown as a real one is — with the answer the listener can veto. */
function contextmenu(el: Element): MouseEvent {
	const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
	el.dispatchEvent(event);
	return event;
}

describe('the language switch and the row menu', () => {
	beforeEach(async () => {
		// The workspace menu sits in the sidebar, which a phone-wide (≤760px) frame keeps closed.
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
			return envelope({ data: [] });
		});
	});

	afterEach(async () => {
		closeMenu();
		if (app !== null) await unmount(app);
		app = null;
		container?.remove();
		container = null;
		setLocaleSpy.mockClear();
	});

	it('the workspace menu shows Language right after Theme, both locales, the current one checked', async () => {
		// Mutation: *Language* before *Theme* or left out; a submenu listing only one locale, or naming each
		// in the *current* language rather than its own (`Русский` translated to *Russian*); the ✓ on every
		// row or on the other one than `getLocale()` names.
		mountShell();
		await userEvent.click(workspaceButton());
		await expect.poll(() => menuLabels()).toEqual([
			m.shell_theme(),
			m.shell_language(),
			m.import_menu(),
			m.shortcuts_title(),
			m.shell_members(),
			m.tpl_menu()
		]);
		const language = menuRow(m.shell_language());
		if (language === null) throw new Error('no language row');
		await userEvent.click(language);
		await expect.poll(() => menuLabels()).toEqual(['English', 'Русский']);
		const names = getLocale() === 'ru' ? { current: 'Русский', other: 'English' } : { current: 'English', other: 'Русский' };
		await expect.poll(() => menuRow(names.current)?.querySelector('.mk') !== null).toBe(true);
		expect(menuRow(names.other)?.querySelector('.mk')).toBeNull();
	});

	it('picking the other language calls setLocale with it', async () => {
		// Mutation: the row's action calling `setLocale` with the current locale rather than the picked
		// one, with the bare language off the label, or with nothing at all.
		mountShell();
		await userEvent.click(workspaceButton());
		await expect.poll(() => menuRow(m.shell_language()) !== null).toBe(true);
		await userEvent.click(menuRow(m.shell_language())!);
		const other = getLocale() === 'en' ? 'ru' : 'en';
		const otherLabel = other === 'ru' ? 'Русский' : 'English';
		await expect.poll(() => menuRow(otherLabel) !== null).toBe(true);
		await userEvent.click(menuRow(otherLabel)!);
		await expect.poll(() => setLocaleSpy.mock.calls).toEqual([[other]]);
	});

	it('a right-click on a Favorites row opens that page’s menu and keeps the browser’s away', async () => {
		// Mutation: the Favorites row not answering (the browser’s menu stands); the id read off the wrong
		// row; the menu opened for the wrong page — `p1` is the first top-level page, so its *Move up*
		// stands disabled where `p2`’s would not; `preventDefault` left off even on a true answer.
		mountShell();
		await expect
			.poll(() => container?.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]') !== null)
			.toBe(true);
		const event = contextmenu(container!.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]')!);
		await expect.poll(() => menuLabels()[0]).toBe(m.tree_add_inside());
		expect(menuLabels()).toEqual([
			m.tree_add_inside(),
			m.db_new_database(),
			m.tpl_new_page(),
			m.tree_duplicate(),
			m.tpl_save_as(),
			m.tree_move_up(),
			m.tree_move_down(),
			m.tree_rename(),
			m.tree_move_to(),
			m.tree_favorite_remove(),
			m.tree_copy_link(),
			m.tree_open_new_tab(),
			m.tree_export(),
			m.tree_move_to_trash()
		]);
		expect(menuRow(m.tree_move_up())?.hasAttribute('data-disabled')).toBe(true);
		expect(event.defaultPrevented).toBe(true);
		closeMenu();
	});

	it('Move to… from a Favorites row opens at the pointer, not under the tree’s row', async () => {
		// Mutation: `openMoveTo` anchoring under the first `.tnode[data-id]` in the document or under the
		// tree's row whatever the menu came from (the picker then opens far below the pointer at y=40).
		mountShell();
		await expect
			.poll(() => container?.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]') !== null)
			.toBe(true);
		contextmenu(container!.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]')!);
		await expect.poll(() => menuRow(m.tree_move_to()) !== null).toBe(true);
		menuRow(m.tree_move_to())!.click();
		const picker = (): HTMLInputElement | null =>
			document.querySelector<HTMLInputElement>(`input[placeholder="${m.tree_move_to_placeholder()}"]`);
		await expect.poll(() => picker() !== null).toBe(true);
		// Both wrong anchors stand below the Favorites row; the pointer at y=40 stands above it.
		const favRow = container!.querySelector('.fav-rows .tnode[data-id="p1"]')!.getBoundingClientRect();
		expect(picker()!.getBoundingClientRect().top).toBeLessThan(favRow.bottom);
		await userEvent.keyboard('{Escape}');
		closeMenu();
	});

	it('Rename from a Favorites row opens the popover at the pointer, not at the tree’s row', async () => {
		// Mutation: `openRename` anchoring at the tree's row whatever the menu came from (the popover opens
		// below the tree, far from the row the member right-clicked), or opening nothing when the row is not
		// the tree's own.
		mountShell();
		await expect
			.poll(() => container?.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]') !== null)
			.toBe(true);
		contextmenu(container!.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]')!);
		await expect.poll(() => menuRow(m.tree_rename()) !== null).toBe(true);
		menuRow(m.tree_rename())!.click();
		const field = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.rename-pop .rn-name');
		await expect.poll(() => field() !== null).toBe(true);
		expect(field()!.value).toBe('First');
		// The tree's own row of `p1` stands below the Favorites row; the pointer at y=40 stands above it.
		const pop = document.querySelector<HTMLElement>('.rename-pop')!;
		const favRow = container!.querySelector('.fav-rows .tnode[data-id="p1"]')!.getBoundingClientRect();
		const treeRow = container!.querySelector('.tree .tnode[data-id="p1"]')!.getBoundingClientRect();
		expect(treeRow.top).toBeGreaterThan(favRow.bottom);
		await expect.poll(() => pop.getBoundingClientRect().top).toBeLessThan(favRow.bottom);
		await userEvent.keyboard('{Escape}');
		await expect.poll(field).toBeNull();
	});

	it('a right-click on a Recent row opens that page’s menu and keeps the browser’s away', async () => {
		// Mutation: the Recent row not answering; `p2`’s menu standing `p1`’s — `p2` is the last top-level
		// page, so its *Move down* stands disabled where *Move up* does not; the browser’s menu kept over
		// a menu that opened.
		mountShell();
		await expect
			.poll(() => container?.querySelector('.recent-rows .tnode[data-id="p2"]') !== null)
			.toBe(true);
		const event = contextmenu(container!.querySelector('.recent-rows .tnode[data-id="p2"]')!);
		await expect.poll(() => menuLabels()[0]).toBe(m.tree_add_inside());
		expect(menuRow(m.tree_move_down())?.hasAttribute('data-disabled')).toBe(true);
		expect(menuRow(m.tree_move_up())?.hasAttribute('data-disabled')).toBe(false);
		expect(event.defaultPrevented).toBe(true);
		closeMenu();
	});

	it('with no tree mounted the default is not prevented', async () => {
		// Mutation: `preventDefault` running before or beside the answer (the browser’s menu vanishes over
		// a page no tree holds); `openRowMenu` answering true with nothing registered.
		const frame = ((anchor: unknown) => {
			setQueryClientContext(testQueryClient());
			const render = FavoritesSection as unknown as (anchor: unknown, props: Record<string, never>) => void;
			render(anchor, {});
		}) as unknown as Component;
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container });
		await expect
			.poll(() => container?.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]') !== null)
			.toBe(true);
		const event = contextmenu(container!.querySelector('.fav-rows .tnode[data-fav][data-id="p1"]')!);
		expect(event.defaultPrevented).toBe(false);
		expect(menuBox()).toBeNull();
	});
});
