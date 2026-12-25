/**
 * The Chromium project (see `vitest.config.ts`): the page's history entry points where the dialog and the keys
 * are real — the ⋯ rows' labels and hints, their actions opening the panel on the page's live title, Ctrl+Alt+H
 * and Ctrl+Alt+S and the presses that are not them, the panel mounted only while open, and the offer taken back
 * when the view goes away. A fake `HistoryApi` stands for the wire; the keys ride on `window`, where the view
 * listens. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { PageModel } from '#lib/editor/model/page';
import type { CollabStatus } from '#lib/collab/provider';
import type { PageVersion } from '#lib/api/generated';
import { pageMenu } from '#lib/shell/page-menu.svelte';
import { isSection } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import PageHistory from './PageHistory.svelte';
import type { HistoryApi } from './history';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

let app: ReturnType<typeof mount> | null = null;

function fakeApi(list: HistoryApi['list']): HistoryApi {
	return { list, get: vi.fn(), setName: vi.fn(), restore: vi.fn() };
}

/** The page's history view, mounted plain: a title, a status, an empty doc, a fake wire. */
function mountPage(
	title = 'Plan',
	status: CollabStatus = { kind: 'synced' },
	versions: PageVersion[] = []
): ReturnType<typeof vi.fn> {
	const list = vi.fn().mockResolvedValue({ versions });
	app = mount(PageHistory, {
		target: document.body,
		props: {
			id: 'p1',
			live: { title, status, model: new PageModel(new Y.Doc()), saved: () => Promise.resolve(true) },
			api: fakeApi(list)
		}
	});
	return list;
}

/** Drops the mounted view, a tick after it mounted, and waits the closing out. */
async function drop(): Promise<void> {
	if (app === null) return;
	await tick();
	const gone = unmount(app);
	app = null;
	await gone;
	await wait(250);
}

/** The offered rows of the mounted view (today its two rows). */
function offeredRows(): MenuItemData[] {
	return (pageMenu.entries?.() ?? []).filter((one): one is MenuItemData => !isSection(one));
}

/** The key offidia's `X_SHORTCUT` takes; a test bends it to a press that is not. */
const historyKey: KeyboardEventInit = { key: 'h', code: 'KeyH', ctrlKey: true, altKey: true };
/** The *Name current version* key (offidia's Ctrl+Alt+S). */
const nameKey: KeyboardEventInit = { key: 's', code: 'KeyS', ctrlKey: true, altKey: true };

