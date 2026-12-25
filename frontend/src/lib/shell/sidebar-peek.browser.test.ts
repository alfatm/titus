import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRawSnippet, mount, tick, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import { menuOpenChanged } from '#lib/ui/menu-state.svelte';
import Shell from './Shell.svelte';
import { sidebar } from './sidebar.svelte';
import '../../app.css';

const fetchStub = vi.hoisted(() => vi.fn());
vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

const parent = {
	id: 'p1', parent_id: null, position: 'a', title: 'Parent', icon: null,
	created_by: { id: 'm1', name: 'Ada' }, edited_by: { id: 'm1', name: 'Ada' }, created_at: '2026-01-01T00:00:00Z', edited_at: '2026-01-01T00:00:00Z'
};
const child = { ...parent, id: 'p2', parent_id: 'p1', title: 'Child' };

const frame = ((anchor: unknown) => {
	setQueryClientContext(testQueryClient());
	provideMember(() => undefined);
	const render = Shell as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
	render(anchor, { children: createRawSnippet(() => ({ render: () => '<button id="page-action">Page</button>' })) });
}) as unknown as Component;

let app: ReturnType<typeof mount>;
let container: HTMLElement;

function move(target: Element, x: number, pointerType = 'mouse'): void {
	target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, pointerType }));
}

async function advance(ms: number): Promise<void> {
	vi.advanceTimersByTime(ms);
	await tick();
}

