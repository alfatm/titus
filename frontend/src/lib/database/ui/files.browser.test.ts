/**
 * A row's files as a member meets them in real Chromium (D-059), over the real rows' store with its calls stood in for and
 * the upload's wire and the system's picker played by the test: a file picked is uploaded and shown, one refused is said
 * and tried again, files dropped or pasted on a cell are uploaded there and nowhere else, a picture opens the viewer over
 * the value's pictures, and links are added, renamed, moved and removed, each one step of Ctrl+Z; on a row's page a drop
 * on the property uploads into it. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { Page } from '#lib/api/generated';
import type { UploadedAsset } from '#lib/editor/media/upload';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { FileUploads } from '../file-uploads.svelte';
import { RelatedDatabases } from '../related.svelte';
import type { RelatedPage } from '../related.svelte';
import type { RowsCalls } from '../rows-api';
import type { Database, Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import { setRowFiles } from './files-context';
import type { RowFiles } from './files-context';
import { wordsOf } from './labels';
import RowProperties from './RowProperties.svelte';

const uploadAsset = vi.hoisted(() => vi.fn<(file: File, signal?: AbortSignal) => Promise<UploadedAsset>>());
vi.mock('#lib/editor/media/upload', () => ({ uploadAsset, uploadLimit: vi.fn(async () => 1024) }));
const picked = vi.hoisted(() => [] as File[][]);
vi.mock('#lib/editor/media/pick', () => ({ pickFile: vi.fn(async () => null), pickFiles: vi.fn(async () => picked.shift() ?? []) }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = 'u-1';
const r1 = '00000000-0000-4000-8000-000000000001';
const HEX = 'c'.repeat(64);
const ASSET = `asset:${HEX}`;
const HEX2 = 'd'.repeat(64);

function stored(id: string, title: string, values: Record<string, Value> = {}): Row {
	return {
		id,
		title,
		icon: null,
		position: 'a1',
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: 1,
		values: new Map(Object.entries(values))
	};
}

/** Stand-ins of the rows' calls: the rows read, every write left on its way. */
function fakeCalls(rows: Row[]): RowsCalls {
	return {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: () => new Promise(() => {}),
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
}

function ownPage(doc: Y.Doc): RelatedPage {
	return {
		doc,
		ready: true,
		status: { kind: 'synced' } as RelatedPage['status'],
		look: {},
		onRows: null,
		unsaved: () => false,
		reconnect() {},
		destroy() {}
	};
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(DatabaseView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const cleanups: Array<() => Promise<void> | void> = [];

/** A database of one row and a *Files* property, holding `value` in the row: its view mounted. */
function mountView(value?: Value) {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () => [{ id: ID, title: 'Tasks', icon: null, parent_id: null, database: true } as unknown as Page]
	}));
	const doc = new Y.Doc();
	const att = new DatabaseEdit(doc).addProperty({ type: 'files', name: 'Files' }) as string;
	const rows = new PageRows(ID, fakeCalls([stored(r1, 'Alpha', value === undefined ? {} : { [att]: value })]));
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no other database is related');
		},
		rows: () => {
			throw new Error('no other database is related');
		},
		own: { page: ownPage(doc), rows }
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } }
	});
	cleanups.push(async () => {
		await unmount(app);
		container.remove();
		related.destroy();
		rows.destroy();
	});
	return { container, rows, att, cell: (): HTMLElement => container.querySelector<HTMLElement>(`[data-row="${r1}"] [data-cell][data-prop="${att}"]`) as HTMLElement };
}

afterEach(async () => {
	for (const drop of cleanups.splice(0)) await drop();
	for (const el of document.querySelectorAll('[role="dialog"]')) el.remove();
	vi.restoreAllMocks();
	uploadAsset.mockReset();
	toastStub.mockReset();
	picked.length = 0;
	localStorage.clear();
});