/** One keydown on the window, as the view hears it; the answer is whether the view took it. */
function press(combo: KeyboardEventInit): boolean {
	const event = new KeyboardEvent('keydown', { ...combo, cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
}

const panelEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-history-panel]');
const titleEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.hist-title');
const listEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-hist-list]');
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the page's history entry points", () => {
	beforeEach(() => {
		toastStub.mockReset();
	});

	afterEach(async () => {
		await drop();
	});

	it('offers two rows whose first action opens the panel on the live title', async () => {
		// Catches: the row missing its hint; the placeholder not used for an untitled page.
		const list = mountPage();
		const rows = offeredRows();
		expect(rows).toHaveLength(2);
		expect(rows[0]?.label).toBe('Version history');
		expect(rows[0]?.hint).toBe('Ctrl+Alt+H');
		rows[0]?.action?.();
		await expect.poll(() => panelEl() !== null).toBe(true);
		expect(titleEl()?.textContent?.trim()).toBe('Version history — Plan');
		expect(list).toHaveBeenCalledTimes(1);
		expect(list.mock.calls[0]?.[0]).toEqual({ id: 'p1' });

		await drop();
		mountPage('');
		offeredRows()[0]?.action?.();
		await expect.poll(() => panelEl() !== null).toBe(true);
		expect(titleEl()?.textContent?.trim()).toBe('Version history — Untitled');
	});

	it('opens on Ctrl+Alt+H, refuses a second press while open, and loads afresh after a close', async () => {
		// Catches: the panel kept mounted when closed, so the next opening would not load the list; a
		// second press stacking a second panel.
		const list = mountPage();
		expect(press(historyKey)).toBe(true);
		await expect.poll(() => panelEl() !== null).toBe(true);
		await expect.poll(() => document.activeElement === listEl()).toBe(true);
		expect(list).toHaveBeenCalledTimes(1);

		press(historyKey);
		await wait(50);
		expect(document.querySelectorAll('[data-history-panel]')).toHaveLength(1);
		expect(list).toHaveBeenCalledTimes(1);

		await userEvent.keyboard('{Escape}');
		await expect.poll(() => panelEl()).toBeNull();
		await wait(350); // the closing finishes, so the view is free to open again
		press(historyKey);
		await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
	});

	it('is not opened by the presses that are not it', async () => {
		// Catches: the key read off the physical key (`event.code`); Shift ignored; Meta not counted.
		const list = mountPage();
		press({ key: 'ł', code: 'KeyH', ctrlKey: true, altKey: true }); // AltGr typing a letter
		press({ key: 'H', code: 'KeyH', ctrlKey: true, altKey: true, shiftKey: true });
		press({ key: 'h', code: 'KeyH', altKey: true }); // no Ctrl, no Meta
		press({ key: 'h', code: 'KeyH', ctrlKey: true }); // no Alt
		press({ ...historyKey, isComposing: true }); // an input method's letter
		await wait(50);
		expect(panelEl()).toBeNull();
		expect(list).not.toHaveBeenCalled();

		press({ key: 'h', code: 'KeyH', metaKey: true, altKey: true }); // a Mac's Ctrl
		await expect.poll(() => panelEl() !== null).toBe(true);
	});

	it('takes the offer back when the view goes away', async () => {
		// Catches: the offer never taken back — the topbar would keep ⋯ over a page that is gone.
		mountPage();
		expect(pageMenu.entries).not.toBeNull();
		await drop();
		expect(pageMenu.entries).toBeNull();
	});

	it('offers a naming row, and Ctrl+Alt+S opens the panel on the newest name field', async () => {
		// Catches: the request not passed to the panel.
		const at = new Date().toISOString();
		const one: PageVersion = {
			seq: 1,
			first_seq: 1,
			started_at: at,
			ended_at: at,
			authors: [{ id: 'a', name: 'Ada' }]
		};
		const list = mountPage('Plan', { kind: 'synced' }, [one]);
		const rows = offeredRows();
		expect(rows[1]?.label).toBe('Name current version');
		expect(rows[1]?.hint).toBe('Ctrl+Alt+S');
		expect(rows[1]?.disabled).toBe(false);
		expect(press(nameKey)).toBe(true);
		await expect.poll(() => panelEl() !== null).toBe(true);
		await expect.poll(() => document.querySelector('[data-hist-name]') !== null).toBe(true);
		expect(document.querySelector('.hist-item')?.getAttribute('aria-selected')).toBe('true');
		expect(list).toHaveBeenCalledTimes(1);
	});

	it('names nothing while the page sits in the trash', async () => {
		// Catches: `writeBlocked` not wired.
		mountPage('Plan', { kind: 'gone' });
		expect(offeredRows()[1]?.disabled).toBe(true);
		expect(press(nameKey)).toBe(true);
		await wait(50);
		expect(panelEl()).toBeNull();
		expect(toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_blocked_trashed());
		expect(press(historyKey)).toBe(true);
		await expect.poll(() => panelEl() !== null).toBe(true);
		expect(document.querySelector('[data-hist-blocked]')?.textContent?.trim()).toBe(
			m.history_blocked_trashed()
		);
	});

	it('a reconnect attempt after offline keeps naming off until the page is joined again', async () => {
		// Catches: the status read alone (the naming row turns on for each attempt and off again with the
		// next `offline`); the first `connecting` of a page just opened blocking the row.
		// `svelte/internal/client` ships no types; `proxy` is what the `$state` macro compiles to.
		// @ts-expect-error untyped internal module
		const { proxy } = (await import('svelte/internal/client')) as { proxy: <T>(value: T) => T };
		const live = proxy({
			title: 'Plan',
			status: { kind: 'connecting' } as CollabStatus,
			model: new PageModel(new Y.Doc()),
			saved: () => Promise.resolve(true)
		});
		app = mount(PageHistory, { target: document.body, props: { id: 'p1', live, api: fakeApi(vi.fn()) } });
		await tick();
		expect(offeredRows()[1]?.disabled).toBe(false);
		live.status = { kind: 'offline', retryInMs: 1000 };
		await tick();
		expect(offeredRows()[1]?.disabled).toBe(true);
		live.status = { kind: 'connecting' };
		await tick();
		expect(offeredRows()[1]?.disabled).toBe(true);
		live.status = { kind: 'synced' };
		await tick();
		expect(offeredRows()[1]?.disabled).toBe(false);
		live.status = { kind: 'connecting' };
		await tick();
		expect(offeredRows()[1]?.disabled).toBe(false);
	});

	it('hands the page\'s lock to the panel: no restore while locked, one again once unlocked', async () => {
		// Catches: the lock not passed down (a version restored over a locked page), or read once at the opening.
		// @ts-expect-error untyped internal module
		const { proxy } = (await import('svelte/internal/client')) as { proxy: <T>(value: T) => T };
		const at = new Date().toISOString();
		const version = (seq: number): PageVersion => ({
			seq,
			first_seq: seq,
			started_at: at,
			ended_at: at,
			authors: [{ id: 'a', name: 'Ada' }]
		});
		const live = proxy({
			title: 'Plan',
			status: { kind: 'synced' } as CollabStatus,
			model: new PageModel(new Y.Doc()),
			saved: () => Promise.resolve(true),
			look: { locked: true } as { locked?: true }
		});
		const list = vi.fn().mockResolvedValue({ versions: [version(2), version(1)] });
		app = mount(PageHistory, { target: document.body, props: { id: 'p1', live, api: fakeApi(list) } });
		expect(press(historyKey)).toBe(true);
		await expect.poll(() => document.querySelectorAll('.hist-item').length).toBe(2);
		await userEvent.click(document.querySelectorAll<HTMLElement>('.hist-item')[1]!);
		const restore = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('[data-hist-restore]');
		await expect.poll(() => restore() !== null).toBe(true);
		expect(restore()?.disabled).toBe(true);
		live.look = {};
		await expect.poll(() => restore()?.disabled).toBe(false);

		// Catches: a lock arriving while the question stands leaving it open until its confirm refuses.
		const confirm = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-hist-confirm]');
		await userEvent.click(restore()!);
		await expect.poll(() => confirm() !== null).toBe(true);
		toastStub.mockClear();
		live.look = { locked: true };
		await expect.poll(() => confirm()).toBeNull();
		expect(toastStub.mock.calls.map((call) => call[0])).toEqual([m.history_restore_locked()]);
	});
});