describe('sidebar peek and narrow window', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
		await expect.poll(() => sidebar.narrow).toBe(false);
		localStorage.clear();
		sidebar.setOpen(false);
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			const data = path.endsWith('/api/pages/tree') ? [parent, child]
				: path.endsWith('/api/pages/favorites') ? [parent]
				: path.endsWith('/api/pages/recent') ? [{ page: parent, opened_at: '2026-01-01T00:00:00Z' }]
				: path.endsWith('/api/pages/inbox') ? { unread: 0, entries: [] }
				: [];
			return { ok: true, status: 200, json: async () => ({ data }) } as Response;
		});
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container });
		await tick();
		await expect.poll(() => container.querySelectorAll('.tnode a.tt').length).toBe(3);
	});

	afterEach(async () => {
		vi.useRealTimers();
		menuOpenChanged(false);
		document.body.classList.remove('side-resizing');
		await unmount(app);
		container.remove();
		vi.unstubAllGlobals();
	});

	it('waits at the edge and ignores touch', async () => {
		// Mutation caught: no delay, wrong edge delay, or accepting touch pointers.
		vi.useFakeTimers();
		move(document.body, 2, 'touch');
		await advance(120);
		expect(sidebar.peeking).toBe(false);
		move(document.body, 2);
		await advance(50);
		expect(sidebar.peeking).toBe(false);
		await advance(70);
		expect(sidebar.peeking).toBe(true);
		const aside = container.querySelector<HTMLElement>('.sidebar')!;
		expect(getComputedStyle(aside).position).toBe('fixed');
		expect(container.querySelector('main')!.getBoundingClientRect().left).toBe(0);
	});

	it('hides after leaving but waits for a menu and resize', async () => {
		// Mutation caught: hiding early or while a menu or resize is active.
		vi.useFakeTimers();
		move(container.querySelector('[data-sidebar-toggle]')!, 20);
		expect(sidebar.peeking).toBe(true);
		move(document.body, 600);
		menuOpenChanged(true);
		await advance(320);
		expect(sidebar.peeking).toBe(true);
		menuOpenChanged(false);
		document.body.classList.add('side-resizing');
		await advance(320);
		expect(sidebar.peeking).toBe(true);
		document.body.classList.remove('side-resizing');
		await advance(319);
		expect(sidebar.peeking).toBe(true);
		await advance(1);
		expect(sidebar.peeking).toBe(false);
	});

	it('an edge wait is called off by leaving the edge, the window or by a resize, and a peek hides when the pointer leaves the window', async () => {
		// Mutation caught: a move off the edge not cancelling the wait (the sidebar floats out after the pointer
		// went on); `onWindowOut` dropped or not cancelling the wait (a pointer that left the window at the edge
		// still opens it); `onResize` not cancelling the wait; a peek left floating after the pointer left the
		// window; a peek kept across the narrow breakpoint, or brought back when the window widens again.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		move(document.body, 2);
		await advance(60);
		move(document.body, 600);
		await advance(200);
		expect(sidebar.peeking).toBe(false);

		move(document.body, 2);
		await advance(60);
		window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
		await advance(200);
		expect(sidebar.peeking).toBe(false);

		move(document.body, 2);
		await advance(60);
		window.dispatchEvent(new Event('resize'));
		await advance(200);
		expect(sidebar.peeking).toBe(false);

		move(document.body, 2);
		await advance(120);
		expect(sidebar.peeking).toBe(true);
		window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
		await advance(319);
		expect(sidebar.peeking).toBe(true);
		await advance(1);
		expect(sidebar.peeking).toBe(false);
		vi.useRealTimers();

		move(container.querySelector('[data-sidebar-toggle]')!, 20);
		expect(sidebar.peeking).toBe(true);
		await page.viewport(700, 800);
		await expect.poll(() => sidebar.narrow).toBe(true);
		expect(sidebar.peeking).toBe(false);
		await page.viewport(1280, 800);
		await expect.poll(() => sidebar.narrow).toBe(false);
		expect(sidebar.peeking).toBe(false);
		expect(sidebar.open).toBe(false);
	});

	it('peeks immediately at the toggle and Ctrl+backslash docks it', async () => {
		// Mutation caught: delaying the toggle peek or failing to store the docked open state.
		move(container.querySelector('[data-sidebar-toggle]')!, 20);
		expect(sidebar.peeking).toBe(true);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', ctrlKey: true, bubbles: true, cancelable: true }));
		await tick();
		expect(sidebar.open).toBe(true);
		expect(sidebar.peeking).toBe(false);
		expect(localStorage.getItem('titus:sidebar')).toBe('true');
		expect(getComputedStyle(container.querySelector<HTMLElement>('.sidebar')!).display).not.toBe('none');
	});

	it('a sidebar just put away waits for the pointer to leave the toggle before it peeks again', async () => {
		// Mutation caught: no block after a collapse (the sidebar floats back out under the pointer that
		// just clicked the toggle), or a block never let go (no peek even after the pointer left and came
		// back).
		const toggle = container.querySelector('[data-sidebar-toggle]')!;
		sidebar.setOpen(true);
		await tick();
		(toggle as HTMLElement).click();
		await tick();
		expect(sidebar.open).toBe(false);
		move(toggle, 20);
		move(document.body, 2);
		expect(sidebar.peeking).toBe(false);
		move(document.body, 600);
		move(toggle, 20);
		expect(sidebar.peeking).toBe(true);
	});

	it('starts narrow closed, floats, and consumes a main-area press', async () => {
		// Mutation caught: retaining the wide state, docking on narrow screens, or allowing the press through.
		sidebar.setOpen(true);
		await page.viewport(700, 800);
		await expect.poll(() => sidebar.narrow).toBe(true);
		expect(sidebar.open).toBe(false);
		container.querySelector<HTMLButtonElement>('[data-sidebar-toggle]')!.click();
		await tick();
		expect(sidebar.open).toBe(true);
		const aside = container.querySelector<HTMLElement>('.sidebar')!;
		expect(getComputedStyle(aside).position).toBe('absolute');
		expect(container.querySelector('main')!.getBoundingClientRect().left).toBe(0);
		let reached = false;
		const action = container.querySelector('#page-action')!;
		action.addEventListener('pointerdown', () => { reached = true; });
		const press = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' });
		action.dispatchEvent(press);
		expect(press.defaultPrevented).toBe(true);
		expect(reached).toBe(false);
		expect(sidebar.open).toBe(false);
	});

	it('closes on a page row link but not on its fold or action', async () => {
		// Mutation caught: row links leaving the drawer open, or fold/action clicks closing it.
		await page.viewport(700, 800);
		await expect.poll(() => sidebar.narrow).toBe(true);
		sidebar.setOpen(true);
		await tick();
		const row = container.querySelector<HTMLElement>('.tree .tnode')!;
		row.querySelector<HTMLButtonElement>('.tw')!.click();
		expect(sidebar.open).toBe(true);
		row.querySelector<HTMLButtonElement>('.ta button:last-child')!.click();
		expect(sidebar.open).toBe(true);
		for (const selector of ['.fav-rows a.tt', '.recent-rows a.tt', '.tree a.tt']) {
			sidebar.setOpen(true);
			await tick();
			const link = container.querySelector(selector)!;
			window.addEventListener('click', (event) => event.preventDefault(), { once: true });
			link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			expect(sidebar.open).toBe(false);
		}
	});
});