/** An answer the test gives when it says so. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const png = (name: string): File => new File(['xx'], name, { type: 'image/png' });
const editor = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-files-editor]');
const button = (root: ParentNode | null, label: string): HTMLButtonElement | null => root?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;

/** A drag event of `type` carrying `files`, dispatched on `target`: whether the page took it. */
function drag(target: Element, type: 'dragover' | 'drop', files: File[]): boolean {
	const data = new DataTransfer();
	for (const file of files) data.items.add(file);
	const event = new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true });
	target.dispatchEvent(event);
	return event.defaultPrevented;
}

describe('a row’s files in a view', () => {
	it('uploads a file picked in the editor, shows it running with Cancel, then in the cell; Ctrl+Z takes it back', async () => {
		// Mutation: *Upload files* sending nothing, no mark while it runs, the page not held as unsaved, the landing
		// written over the value or outside the view's undo.
		const v = mountView();
		await expect.poll(() => v.cell()).toBeTruthy();
		const answer = deferred<UploadedAsset>();
		uploadAsset.mockImplementationOnce(() => answer.promise);
		picked.push([png('cat.png')]);
		await userEvent.click(v.cell());
		await expect.poll(() => editor()).toBeTruthy();
		await userEvent.click(editor()?.querySelector('.act') as HTMLElement);
		await expect.poll(() => v.cell().querySelector('[data-file-uploading]')).toBeTruthy();
		expect(button(v.cell(), 'Cancel the upload of cat.png')).toBeTruthy();
		expect(editor()?.querySelector('[data-file-uploading]')).toBeTruthy();
		expect(v.rows.files.unsaved()).toBe(true);
		answer.resolve({ src: ASSET, size: 2, mediaType: 'image/png' });
		await expect.poll(() => v.rows.store.stored(r1, v.att)).toEqual({ files: [{ src: ASSET, name: 'cat.png', type: 'image/png', size: 2 }] });
		await expect.poll(() => v.cell().querySelector('a[data-cell-file]')?.getAttribute('href')).toBe(`/v1/assets/${HEX}`);
		expect(v.rows.files.unsaved()).toBe(false);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => editor()).toBeNull();
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => v.rows.store.stored(r1, v.att)).toBeUndefined();
	});

	it('says why an upload was refused, and adds it when tried again', async () => {
		// Mutation: a refusal dropped silently, its reason not said, or *Try again* not sending the file again.
		const v = mountView();
		await expect.poll(() => v.cell()).toBeTruthy();
		uploadAsset.mockRejectedValueOnce(new RpcError(413, [{ code: 'asset_too_large' }]));
		picked.push([png('big.png')]);
		await userEvent.click(v.cell());
		await userEvent.click(editor()?.querySelector('.act') as HTMLElement);
		await expect.poll(() => v.cell().querySelector('[data-file-failed]')?.getAttribute('title')).toBe("Couldn't upload big.png: it is larger than 1 KB");
		await userEvent.keyboard('{Escape}');
		uploadAsset.mockResolvedValueOnce({ src: ASSET, size: 2, mediaType: 'image/png' });
		button(v.cell(), 'Try again to upload big.png')?.click();
		await expect.poll(() => v.rows.store.stored(r1, v.att)).toEqual({ files: [{ src: ASSET, name: 'big.png', type: 'image/png', size: 2 }] });
		expect(uploadAsset.mock.calls.map(([file]) => file.name)).toEqual(['big.png', 'big.png']);
		expect(v.cell().querySelector('[data-file-failed]')).toBeNull();
	});

	it('uploads files dropped on a cell or pasted into it; a drop elsewhere on the view is taken and does nothing', async () => {
		// Mutation: a drop on the cell left to the browser (the tab navigating to the file), a drop beside it uploading
		// into some cell, the paste of files read as text.
		const v = mountView();
		await expect.poll(() => v.cell()).toBeTruthy();
		uploadAsset.mockImplementation(async (file) => ({ src: file.name === 'a.png' ? ASSET : `asset:${HEX2}`, size: 2, mediaType: 'image/png' }));
		expect(drag(v.cell(), 'dragover', [png('a.png')])).toBe(true);
		expect(drag(v.cell(), 'drop', [png('a.png')])).toBe(true);
		await expect.poll(() => v.rows.store.stored(r1, v.att)).toEqual({ files: [{ src: ASSET, name: 'a.png', type: 'image/png', size: 2 }] });

		const title = v.container.querySelector<HTMLElement>(`[data-row="${r1}"] [data-cell][data-prop="title"]`) as HTMLElement;
		expect(drag(title, 'drop', [png('x.png')])).toBe(true);
		expect(drag(v.container.querySelector('.db-bar') as HTMLElement, 'drop', [png('x.png')])).toBe(true);
		await tick();
		expect(uploadAsset).toHaveBeenCalledTimes(1);

		v.cell().focus();
		const data = new DataTransfer();
		data.items.add(png('b.png'));
		v.cell().dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
		await expect.poll(() => (v.rows.store.stored(r1, v.att) as { files: { name: string }[] } | undefined)?.files.map((f) => f.name)).toEqual(['a.png', 'b.png']);
	});

	it('opens a picture in the viewer over the value’s pictures; another file downloads, a link opens a new tab', async () => {
		// Mutation: a press on a picture leaving the page for the file, the viewer showing that picture alone, a file
		// opened in place of downloaded, a link opened in the same tab.
		const stopError = (event: Event): void => {
			if (event.target instanceof HTMLImageElement) event.stopImmediatePropagation();
		};
		window.addEventListener('error', stopError, true); // the thumbnails stand as loaded: no server answers them here
		cleanups.push(() => window.removeEventListener('error', stopError, true));
		const v = mountView({
			files: [
				{ src: ASSET, name: 'one.png', type: 'image/png', size: 2 },
				{ src: `asset:${HEX2}`, name: 'deal.pdf', type: 'application/pdf', size: 9 },
				{ src: 'https://e.test/two.png', name: 'two.png' },
				{ src: 'https://e.test/page', name: 'page' }
			]
		});
		await expect.poll(() => v.cell()?.querySelectorAll('a[data-cell-file]').length).toBe(4);
		const [one, pdf, two, page] = [...v.cell().querySelectorAll<HTMLAnchorElement>('a[data-cell-file]')];
		expect(pdf?.getAttribute('download')).toBe('deal.pdf');
		expect([page?.target, page?.rel]).toEqual(['_blank', 'noopener noreferrer']);
		expect(one?.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
		expect(one?.querySelector('img')?.getAttribute('loading')).toBe('lazy');
		await userEvent.click(two?.querySelector('img') as HTMLElement);
		const at = (): string | null | undefined => document.querySelector('[role="dialog"] [data-lightbox-at]')?.textContent;
		await expect.poll(at).toBe('2 / 2');
		expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('https://e.test/two.png');
		expect(editor()).toBeNull();
		await userEvent.keyboard('{ArrowRight}');
		await expect.poll(at).toBe('1 / 2');
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => document.querySelector('[role="dialog"] [data-lightbox-at]')).toBeNull();
	});

	it('shows a thumbnail that does not load by its name', async () => {
		// Mutation: a broken picture left in the cell, saying nothing of what it was.
		const v = mountView({ files: [{ src: 'https://127.0.0.1:9/none.png', name: 'gone.png' }] });
		await expect.poll(() => v.cell()?.querySelector('a[data-cell-file]')?.textContent?.trim()).toBe('gone.png');
		expect(v.cell().querySelector('img')).toBeNull();
	});

	it('adds links, renames, moves and removes a file, each press from the value as it stands, each one step of Ctrl+Z', async () => {
		// Mutation: a bad address added, a link named by its whole address, a rename or a move off by one, × taking
		// the wrong file, or the steps not taken back one by one.
		const v = mountView();
		await expect.poll(() => v.cell()).toBeTruthy();
		await userEvent.click(v.cell());
		await expect.poll(() => editor()).toBeTruthy();
		await userEvent.keyboard('nope{Enter}');
		await expect.poll(() => editor()?.querySelector('[role="alert"]')?.textContent).toContain("This address can't be used");
		expect(v.rows.store.stored(r1, v.att)).toBeUndefined();
		const link = editor()?.querySelector<HTMLInputElement>('input[type="url"]') as HTMLInputElement;
		await userEvent.clear(link);
		await userEvent.type(link, 'https://e.test/docs/Plan.pdf{Enter}');
		await userEvent.type(link, 'https://e.test/b.png{Enter}');
		await expect.poll(() => v.rows.store.stored(r1, v.att)).toEqual({
			files: [
				{ src: 'https://e.test/docs/Plan.pdf', name: 'Plan.pdf' },
				{ src: 'https://e.test/b.png', name: 'b.png' }
			]
		});
		const nameOf = (at: number): HTMLInputElement => editor()?.querySelector<HTMLInputElement>(`[data-file-line="${at}"] input`) as HTMLInputElement;
		await userEvent.clear(nameOf(0));
		await userEvent.type(nameOf(0), 'Contract{Enter}');
		await expect.poll(() => (v.rows.store.stored(r1, v.att) as { files: { name: string }[] }).files.map((f) => f.name)).toEqual(['Contract', 'b.png']);
		nameOf(0).focus();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		await expect.poll(() => (v.rows.store.stored(r1, v.att) as { files: { name: string }[] }).files.map((f) => f.name)).toEqual(['b.png', 'Contract']);
		await userEvent.click(button(editor(), 'Remove b.png') as HTMLElement);
		await expect.poll(() => (v.rows.store.stored(r1, v.att) as { files: { name: string }[] }).files.map((f) => f.name)).toEqual(['Contract']);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => editor()).toBeNull();
		const names = (): string[] | undefined => (v.rows.store.stored(r1, v.att) as { files: { name: string }[] } | undefined)?.files.map((f) => f.name);
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(names).toEqual(['b.png', 'Contract']);
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(names).toEqual(['Contract', 'b.png']);
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(names).toEqual(['Plan.pdf', 'b.png']);
	});
});

