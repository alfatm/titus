/**
 * The Chromium project (see `vitest.config.ts`): the history panel where the dialog, its focus and
 * its keys are real — the list loaded once on open, the selection under keyboard and pointer, the
 * paging with `next`, the three states, and the closing that calls `onClose` once. A fake
 * `HistoryApi` stands for the wire, the toast is mocked the way `page-tree.svelte.test.ts` mocks it,
 * and the panel is mounted plain. Dates are built local, so every expectation holds in any time
 * zone. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { mount, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { PageModel } from '#lib/editor/model/page';
import type { PageVersion, PageVersions } from '#lib/api/generated';
import type { HistoryApi } from './history';
import { headLines, versionStamp } from './history';
import HistoryPanel from './HistoryPanel.svelte';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** A version as `list` answers it: `started_at` one minute before `ended`, one author unless told. */
function version(
	seq: number,
	firstSeq: number,
	ended: Date,
	extra: Partial<PageVersion> = {}
): PageVersion {
	return {
		seq,
		first_seq: firstSeq,
		started_at: new Date(ended.getTime() - 60_000).toISOString(),
		ended_at: ended.toISOString(),
		authors: [{ id: 'a', name: 'Ada' }],
		...extra
	};
}

/** Three days of one page: two versions today, one named, and one from yesterday. */
function fixture(): PageVersion[] {
	const now = new Date();
	const day = (back: number, hour: number): Date =>
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour, 0);
	return [
		version(3, 3, day(0, 14), { name: 'Draft' }),
		version(2, 2, day(0, 9)),
		version(1, 1, day(1, 11))
	];
}

let app: ReturnType<typeof mount> | null = null;
let onClose = vi.fn();

function fakeApi(list: HistoryApi['list']): HistoryApi {
	return { list, get: vi.fn(), setName: vi.fn(), restore: vi.fn() };
}

const panelEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-history-panel]');
const titleEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.hist-title');
const listEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-hist-list]');
const rowEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.hist-item')];
const dayEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.hist-day')];
const headEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-hist-head]');
const olderBtn = (): HTMLButtonElement | null =>
	document.querySelector<HTMLButtonElement>('.hist-older');
const sideText = (): string => document.querySelector<HTMLElement>('.hist-side')?.textContent ?? '';
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
	[...document.querySelectorAll<HTMLButtonElement>('button')].find(
		(one) => one.textContent?.trim() === name
	);
const selectedRow = (): number =>
	rowEls().findIndex((one) => one.getAttribute('aria-selected') === 'true');

