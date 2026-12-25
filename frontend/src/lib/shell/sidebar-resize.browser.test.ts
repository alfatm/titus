/**
 * The Chromium project (see `vitest.config.ts`): the sidebar's resize handle where layout and pointers are
 * real — the dragged width, the click that closes, and the keyboard, over a stubbed `fetch` the way
 * `page-tree-drag.browser.test.ts` stubs it: the real `RpcClient` over a stand-in `fetch`, `$app/navigation`
 * and `$app/state` mocked. The query client and the member context go on through plain function components,
 * as `TrashDialog.browser.test.ts` does, since the browser project mounts with plain Svelte. Each test
 * names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Component } from 'svelte';

import '../../app.css';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import Sidebar from './Sidebar.svelte';
import { SIDE_DEFAULT, sidebar } from './sidebar.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** The sidebar's frame: the client and the member on context as the app's root layout provides them,
 * then the sidebar itself — under this frame's context, which is where both now stand. */
const frame = ((anchor: unknown, props: { client: QueryClient }) => {
	setQueryClientContext(props.client);
	provideMember(() => undefined);
	const render = Sidebar as unknown as (anchor: unknown, props: Record<string, never>) => void;
	render(anchor, {});
}) as unknown as Component<{ client: QueryClient }>;

let app: ReturnType<typeof mount> | null = null;
let container: HTMLDivElement | null = null;

/** One pointer event at a viewport point, thrown at whatever stands under it — the way a real
 * press finds its target; the component's own listeners sit on `window`, which everything reaches. */
async function pointer(type: string, x: number, y: number): Promise<void> {
	const hit = document.elementFromPoint(x, y);
	if (hit === null) throw new Error(`nothing under the pointer at ${x},${y}`);
	hit.dispatchEvent(
		new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: 'mouse' })
	);
	await tick();
}

const asideEl = (): HTMLElement => {
	const el = document.querySelector<HTMLElement>('.sidebar');
	if (el === null) throw new Error('no sidebar');
	return el;
};
const handleEl = (): HTMLElement => {
	const el = document.querySelector<HTMLElement>('.side-rz');
	if (el === null) throw new Error('no resize handle');
	return el;
};
const asideWidth = (): number => Math.round(asideEl().getBoundingClientRect().width);
const handleCenter = (): { x: number; y: number } => {
	const rect = handleEl().getBoundingClientRect();
	return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
};
const storedWidth = (): string | null => localStorage.getItem('titus:sidebar-w');
const resizing = (): boolean => document.body.classList.contains('side-resizing');

