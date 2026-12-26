/**
 * The version view in real Chromium (see `vitest.config.ts`): the settle delay before the fetch, the
 * abort and the teardown when the selection is left, and the three states. Plain `mount` with a fake
 * `HistoryApi` whose `get` is a `vi.fn`; real timers, with `vi.waitFor` and `expect.poll` watching
 * them. Each test names the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { mount, unmount } from 'svelte';

import '../../app.css';
import { api } from '#lib/api';
import type { Page, PageVersionDocument } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { DatabaseEdit } from '#lib/database/edit';
import { PageModel } from '#lib/editor/model/page';
import * as m from '#lib/paraglide/messages.js';
import type { HistoryApi } from './history';
import VersionView from './VersionView.svelte';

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

/** The server's base64 of `doc`'s state, as `version/get` sends it. */
function encodeDoc(doc: Y.Doc): string {
	const state = Y.encodeStateAsUpdate(doc);
	let raw = '';
	for (const byte of state) raw += String.fromCharCode(byte);
	return btoa(raw);
}

/** The fixture of the compare tests: one document read twice — the base "Old" with `gone`, the version
 * "New" with `new` after `one`, `two!` and `gone` removed. The document is left for the caller to destroy. */
function diffFixture(): { doc: Y.Doc; base: string; own: string } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	model.setTitle('Old');
	const ids = model.insert(
		{},
		['one', 'gone', 'two'].map((html) => ({ type: 'p' as const, html, indent: 0 }))
	);
	const base = encodeDoc(doc);
	model.setTitle('New');
	model.insert({ after: ids[0] ?? '' }, [{ type: 'p', html: 'new', indent: 0 }]);
	model.setText(ids[2] ?? '', 'two!');
	model.remove([ids[1] ?? '']);
	return { doc, base, own: encodeDoc(doc) };
}

function fakeApi(get: HistoryApi['get']): HistoryApi {
	return { list: vi.fn(), get, setName: vi.fn(), restore: vi.fn() };
}

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;

/** Mounts the view, unmounting (and not just dropping) whatever the previous open left behind. */
function openView(get: HistoryApi['get'], seq = 7, base: number | null = null): void {
	closeView();
	container = document.createElement('div');
	document.body.append(container);
	app = mount(VersionView, { target: container, props: { id: 'p1', seq, base, api: fakeApi(get) } });
}

function closeView(): void {
	if (app !== null) void unmount(app);
	app = null;
	container?.remove();
	container = null;
}

afterEach(() => {
	closeView();
});

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const box = (): HTMLElement | null => container?.querySelector<HTMLElement>('[data-version-view]') ?? null;
const boxText = (): string => box()?.textContent ?? '';
const titleEl = (): HTMLElement | null => container?.querySelector<HTMLElement>('[data-edit="title"]') ?? null;
const editorEl = (): Element | null => container?.querySelector('.page') ?? null;
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
	container === null
		? undefined
		: [...container.querySelectorAll<HTMLButtonElement>('button')].find(
				(one) => one.textContent?.trim() === name
			);

