import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage, userEvent } from 'vitest/browser';
import { createRawSnippet, mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import * as m from '#lib/paraglide/messages.js';
import { theme } from '#lib/theme/theme.svelte';
import { closeShortcutHelp } from './shortcut-help.svelte';
import { shortcutLabel } from './shortcuts';
import Shell from './Shell.svelte';
import '../../app.css';

vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const frame = ((anchor: unknown) => {
	setQueryClientContext(testQueryClient());
	provideMember(() => undefined);
	const render = Shell as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
	render(anchor, { children: createRawSnippet(() => ({ render: () => '<div></div>' })) });
}) as unknown as Component;

let app: ReturnType<typeof mount>;
let container: HTMLElement;
const dialog = () => document.querySelector<HTMLElement>('.shortcuts-dialog');
const pressHelp = (extra: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keydown', {
	key: '?', code: 'Slash', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true, ...extra
}));

describe('shortcut help', () => {
	beforeEach(async () => {
		// The workspace menu sits in the sidebar, which a phone-wide (≤760px) frame keeps closed.
		await browserPage.viewport(1280, 800);
		await expect.poll(() => window.innerWidth).toBe(1280);
		vi.stubGlobal('fetch', vi.fn(async (url: unknown) => ({
			ok: true, status: 200, json: async () => ({ data: String(url).endsWith('/pages/inbox') ? { unread: 0, entries: [] } : [] })
		})));
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container });
	});

	afterEach(async () => {
		closeShortcutHelp();
		await unmount(app);
		container.remove();
		vi.unstubAllGlobals();
	});

	it('Ctrl+Shift+/ opens, toggles and Escape closes the dialog', async () => {
		pressHelp({ altKey: true });
		expect(dialog()).toBeNull();
		pressHelp();
		await expect.poll(() => dialog() !== null).toBe(true);
		pressHelp();
		await expect.poll(() => dialog() === null).toBe(true);
		pressHelp();
		await expect.poll(() => dialog() !== null).toBe(true);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => dialog() === null).toBe(true);
	});

	it('formats Mac modifiers and leaves other platforms unchanged', () => {
		const original = Object.getOwnPropertyDescriptor(navigator, 'userAgentData');
		try {
			Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'macOS' } });
			expect(shortcutLabel('Ctrl+Shift+L')).toBe('⌘⇧L');
			Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Linux' } });
			expect(shortcutLabel('Ctrl+Shift+L')).toBe('Ctrl+Shift+L');
		} finally {
			if (original) Object.defineProperty(navigator, 'userAgentData', original);
			else Reflect.deleteProperty(navigator, 'userAgentData');
		}
	});

	it('lists search but not the unsupported AI shortcut', async () => {
		pressHelp();
		await expect.poll(() => dialog() !== null).toBe(true);
		const keys = [...(dialog()?.querySelectorAll('kbd') ?? [])].map((item) => item.textContent);
		expect(keys).toContain(shortcutLabel('Ctrl+P'));
		expect(keys).not.toContain(shortcutLabel('Ctrl+J'));
		expect(dialog()?.querySelectorAll('table')).toHaveLength(4);
	});

	it('lists the new-page and new-window keys', async () => {
		// Mutation caught: the two rows left out of the dialog.
		pressHelp();
		await expect.poll(() => dialog() !== null).toBe(true);
		const keys = [...(dialog()?.querySelectorAll('kbd') ?? [])].map((item) => item.textContent);
		expect(keys).toContain(shortcutLabel('Ctrl+Alt+N'));
		expect(keys).toContain(shortcutLabel('Ctrl+Alt+Shift+N'));
		const text = dialog()?.textContent ?? '';
		expect(text).toContain(m.shortcuts_new_page());
		expect(text).toContain(m.shortcuts_new_window());
	});

	it('lists the comment key', async () => {
		// Mutation caught: the row left out.
		pressHelp();
		await expect.poll(() => dialog() !== null).toBe(true);
		const row = [...(dialog()?.querySelectorAll('tr') ?? [])].find((one) => one.textContent?.includes(m.shortcuts_comment()));
		expect(row).toBeDefined();
		expect([...(row?.querySelectorAll('kbd') ?? [])].map((item) => item.textContent)).toEqual([shortcutLabel('Ctrl+Shift+M')]);
	});

	it("lists the keys of a table cell's menu", async () => {
		// Mutation caught: the row left out, or its keys other than the ones the cell takes.
		pressHelp();
		await expect.poll(() => dialog() !== null).toBe(true);
		const row = [...(dialog()?.querySelectorAll('tr') ?? [])].find((one) => one.textContent?.includes(m.shortcuts_table_menu()));
		expect(row).toBeDefined();
		expect([...(row?.querySelectorAll('kbd') ?? [])].map((item) => item.textContent)).toEqual([shortcutLabel('Shift+F10'), 'Menu']);
	});

	it('opens the workspace menu and chooses a theme', async () => {
		theme.choose('system');
		const workspace = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === m.shell_workspace_name());
		if (!workspace) throw new Error('no workspace button');
		await userEvent.click(workspace);
		await expect.poll(() => [...document.querySelectorAll('[data-slot="menu-item"]')].some((el) => el.textContent?.includes(m.shell_theme()))).toBe(true);
		const themeRow = [...document.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')].find((el) => el.textContent?.includes(m.shell_theme()));
		if (!themeRow) throw new Error('no theme row');
		await userEvent.click(themeRow);
		await expect.poll(() => [...document.querySelectorAll('[data-slot="menu-item"]')].some((el) => el.textContent?.includes(m.shell_theme_dark()))).toBe(true);
		const dark = [...document.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')].find((el) => el.textContent?.includes(m.shell_theme_dark()));
		if (!dark) throw new Error('no dark row');
		await userEvent.click(dark);
		await expect.poll(() => theme.choice).toBe('dark');
		theme.choose('system');
	});
});