async function open(list: HistoryApi['list']): Promise<void> {
	onClose = vi.fn();
	app = mount(HistoryPanel, {
		target: document.body,
		props: { id: 'p1', title: 'Plan', api: fakeApi(list), onClose }
	});
	await expect.poll(() => panelEl() !== null).toBe(true);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('the history panel', () => {
	beforeEach(() => {
		toastStub.mockReset();
	});

	afterEach(async () => {
		if (app !== null) void unmount(app);
		app = null;
		await wait(250); // the closing, so no half-removed dialog rides into the next test
	});

	it('opens on the newest version', async () => {
		// Catches: the list asked twice; the tag on every row; nothing selected on open.
		const vs = fixture();
		const list = vi.fn().mockResolvedValue({ versions: vs });
		await open(list);
		expect(list).toHaveBeenCalledTimes(1);
		expect(list.mock.calls[0]?.[0]).toEqual({ id: 'p1' });
		expect(titleEl()?.textContent?.trim()).toBe('Version history — Plan');
		await expect.poll(() => document.activeElement === listEl()).toBe(true);
		expect(dayEls().map((one) => one.textContent)).toEqual([
			m.history_today(),
			m.history_yesterday()
		]);
		expect(rowEls().map((one) => one.dataset.seq)).toEqual(['3', '2', '1']);
		const tags = document.querySelectorAll('.hist-current');
		expect(tags).toHaveLength(1);
		expect(rowEls()[0]?.contains(tags[0] ?? null)).toBe(true);
		expect(rowEls()[0]?.textContent).toContain(m.history_current());
		expect(selectedRow()).toBe(0);
		expect(rowEls()[0]?.getAttribute('aria-selected')).toBe('true');
		// The header shows the chosen row's lines (the panel's `now` is moments from this one).
		const head = headLines(vs[0]!, vs, new Date(), 'en');
		expect(headEl()?.querySelector('b')?.textContent).toBe(head.main);
		expect(headEl()?.querySelector('small')?.textContent).toBe(head.sub);
	});

	it('moves the selection by key, and only the keys select', async () => {
		// Catches: no wrap; hover selecting; the active descendant not moved.
		const list = vi.fn().mockResolvedValue({ versions: fixture() });
		await open(list);
		await expect.poll(() => document.activeElement === listEl()).toBe(true);
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(() => selectedRow()).toBe(1);
		expect(listEl()?.getAttribute('aria-activedescendant')).toBe(rowEls()[1]?.id);
		// The header followed: its first line is row 1's stamp.
		expect(headEl()?.querySelector('b')?.textContent).toBe(
			versionStamp(dated(2), new Date(), 'en')
		);
		await userEvent.keyboard('{ArrowUp}{ArrowUp}'); // row 1 -> row 0 -> wraps to the last
		await expect.poll(() => selectedRow()).toBe(2);
		await userEvent.keyboard('{Home}');
		await expect.poll(() => selectedRow()).toBe(0);
		await userEvent.keyboard('{End}');
		await expect.poll(() => selectedRow()).toBe(2);
		await userEvent.hover(rowEls()[0]!); // a hover says nothing; it would load a version per row crossed
		await wait(50);
		expect(selectedRow()).toBe(2);
		expect(rowEls()[0]?.getAttribute('aria-selected')).toBe('false');
		await userEvent.click(rowEls()[0]!);
		await expect.poll(() => selectedRow()).toBe(0);
	});

	it('pages the older versions with next', async () => {
		// Catches: `before` sent as the last row's `seq`; the list replaced instead of appended; a
		// failure clearing the list.
		const now = new Date();
		const day = (back: number, hour: number): Date =>
			new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour, 0);
		const first: PageVersion[] = [version(10, 10, day(0, 14)), version(9, 9, day(0, 9))];
		const older: PageVersion[] = [version(8, 8, day(1, 12)), version(7, 7, day(1, 8))];
		const list = vi.fn(async (input: { id: string; before?: number | null }) => {
			return input.before === undefined
				? ({ versions: first, next: 40 } satisfies PageVersions)
				: { versions: older };
		});
		await open(list);
		await expect.poll(() => olderBtn() !== null).toBe(true);
		expect(olderBtn()?.textContent?.trim()).toBe(m.history_load_older());
		await userEvent.click(olderBtn()!);
		await expect.poll(() => rowEls()).toHaveLength(4);
		expect(list.mock.calls[1]?.[0]).toEqual({ id: 'p1', before: 40 });
		expect(rowEls().map((one) => one.dataset.seq)).toEqual(['10', '9', '8', '7']);
		expect(rowEls()[2]?.id.endsWith('-v2')).toBe(true); // indexes continue after the first page
		expect(olderBtn()).toBeNull(); // the answer's `next` is absent
	});

	it('keeps the list when an older page fails', async () => {
		// Catches: a failed older page wiping the loaded rows.
		const first = fixture();
		const list = vi
			.fn()
			.mockResolvedValueOnce({ versions: first, next: 40 })
			.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await open(list);
		await expect.poll(() => olderBtn() !== null).toBe(true);
		await userEvent.click(olderBtn()!);
		await expect.poll(() => toastStub.mock.calls.length).toBe(1);
		expect(toastStub.mock.calls[0]?.[0]).toBe(m.history_load_failed());
		expect(rowEls().map((one) => one.dataset.seq)).toEqual(['3', '2', '1']);
	});

	it('shows the loading, failed and empty states', async () => {
		// Catches: no retry; the empty text shown while loading.
		let settle!: (answer: Promise<PageVersions>) => void;
		const pending = new Promise<PageVersions>((resolve) => {
			settle = resolve;
		});
		const list = vi.fn().mockReturnValue(pending);
		await open(list);
		expect(sideText()).toContain(m.history_loading());
		expect(sideText()).not.toContain(m.history_empty());
		settle(Promise.reject(new TypeError('Failed to fetch')));
		await expect.poll(() => sideText()).toContain(m.history_load_failed());
		const retry = buttonNamed(m.history_retry());
		expect(retry).not.toBeUndefined();
		list.mockImplementation(() => Promise.resolve({ versions: fixture() }));
		await userEvent.click(retry!);
		await expect.poll(() => rowEls()).toHaveLength(3);

		if (app !== null) void unmount(app);
		app = null;
		await wait(250);
		const empty = vi.fn().mockResolvedValue({ versions: [] });
		await open(empty);
		await expect.poll(() => sideText()).toContain(m.history_empty());
		expect(headEl()).toBeNull();
	});

	it('shows the selected version read-only, fetched once the selection settles', async () => {
		// Catches: the preview not keyed by the selection; every row crossed fetched.
		const now = new Date();
		const day = (back: number, hour: number): Date =>
			new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour, 0);
		const vs = [
			version(4, 4, day(0, 14)),
			version(3, 3, day(0, 12)),
			version(2, 2, day(0, 10)),
			version(1, 1, day(1, 11))
		];
		const list = vi.fn().mockResolvedValue({ versions: vs });
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: versionUpdate('V' + input.seq)
		}));
		onClose = vi.fn();
		app = mount(HistoryPanel, {
			target: document.body,
			props: { id: 'p1', title: 'Plan', api: { list, get, setName: vi.fn(), restore: vi.fn() }, onClose }
		});
		await expect.poll(() => panelEl() !== null).toBe(true);
		const prev = (): HTMLElement | null => document.querySelector<HTMLElement>('.hist-prev');
		const prevTitle = (): string | undefined =>
			prev()?.querySelector<HTMLElement>('[data-edit="title"]')?.textContent ?? undefined;
		const fetchedSeqs = (): number[] => get.mock.calls.map((call) => (call[0] as { seq: number }).seq);

		// The newest row's version arrives after the settle and is drawn read-only in the preview box.
		expect(get).not.toHaveBeenCalled();
		await expect.poll(() => prevTitle()).toBe('V4');
		expect(get.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 4 });
		expect(prev()?.querySelector('[data-edit="title"]')?.getAttribute('contenteditable')).toBe('false');
		expect(prev()?.querySelector('.blk')).not.toBeNull();
		expect(get).toHaveBeenCalledTimes(1);

		// The selection moves: the new row's version comes after a settle of its own.
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(() => selectedRow()).toBe(1);
		await expect.poll(() => prevTitle()).toBe('V3');

		// Rows crossed inside one settle are never fetched: only the last row reached is.
		await userEvent.keyboard('{ArrowDown}{ArrowDown}');
		await expect.poll(() => selectedRow()).toBe(3);
		await expect.poll(() => prevTitle()).toBe('V1');
		await wait(250);
		expect(fetchedSeqs().filter((seq) => seq === 2)).toHaveLength(0);
	});

	it('closes by Escape and by the button, calling onClose once', async () => {
		// Catches: `onClose` called on open, or twice.
		const list = vi.fn().mockResolvedValue({ versions: fixture() });
		await open(list);
		await expect.poll(() => document.activeElement === listEl()).toBe(true);
		expect(onClose).not.toHaveBeenCalled();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => panelEl()).toBeNull();
		await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
		await wait(350);
		expect(onClose).toHaveBeenCalledTimes(1);

		if (app !== null) void unmount(app);
		app = null;
		await wait(250);
		await open(list);
		const close = document.querySelector('.hist-x');
		expect(close).not.toBeNull();
		await userEvent.click(close!);
		await expect.poll(() => panelEl()).toBeNull();
		await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
		await wait(350);
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});

/** A version's update, base64 as `get` sends it: a page titled `title` with one paragraph. */
function versionUpdate(title: string): string {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	model.setTitle(title);
	model.insert({}, [{ type: 'p', html: 'Before', indent: 0 }]);
	const state = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	let raw = '';
	for (const byte of state) raw += String.fromCharCode(byte);
	return btoa(raw);
}

/** The `ended_at` of the fixture's version with this `seq`, in the local zone. */
function dated(seq: number): string {
	const now = new Date();
	const day = (back: number, hour: number): Date =>
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour, 0);
	const at: Record<number, Date> = { 1: day(1, 11), 2: day(0, 9), 3: day(0, 14) };
	return (at[seq] ?? day(0, 0)).toISOString();
}