describe('the version view', () => {
	it('waits for the selection to settle, then draws the version read-only', async () => {
		// Catches: no settle delay; the editor drawn editable.
		const get = vi.fn().mockResolvedValue({ seq: 7, update: versionUpdate('Old') } satisfies PageVersionDocument);
		openView(get);
		expect(boxText()).toContain(m.history_loading());
		expect(get).not.toHaveBeenCalled();
		await wait(100);
		expect(get).not.toHaveBeenCalled();
		await expect.poll(() => get.mock.calls.length).toBe(1);
		expect(get.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 7 });
		expect(get.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
		await expect.poll(() => editorEl() !== null).toBe(true);
		await expect.poll(() => titleEl()?.textContent).toBe('Old');
		expect(box()?.contains(titleEl())).toBe(true);
		expect(titleEl()?.getAttribute('contenteditable')).toBe('false');
		expect(boxText()).toContain('Before');
		await wait(250);
		expect(get).toHaveBeenCalledTimes(1); // one settled selection, one fetch
	});

	it('leaving the selection clears the timer and aborts the fetch', async () => {
		// Catches: the timer not cleared; the fetch not aborted.
		const get = vi.fn().mockResolvedValue({ seq: 7, update: versionUpdate('Old') } satisfies PageVersionDocument);
		openView(get);
		await wait(50); // inside the settle
		closeView();
		await wait(250);
		expect(get).not.toHaveBeenCalled();

		let signal: AbortSignal | undefined;
		let settle!: (answer: PageVersionDocument) => void;
		const pendingGet = vi.fn((_input: unknown, options?: { signal?: AbortSignal }) => {
			signal = options?.signal;
			return new Promise<PageVersionDocument>((resolve) => {
				settle = resolve;
			});
		});
		openView(pendingGet);
		await expect.poll(() => signal !== undefined).toBe(true);
		if (app !== null) void unmount(app); // the container stays, so a late render could still be seen
		app = null;
		expect(signal?.aborted).toBe(true);
		settle({ seq: 7, update: versionUpdate('Old') });
		await wait(250);
		expect(container?.querySelector('.page')).toBeNull(); // a late answer renders into nothing
	});

	it('a failed fetch or an undecodable answer shows the failure, and Try again fetches at once', async () => {
		// Catches: a failure left on *Loading…*; a retry waiting out the settle again.
		const get = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'));
		openView(get);
		await expect.poll(() => boxText()).toContain(m.history_version_failed());
		expect(boxText()).not.toContain(m.history_loading());
		const retry = buttonNamed(m.history_retry());
		expect(retry).not.toBeUndefined();
		get.mockResolvedValueOnce({ seq: 7, update: versionUpdate('Old') } satisfies PageVersionDocument);
		await userEvent.click(retry!);
		expect(get).toHaveBeenCalledTimes(2); // at once: no settle wait on a deliberate retry
		await expect.poll(() => titleEl()?.textContent).toBe('Old');

		openView(vi.fn().mockResolvedValue({ seq: 7, update: 'not base64!' } satisfies PageVersionDocument));
		await expect.poll(() => boxText()).toContain(m.history_version_failed());
	});

	it('shows what the version changed against its base: two reads, the legend and the marks — and off switches them off', async () => {
		// Catches: the base not read; a rebuild fetching again; marks left after switching off.
		const { base, own, doc } = diffFixture();
		const get = vi.fn(async (_input: { id: string; seq: number }, _options?: { signal?: AbortSignal }) => ({
			seq: _input.seq,
			update: _input.seq === 7 ? own : base
		}));
		openView(get, 7, 6);
		container?.classList.add('hist-prev');
		await expect.poll(() => get.mock.calls.length).toBe(2);
		doc.destroy();
		expect(get.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 7 });
		expect(get.mock.calls[1]?.[0]).toEqual({ id: 'p1', seq: 6 });
		expect(get.mock.calls[1]?.[1]?.signal).toBe(get.mock.calls[0]?.[1]?.signal);
		const check = container?.querySelector<HTMLInputElement>('[data-hist-diff]') ?? null;
		expect(check?.checked).toBe(true);
		expect(boxText()).toContain(m.history_diff_add_n({ n: 1 }));
		expect(boxText()).toContain(m.history_diff_del_n({ n: 1 }));
		expect(boxText()).toContain(m.history_diff_chg_n({ n: 1 }));
		expect(boxText()).toContain('compared with the version before');
		const gone = container?.querySelector<HTMLElement>('.blk.d-del .txt') ?? null;
		expect(gone).not.toBeNull();
		expect(getComputedStyle(gone!).textDecorationLine).toBe('line-through');
		// Off: the version reads alone — rebuilt from the kept answers, no new fetch.
		await userEvent.click(check!);
		await expect.poll(() => container?.querySelector('[data-hist-legend]')).toBeNull();
		expect(container?.querySelectorAll('.blk.d-add, .blk.d-del, .blk.d-chg')).toHaveLength(0);
		expect(boxText()).not.toContain('gone');
		expect(get).toHaveBeenCalledTimes(2);
		// On again: the marks back.
		await userEvent.click(check!);
		await expect.poll(() => container?.querySelector('[data-hist-legend]')).not.toBeNull();
		expect(container?.querySelectorAll('.blk.d-add')).toHaveLength(1);
		expect(get).toHaveBeenCalledTimes(2);
	});

	describe('what other pages are called', () => {
		const treeKey = api.pagesservice.tree.queryKey();
		const treePage = (id: string, title: string, parent: string | null = null): Page => ({
			id, parent_id: parent, position: id, title, icon: null, template: false, database: false,
			created_by: { id: 'm1', name: 'Ada' }, edited_by: { id: 'm1', name: 'Ada' },
			created_at: '2026-12-17T08:00:00.000Z', edited_at: '2026-12-17T08:00:00.000Z'
		});
		const setTree = (planTitle: string): void => {
			queryClient.setQueryData(treeKey, [treePage('top', 'Top'), treePage('p1', 'Now', 'top'), treePage('plan', planTitle)]);
		};
		const chip = '<a href="#p/plan" data-page="plan">Old plan</a>';

		beforeEach(() => {
			setTree('Plan');
			queryClient.setQueryData(api.membersservice.list.queryKey(), []);
		});
		afterEach(() => {
			queryClient.removeQueries({ queryKey: treeKey });
			queryClient.removeQueries({ queryKey: api.membersservice.list.queryKey() });
		});

		it('a page row, a chip and a breadcrumb show what the tree says now', async () => {
			// Catches: the version's editor given no `ops` (*Loading…* for good, the page alone in the breadcrumb); a cell's
			// chip not repainted in a read-only page.
			const doc = new Y.Doc();
			const model = new PageModel(doc);
			model.setTitle('Then');
			model.insert({}, [
				{ type: 'page', indent: 0, page: 'plan' },
				{ type: 'breadcrumb', indent: 0 },
				{ type: 'p', indent: 0, html: chip },
				{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: chip }] }] } }
			]);
			const update = encodeDoc(doc);
			doc.destroy();
			openView(vi.fn().mockResolvedValue({ seq: 7, update }));
			await expect.poll(() => container?.querySelector('.plink .label')?.textContent).toBe('Plan');
			const crumbs = [...(container?.querySelectorAll('.bcrumb .ct') ?? [])].map((one) => one.textContent);
			expect(crumbs).toEqual(['Top', 'Then']);
			const chips = (): (string | null)[] =>
				[...(container?.querySelectorAll('a.mention') ?? [])].map((one) => one.textContent);
			expect(chips()).toEqual(['Plan', 'Plan']);
			setTree('Plan B');
			await expect.poll(chips).toEqual(['Plan B', 'Plan B']);
		});

		it('a page renamed since is no change of a compared text', async () => {
			// Catches: a chip in a compared text painted with today's title, which then reads as typed by this version;
			// the marks wiped by a fresh tree answer.
			const doc = new Y.Doc();
			const model = new PageModel(doc);
			const [first = ''] = model.insert({}, [{ type: 'p', indent: 0, html: `See ${chip}` }]);
			const base = encodeDoc(doc);
			model.setText(first, `See ${chip} today`);
			const own = encodeDoc(doc);
			doc.destroy();
			openView(vi.fn(async (input: { id: string; seq: number }) => ({ seq: input.seq, update: input.seq === 7 ? own : base })), 7, 6);
			const text = (): string | undefined => container?.querySelector('.blk .txt')?.innerHTML;
			await expect.poll(() => container?.querySelector('ins.d-ins')?.textContent).toBe(' today');
			expect(container?.querySelectorAll('del.d-del')).toHaveLength(0);
			expect(container?.querySelector('a.mention')?.textContent).toBe('Old plan');
			const drawn = text();
			setTree('Plan B');
			await wait(50);
			expect(text()).toBe(drawn);
		});
	});

	it('switching *Show changes* keeps the preview\'s scroll', async () => {
		// Catches: a redraw on the switch that passes through an empty or loading box (a fetch again, an
		// `await` between dropping the old editor and drawing the new one) — the scroll then falls to the top.
		// The editor's remount itself keeps the place: the box never empties between the two.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('Long');
		const ids = model.insert(
			{},
			Array.from({ length: 80 }, (_, n) => ({ type: 'p' as const, html: `line ${n}`, indent: 0 }))
		);
		const base = encodeDoc(doc);
		model.setText(ids[70] ?? '', 'changed line');
		const own = encodeDoc(doc);
		doc.destroy();
		const get = vi.fn(async (input: { id: string; seq: number }) => ({ seq: input.seq, update: input.seq === 7 ? own : base }));
		closeView();
		container = document.createElement('div');
		container.dataset.histPrev = '';
		container.style.cssText = 'height: 300px; overflow: auto;';
		document.body.append(container);
		app = mount(VersionView, { target: container, props: { id: 'p1', seq: 7, base: 6, api: fakeApi(get) } });
		const scroller = container;
		await expect.poll(() => container?.querySelectorAll('.blk').length ?? 0).toBeGreaterThan(70);
		scroller.scrollTop = 900;
		await expect.poll(() => scroller.scrollTop).toBe(900);
		const toggle = container.querySelector<HTMLInputElement>('[data-hist-diff]');
		if (toggle === null) throw new Error('no Show changes box');
		toggle.click(); // the box's own click: a pointer's would scroll it into view first
		await expect.poll(() => container?.querySelector('[data-hist-legend]') ?? null).toBeNull();
		await wait(50);
		expect(scroller.scrollTop).toBe(900);
		toggle.click(); // the box's own click: a pointer's would scroll it into view first
		await expect.poll(() => container?.querySelector('[data-hist-legend]') !== null).toBe(true);
		await wait(50);
		expect(scroller.scrollTop).toBe(900);
	});

	it('reads the first version alone and an equal base unmarked, and aborts both reads on leaving', async () => {
		// Catches: the first version unmarked; a read left running.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('New');
		model.insert(
			{},
			['one', 'new', 'two!'].map((html) => ({ type: 'p' as const, html, indent: 0 }))
		);
		const update = encodeDoc(doc);
		doc.destroy();
		const alone = vi.fn().mockResolvedValue({ seq: 7, update } satisfies PageVersionDocument);
		openView(alone, 7, null);
		await expect.poll(() => alone.mock.calls.length).toBe(1);
		await expect.poll(() => container?.querySelectorAll('.blk.d-add')).toHaveLength(3);
		expect(boxText()).toContain('everything in it is new');

		const equal = vi.fn().mockResolvedValue({ seq: 6, update } satisfies PageVersionDocument);
		openView(equal, 7, 6);
		await expect.poll(() => boxText()).toContain('no change from the version before');
		await expect.poll(() => container?.querySelectorAll('.blk.d-add')).toHaveLength(0);

		let signal: AbortSignal | undefined;
		const pending = vi.fn((_input: { seq: number }, options?: { signal?: AbortSignal }) => {
			signal = options?.signal;
			return new Promise<PageVersionDocument>(() => {});
		});
		openView(pending, 7, 6);
		await expect.poll(() => pending.mock.calls.length).toBe(2);
		expect(pending.mock.calls[1]?.[1]?.signal).toBe(signal); // both reads share one signal
		if (app !== null) void unmount(app);
		app = null;
		expect(signal?.aborted).toBe(true);
	});

	it('draws the version unmarked when the base fails, and Try again reads both again', async () => {
		// Catches: a failed base drawn as the first version (every block painted as added) — a reader
		// would take the whole page for new.
		const { base, own, doc } = diffFixture();
		const get = vi.fn(async (input: { id: string; seq: number }) => {
			if (input.seq === 6) throw new TypeError('Failed to fetch');
			return { seq: input.seq, update: input.seq === 7 ? own : base };
		});
		openView(get, 7, 6);
		await expect.poll(() => boxText()).toContain(m.history_diff_failed());
		doc.destroy();
		expect(container?.querySelectorAll('.blk.d-add, .blk.d-del, .blk.d-chg')).toHaveLength(0);
		expect(container?.querySelectorAll('.blk')).toHaveLength(3); // the version drawn
		expect(container?.querySelector('[data-hist-legend]')).toBeNull();
		const check = container?.querySelector<HTMLInputElement>('[data-hist-diff]');
		expect(check?.disabled).toBe(true);
		const retry = buttonNamed(m.history_retry());
		expect(retry).not.toBeUndefined();
		get.mockImplementation(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: input.seq === 7 ? own : base
		}));
		await userEvent.click(retry!);
		await expect.poll(() => get.mock.calls.length).toBe(4); // both reads again
		await expect.poll(() => boxText()).toContain('compared with the version before');
	});

	it('keeps a coloured block readable under the mark in both themes', async () => {
		// Catches: an opaque ground covering the block's colour; a mark that changes the text colour;
		// offidia's 0.7 fade.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		model.insert(
			{},
			['same', 'coloured'].map((html) => ({ type: 'p' as const, html, indent: 0, color: 'red_bg' }))
		);
		const base = encodeDoc(doc);
		model.insert({}, [{ type: 'p', html: 'fresh', indent: 0, color: 'red_bg' }]);
		const own = encodeDoc(doc);
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: input.seq === 7 ? own : base
		}));
		for (const theme of [undefined, 'dark']) {
			if (theme === undefined) delete document.documentElement.dataset.theme;
			else document.documentElement.dataset.theme = theme;
			openView(get, 7, 6);
			container?.classList.add('hist-prev');
			await expect.poll(() => container?.querySelectorAll('.blk.d-add')).toHaveLength(1);
			const marked = container?.querySelector<HTMLElement>('.blk.d-add') ?? null;
			const plain = container?.querySelector<HTMLElement>('.blk[data-bg]:not(.d-add)') ?? null;
			expect(marked).not.toBeNull();
			expect(plain).not.toBeNull();
			if (marked === null || plain === null) continue;
			// The block keeps its own ground: the mark's layer sits over it, see-through.
			expect(getComputedStyle(marked, '::before').backgroundColor).toBe(
				getComputedStyle(plain, '::before').backgroundColor
			);
			const after = getComputedStyle(marked, '::after').backgroundColor;
			const alpha = Number(after.slice(after.indexOf('/') + 1).replace(')', ''));
			expect(alpha).toBeLessThan(1);
			expect(getComputedStyle(marked.querySelector('.txt')!).color).toBe(
				getComputedStyle(plain.querySelector('.txt')!).color
			);
		}
		delete document.documentElement.dataset.theme;
		doc.destroy();
	});

	it('marks the changed characters with an underline and a line through, readable in both themes, and off switches them off', async () => {
		// Catches: a mark carried by colour alone; a mark that changes the text colour or hides what is
		// under it; marks left when switched off.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('Old');
		const ids = model.insert(
			{},
			['one', 'gone', 'two', 'three'].map((html) => ({ type: 'p' as const, html, indent: 0 }))
		);
		const base = encodeDoc(doc);
		model.setTitle('New');
		model.insert({ after: ids[0] ?? '' }, [{ type: 'p', html: 'new', indent: 0 }]);
		model.setText(ids[2] ?? '', 'two!');
		model.setText(ids[3] ?? '', 'thee');
		model.remove([ids[1] ?? '']);
		const own = encodeDoc(doc);
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: input.seq === 7 ? own : base
		}));
		const alpha = (color: string): number => Number(color.slice(color.indexOf('/') + 1).replace(')', ''));
		for (const theme of [undefined, 'dark']) {
			if (theme === undefined) delete document.documentElement.dataset.theme;
			else document.documentElement.dataset.theme = theme;
			openView(get, 7, 6);
			container?.classList.add('hist-prev');
			await expect.poll(() => container?.querySelector('.blk.d-chg ins.d-ins')).not.toBeNull();
			const ins = container?.querySelector<HTMLElement>('.blk.d-chg ins.d-ins') ?? null;
			const del = container?.querySelector<HTMLElement>('.blk.d-chg del.d-del') ?? null;
			expect(ins).not.toBeNull();
			expect(del).not.toBeNull();
			if (ins === null || del === null) continue;
			expect(ins.textContent).toBe('!'); // `two!`: the version inserted `!`
			expect(del.textContent).toBe('r'); // `thee`: the version deleted `r`
			expect(getComputedStyle(ins).textDecorationLine).toBe('underline');
			expect(getComputedStyle(del).textDecorationLine).toBe('line-through');
			expect(getComputedStyle(ins).color).toBe(getComputedStyle(ins.closest('.txt')!).color);
			expect(getComputedStyle(del).color).toBe(getComputedStyle(del.closest('.txt')!).color);
			expect(alpha(getComputedStyle(ins).backgroundColor)).toBeLessThan(1);
			expect(alpha(getComputedStyle(del).backgroundColor)).toBeLessThan(1);
			// Off: no character marked anywhere in the preview.
			const check = container?.querySelector<HTMLInputElement>('[data-hist-diff]') ?? null;
			expect(check).not.toBeNull();
			if (check === null) continue;
			await userEvent.click(check);
			await expect.poll(() => container?.querySelectorAll('ins.d-ins, del.d-del')).toHaveLength(0);
		}
		delete document.documentElement.dataset.theme;
		doc.destroy();
	});

	it("marks the characters a picture's caption changed, inside the caption", async () => {
		// Catches: a caption's text left out of the compared text — the picture's row marked changed, with no
		// character marked in its caption.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const [id = ''] = model.insert({}, [{ type: 'image', indent: 0, html: 'cat', src: PNG }]);
		const base = encodeDoc(doc);
		model.setText(id, 'cXat');
		const own = encodeDoc(doc);
		doc.destroy();
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: input.seq === 7 ? own : base
		}));
		openView(get, 7, 6);
		await expect.poll(() => container?.querySelector('.blk.d-chg .media-caption ins.d-ins')?.textContent).toBe('X');
		expect(container?.querySelector('.blk.d-chg .media-caption')?.textContent).toBe('cXat');
	});

	it("marks a table's added row, removed column and changed cell, and off switches them off", async () => {
		// Catches: the prop not passed on at one of the three hops (VersionView → PageEditor → Block → TableBlock and
		// the cell); the marks kept with the toggle off.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('T');
		const [id = ''] = model.insert({}, [{ type: 'table', indent: 0 }]); // 3 × 2
		const grid = model.block(id)?.table;
		const [r0 = ''] = grid?.rows.map((r) => r.id) ?? [];
		const [c0 = '', c1 = ''] = grid?.cols.map((c) => c.id) ?? [];
		model.setCell(id, r0, c0, 'ab');
		model.setCell(id, r0, c1, 'gone');
		const base = encodeDoc(doc);
		model.editTable(id, (t) => {
			t.addRow({});
			t.removeCol(c1);
		});
		model.setCell(id, r0, c0, 'aXb');
		const own = encodeDoc(doc);
		doc.destroy();
		const get = vi.fn(async (input: { id: string; seq: number }) => ({
			seq: input.seq,
			update: input.seq === 7 ? own : base
		}));
		openView(get, 7, 6);
		container?.classList.add('hist-prev');
		await expect.poll(() => container?.querySelectorAll('.tbl tr.r-add')).toHaveLength(1);
		const rows = [...(container?.querySelectorAll('.tbl tr[data-row]') ?? [])];
		expect(rows).toHaveLength(4);
		for (const row of rows) expect(row.querySelectorAll(`.c-del[data-col="${c1}"]`)).toHaveLength(1);
		expect(container?.querySelector(`.c-del[data-col="${c1}"] .txt`)?.textContent).toBe('gone'); // written back
		const changed = container?.querySelectorAll<HTMLElement>('.tbl .c-chg') ?? [];
		expect(changed).toHaveLength(1);
		expect(changed[0]?.querySelector('ins.d-ins')?.textContent).toBe('X');
		// Off: the version alone, the removed column not drawn.
		const check = container?.querySelector<HTMLInputElement>('[data-hist-diff]') ?? null;
		expect(check).not.toBeNull();
		await userEvent.click(check!);
		await expect.poll(() => container?.querySelector('[data-hist-legend]')).toBeNull();
		expect(container?.querySelectorAll('.r-add, .r-del, .c-add, .c-del, .c-chg, ins.d-ins')).toHaveLength(0);
		expect(container?.querySelectorAll(`.tbl [data-col="${c1}"]`)).toHaveLength(0);
		expect(container?.querySelectorAll('.tbl tr[data-row]')).toHaveLength(4);
	});
});

