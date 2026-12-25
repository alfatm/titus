import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage, userEvent } from 'vitest/browser';
import { createRawSnippet, mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import * as m from '#lib/paraglide/messages.js';
import { closeMembers } from './members-dialog.svelte';
import Shell from './Shell.svelte';
import '../../app.css';

const fetchStub = vi.hoisted(() => vi.fn());
vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

const rows = [
	{ id: 'a', name: 'Alice', email: 'alice@example.test', picture_url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"/%3E' },
	{ id: 'b', name: 'bob', email: 'bob@example.test', picture_url: null },
	{ id: 'c', name: 'carol', email: 'carol@example.test', picture_url: null }
];
const frame = ((anchor: unknown) => {
	setQueryClientContext(testQueryClient());
	provideMember(() => rows[1]);
	const render = Shell as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
	render(anchor, { children: createRawSnippet(() => ({ render: () => '<div></div>' })) });
}) as unknown as Component;

let app: ReturnType<typeof mount>;
let container: HTMLElement;
const dialog = () => document.querySelector<HTMLElement>('.members-dialog');

async function openFromMenu(): Promise<void> {
	const workspace = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === m.shell_workspace_name());
	if (!workspace) throw new Error('no workspace button');
	await userEvent.click(workspace);
	await expect.poll(() => [...document.querySelectorAll('[data-slot="menu-item"]')].some((el) => el.textContent?.includes(m.shell_members()))).toBe(true);
	const item = [...document.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')].find((el) => el.textContent?.includes(m.shell_members()));
	if (!item) throw new Error('no members menu row');
	await userEvent.click(item);
	await expect.poll(() => dialog() !== null).toBe(true);
}

describe('members dialog', () => {
	beforeEach(async () => {
		// The workspace menu sits in the sidebar, which a phone-wide (≤760px) frame keeps closed.
		await browserPage.viewport(1280, 800);
		await expect.poll(() => window.innerWidth).toBe(1280);
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: string) => ({
			ok: true, status: 200, json: async () => ({
				data: url.endsWith('/members/list') ? rows : url.endsWith('/pages/inbox') ? { unread: 0, entries: [] } : []
			})
		}));
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container });
	});

	afterEach(async () => {
		closeMembers();
		await unmount(app);
		container.remove();
	});

	// Mutation this catches: dropping the menu action, reordering rows, hiding email or misidentifying the caller.
	it('opens from the workspace menu and shows the answered members', async () => {
		await openFromMenu();
		await expect.poll(() => dialog()?.querySelectorAll('li').length).toBe(3);
		const items = [...(dialog()?.querySelectorAll('li') ?? [])];
		expect(dialog()?.querySelector('h2')?.textContent).toBe(m.members_title({ n: 3 }));
		expect(items.map((item) => item.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Alice alice@example.test', 'B bob (you) bob@example.test', 'C carol carol@example.test'
		]);
		const image = items[0]?.querySelector('img');
		expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');
		expect(image?.getAttribute('alt')).toBe('');
		image?.dispatchEvent(new Event('error'));
		await expect.poll(() => items[0]?.querySelector('.initial')?.textContent).toBe('A');
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => dialog() === null).toBe(true);
	});

	// Mutation this catches: the members query not gated on the dialog (a request sent by every shell, with
	// nobody looking), or the loading text dropped (an empty dialog while the answer is on its way).
	it('asks for the members only once opened, and says it is loading while the answer is held', async () => {
		let answer: (() => void) | undefined;
		fetchStub.mockImplementation(async (url: string) => {
			if (url.endsWith('/members/list')) await new Promise<void>((resolve) => { answer = resolve; });
			return { ok: true, status: 200, json: async () => ({
				data: url.endsWith('/members/list') ? rows : url.endsWith('/pages/inbox') ? { unread: 0, entries: [] } : []
			}) };
		});
		const asked = (): number => fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/members/list')).length;
		await expect.poll(() => fetchStub.mock.calls.some(([url]) => String(url).endsWith('/pages/tree'))).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(asked()).toBe(0);
		await openFromMenu();
		await expect.poll(asked).toBe(1);
		expect(dialog()?.textContent).toContain(m.members_loading());
		expect(dialog()?.querySelectorAll('li').length).toBe(0);
		answer?.();
		await expect.poll(() => dialog()?.querySelectorAll('li').length).toBe(3);
		expect(dialog()?.textContent).not.toContain(m.members_loading());
	});

	// Mutation this catches: treating a failed response as an empty successful list.
	it('shows a failed answer and closes with the button', async () => {
		fetchStub.mockImplementation(async (url: string) => url.endsWith('/members/list')
			? { ok: false, status: 500, json: async () => ({ errors: [{ code: 'internal_error', message: 'failed' }] }) }
			: { ok: true, status: 200, json: async () => ({ data: url.endsWith('/pages/inbox') ? { unread: 0, entries: [] } : [] }) });
		await openFromMenu();
		await expect.poll(() => dialog()?.textContent?.includes(m.members_failed())).toBe(true);
		const close = [...(dialog()?.querySelectorAll('button') ?? [])].find((button) => button.textContent === m.members_close());
		if (!close) throw new Error('no close button');
		await userEvent.click(close);
		await expect.poll(() => dialog() === null).toBe(true);
	});
});