describe('a row’s files on its page', () => {
	it('uploads files dropped on the property, and takes a drop on another one without doing anything', async () => {
		// Mutation: the row's page left without drops (the tab opening the file), or a drop on another property
		// uploading into the files.
		const added: Array<{ row: string; prop: string; names: string[] }> = [];
		const files: RowFiles = {
			uploads: new FileUploads(),
			takes: (_row, prop) => prop === 'att',
			add: (row, prop, chosen) => added.push({ row, prop, names: chosen.map((f) => f.name) })
		};
		const database: Database = {
			titleName: '',
			properties: [
				{ id: 'att', name: 'Files', type: 'files', options: [] },
				{ id: 'note', name: 'Notes', type: 'text', options: [] }
			],
			views: []
		};
		const rowFrame = ((anchor: unknown, props: Record<string, unknown>) => {
			setRowFiles(files);
			(RowProperties as unknown as (anchor: unknown, props: Record<string, unknown>) => void)(anchor, props);
		}) as unknown as Component<Record<string, unknown>>;
		const target = document.createElement('div');
		target.style.cssText = 'width:720px;padding:40px';
		document.body.append(target);
		const app = mount(rowFrame, {
			target,
			props: { database, row: stored(r1, 'Alpha'), words: wordsOf([], new Date(2026, 11, 25, 12), 'en'), members: [], edit: null, onset: () => true }
		});
		cleanups.push(async () => {
			await unmount(app);
			target.remove();
		});
		await expect.poll(() => target.querySelector('[data-prop="att"]')).toBeTruthy();
		expect(drag(target.querySelector('[data-prop="att"] [data-value]') as HTMLElement, 'drop', [png('a.png')])).toBe(true);
		expect(drag(target.querySelector('[data-prop="note"] [data-value]') as HTMLElement, 'drop', [png('b.png')])).toBe(true);
		expect(added).toEqual([{ row: r1, prop: 'att', names: ['a.png'] }]);
	});
});
