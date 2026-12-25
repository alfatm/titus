/**
 * The Chromium project (see `vitest.config.ts`): the Trash dialog where the portal and the click
 * are real — the rows in the server's order, the filter, and *Restore* over a stubbed `fetch` the
 * way `SearchDialog.browser.test.ts` stubs it: the real `RpcClient` and the real `RpcError` over a
 * stand-in `fetch`. The query client goes on context through `setQueryClientContext` in a plain
 * function component — the browser project mounts with plain Svelte, so there is no `wrapper` —
 * and the app's one `ToastHost` stands beside the dialog to speak the toasts. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Component } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { Page, TrashedPage } from '#lib/api/generated';
import { versionStamp } from '#lib/history/history';
import { api } from '#lib/api';
import { queryClient } from '#lib/api/query-client';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import ToastHost from '#lib/ui/ToastHost.svelte';
import TrashDialog from './TrashDialog.svelte';
import { closeTrash, openTrash } from './trash-dialog.svelte';

const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string | null; title?: string; icon?: string | null } = {}): Page {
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
		created_at: '2026-12-16T08:00:00.000Z',
		edited_at: '2026-12-16T08:00:00.000Z'
	};
}

const STAND = wire('s1', { title: 'Reports' });
const TREE: Page[] = [STAND];
/** What the trash answers, newest trashing first. *Alpha* stood at the top level; *Beta* under *Reports*. */
const ALPHA: TrashedPage = {
	page: wire('p1', { title: 'Alpha report', icon: '📄' }),
	trashed_by: { id: 'm2', name: 'Grace Hopper' },
	trashed_at: '2026-12-18T09:00:00.000Z'
};
const BETA: TrashedPage = {
	page: wire('p2', { parent: 's1', title: 'Beta notes' }),
	trashed_by: { id: 'm1', name: 'Ada Lovelace' },
	trashed_at: '2026-12-17T09:00:00.000Z'
};

/** What the trash answers next, and what `restore` answers for the page's parent — per test. */
const trashState = vi.hoisted(() => ({
	items: [] as { page: Page }[],
	restoreParent: undefined as string | null | undefined
}));

const body = (init: unknown): Record<string, unknown> =>
	JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;

/** The dialog frame: sets the client on context as `QueryClientProvider` does, then renders the
 * component it is given — under this frame's context, which is where the client now stands. */
const frame = ((anchor: unknown, props: { client: QueryClient; component: unknown }) => {
	setQueryClientContext(props.client);
	const render = props.component as (anchor: unknown, props: Record<string, never>) => void;
	render(anchor, {});
}) as unknown as Component<{ client: QueryClient; component: unknown }>;

let app: ReturnType<typeof mount> | null = null;
let toastApp: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;

const dialogEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.trash-dialog');
const inputEl = (): HTMLInputElement => {
	const input = document.querySelector<HTMLInputElement>('.trash-dialog .trash-input');
	if (input === null) throw new Error('no trash input');
	return input;
};
const rowEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.trash-dialog .res')];
const rowTitle = (row: HTMLElement): string => (row.querySelector('.rb')?.firstChild?.textContent ?? '').trim();
const rowMeta = (row: HTMLElement): string => (row.querySelector('.rb small')?.textContent ?? '').trim();
const msgText = (): string => (document.querySelector('.trash-dialog .msg')?.textContent ?? '').trim();
const restoreBtn = (row: HTMLElement): HTMLButtonElement => {
	const btn = row.querySelector<HTMLButtonElement>('button.restore');
	if (btn === null) throw new Error('no restore button');
	return btn;
};
const toastText = (): string => (document.querySelector('[data-slot="toast"]')?.textContent ?? '').trim();
/** The bodies sent to `/api/pages/restore`, in order. */
const restoreBodies = (): unknown[] =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/pages/page/restore')).map(([, init]) => body(init));

/** The row's own moment, as the dialog must render it. */
const stamp = (iso: string): string => versionStamp(iso, new Date(), getLocale());

/** Open the dialog and wait for the field. */
async function open(): Promise<HTMLInputElement> {
	openTrash();
	await expect.poll(() => dialogEl() !== null).toBe(true);
	const input = inputEl();
	await expect.poll(() => document.activeElement === input).toBe(true);
	return input;
}

