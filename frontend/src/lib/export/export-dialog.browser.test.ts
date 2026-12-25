/**
 * The Chromium project (see `vitest.config.ts`): *Export…* from the tree's row menu. The whole shell mounts as in
 * `language-and-row-menu.browser.test.ts`, over the real `RpcClient` on a stand-in `fetch` that answers the tree and
 * the page's history; the download and the toast are spies. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage } from 'vitest/browser';
import { createRawSnippet, mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import * as Y from 'yjs';
import type { Page, PageVersions } from '#lib/api/generated';
import { openDocument } from '#lib/collab/open-document.svelte';
import { PageModel } from '#lib/editor/model/page';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import Shell from '#lib/shell/Shell.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import '../../app.css';
import { closeExport } from './export-dialog.svelte';

const fetchStub = vi.hoisted(() => vi.fn());
const downloadStub = vi.hoisted(() => vi.fn());
const toastSpy = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});
vi.mock('./download', () => ({ download: downloadStub }));
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

const OPEN = '11111111-1111-4111-8111-111111111111';
const PLAN = '22222222-2222-4222-8222-222222222222';
const CHILD = '33333333-3333-4333-8333-333333333333';
const ASSET = 'ab'.repeat(32);

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, title: string, parent: string | null = null): Page {
	return {
		id,
		parent_id: parent,
		position: `pos-${id}`,
		title,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** The tree: the page open in this tab, the page exported, and its sub-page. */
const TREE: Page[] = [wire(OPEN, 'Open one'), wire(PLAN, 'Plan'), wire(CHILD, 'Child', PLAN)];

/** `Plan` as stored: a paragraph, an uploaded picture and its sub-page. */
function stored(): string {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	model.setTitle('Plan');
	model.insert({}, [
		{ type: 'p', indent: 0, html: 'Stored text' },
		{ type: 'image', indent: 0, src: `asset:${ASSET}`, name: 'photo.png' },
		{ type: 'page', indent: 0, page: CHILD }
	]);
	let raw = '';
	for (const byte of Y.encodeStateAsUpdate(doc)) raw += String.fromCharCode(byte);
	doc.destroy();
	return btoa(raw);
}

const VERSIONS: PageVersions = {
	versions: [
		{ seq: 9, first_seq: 5, started_at: '2026-12-17T08:00:00.000Z', ended_at: '2026-12-17T08:00:00.000Z', authors: [] }
	],
	next: null
};

/** Whether `version/get` fails; the stand-in answers it with a server error while true. */
let getFails = false;
/** The `seq`s `version/get` was asked for, in order. */
let gets: number[] = [];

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
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('.export-dialog[data-slot="dialog-content"]');
/** The dialog's button reading `label`, or null. */
function button(label: string): HTMLButtonElement | null {
	return [...(dialog()?.querySelectorAll('button') ?? [])].find((one) => one.textContent?.trim() === label) ?? null;
}
/** The format radio of `value`. */
const radio = (value: string): HTMLInputElement | null =>
	dialog()?.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`) ?? null;

/** *Export…* picked in the tree row's menu of `id`, and the dialog standing. */
async function openFromTree(id: string): Promise<void> {
	await expect.poll(() => container?.querySelector(`.tnode[data-id="${id}"]`) !== null).toBe(true);
	const row = container!.querySelector(`.tnode[data-id="${id}"]`)!;
	row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }));
	await expect.poll(() => menuRow(m.tree_export()) !== null).toBe(true);
	menuRow(m.tree_export())!.click();
	await expect.poll(() => dialog() !== null).toBe(true);
}

describe('Export… in the tree', () => {
	beforeEach(async () => {
		await browserPage.viewport(1280, 800);
		await expect.poll(() => window.innerWidth).toBe(1280);
		localStorage.clear();
		getFails = false;
		gets = [];
		const update = stored();
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			if (path.endsWith('/api/pages/page/version/list')) return envelope({ data: VERSIONS });
			if (path.endsWith('/api/pages/page/version/get')) {
				const input = JSON.parse(String(init?.body)) as { seq: number };
				gets.push(input.seq);
				if (getFails) return { ok: false, status: 500, json: async () => ({}) } as Response;
				return envelope({ data: { seq: input.seq, update } });
			}
			return envelope({ data: [] });
		});
		// Another page stands open in this tab, holding text the exported page does not.
		openDocument.id = OPEN;
		const live = new Y.Doc();
		openDocument.model = new PageModel(live);
		openDocument.model.setTitle('Open one');
		openDocument.model.insert({}, [{ type: 'p', indent: 0, html: 'Live text of the open page' }]);
		downloadStub.mockReset();
		toastSpy.mockClear();
	});

	afterEach(async () => {
		closeExport();
		closeMenu();
		openDocument.model?.doc.destroy();
		openDocument.id = null;
		openDocument.model = null;
		if (app !== null) await unmount(app);
		app = null;
		container?.remove();
		container = null;
	});

	it('Markdown of a page that is not open', async () => {
		// Catches: the open page exported in place of the row's; the page read at an older edit than its newest;
		// the export written with the stored `asset:` and `/p/` links (dead outside the app) or the uploaded picture
		// as `![…]` (broken outside the app); the file named other than by the title; the dialog left standing; no toast.
		mountShell();
		await openFromTree(PLAN);
		expect(dialog()!.querySelector('h2')?.textContent).toBe(m.export_title({ title: 'Plan' }));
		expect(radio('md')?.checked).toBe(true);
		button(m.export_run())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		const [blob, name] = downloadStub.mock.calls[0] as [Blob, string];
		expect(name).toBe('Plan.md');
		expect(gets).toEqual([9]);
		const origin = location.origin;
		expect(await blob.text()).toBe(
			'# Plan\n\nStored text\n\n' +
				`[photo.png](${origin}/v1/assets/${ASSET})\n\n` +
				`[Child](${origin}/p/${CHILD})\n`
		);
		await expect.poll(() => dialog()).toBeNull();
		expect(toastSpy.mock.calls).toEqual([[m.toast_exported({ name: 'Plan.md' })]]);
	});

	it('a failed read names the page', async () => {
		// Catches: the error swallowed (the dialog closing as if done); a download of nothing; *Try again* not reading
		// the page again.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		getFails = true;
		mountShell();
		await openFromTree(PLAN);
		button(m.export_run())!.click();
		await expect.poll(() => button(m.export_retry()) !== null).toBe(true);
		expect(dialog()!.textContent).toContain(m.export_failed_pages({ names: 'Plan' }));
		expect(downloadStub).not.toHaveBeenCalled();
		expect(toastSpy).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalled();
		getFails = false;
		button(m.export_retry())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		expect(gets).toEqual([9, 9]);
		warn.mockRestore();
	});

	it('the format is remembered', async () => {
		// Catches: the choice not saved (the next opening back at Markdown); the choice read from nowhere at opening.
		mountShell();
		await openFromTree(PLAN);
		radio('html')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		const [blob, name] = downloadStub.mock.calls[0] as [Blob, string];
		expect(name).toBe('Plan.html');
		expect(await blob.text()).toContain(`<a href="${location.origin}/p/${CHILD}">Child</a>`);
		await expect.poll(() => dialog()).toBeNull();
		await openFromTree(PLAN);
		expect(radio('html')?.checked).toBe(true);
		expect(radio('md')?.checked).toBe(false);
	});
});
