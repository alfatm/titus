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
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from '#lib/editor/PageEditor.svelte';
import { PageModel } from '#lib/editor/model/page';
import { PageUndo } from '#lib/editor/model/undo';
import type { PageVersion, PageVersions } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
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
		// The title as the version reads: the characters its base had and it removed (`del`, D-024's
		// marks) are shown beside it, but are not its text.
		const prevTitle = (): string | undefined => {
			const title = prev()?.querySelector<HTMLElement>('[data-edit="title"]');
			if (title === null || title === undefined) return undefined;
			const copy = title.cloneNode(true) as HTMLElement;
			for (const gone of Array.from(copy.querySelectorAll('del'))) gone.remove();
			return copy.textContent ?? undefined;
		};
		const fetchedSeqs = (): number[] => get.mock.calls.map((call) => (call[0] as { seq: number }).seq);

		// The newest row's version arrives after the settle and is drawn read-only in the preview box:
		// its read and its base's (edit 3), two calls.
		expect(get).not.toHaveBeenCalled();
		await expect.poll(() => prevTitle()).toBe('V4');
		expect(get.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 4 });
		expect(prev()?.querySelector('[data-edit="title"]')?.getAttribute('contenteditable')).toBe('false');
		expect(prev()?.querySelector('.blk')).not.toBeNull();
		expect(get).toHaveBeenCalledTimes(2);

		// The selection moves: the new row's version comes after a settle of its own.
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(() => selectedRow()).toBe(1);
		await expect.poll(() => prevTitle()).toBe('V3');

		// Rows crossed inside one settle are never fetched: only the last row reached is. Edit 2 was
		// read once, as row 1's base — row 2's own version never is.
		await userEvent.keyboard('{ArrowDown}{ArrowDown}');
		await expect.poll(() => selectedRow()).toBe(3);
		await expect.poll(() => prevTitle()).toBe('V1');
		await wait(250);
		expect(fetchedSeqs().filter((seq) => seq === 2)).toHaveLength(1);
	});

	it('reads each chosen version with the edit before its version', async () => {
		// Catches: the base taken from the wrong neighbour (the newer row).
		const now = new Date();
		const day = (back: number, hour: number): Date =>
			new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour, 0);
		const vs = [version(12, 5, day(0, 10)), version(1, 1, day(1, 8))];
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
		const fetchedSeqs = (): number[] => get.mock.calls.map((call) => (call[0] as { seq: number }).seq);
		// Row 0: a version starting at edit 5 — the version before it closed at edit 4.
		await expect.poll(() => fetchedSeqs()).toEqual([12, 4]);
		await userEvent.click(rowEls()[1]!);
		await expect.poll(() => selectedRow()).toBe(1);
		await expect.poll(() => fetchedSeqs()).toEqual([12, 4, 1]);
		await wait(250);
		expect(fetchedSeqs()).toEqual([12, 4, 1]); // the page's first version reads alone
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

describe('naming and restoring', () => {
	beforeEach(() => {
		toastStub.mockReset();
	});

	afterEach(async () => {
		if (app !== null) void unmount(app);
		app = null;
		await wait(250); // the closing, so no half-removed dialog rides into the next test
	});

	const nameField = (): HTMLInputElement | null =>
		document.querySelector<HTMLInputElement>('[data-hist-name]');
	const nameBtn = (): HTMLButtonElement | null =>
		document.querySelector<HTMLButtonElement>('[data-hist-name-btn]');
	const restoreBtn = (): HTMLButtonElement | null =>
		document.querySelector<HTMLButtonElement>('[data-hist-restore]');
	const nameNowBtn = (): HTMLButtonElement | null =>
		document.querySelector<HTMLButtonElement>('[data-hist-name-now]');
	const blockedNote = (): HTMLElement | null =>
		document.querySelector<HTMLElement>('[data-hist-blocked]');
	const confirmEl = (): HTMLElement | null =>
		document.querySelector<HTMLElement>('[data-hist-confirm]');

	/** Three plain versions — none named, so the field prefills stamps and every name is a change. */
	function plainFixture(): PageVersion[] {
		const now = new Date();
		const day = (back: number, hour: number): Date =>
			new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour, 0);
		return [version(3, 3, day(0, 14)), version(2, 2, day(0, 9)), version(1, 1, day(1, 11))];
	}

	/** The panel with every call a spy; `get` answers any seq, the way H11c's test has it. */
	async function openWrites(
		versions: PageVersion[],
		props: { blocked?: string | null; restoreLocked?: boolean; nameOnOpen?: boolean; saved?: () => Promise<boolean> } = {}
	): Promise<{ setName: ReturnType<typeof vi.fn>; restore: ReturnType<typeof vi.fn> }> {
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: versionUpdate('V' + input.seq)
		}));
		const setName = vi.fn();
		const restore = vi.fn();
		const list = vi.fn().mockResolvedValue({ versions });
		onClose = vi.fn();
		app = mount(HistoryPanel, {
			target: document.body,
			props: { id: 'p1', title: 'Plan', api: { list, get, setName, restore }, onClose, ...props }
		});
		await expect.poll(() => panelEl() !== null).toBe(true);
		await expect.poll(() => rowEls().length).toBe(versions.length);
		return { setName, restore };
	}

	it('names the chosen version on Enter and updates its row', async () => {
		// Catches: the row matched by `seq` (it would not update); the field left open.
		const vs = plainFixture();
		const { setName } = await openWrites(vs);
		await userEvent.click(rowEls()[1]!);
		await expect.poll(() => selectedRow()).toBe(1);
		expect(nameBtn()?.textContent?.trim()).toBe('Name version');
		await userEvent.click(nameBtn()!);
		await expect.poll(() => document.activeElement === nameField()).toBe(true);
		expect(nameField()?.value).toBe(versionStamp(vs[1]!.ended_at, new Date(), 'en'));
		// The answer names the row with a bigger `seq`: the list's row was loaded at the older one.
		setName.mockResolvedValue(version(5, 2, new Date(vs[1]!.ended_at), { name: 'Draft' }));
		await userEvent.clear(nameField()!);
		await userEvent.type(nameField()!, 'Draft');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => setName.mock.calls.length).toBe(1);
		expect(setName.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 2, name: 'Draft' });
		await expect.poll(() => nameField()).toBeNull();
		expect(rowEls()[1]?.textContent).toContain('Draft');
		expect(rowEls().map((one) => one.dataset.seq)).toEqual(['3', '5', '1']);
		expect(nameBtn()?.textContent?.trim()).toBe('Rename');
		expect(toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_named({ name: 'Draft' }));
	});

	it('clears a name, and calls nothing for nothing', async () => {
		// Catches: `name: ''` sent; a call for nothing.
		const vs = plainFixture();
		const { setName } = await openWrites(vs);
		// An unnamed row whose field was emptied says nothing.
		await userEvent.click(nameBtn()!);
		await expect.poll(() => nameField() !== null).toBe(true);
		await userEvent.clear(nameField()!);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => nameField()).toBeNull();
		expect(setName).not.toHaveBeenCalled();
		// A named row: the same name, Enter, nothing.
		setName.mockResolvedValue(version(3, 3, new Date(vs[0]!.ended_at), { name: 'Draft' }));
		await userEvent.click(nameBtn()!); // row 0, unnamed: the field opens on its stamp
		await userEvent.clear(nameField()!);
		await userEvent.type(nameField()!, 'Draft');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => setName.mock.calls.length).toBe(1);
		setName.mockResolvedValue(version(3, 3, new Date(vs[0]!.ended_at)));
		await userEvent.click(nameBtn()!); // now named: *Rename* opens with *Draft* in it
		await expect.poll(() => nameField()?.value).toBe('Draft');
		await userEvent.keyboard('{Enter}'); // unchanged
		await expect.poll(() => nameField()).toBeNull();
		expect(setName.mock.calls.length).toBe(1);
		// A named row emptied clears the name — with no `name` key at all.
		setName.mockResolvedValue(version(3, 3, new Date(vs[0]!.ended_at), { name: 'Draft' }));
		await userEvent.click(nameBtn()!);
		await expect.poll(() => nameField()?.value).toBe('Draft');
		setName.mockResolvedValue(version(3, 3, new Date(vs[0]!.ended_at)));
		await userEvent.clear(nameField()!);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => setName.mock.calls.length).toBe(2);
		expect(setName.mock.calls[1]?.[0]).toEqual({ id: 'p1', seq: 3 });
		expect(toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_name_cleared());
		await expect.poll(() => nameField()).toBeNull();
	});

	it('closes the name field on Escape, and on a selection, never the panel', async () => {
		// Catches: Escape closing the panel.
		const vs = plainFixture();
		await openWrites(vs);
		await userEvent.click(rowEls()[1]!);
		await userEvent.click(nameBtn()!);
		await expect.poll(() => nameField() !== null).toBe(true);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => nameField()).toBeNull();
		expect(panelEl()).not.toBeNull();
		expect(onClose).not.toHaveBeenCalled();
		await expect.poll(() => document.activeElement === listEl()).toBe(true);
		// Another row's row chosen while the field is open: the field goes, the panel stays.
		await userEvent.click(nameBtn()!);
		await expect.poll(() => nameField() !== null).toBe(true);
		await userEvent.click(rowEls()[2]!);
		await expect.poll(() => nameField()).toBeNull();
		expect(panelEl()).not.toBeNull();
		expect(onClose).not.toHaveBeenCalled();
		expect(selectedRow()).toBe(2);
	});

	it('carries a refusal: a long name keeps the field, the trash closes writes', async () => {
		// Catches: `page_trashed` handled as a plain failure (the panel would keep offering writes).
		const vs = plainFixture();
		const tooLong = await openWrites(vs);
		tooLong.setName.mockRejectedValue(
			new RpcError(200, [{ code: 'version_name_too_long', message: 'too long' }])
		);
		await userEvent.click(nameBtn()!);
		await userEvent.clear(nameField()!);
		await userEvent.type(nameField()!, 'x');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_name_too_long());
		expect(nameField()).not.toBeNull();

		if (app !== null) void unmount(app);
		app = null;
		await wait(250);
		const trashed = await openWrites(vs);
		trashed.setName.mockRejectedValue(new RpcError(200, [{ code: 'page_trashed', message: 'gone' }]));
		await userEvent.click(rowEls()[2]!); // an older row, so the restore button is up too
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		await userEvent.click(nameBtn()!);
		await userEvent.clear(nameField()!);
		await userEvent.type(nameField()!, 'x');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_blocked_trashed());
		await expect.poll(() => blockedNote()?.textContent?.trim()).toBe(m.history_blocked_trashed());
		expect(nameBtn()?.disabled).toBe(true);
		expect(restoreBtn()?.disabled).toBe(true);
		expect(nameNowBtn()?.disabled).toBe(true);
		expect(panelEl()).not.toBeNull();
	});

	it('asks before a restore, and only the answer restores', async () => {
		// Catches: no confirmation; the newest offered; Escape closing both dialogs.
		const vs = plainFixture();
		const { restore } = await openWrites(vs);
		expect(restoreBtn()).toBeNull(); // the newest row is the page as it stands
		await userEvent.click(rowEls()[2]!);
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		await userEvent.click(restoreBtn()!);
		await expect.poll(() => confirmEl() !== null).toBe(true);
		expect(confirmEl()?.textContent).toContain(versionStamp(vs[2]!.ended_at, new Date(), 'en'));
		await userEvent.keyboard('{Escape}'); // the answer to the question is not a ride through the panel
		await expect.poll(() => confirmEl()).toBeNull();
		expect(panelEl()).not.toBeNull();
		await userEvent.click(restoreBtn()!);
		await expect.poll(() => confirmEl() !== null).toBe(true);
		await userEvent.click(buttonNamed(m.history_cancel())!);
		await expect.poll(() => confirmEl()).toBeNull();
		expect(restore).not.toHaveBeenCalled();
		await userEvent.click(restoreBtn()!);
		await expect.poll(() => confirmEl() !== null).toBe(true);
		restore.mockResolvedValue({ changed: true });
		await userEvent.click(buttonNamed(m.history_restore_confirm())!);
		await expect.poll(() => restore.mock.calls.length).toBe(1);
		expect(restore.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 1 });
		await expect.poll(() => panelEl()).toBeNull();
		await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
		expect(toastStub.mock.calls.at(-1)?.[0]).toBe(
			m.history_restored({ when: versionStamp(vs[2]!.ended_at, new Date(), 'en') })
		);
	});

	it('leaves the panel as it was on a no-op and on a failure', async () => {
		// Catches: closing on a no-op; the button left disabled.
		const vs = plainFixture();
		const { restore } = await openWrites(vs);
		await userEvent.click(rowEls()[1]!);
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		await userEvent.click(restoreBtn()!);
		await expect.poll(() => confirmEl() !== null).toBe(true);
		restore.mockResolvedValue({ changed: false });
		await userEvent.click(buttonNamed(m.history_restore_confirm())!);
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_restore_same());
		expect(panelEl()).not.toBeNull();
		expect(onClose).not.toHaveBeenCalled();
		restore.mockRejectedValue(new TypeError('Failed to fetch'));
		await userEvent.click(restoreBtn()!);
		await expect.poll(() => confirmEl() !== null).toBe(true);
		await userEvent.click(buttonNamed(m.history_restore_confirm())!);
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_restore_failed());
		expect(panelEl()).not.toBeNull();
		await expect.poll(() => restoreBtn()?.disabled).toBe(false);
	});

	it('says why naming and restoring are off', async () => {
		// Catches: `blocked` ignored.
		const vs = plainFixture();
		await openWrites(vs, { blocked: 'Offline.' });
		await expect.poll(() => blockedNote()?.textContent?.trim()).toBe('Offline.');
		expect(nameBtn()?.disabled).toBe(true);
		expect(nameNowBtn()?.disabled).toBe(true);
		await userEvent.click(rowEls()[1]!);
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		expect(restoreBtn()?.disabled).toBe(true);
		await userEvent.keyboard('{Control>}{Alt>}s{/Alt}{/Control}');
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe('Offline.');
		expect(nameField()).toBeNull();
	});

	it('keeps the restore off on a locked page, its title saying to unlock first, and naming on', async () => {
		// Catches: the lock ignored (a version restored over a page locked against accidents), the reason left unsaid,
		// or naming stopped with it.
		const vs = plainFixture();
		await openWrites(vs, { restoreLocked: true });
		expect(nameBtn()?.disabled).toBe(false);
		await userEvent.click(rowEls()[1]!);
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		expect(restoreBtn()?.disabled).toBe(true);
		expect(restoreBtn()?.title).toBe(m.history_restore_locked());
	});

	it('gives the list the focus a saved name leaves, and leaves the page edit alone', async () => {
		// Catches: `editing = false` instead of `closeNameField()` (focus falls to `<body>` under the
		// panel, and the next chord rides the live page); the editor's open-modal check dropped.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.insert({}, [{ type: 'p', html: 'Body', indent: 0 }]);
		const undo = new PageUndo(model);
		const pageEl = document.createElement('div');
		document.body.append(pageEl);
		const edApp = mount(PageEditor, { target: pageEl, props: { model, undo, pageId: 'p1' } });
		const blocks = model.blocks().length;
		const vs = plainFixture();
		const setName = vi
			.fn()
			.mockResolvedValue(version(3, 3, new Date(vs[0]!.ended_at), { name: 'Draft' }));
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: versionUpdate('V' + input.seq)
		}));
		onClose = vi.fn();
		app = mount(HistoryPanel, {
			target: document.body,
			props: {
				id: 'p1',
				title: 'Plan',
				api: { list: vi.fn().mockResolvedValue({ versions: vs }), get, setName, restore: vi.fn() },
				onClose
			}
		});
		await expect.poll(() => panelEl() !== null).toBe(true);
		await expect.poll(() => rowEls().length).toBe(3);
		await userEvent.click(nameBtn()!);
		await expect.poll(() => nameField() !== null).toBe(true);
		await userEvent.clear(nameField()!);
		await userEvent.type(nameField()!, 'Draft');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => setName.mock.calls.length).toBe(1);
		await expect.poll(() => nameField()).toBeNull();
		const list = listEl();
		expect(list).not.toBeNull();
		expect(list?.contains(document.activeElement)).toBe(true);
		// Ctrl+Z with the panel standing leaves the live page's one edit alone.
		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'z', ctrlKey: true })
		);
		await tick();
		expect(model.blocks()).toHaveLength(blocks);
		void unmount(edApp);
		undo.destroy();
		doc.destroy();
		pageEl.remove();
	});

	it('with writes blocked and no versions, Ctrl+Alt+S says why naming is off first', async () => {
		// Catches: the empty list checked before the block (*Nothing to name yet* told over an offline page).
		await openWrites([], { blocked: 'Offline.' });
		await expect.poll(() => blockedNote()?.textContent?.trim()).toBe('Offline.');
		listEl()?.focus();
		await userEvent.keyboard('{Control>}{Alt>}s{/Alt}{/Control}');
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe('Offline.');
		expect(toastStub.mock.calls.map((call) => call[0])).not.toContain(m.history_nothing_to_name());
	});

	it('*Name current version* reads the newest page again and names the version newest then', async () => {
		// Catches: row 0 of the list loaded at open named (a pause closed it since: an older version named
		// as the current one); the older pages dropped though they still join on, or kept with a stale cursor;
		// a failed read naming anyway or saying nothing.
		const now = new Date();
		const at = (hour: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0);
		const [v1, v2, v3, v4] = [version(1, 1, at(8)), version(2, 2, at(9)), version(3, 3, at(10)), version(4, 4, at(11))];
		const list = vi
			.fn()
			.mockResolvedValueOnce({ versions: [v3, v2], next: 2 })
			.mockResolvedValueOnce({ versions: [v1] })
			.mockResolvedValueOnce({ versions: [v4, v3], next: 3 })
			.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		const get = vi.fn(async (input: { id: string; seq: number }) => ({ seq: input.seq, update: versionUpdate('V' + input.seq) }));
		const setName = vi.fn();
		onClose = vi.fn();
		app = mount(HistoryPanel, {
			target: document.body,
			props: { id: 'p1', title: 'Plan', api: { list, get, setName, restore: vi.fn() }, onClose }
		});
		await expect.poll(() => rowEls().length).toBe(2);
		await userEvent.click(olderBtn()!);
		await expect.poll(() => rowEls().map((one) => one.dataset.seq)).toEqual(['3', '2', '1']);
		await userEvent.click(nameNowBtn()!);
		await expect.poll(() => nameField() !== null).toBe(true);
		expect(list.mock.calls[2]?.[0]).toEqual({ id: 'p1' });
		expect(rowEls().map((one) => one.dataset.seq)).toEqual(['4', '3', '2', '1']);
		expect(olderBtn()).toBeNull();
		expect(selectedRow()).toBe(0);
		expect(nameField()?.value).toBe(versionStamp(v4.ended_at, new Date(), 'en'));
		// A failed read says so and names nothing.
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => nameField()).toBeNull();
		await userEvent.click(nameNowBtn()!);
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_load_failed());
		expect(nameField()).toBeNull();
		expect(rowEls().map((one) => one.dataset.seq)).toEqual(['4', '3', '2', '1']);
		expect(setName).not.toHaveBeenCalled();
	});

	it('a restore waits until this tab\'s edits are stored, and edits that cannot be stored stop it', async () => {
		// Catches: the restore sent while this tab's edits are still on their way (they would merge on top
		// of the version); the button enabled while waiting (a second restore queued); unsaved edits
		// restoring anyway, or stopping it without a word.
		const vs = plainFixture();
		let settle: (stored: boolean) => void = () => {};
		const saved = vi.fn(() => new Promise<boolean>((resolve) => (settle = resolve)));
		const { restore } = await openWrites(vs, { saved });
		restore.mockResolvedValue({ changed: true });
		await userEvent.click(rowEls()[2]!);
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		await userEvent.click(restoreBtn()!);
		await userEvent.click(buttonNamed(m.history_restore_confirm())!);
		await expect.poll(() => saved.mock.calls.length).toBe(1);
		await expect.poll(() => restoreBtn()?.disabled).toBe(true);
		await wait(50);
		expect(restore).not.toHaveBeenCalled();
		settle(false);
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_restore_unsaved());
		expect(restore).not.toHaveBeenCalled();
		await expect.poll(() => restoreBtn()?.disabled).toBe(false);
		// Stored this time: the restore goes.
		await userEvent.click(restoreBtn()!);
		await userEvent.click(buttonNamed(m.history_restore_confirm())!);
		await expect.poll(() => saved.mock.calls.length).toBe(2);
		settle(true);
		await expect.poll(() => restore.mock.calls.length).toBe(1);
		expect(restore.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 1 });
	});

	it('keeps Ctrl+Alt+S silent while the confirmation stands', async () => {
		// Catches: the `confirming` early return dropped (the field opens under the dialog).
		const vs = plainFixture();
		await openWrites(vs);
		await userEvent.click(rowEls()[2]!);
		await expect.poll(() => restoreBtn() !== null).toBe(true);
		await userEvent.click(restoreBtn()!);
		await expect.poll(() => confirmEl() !== null).toBe(true);
		await userEvent.keyboard('{Control>}{Alt>}s{/Alt}{/Control}');
		expect(nameField()).toBeNull();
		expect(confirmEl()).not.toBeNull();
	});

	it('toasts the cleared name when the answer holds none', async () => {
		// Catches: `answer.name ?? name` (the toast would read *Named "Draft"* for a name the server
		// folded to blank and cleared).
		const vs = plainFixture();
		const { setName } = await openWrites(vs);
		setName.mockResolvedValue(version(3, 3, new Date(vs[0]!.ended_at), { name: null }));
		await userEvent.click(nameBtn()!);
		await expect.poll(() => nameField() !== null).toBe(true);
		await userEvent.clear(nameField()!);
		await userEvent.type(nameField()!, 'Draft');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => setName.mock.calls.length).toBe(1);
		expect(toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_name_cleared());
	});

	it('opens on the newest name field when asked', async () => {
		// Catches: the field opened before the list (no version to name); the key ignored in the panel.
		const vs = plainFixture();
		await openWrites(vs, { nameOnOpen: true });
		await expect.poll(() => nameField() !== null).toBe(true);
		expect(selectedRow()).toBe(0);
		expect(nameField()?.value).toBe(versionStamp(vs[0]!.ended_at, new Date(), 'en'));

		if (app !== null) void unmount(app);
		app = null;
		await wait(250);
		await openWrites([], { nameOnOpen: true });
		await expect.poll(() => toastStub.mock.calls.at(-1)?.[0]).toBe(m.history_nothing_to_name());
		expect(nameField()).toBeNull();

		if (app !== null) void unmount(app);
		app = null;
		await wait(250);
		await openWrites(vs);
		await userEvent.click(rowEls()[2]!);
		await expect.poll(() => selectedRow()).toBe(2);
		await userEvent.keyboard('{Control>}{Alt>}s{/Alt}{/Control}');
		await expect.poll(() => nameField() !== null).toBe(true);
		expect(selectedRow()).toBe(0);
	});
});