describe('a version of a row or of a database (D-073)', () => {
	/** A database's document with a text *Note* and a multi-select *Tags* (X, Y, Z); its ids. */
	function databaseDoc(): { doc: Y.Doc; note: string; tags: string; x: string; y: string; z: string } {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const note = edit.addProperty({ type: 'text', name: 'Note' }) as string;
		const tags = edit.addProperty({ type: 'multi_select', name: 'Tags' }) as string;
		const x = edit.addOption(tags, 'X') as string;
		const y = edit.addOption(tags, 'Y') as string;
		const z = edit.addOption(tags, 'Z') as string;
		return { doc, note, tags, x, y, z };
	}

	/** A row's version: titled `Task`, holding `values`. */
	function rowUpdate(values: Record<string, unknown>): string {
		const doc = new Y.Doc();
		new PageModel(doc).setTitle('Task');
		const root = doc.getMap<unknown>('values');
		for (const [key, value] of Object.entries(values)) root.set(key, value);
		const out = encodeDoc(doc);
		doc.destroy();
		return out;
	}

	/** A history whose `get` answers the row `r1` at 7 and 6 and the database `db1` at its newest, 3. */
	function rowApi(own: string, base: string, db: string, list?: HistoryApi['list']): HistoryApi {
		const versions = { versions: [{ seq: 3 }], next: null } as unknown as Awaited<ReturnType<HistoryApi['list']>>;
		return {
			list: list ?? vi.fn().mockResolvedValue(versions),
			get: vi.fn(async (input: { id: string; seq: number }) => ({ seq: input.seq, update: input.id === 'db1' ? db : input.seq === 7 ? own : base })),
			setName: vi.fn(),
			restore: vi.fn()
		};
	}

	function openWith(props: Record<string, unknown>): void {
		closeView();
		container = document.createElement('div');
		container.classList.add('hist-prev');
		document.body.append(container);
		app = mount(VersionView, { target: container, props: { id: 'r1', seq: 7, base: 6, rows: vi.fn().mockResolvedValue([]), ...props } as never });
	}

	const line = (prop: string): HTMLElement | null => container?.querySelector<HTMLElement>(`[data-prop="${prop}"]`) ?? null;

	it('shows the row’s properties under its title, what changed marked and counted, and off the values alone', async () => {
		// Catches: the properties not drawn in a version; the old value or what came and went not shown; the changes
		// not counted in the legend; marks left once *Show changes* is off; a value of a deleted property shown.
		const { doc, note, tags, x, y, z } = databaseDoc();
		const db = encodeDoc(doc);
		doc.destroy();
		const base = rowUpdate({ [note]: { text: 'old words' }, [tags]: { options: [x, y] } });
		const own = rowUpdate({ [note]: { text: 'new words' }, [tags]: { options: [x, z] }, gone1: { text: 'lost' } });
		openWith({ api: rowApi(own, base, db), row: 'db1' });
		await expect.poll(() => line(note)?.getAttribute('data-diff')).toBe('chg');
		expect(line(note)?.textContent).toContain('new words');
		expect(line(note)?.querySelector('[data-diff-was]')?.textContent).toContain('old words');
		expect(line(tags)?.querySelector('[data-diff-came]')?.textContent).toContain('Z');
		expect(line(tags)?.querySelector('[data-diff-went]')?.textContent).toContain('Y');
		expect(boxText()).toContain(m.history_diff_chg_n({ n: 2 }));
		expect(boxText()).toContain(m.history_props_gone({ count: 1, n: 1 }));
		expect(boxText()).not.toContain('lost');
		const check = container?.querySelector<HTMLInputElement>('[data-hist-diff]') ?? null;
		await userEvent.click(check!);
		await expect.poll(() => container?.querySelectorAll('[data-prop][data-diff]').length).toBe(0);
		expect(line(note)?.textContent).toContain('new words');
		expect(line(note)?.textContent).not.toContain('old words');
		expect(line(tags)?.textContent).not.toContain('Y');
	});

	it('a database that cannot be read leaves the text and one line with Try again, which reads it again', async () => {
		// Catches: a refused database failing the whole version; *Try again* not reading the database again.
		const { doc, note } = databaseDoc();
		const db = encodeDoc(doc);
		doc.destroy();
		const versions = { versions: [{ seq: 3 }], next: null } as unknown as Awaited<ReturnType<HistoryApi['list']>>;
		const list = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(versions);
		const own = rowUpdate({ [note]: { text: 'kept' } });
		openWith({ api: rowApi(own, own, db, list), row: 'db1' });
		await expect.poll(() => container?.querySelector('[data-hist-props-failed]')?.textContent).toContain(m.history_props_failed());
		expect(titleEl()?.textContent).toBe('Task');
		const retry = container?.querySelector<HTMLButtonElement>('[data-hist-props-failed] button') ?? null;
		await userEvent.click(retry!);
		await expect.poll(() => line(note)?.textContent).toContain('kept');
		expect(container?.querySelector('[data-hist-props-failed]')).toBeNull();
		expect(list).toHaveBeenCalledTimes(2);
	});

	it('a version of a database lists its properties and views, what changed marked, and says its rows are elsewhere', async () => {
		// Catches: a database's version showing nothing of its shape; a view's settings change not said; the changes
		// not counted.
		const doc = new Y.Doc();
		new PageModel(doc).setTitle('Tasks');
		const edit = new DatabaseEdit(doc);
		const keep = edit.addProperty({ type: 'text', name: 'Keep' }) as string;
		const view = edit.addView('table', 'All') as string;
		const base = encodeDoc(doc);
		edit.addProperty({ type: 'number', name: 'Cost' });
		edit.renameProperty(keep, 'Kept');
		edit.saveFilters(view, null, [{ prop: keep }]);
		const own = encodeDoc(doc);
		doc.destroy();
		const api = rowApi(own, base, '');
		openWith({ id: 'd9', api, database: true });
		await expect.poll(() => container?.querySelector('[data-hist-db]') !== null).toBe(true);
		const props = [...(container?.querySelectorAll<HTMLElement>('[data-hist-prop]') ?? [])];
		expect(props.map((one) => one.getAttribute('data-diff'))).toEqual([null, 'chg', 'add']);
		expect(props[1]?.querySelector('del')?.textContent).toBe('Keep');
		expect(container?.querySelector(`[data-hist-view="${view}"]`)?.getAttribute('data-diff')).toBe('chg');
		expect(container?.querySelector('[data-hist-view-settings]')?.textContent).toBe(m.history_db_view_settings());
		expect(boxText()).toContain(m.history_db_rows());
		expect(boxText()).toContain(m.history_diff_add_n({ n: 1 }));
		expect(boxText()).toContain(m.history_diff_chg_n({ n: 2 }));
		expect(api.list).not.toHaveBeenCalled(); // no database read beside it: the version is the database
	});
});
