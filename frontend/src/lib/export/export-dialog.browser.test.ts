/**
 * The Chromium project (see `vitest.config.ts`): *Export…* from the tree's row menu. The whole shell mounts as in
 * `language-and-row-menu.browser.test.ts`, over the real `RpcClient` on a stand-in `fetch` that answers the tree, the
 * pages under a page and the page's history; the download and the toast are spies. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as browserPage } from 'vitest/browser';
import { createRawSnippet, mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import type { QueryClient } from '@tanstack/svelte-query';
import * as Y from 'yjs';
import { api } from '#lib/api';
import type { Page, PageVersions } from '#lib/api/generated';
import { openDocument } from '#lib/collab/open-document.svelte';
import { uploads } from '#lib/editor/media/uploads.svelte';
import { PageModel } from '#lib/editor/model/page';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import Shell from '#lib/shell/Shell.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import '../../app.css';
import { closeExport, exportDialog, openExport } from './export-dialog.svelte';
import { runExport } from './archive.svelte';
import { printHtml } from './print';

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
/** A database standing in the tree, and its row, which the tree leaves out. */
const BASE = '44444444-4444-4444-8444-444444444444';
const ROW = '55555555-5555-4555-8555-555555555555';
/** A page showing the database `BASE` in a block. */
const SHOWS = '66666666-6666-4666-8666-666666666666';

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, title: string, parent: string | null = null): Page {
	return {
		id,
		parent_id: parent,
		position: `pos-${id}`,
		template: false,
		database: false,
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

/** What `under` answers over `pages` for `id`, as the server would: the page, the pages above it from the top, those
 * under it depth first, the first 200 of them; a page not among them is `not_found`. */
function underOf(pages: Page[], id: string): Response {
	const page = pages.find((one) => one.id === id);
	if (page === undefined) return envelope({ errors: [{ code: 'not_found', message: 'no page' }] });
	const above: Page[] = [];
	let at = pages.find((one) => one.id === page.parent_id);
	while (at !== undefined) {
		above.unshift(at);
		const parent = at.parent_id;
		at = pages.find((one) => one.id === parent);
	}
	const below: Page[] = [];
	const walk = (parent: string): void => {
		for (const one of pages.filter((candidate) => candidate.parent_id === parent)) {
			below.push(one);
			walk(one.id);
		}
	};
	walk(id);
	return envelope({ data: { page, above, pages: below.slice(0, 200), total: below.length } });
}

/** The page an `under` call asks for. */
const askedId = (init?: RequestInit): string => (JSON.parse(String(init?.body)) as { id: string }).id;

/** The pictures `Plan` holds, in order: by default its one uploaded picture. */
let planPictures: { src: string; name: string }[] = [];
/** The ids the pictures of `Plan` were given at its last read. */
let pictureIds: string[] = [];

/** `Plan` as stored: a paragraph, its pictures and its sub-page; `Child` as stored: a paragraph. */
function stored(id: string): string {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	if (id === BASE) {
		model.setTitle('Tasks');
		doc.transact(() => {
			const status = new Y.Map<unknown>();
			status.set('name', 'Status');
			status.set('type', 'select');
			status.set('pos', 'a0');
			const options = new Y.Map<unknown>();
			const done = new Y.Map<unknown>();
			done.set('name', 'Done');
			done.set('pos', 'a0');
			options.set('o1', done);
			status.set('options', options);
			doc.getMap('props').set('st', status);
		});
	} else if (id === ROW) {
		model.setTitle('Row one');
		doc.getMap('values').set('st', { options: ['o1'] });
	} else if (id === SHOWS) {
		model.setTitle('Board');
		model.insert({}, [{ type: 'database', indent: 0, page: BASE }]);
	} else if (id === CHILD) {
		model.setTitle('Child');
		model.insert({}, [{ type: 'p', indent: 0, html: 'Child text' }]);
	} else {
		model.setTitle('Plan');
		const ids = model.insert({}, [
			{ type: 'p', indent: 0, html: 'Stored text' },
			...planPictures.map((one) => ({ type: 'image' as const, indent: 0, src: one.src, name: one.name })),
			{ type: 'page', indent: 0, page: CHILD }
		]);
		pictureIds = ids.slice(1, 1 + planPictures.length);
	}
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
/** What `GET /v1/assets/<id>` answers, through the page's own `fetch`. */
let assetAnswer: () => Promise<Response> = async () => new Response(null, { status: 404 });
let assetFetch: { mockRestore(): void } | null = null;
/** A picture's first bytes, as the server would send them. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;
/** The shell's query client, for a test that has the tree answer again. */
let shellClient: QueryClient | null = null;

function mountShell(): void {
	shellClient = testQueryClient();
	const client = shellClient;
	const frame = ((anchor: unknown) => {
		setQueryClientContext(client);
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
/** The dialog's checkbox named `name`. */
const checkbox = (name: string): HTMLInputElement | null =>
	dialog()?.querySelector<HTMLInputElement>(`input[type="checkbox"][name="${name}"]`) ?? null;

/** *Include pictures and files* unchecked: the page is one file, its picture a link to the workspace. */
function filesOff(): void {
	const box = checkbox('export-files');
	if (box?.checked) box.click();
	expect(checkbox('export-files')?.checked).toBe(false);
}

/** A 1×1 PNG, which loads in any frame. */
const DOT =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
/** A picture of another site that is gone: nothing listens on port 9. */
const GONE = 'http://127.0.0.1:9/gone.png';

/** The print frames made while a watch stands, and what each `print` call saw: the tab's title and the frame's body. */
interface PrintWatch {
	frames: HTMLIFrameElement[];
	prints: { title: string; body: string }[];
	stop(): void;
}

/** Watch for the print's frames: each one's `print` is replaced, before the pictures have loaded, by a record of what
 * the print dialog would show, then `during`, what the browser does while its dialog stands. */
function watchPrint(during: () => void = () => {}): PrintWatch {
	const frames: HTMLIFrameElement[] = [];
	const prints: { title: string; body: string }[] = [];
	const observer = new MutationObserver((records) => {
		for (const record of records) {
			for (const node of record.addedNodes) {
				if (!(node instanceof HTMLIFrameElement) || node.dataset.exportPrint === undefined) continue;
				frames.push(node);
				const win = node.contentWindow;
				if (win === null) continue;
				win.print = () => {
					prints.push({ title: document.title, body: node.contentDocument?.body.innerHTML ?? '' });
					during();
				};
			}
		}
	});
	observer.observe(document.body, { childList: true });
	return { frames, prints, stop: () => observer.disconnect() };
}

let printing: PrintWatch | null = null;

/** The print's frame standing in the document, or null. */
const printFrame = (): HTMLIFrameElement | null => document.querySelector<HTMLIFrameElement>('iframe[data-export-print]');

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
		planPictures = [{ src: `asset:${ASSET}`, name: 'photo.png' }];
		assetAnswer = async () => new Response(null, { status: 404 });
		const realFetch = globalThis.fetch.bind(globalThis);
		assetFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes('/v1/assets/')) return assetAnswer();
			return realFetch(input, init);
		});
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/under')) return underOf(TREE, askedId(init));
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			if (path.endsWith('/api/pages/page/version/list')) return envelope({ data: VERSIONS });
			if (path.endsWith('/api/pages/page/version/get')) {
				const input = JSON.parse(String(init?.body)) as { id: string; seq: number };
				gets.push(input.seq);
				if (getFails) return { ok: false, status: 500, json: async () => ({}) } as Response;
				return envelope({ data: { seq: input.seq, update: stored(input.id) } });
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
		printing?.stop();
		printing = null;
		closeExport();
		closeMenu();
		assetFetch?.mockRestore();
		assetFetch = null;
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
		filesOff();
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
		filesOff();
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
		filesOff();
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
		expect(checkbox('export-files')?.checked).toBe(false);
	});

	it('a page with sub-pages and a picture becomes one zip', async () => {
		// Catches: the sub-pages box hidden or its count wrong; the sub-page or the picture left out of the archive;
		// links into the archive left at the workspace; no progress shown while the files are read; a zip named other
		// than by the title.
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		assetAnswer = async () => {
			await held;
			return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
		};
		mountShell();
		await openFromTree(PLAN);
		const subpages = checkbox('export-subpages');
		expect(subpages?.closest('label')?.textContent?.trim()).toBe(m.export_subpages({ n: 1 }));
		expect(subpages?.checked).toBe(false);
		expect(checkbox('export-files')?.checked).toBe(true);
		subpages!.click();
		button(m.export_run())!.click();
		await expect.poll(() => button(m.export_progress({ done: 2, total: 3 })) !== null).toBe(true);
		release();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		const [blob, name] = downloadStub.mock.calls[0] as [Blob, string];
		expect(name).toBe('Plan.zip');
		expect(blob.type).toBe('application/zip');
		expect(gets).toEqual([9, 9]);
		// Stored, so every entry's name and text stand in the archive as they are.
		const text = new TextDecoder().decode(await blob.arrayBuffer());
		expect(text).toContain('# Plan\n\nStored text\n\n![photo.png](Plan/photo.png)\n\n[Child](Plan/Child.md)\n');
		expect(text).toContain('Plan/Child.md# Child\n\nChild text\n');
		// The picture's bytes right after its name; 0x89 is no UTF-8, so it reads as U+FFFD.
		expect(text).toContain('Plan/photo.png�PNG');
		await expect.poll(() => dialog()).toBeNull();
		expect(toastSpy.mock.calls).toEqual([[m.toast_exported({ name: 'Plan.zip' })]]);
	});

	it('a file named without an extension is saved, and linked, with its type\'s', async () => {
		// Catches: the type's extension given only to a nameless file (`report` saved bare); the page's link naming
		// another file than the one saved; the type lost while the bytes are counted on their way in.
		planPictures = [{ src: `asset:${ASSET}`, name: 'report' }];
		assetAnswer = async () => new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
		mountShell();
		await openFromTree(PLAN);
		button(m.export_run())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		const [blob, name] = downloadStub.mock.calls[0] as [Blob, string];
		expect(name).toBe('Plan.zip');
		const text = new TextDecoder().decode(await blob.arrayBuffer());
		expect(text).toContain('![report](Plan/report.png)');
		expect(text).toContain('Plan/report.png�PNG');
	});

	it('a shell that goes away mid-run takes the export with it', async () => {
		// Catches: a run left going when the session ends (a sign-out in another tab): it downloads the pages on the
		// sign-in page, and the next session finds the dialog open.
		let answer = (_: Response): void => {};
		const asked = vi.fn();
		assetAnswer = () => {
			asked();
			return new Promise((resolve) => (answer = resolve));
		};
		mountShell();
		await openFromTree(PLAN);
		button(m.export_run())!.click();
		await expect.poll(() => asked.mock.calls.length).toBe(1);
		await unmount(app!);
		app = null;
		answer(new Response(PNG_BYTES, { status: 200 }));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(downloadStub).not.toHaveBeenCalled();
		expect(exportDialog.open).toBe(false);
	});

	it('a failed file is named and nothing downloads', async () => {
		// Catches: a file the server refused (a session that ended) written into the archive as its error's text, or
		// left out; the file not named with its page; *Try again* not running the export again.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		let status = 401;
		assetAnswer = async () => new Response(status === 200 ? PNG_BYTES : '{"errors":[]}', { status });
		mountShell();
		await openFromTree(PLAN);
		button(m.export_run())!.click();
		await expect.poll(() => button(m.export_retry()) !== null).toBe(true);
		expect(dialog()!.textContent).toContain(m.export_failed_files({ names: 'photo.png (Plan)' }));
		expect(downloadStub).not.toHaveBeenCalled();
		expect(toastSpy).not.toHaveBeenCalled();
		status = 200;
		button(m.export_retry())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		expect(downloadStub.mock.calls[0]?.[1]).toBe('Plan.zip');
		expect(gets).toEqual([9, 9]);
		warn.mockRestore();
	});

	it('a file still uploading in this tab is waited for, in words of its own', async () => {
		// Catches: a file still uploading told as one that could not be read (the member led to think it is lost);
		// the page exported with the picture's block empty.
		planPictures = [{ src: '', name: '' }];
		const waiting = vi
			.spyOn(uploads, 'of')
			.mockImplementation((id) =>
				pictureIds.includes(id) ? { phase: 'uploading', name: 'cat.png', size: 3 } : undefined
			);
		mountShell();
		await openFromTree(PLAN);
		button(m.export_run())!.click();
		await expect.poll(() => button(m.export_retry()) !== null).toBe(true);
		expect(dialog()!.textContent).toContain(m.export_uploading({ names: 'cat.png (Plan)' }));
		expect(dialog()!.textContent).not.toContain(m.export_failed_files({ names: 'cat.png (Plan)' }));
		expect(downloadStub).not.toHaveBeenCalled();
		waiting.mockRestore();
	});

	it('a run that ends short says why: too many pages, too many bytes, the page gone, or a throw', async () => {
		// Catches: the `too-many`, `too-large` and `gone` branches drawn with another outcome's words (or none), so the
		// member cannot tell what to change; a thrown run leaving the dialog running or wordless.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const standing = fetchStub.getMockImplementation()!;
		/** What the run's fresh read of the pages answers; the dialog's own first read stays over `TREE`. */
		let runTree: () => Page[] = () => TREE;
		let underReads = 0;
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			if (!String(url).endsWith('/api/pages/under')) return standing(url, init);
			underReads += 1;
			if (underReads === 1) return underOf(TREE, askedId(init));
			return underOf(runTree(), askedId(init));
		});
		const alert = (): string => dialog()?.querySelector('[role="alert"]')?.textContent?.trim() ?? '';
		const retry = async (expected: string): Promise<void> => {
			(button(m.export_retry()) ?? button(m.export_run()))!.click();
			await expect.poll(alert).toBe(expected);
			expect(button(m.export_retry())?.disabled).toBe(false);
		};
		mountShell();
		await openFromTree(PLAN);
		checkbox('export-subpages')!.click();
		runTree = () => [...TREE, ...Array.from({ length: 200 }, (_, i) => wire(`p-${i}`, `Sub ${i}`, PLAN))];
		await retry(m.export_too_many({ n: 202 }));
		runTree = () => TREE.filter((one) => one.id !== PLAN && one.id !== CHILD);
		await retry(m.export_gone({ title: 'Plan' }));
		runTree = () => {
			throw new TypeError('Failed to fetch');
		};
		await retry(m.export_failed());
		runTree = () => TREE;
		assetAnswer = async () =>
			new Response(PNG_BYTES, { status: 200, headers: { 'Content-Length': String(2 ** 31) } });
		await retry(m.export_too_large());
		expect(downloadStub).not.toHaveBeenCalled();
		expect(toastSpy).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("on a database the box takes its rows' pages, and too many says the table and the CSV hold every row", async () => {
		// Catches: the box counting the tree's pages under a database (none: the tree stops there) or saying sub-pages;
		// the refusal past 200 not telling that the rows are in the table and the CSV without their pages.
		const standing = fetchStub.getMockImplementation()!;
		const tasks: Page = { ...wire(BASE, 'Tasks'), database: true };
		const withBase = [...TREE, tasks];
		let rows = 2;
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: withBase });
			const under = Array.from({ length: rows }, (_, i) => wire(`row-${i}`, `Row ${i}`, BASE));
			if (path.endsWith('/api/pages/under')) return underOf([...withBase, ...under], askedId(init));
			return standing(url, init);
		});
		mountShell();
		await openFromTree(BASE);
		await expect.poll(() => checkbox('export-subpages')?.parentElement?.textContent?.trim()).toBe(m.export_subpages_rows({ n: 2 }));
		checkbox('export-subpages')!.click();
		rows = 201;
		button(m.export_run())!.click();
		await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent?.trim()).toBe(m.export_too_many_rows({ n: 202 }));
		expect(downloadStub).not.toHaveBeenCalled();
	});

	it("a row's own Export… stands where the tree does not hold it, and writes the row with its properties", async () => {
		// Catches: the dialog closing at once on a page the tree leaves out (a row's export never reachable); the row's
		// title read from the tree only (the placeholder shown); the row written without its database's properties.
		const standing = fetchStub.getMockImplementation()!;
		const tasks: Page = { ...wire(BASE, 'Tasks'), database: true };
		const row = wire(ROW, 'Row one', BASE);
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/places')) return envelope({ data: [{ page: row, standing: true, above: [tasks] }] });
			if (path.endsWith('/api/pages/under')) return underOf([...TREE, tasks, row], askedId(init));
			return standing(url, init);
		});
		mountShell();
		await expect.poll(() => container?.querySelector(`.tnode[data-id="${PLAN}"]`) !== null).toBe(true);
		openExport(ROW);
		await expect.poll(() => dialog()?.querySelector('h2')?.textContent).toBe(m.export_title({ title: 'Row one' }));
		button(m.export_run())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		const [blob, name] = downloadStub.mock.calls[0] as [Blob, string];
		expect(name).toBe('Row one.md');
		expect(await blob.text()).toBe('# Row one\n\nStatus: Done\n');
	});

	it('a page showing a database writes its table under the link; one whose rows cannot be read is named (D-073)', async () => {
		// Catches: the database written as its link alone; its rows not read with the export's calls; a database that
		// cannot be read leaving a file without its table, unsaid.
		const standing = fetchStub.getMockImplementation()!;
		const shows = wire(SHOWS, 'Board');
		const tasks: Page = { ...wire(BASE, 'Tasks', SHOWS), database: true };
		let rowsFail = false;
		const row = {
			id: ROW, title: 'Row one', position: 'a0', number: 1, created_by: 'm1', created_at: '2026-12-17T08:00:00.000Z',
			edited_by: 'm1', edited_at: '2026-12-17T08:00:00.000Z', values: [{ property_id: 'st', options: ['o1'] }]
		};
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: [...TREE, shows] });
			if (path.endsWith('/api/pages/under')) return underOf([...TREE, shows, tasks], askedId(init));
			if (path.endsWith('/api/databases/rows')) return rowsFail ? ({ ok: false, status: 500, json: async () => ({}) } as Response) : envelope({ data: [row] });
			return standing(url, init);
		});
		mountShell();
		await openFromTree(SHOWS);
		if (checkbox('export-subpages')?.checked) checkbox('export-subpages')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => downloadStub.mock.calls.length).toBe(1);
		const [blob, name] = downloadStub.mock.calls[0] as [Blob, string];
		expect(name).toBe('Board.md');
		const text = await blob.text();
		expect(text).toContain(`[Tasks](${location.origin}/p/${BASE})\n\n| ${m.db_type_title()} | Status |`);
		expect(text).toContain(`| [Row one](${location.origin}/p/${ROW}) | Done |`);

		rowsFail = true;
		downloadStub.mockReset();
		await openFromTree(SHOWS);
		if (checkbox('export-subpages')?.checked) checkbox('export-subpages')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent).toContain(m.export_failed_pages({ names: 'Tasks' }));
		expect(downloadStub).not.toHaveBeenCalled();
	});

	it('the dialog closes when its page leaves the tree, and Cancel aborts a read under way', async () => {
		// Catches: the dialog left over a page another member trashed (an export of a page that is gone); Cancel
		// closing the dialog while its read goes on (the page downloads after the member said no).
		let treeNow: Page[] = TREE;
		const standing = fetchStub.getMockImplementation()!;
		let held: { signal: AbortSignal | null | undefined; answer: () => void } | null = null;
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: treeNow });
			if (path.endsWith('/api/pages/page/version/get')) {
				await new Promise<void>((resolve) => (held = { signal: init?.signal, answer: resolve }));
			}
			return standing(url, init);
		});
		mountShell();
		await openFromTree(PLAN);
		treeNow = TREE.filter((one) => one.id !== PLAN && one.id !== CHILD);
		await shellClient!.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
		await expect.poll(() => dialog()).toBeNull();
		expect(exportDialog.open).toBe(false);

		treeNow = TREE;
		await shellClient!.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
		await openFromTree(PLAN);
		filesOff();
		button(m.export_run())!.click();
		await expect.poll(() => held !== null).toBe(true);
		button(m.export_cancel())!.click();
		await expect.poll(() => dialog()).toBeNull();
		expect(held!.signal?.aborted).toBe(true);
		held!.answer();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(downloadStub).not.toHaveBeenCalled();
		expect(toastSpy).not.toHaveBeenCalled();
	});

	it('closing the dialog while the PDF\'s pictures load prints nothing and leaves no frame', async () => {
		// Catches: the run's signal not handed to `printHtml` (the print dialog opens after the member closed the
		// export); the frame left behind.
		const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() => new Promise<void>(() => {}));
		printing = watchPrint();
		mountShell();
		await openFromTree(PLAN);
		radio('pdf')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => printing!.frames.length, { timeout: 5000 }).toBe(1);
		button(m.export_cancel())!.click();
		await expect.poll(() => dialog()).toBeNull();
		await expect.poll(printFrame).toBeNull();
		expect(printing.prints).toEqual([]);
		decode.mockRestore();
	});

	it('a PDF fetches no file however *Include pictures and files* was left, and names a failed picture once per page', async () => {
		// Catches: the files read for a PDF too (every upload fetched for nothing, a big page held up by its files);
		// a picture that stands twice on one page named twice.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		planPictures = [
			{ src: `asset:${ASSET}`, name: 'photo.png' },
			{ src: `asset:${ASSET}`, name: 'photo.png' }
		];
		const asked = vi.fn();
		assetAnswer = async () => {
			asked();
			return new Response(PNG_BYTES, { status: 200 });
		};
		printing = watchPrint();
		mountShell();
		await openFromTree(PLAN);
		expect(checkbox('export-files')?.checked).toBe(true);
		radio('pdf')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => button(m.export_retry()) !== null, { timeout: 5000 }).toBe(true);
		expect(dialog()!.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
			m.export_failed_files({ names: 'photo.png (Plan)' })
		);
		expect(asked).not.toHaveBeenCalled();
		expect(printing.prints).toEqual([]);
		warn.mockRestore();
	});

	it('PDF prints the page and its sub-pages', async () => {
		// Catches: the frame left behind after the print; the title not restored, or not the page's while the print
		// dialog stands; the sub-page left out, or its link left at the workspace; a picture of another site that did
		// not load stopping the print or left a broken picture; the files box shown, or the PDF note not, for a print;
		// a toast or a download for a print; the PDF choice not remembered.
		planPictures = [
			{ src: DOT, name: 'dot.png' },
			{ src: GONE, name: 'gone.png' }
		];
		printing = watchPrint();
		mountShell();
		await openFromTree(PLAN);
		const before = document.title;
		radio('pdf')!.click();
		await expect.poll(() => checkbox('export-files')).toBeNull();
		expect(dialog()!.textContent).toContain(m.export_note_pdf());
		checkbox('export-subpages')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => printing?.prints.length).toBe(1);
		const shown = printing.prints[0]!;
		expect(shown.title).toBe('Plan');
		expect(shown.body).toContain(`<article id="x-${PLAN}"><h1>Plan</h1>`);
		expect(shown.body).toContain(`<article id="x-${CHILD}"><h1>Child</h1><p>Child text</p></article>`);
		expect(shown.body).toContain(`<p><a href="#x-${CHILD}">Child</a></p>`);
		expect(shown.body).toContain(`<img src="${DOT}" alt="dot.png">`);
		expect(shown.body).toContain(`<a href="${GONE}">gone.png</a>`);
		await expect.poll(() => dialog()).toBeNull();
		expect(document.title).toBe('Plan');
		expect(printFrame()).not.toBeNull();
		printing.frames[0]!.contentWindow!.dispatchEvent(new Event('afterprint'));
		expect(printFrame()).toBeNull();
		expect(document.title).toBe(before);
		expect(printing.frames).toHaveLength(1);
		expect(toastSpy).not.toHaveBeenCalled();
		expect(downloadStub).not.toHaveBeenCalled();
		await openFromTree(PLAN);
		expect(radio('pdf')?.checked).toBe(true);
	});

	it('a picture that does not load stops the print', async () => {
		// Catches: printing with a hole (an uploaded picture missing from the PDF); the picture not named with its
		// page; the frame left behind.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		printing = watchPrint();
		mountShell();
		await openFromTree(PLAN);
		radio('pdf')!.click();
		button(m.export_run())!.click();
		await expect.poll(() => button(m.export_retry()) !== null, { timeout: 5000 }).toBe(true);
		expect(dialog()!.textContent).toContain(m.export_failed_files({ names: 'photo.png (Plan)' }));
		expect(printing.frames).toHaveLength(1);
		expect(printing.prints).toEqual([]);
		expect(printFrame()).toBeNull();
		warn.mockRestore();
	});

	it('of the app’s own pictures only an upload stops the print; a broken `data:` one is its name', async () => {
		// Catches: any picture of the app's own origin taken for an upload (a typed address gone for good stopping the
		// PDF every time); a `data:` picture that does not decode printed as a link to its own broken bytes.
		printing = watchPrint();
		const typed = `${location.origin}/no-such-picture.png`;
		const broken = 'data:image/png;base64,AAAA';
		await printHtml(
			`<!doctype html><p>x</p><img src="${typed}" alt="typed.png"><img src="${broken}" alt="broken.png">` +
				`<img src="${broken}" alt="">`,
			'Plan',
			{ picture: 'Picture' }
		);
		expect(printing.prints).toEqual([
			{ title: 'Plan', body: `<p>x</p><a href="${typed}">typed.png</a>broken.pngPicture` }
		]);
		printing.frames[0]!.contentWindow!.dispatchEvent(new Event('afterprint'));
		const upload = `${location.origin}/v1/assets/${ASSET}`;
		await expect(
			printHtml(`<!doctype html><img src="${upload}" alt="photo.png"><img src="${typed}" alt="">`, 'Plan', {
				picture: 'Picture'
			})
		).rejects.toMatchObject({ name: 'PrintFailed', addresses: [upload] });
		expect(printFrame()).toBeNull();
	});

	it('a print aborted while its pictures load prints nothing and leaves no frame', async () => {
		// Catches: the signal not heard while the pictures load (the print dialog opening after the export was
		// closed); the frame left behind on the abort.
		printing = watchPrint();
		const controller = new AbortController();
		const done = printHtml(`<!doctype html><p>x</p><img src="${DOT}" alt="">`, 'Plan', {
			picture: 'Picture',
			signal: controller.signal
		});
		controller.abort();
		await expect(done).rejects.toBe(controller.signal.reason);
		expect(printing.frames).toHaveLength(1);
		expect(printing.prints).toEqual([]);
		expect(printFrame()).toBeNull();
	});

	it('with no `afterprint`, the frame goes at the first focus after the dialog, or at the next export', async () => {
		// Catches: a browser that never says `afterprint` leaving the frame and the page's title standing until the
		// next PDF; the focus the dialog itself gives back while `print` runs taken for its end; an export of another
		// format leaving the print's frame.
		printing = watchPrint(() => window.dispatchEvent(new Event('focus')));
		const before = document.title;
		await printHtml('<!doctype html><p>x</p>', 'Plan', { picture: 'Picture' });
		expect(printing.prints).toHaveLength(1);
		expect(printFrame()).not.toBeNull(); // the focus inside `print` ended nothing
		expect(document.title).toBe('Plan');
		window.dispatchEvent(new Event('focus'));
		expect(printFrame()).toBeNull();
		expect(document.title).toBe(before);

		await printHtml('<!doctype html><p>y</p>', 'Plan', { picture: 'Picture' });
		expect(printFrame()).not.toBeNull();
		const outcome = await runExport(
			{
				pageId: 'R',
				format: 'md',
				subpages: false,
				files: false,
				signal: new AbortController().signal,
				progress: () => {}
			},
			{
				under: async () => ({ page: { id: 'R', parent_id: null, title: 'R', database: false } as Page, above: [], pages: [], total: 0 }),
				readPage: async () => ({ id: 'R', title: 'R', blocks: [] }),
				download: () => {}
			}
		);
		expect(outcome).toEqual({ kind: 'done', name: 'R.md' });
		expect(printFrame()).toBeNull();
		expect(document.title).toBe(before);
	});

	it('a title the tab was given while the print stood stays', async () => {
		// Catches: the title from before written back over a newer one (a peer renamed the open page meanwhile).
		printing = watchPrint();
		const before = document.title;
		await printHtml('<!doctype html><p>x</p>', 'Plan', { picture: 'Picture' });
		expect(printing.prints).toEqual([{ title: 'Plan', body: '<p>x</p>' }]);
		document.title = 'Renamed';
		printing.frames[0]!.contentWindow!.dispatchEvent(new Event('afterprint'));
		expect(document.title).toBe('Renamed');
		expect(printFrame()).toBeNull();
		document.title = before;
	});
});