describe('resizing the sidebar', () => {
	beforeEach(async () => {
		// Vitest's tester iframe stands a phone-wide 414px, where the handle is hidden as on a narrow
		// window. The drag lives on a desktop-wide one: `page.viewport` asks vitest's own orchestrator
		// to size this frame like one, and the width shows when the answer lands.
		await page.viewport(1280, 800);
		await expect.poll(() => window.innerWidth).toBe(1280);
		// The browser says `resize` with its next frame, which a loaded machine draws late: until then the store takes the
		// window for a narrow one, where opening and closing are not stored.
		window.dispatchEvent(new Event('resize'));
		expect(sidebar.narrow).toBe(false);
		localStorage.clear();
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: [] });
			if (path.endsWith('/api/instance/info')) return envelope({ data: { version: '0.1.0' } });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected request: ${path}`);
		});
		// The store outlives one test: stand it back at the opening both tests start from — open, default
		// width, and (since 250 is the default) no width key behind.
		sidebar.setOpen(true);
		sidebar.setWidth(SIDE_DEFAULT);
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container, props: { client: testQueryClient() } });
		await expect.poll(() => handleEl() !== null).toBe(true);
		await expect.poll(asideWidth).toBe(SIDE_DEFAULT);
	});

	afterEach(() => {
		if (app !== null) void unmount(app);
		app = null;
		if (container !== null) container.remove();
		container = null;
	});

	it('dragging the handle 60px right widens the aside by 60px and stores it', async () => {
		// Mutation caught: the delta read from the pointer alone rather than from the press (the jump at
		// the first move), the width stored on every move instead of only at the release, or the release
		// storing nothing (a reload would snap back to 250).
		const start = handleCenter();
		await pointer('pointerdown', start.x, start.y);
		await pointer('pointermove', start.x + 30, start.y);
		await expect.poll(asideWidth).toBe(280);
		// The live width shows while the drag runs, and nothing is stored yet; the separator says the width
		// shown (mutation caught: `aria-valuenow` reading the stored width, 250, through the whole drag).
		expect(storedWidth()).toBeNull();
		expect(handleEl().getAttribute('aria-valuenow')).toBe('280');
		expect(resizing()).toBe(true);
		await pointer('pointermove', start.x + 60, start.y);
		expect(asideWidth()).toBe(310);
		await pointer('pointerup', start.x + 60, start.y);
		expect(asideWidth()).toBe(310);
		expect(storedWidth()).toBe('310');
		expect(sidebar.width).toBe(310);
		expect(resizing()).toBe(false);
	});

	it('a press and release with no move closes the sidebar and stores no width', async () => {
		// Mutation caught: the no-drag release taken for a zero-width drag (closing and writing the
		// minimum), or the 3px threshold dropped so a click's wobble drags instead of closing.
		const start = handleCenter();
		await pointer('pointerdown', start.x, start.y);
		await pointer('pointermove', start.x + 2, start.y); // under the threshold: still no drag
		expect(resizing()).toBe(false);
		await pointer('pointerup', start.x + 2, start.y);
		expect(sidebar.open).toBe(false);
		expect(localStorage.getItem('titus:sidebar')).toBe('false');
		expect(storedWidth()).toBeNull();
		expect(sidebar.width).toBe(SIDE_DEFAULT);
	});

	it('dragging under 120px closes it, and the release keeps the pre-drag width', async () => {
		// Mutation caught: the SIDE_SHUT comparison dropped or flipped (the drag keeps shrinking the
		// column past the shut line), or the closing release storing the last shown width (the sidebar
		// would reopen at the width it wore the moment before it shut, not the 333 it stood at).
		sidebar.setWidth(333);
		await expect.poll(asideWidth).toBe(333);
		const start = handleCenter();
		await pointer('pointerdown', start.x, start.y);
		await pointer('pointermove', start.x - 100, start.y); // 233: still open, still dragging
		expect(sidebar.open).toBe(true);
		await pointer('pointermove', 110, start.y); // want 110: under the shut line
		await expect.poll(() => sidebar.open).toBe(false);
		await pointer('pointerup', 110, start.y);
		expect(sidebar.open).toBe(false);
		expect(sidebar.width).toBe(333);
		expect(storedWidth()).toBe('333');
	});

	it('a second press while a drag runs ends the first: its listeners go with it', async () => {
		// Mutation caught: the second press leaving the first press's window listeners in place — its
		// release would then store the first drag's 280 beside the second press's click-to-close.
		const start = handleCenter();
		await pointer('pointerdown', start.x, start.y);
		await pointer('pointermove', start.x + 30, start.y);
		await expect.poll(asideWidth).toBe(280);
		const again = handleCenter();
		await pointer('pointerdown', again.x, again.y);
		await pointer('pointerup', again.x, again.y);
		expect(sidebar.open).toBe(false);
		expect(storedWidth()).toBeNull();
		expect(sidebar.width).toBe(SIDE_DEFAULT);
		expect(resizing()).toBe(false);
	});

	it('the press captures the pointer, and a pointercancel ends the drag', async () => {
		// Mutation caught: `setPointerCapture` dropped (a release outside the window leaves the drag
		// running); a `pointercancel` that leaves the listeners on, so later moves still resize.
		const capture = vi.spyOn(Element.prototype, 'setPointerCapture');
		try {
			const start = handleCenter();
			await pointer('pointerdown', start.x, start.y);
			expect(capture.mock.contexts.at(-1)).toBe(handleEl());
			await pointer('pointermove', start.x + 30, start.y);
			await expect.poll(asideWidth).toBe(280);
			handleEl().dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerType: 'mouse' }));
			await tick();
			expect(resizing()).toBe(false);
			const width = asideWidth();
			await pointer('pointermove', start.x + 90, start.y);
			expect(asideWidth()).toBe(width);
		} finally {
			capture.mockRestore();
		}
	});

	it('ArrowRight on the focused handle adds 10px, clamped and stored', async () => {
		// Mutation caught: the step or the store dropped from the arrow (the width moves but a reload
		// forgets it, or nothing moves at all); the key not going through the clamp.
		const user = userEvent.setup();
		handleEl().focus();
		await user.keyboard('{ArrowRight}');
		await expect.poll(() => sidebar.width).toBe(SIDE_DEFAULT + 10);
		expect(asideWidth()).toBe(260);
		expect(storedWidth()).toBe('260');
	});
});