describe('the trash dialog', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		trashState.items = [{ ...ALPHA }, { ...BETA }];
		trashState.restoreParent = undefined;
		fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/trash')) return envelope({ data: trashState.items.map((one) => ({ ...one })) });
			if (path.endsWith('/pages/page/restore')) {
				const id = String(body(init).id);
				const held = [ALPHA, BETA].find((one) => one.page.id === id);
				if (held === undefined) return envelope({ errors: [{ code: 'not_found', message: 'no page' }] });
				const parent = trashState.restoreParent === undefined ? held.page.parent_id : trashState.restoreParent;
				return envelope({ data: { ...held.page, parent_id: parent } });
			}
			throw new Error(`unexpected request: ${path}`);
		});
		container = document.createElement('div');
		document.body.append(container);
		app = mount(frame, { target: container, props: { client: testQueryClient(), component: TrashDialog } });
		toastApp = mount(ToastHost, { target: container });
	});

	afterEach(() => {
		closeTrash();
		if (toastApp !== null) void unmount(toastApp);
		if (app !== null) void unmount(app);
		app = null;
		toastApp = null;
		container?.remove();
	});

	it('lists the trashed pages newest first, each with who and when', async () => {
		// Mutation caught: the rows sorted alphabetically or oldest first; the meta line losing the
		// who or the when; a row drawn for a page the trash does not hold; the filter never opening
		// the list at all (`enabled` inverted).
		await open();
		await expect.poll(() => rowEls()).toHaveLength(2);
		expect(rowEls().map(rowTitle)).toEqual(['Alpha report', 'Beta notes']);
		expect(rowEls()[0]?.querySelector('.ri')?.textContent).toBe('📄');
		expect(rowMeta(rowEls()[0] as HTMLElement)).toBe(
			m.trash_row_meta({ from: m.trash_from_top(), who: 'Grace Hopper', when: stamp(ALPHA.trashed_at) })
		);
		// Beta stood under *Reports*, which stands in the tree.
		expect(rowMeta(rowEls()[1] as HTMLElement)).toBe(
			m.trash_row_meta({ from: 'Reports', who: 'Ada Lovelace', when: stamp(BETA.trashed_at) })
		);
	});

	it('marks a template as one, and no other page', async () => {
		// Mutation caught: the mark on every row, or on none, so a template in the trash reads as an ordinary page.
		trashState.items = [{ ...ALPHA }, { ...BETA, page: { ...BETA.page, parent_id: null, template: true } }];
		await open();
		await expect.poll(() => rowEls()).toHaveLength(2);
		expect(rowEls().map((row) => row.querySelector('[data-template-mark]')?.textContent ?? null)).toEqual([null, m.tpl_mark()]);
	});

	it('typing filters the rows to the titles that hold the words', async () => {
		// Mutation caught: the filter run case-sensitively (BETA finds nothing); the list rebuilt
		// from the unfiltered answer (typing changes nothing).
		const input = await open();
		await expect.poll(() => rowEls()).toHaveLength(2);
		await userEvent.type(input, 'beta');
		await expect.poll(() => rowEls().map(rowTitle)).toEqual(['Beta notes']);
		await userEvent.clear(input);
		await expect.poll(() => rowEls()).toHaveLength(2);
	});

	it('restoring sends that page’s id and toasts the restored line', async () => {
		// Mutation caught: the wrong row's id sent; no toast at all; the tree left uninvalidated —
		// here, the restore call and its word; the stale cache is the toast's company.
		await open();
		await expect.poll(() => rowEls()).toHaveLength(2);
		await userEvent.click(restoreBtn(rowEls()[1] as HTMLElement));
		await expect.poll(() => restoreBodies()).toEqual([{ id: 'p2' }]);
		await expect.poll(() => toastText()).toBe(m.toast_restored({ title: 'Beta notes' }));
		// Both lists are asked again: the page leaves the trash and stands in the tree.
		await expect.poll(
			() => fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/api/pages/trash')).length
		).toBeGreaterThan(1);
	});

	it('a restore asks Favorites and Recent again, and an untitled page is named by the placeholder', async () => {
		// Mutation caught: the Favorites refresh or the Recent invalidate dropped (a restored favourite stays
		// missing from its section until some later refetch); the toast reading the raw title (*Restored “”*
		// with empty quotes for an untitled page).
		if (app !== null) await unmount(app);
		queryClient.clear();
		app = mount(frame, { target: container!, props: { client: queryClient, component: TrashDialog } });
		const untitled: TrashedPage = { ...ALPHA, page: { ...ALPHA.page, title: '' } };
		trashState.items = [untitled, { ...BETA }];
		const favKey = api.favoritesservice.list.queryKey();
		const recentKey = api.recentservice.list.queryKey({});
		queryClient.setQueryData(favKey, []);
		queryClient.setQueryData(recentKey, []);
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.map((one) => ({ ...one })) });
			if (path.endsWith('/api/pages/trash')) return envelope({ data: trashState.items.map((one) => ({ ...one })) });
			if (path.endsWith('/pages/page/restore')) return envelope({ data: { ...untitled.page } });
			throw new Error(`unexpected request: ${path}`);
		});
		try {
			await open();
			await expect.poll(() => rowEls()).toHaveLength(2);
			expect(queryClient.getQueryState(favKey)?.isInvalidated).toBe(false);
			await userEvent.click(restoreBtn(rowEls()[0] as HTMLElement));
			await expect.poll(() => toastText()).toBe(m.toast_restored({ title: m.editor_ph_title() }));
			expect(queryClient.getQueryState(favKey)?.isInvalidated).toBe(true);
			expect(queryClient.getQueryState(recentKey)?.isInvalidated).toBe(true);
		} finally {
			closeTrash();
			if (app !== null) await unmount(app);
			app = null;
			queryClient.clear();
		}
	});

	it('a page whose old place is gone comes back at the top level, and the toast says so', async () => {
		// Mutation caught: the plain restored toast for a page the server lifted to the top level —
		// the member believes it stands under its old parent again.
		trashState.restoreParent = null; // Beta had `parent_id: 's1'`; the answer has none.
		await open();
		await expect.poll(() => rowEls()).toHaveLength(2);
		await userEvent.click(restoreBtn(rowEls()[0] as HTMLElement)); // Alpha, though, had no parent
		await expect.poll(() => toastText()).toBe(m.toast_restored({ title: 'Alpha report' }));
		await userEvent.click(restoreBtn(rowEls()[1] as HTMLElement));
		await expect.poll(() => toastText()).toBe(
			m.toast_restored_top({ title: 'Beta notes' })
		);
	});

	it('an empty trash says so', async () => {
		// Mutation caught: the empty answer shown as *No pages match* (the member hunts for words
		// over an empty bin); the empty line never shown at all.
		trashState.items = [];
		await open();
		await expect.poll(() => msgText()).toBe(m.trash_empty());
		expect(rowEls()).toHaveLength(0);
	});
});
