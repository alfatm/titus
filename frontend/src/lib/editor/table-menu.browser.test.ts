/**
 * A table's handles and menus in real Chromium (`table-menu.ts`, `table-focus.ts`, `TableBlock.svelte`): the row and
 * column handles beside the hovered cell, the row, column and cell menus' rows as one undo step each with the caret
 * where D-031 puts it, the header toggle keeping the caret, a peer's change under the caret, and the read-only
 * preview without any of it. Driven over the shared harness with `MenuHost` mounted; a menu row is clicked by its
 * label among the open menu's rows. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { TableData, TableView } from './model/schema';
import { PageUndo } from './model/undo';
import { cellKey } from './table-cell';

type User = ReturnType<typeof userEvent.setup>;

/** The cell editable keyed `key`; throws when none is drawn. */
function cellEl(container: HTMLElement, key: string): HTMLElement {
	const el = container.querySelector<HTMLElement>(`[data-edit="${key}"]`);
	if (el === null) throw new Error(`no cell ${key}`);
	return el;
}

/** The live grid of table `id`; throws when it is not a table. */
function grid(model: PageModel, id: string): TableView {
	const table = model.block(id)?.table;
	if (table === undefined) throw new Error(`no table ${id}`);
	return table;
}

/** A page holding one table made from `data` (the default 3 × 2 without), its id, and the user. */
async function tablePage(data?: TableData): Promise<{ ed: Editor; user: User; t: string }> {
	let t = '';
	const ed = setup((model) => {
		[t] = model.insert({}, [data === undefined ? { type: 'table', indent: 0 } : { type: 'table', indent: 0, table: data }]);
	});
	await tick();
	return { ed, user: userEvent.setup(), t };
}

/** A grid of `cols` plain columns whose cells hold `rows`' strings. */
function cellsOf(rows: string[][], cols: TableData['cols'] = rows[0].map(() => ({}))): TableData {
	return { cols, rows: rows.map((row) => ({ cells: row.map((html) => ({ html })) })) };
}

/** A peer over a copy of `ed`'s document. */
function peerOf(ed: Editor): { doc: Y.Doc; model: PageModel } {
	const doc = new Y.Doc();
	syncInto(ed.doc, doc);
	peers.push(doc);
	return { doc, model: new PageModel(doc) };
}

const peers: Y.Doc[] = [];
afterEach(() => {
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
});

const MENU = '.menu[data-slot="menu-content"]';
/** The open menu's rows. */
const menuRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`${MENU} .item`)];
/** A row's label, its hint left out. */
const labelOf = (row: HTMLElement): string => row.querySelector('.lb')?.firstChild?.textContent?.trim() ?? '';
/** The open menu's row labels. */
const labels = (): string[] => menuRows().map(labelOf);
/** The open menu's section headings. */
const sections = (): string[] =>
	[...document.querySelectorAll<HTMLElement>(`${MENU} .sec`)].map((el) => el.textContent?.trim() ?? '');

/** The open menu's row labelled `label`, once it stands. */
async function rowLabelled(label: string): Promise<HTMLElement> {
	await expect.poll(() => labels()).toContain(label);
	return menuRows().find((row) => labelOf(row) === label) as HTMLElement;
}

/** Click the open menu's row labelled `label`. */
async function pick(user: User, label: string): Promise<void> {
	await user.click(await rowLabelled(label));
}

/** Hover the cell keyed `key`, then click its row (`rh`) or column (`ch`) handle and wait for the menu. */
async function openHandle(ed: Editor, user: User, key: string, which: 'rh' | 'ch'): Promise<void> {
	await user.hover(cellEl(ed.container, key));
	await expect.poll(() => ed.container.querySelector(`.tbl-${which}`)).not.toBeNull();
	await user.click(ed.container.querySelector<HTMLElement>(`.tbl-${which}`) as HTMLElement);
	await expect.poll(() => menuRows().length).toBeGreaterThan(0);
}

describe('the handles and menus', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('hovering a cell shows the row handle beside its row and the column handle above its column, each opening its menu', async () => {
		// Mutation caught: the handle tied to another row; Move up offered on the first row.
		const { ed, user, t } = await tablePage();
		const { rows, cols } = grid(ed.model, t);
		expect(ed.container.querySelector('.tbl-h')).toBeNull();
		await user.hover(cellEl(ed.container, cellKey(t, rows[1].id, cols[1].id)));
		await expect.poll(() => ed.container.querySelectorAll('.tbl-rh, .tbl-ch').length).toBe(2);
		await user.click(ed.container.querySelector<HTMLElement>('.tbl-rh') as HTMLElement);
		await expect.poll(() => sections()[0]).toBe('Row 2');
		expect(labels()).toEqual(expect.arrayContaining(['Move up', 'Move down', 'Delete row']));
		closeMenu();
		await expect.poll(() => menuRows().length).toBe(0);

		await openHandle(ed, user, cellKey(t, rows[0].id, cols[0].id), 'rh');
		await expect.poll(() => sections()[0]).toBe('Row 1');
		expect(labels()).not.toContain('Move up');
		expect(labels()).toContain('Move down');
		closeMenu();
		await expect.poll(() => menuRows().length).toBe(0);

		await openHandle(ed, user, cellKey(t, rows[0].id, cols[1].id), 'ch');
		await expect.poll(() => sections()[0]).toBe('Column 2');
		expect(labels()).toContain('Move left');
		expect(labels()).not.toContain('Move right');
	});

	it('Insert below adds a row right after, one step, the caret in its cell of the hovered column; Ctrl+Z takes it back to where the caret stood', async () => {
		// Mutation caught: the row placed at the end; the step not anchored at the caret.
		const { ed, user, t } = await tablePage(cellsOf([['', 'ab'], ['', ''], ['', '']]));
		const { rows, cols } = grid(ed.model, t);
		const [r0, c1] = [rows[0].id, cols[1].id];
		const key = cellKey(t, r0, c1);
		await focusAt(user, cellEl(ed.container, key), 1);
		await openHandle(ed, user, key, 'rh');
		await pick(user, 'Insert below');
		const now = grid(ed.model, t);
		expect(now.rows.length).toBe(4);
		expect([now.rows[0].id, now.rows[2].id, now.rows[3].id]).toEqual([r0, rows[1].id, rows[2].id]);
		await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t, now.rows[1].id, c1), 0]));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).rows.length).toBe(3));
		expect(caretState()).toEqual([key, 1]);
	});

	it('Move down moves the row with its text, the caret following it', async () => {
		// Mutation caught: move by index; the caret left at the old place.
		const { ed, user, t } = await tablePage(cellsOf([['x', ''], ['y', ''], ['z', '']]));
		const { rows, cols } = grid(ed.model, t);
		const [r0, c0] = [rows[0].id, cols[0].id];
		const key = cellKey(t, r0, c0);
		await focusAt(user, cellEl(ed.container, key), 0);
		await openHandle(ed, user, key, 'rh');
		await pick(user, 'Move down');
		const now = grid(ed.model, t);
		expect(now.rows.map((row) => row.cells[0].html)).toEqual(['y', 'x', 'z']);
		expect(now.rows[1].id).toBe(r0);
		await vi.waitFor(() => expect(caretState()).toEqual([key, 1]));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).rows.map((row) => row.cells[0].html)).toEqual(['x', 'y', 'z']));
	});

	it('the column menu inserts right, duplicates with text and width, and deletes; the only column offers no Delete', async () => {
		// Mutation caught: `duplicateCol` not used (width lost); Delete offered on the last column.
		const { ed, user, t } = await tablePage(cellsOf([['q', 'w'], ['', '']], [{ width: 200 }, {}]));
		const { rows, cols } = grid(ed.model, t);
		const [r0, c0, c1] = [rows[0].id, cols[0].id, cols[1].id];
		await openHandle(ed, user, cellKey(t, r0, c0), 'ch');
		expect(sections()[0]).toBe('Column 1');
		await pick(user, 'Insert right');
		let now = grid(ed.model, t);
		expect(now.cols.length).toBe(3);
		expect([now.cols[0].id, now.cols[2].id]).toEqual([c0, c1]);
		const added = now.cols[1].id;
		await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t, r0, added), 0]));

		await openHandle(ed, user, cellKey(t, r0, c0), 'ch');
		await pick(user, 'Duplicate column');
		now = grid(ed.model, t);
		expect(now.cols.length).toBe(4);
		expect(now.cols[0].id).toBe(c0);
		expect(now.cols[1].width).toBe(200);
		expect(now.rows[0].cells[1].html).toBe('q');
		expect(now.cols[2].id).toBe(added);

		await openHandle(ed, user, cellKey(t, r0, added), 'ch');
		await pick(user, 'Delete column');
		now = grid(ed.model, t);
		expect(now.cols.map((col) => col.id)).not.toContain(added);
		expect(now.cols.length).toBe(3);
		closeMenu();

		const one = await tablePage(cellsOf([['a'], ['b']]));
		const g = grid(one.ed.model, one.t);
		await openHandle(one.ed, one.user, cellKey(one.t, g.rows[0].id, g.cols[0].id), 'ch');
		expect(labels()).toContain('Clear contents');
		expect(labels()).not.toContain('Delete column');
	});

	it('a row colour shows across its row, clearing the cells\' own, and a cell colour paints one cell', async () => {
		// Mutation caught: the row colour stored on the cells only (a new column's cell bare); the own colours kept
		// (the row shows mixed); two steps.
		const { ed, user, t } = await tablePage({
			cols: [{}, {}],
			rows: [{ cells: [{ html: '' }, { html: '', color: 'blue' }] }, { cells: [{ html: '' }, { html: '' }] }]
		});
		const { rows, cols } = grid(ed.model, t);
		const [r0, r1, c0] = [rows[0].id, rows[1].id, cols[0].id];
		const colorsOf = (r: number): Array<string | null> =>
			[...ed.container.querySelectorAll<HTMLElement>('.tbl tr')[r].children].map((el) => el.getAttribute('data-color'));
		await focusAt(user, cellEl(ed.container, cellKey(t, r0, c0)), 0);
		await openHandle(ed, user, cellKey(t, r0, c0), 'rh');
		await pick(user, 'Row color');
		await pick(user, 'Red background');
		await vi.waitFor(() => expect(colorsOf(0)).toEqual(['red_bg', 'red_bg']));
		let now = grid(ed.model, t);
		expect(now.rows[0].color).toBe('red_bg');
		expect(now.rows[0].cells.map((cell) => cell.color)).toEqual([undefined, undefined]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(colorsOf(0)).toEqual([null, 'blue']));
		now = grid(ed.model, t);
		expect(now.rows[0].color).toBeUndefined();

		await user.click(cellEl(ed.container, cellKey(t, r1, c0)), { button: 'right' });
		await expect.poll(() => sections()[0]).toBe('Cell');
		await pick(user, 'Cell color');
		await pick(user, 'Green');
		await vi.waitFor(() => expect(colorsOf(1)).toEqual(['green', null]));
		expect(colorsOf(0)).toEqual([null, 'blue']);
	});

	it('Clear contents empties the column\'s cells in one step', async () => {
		// Mutation caught: one step per cell; the other column cleared too.
		const { ed, user, t } = await tablePage(cellsOf([['a', 'd'], ['b', 'e'], ['c', 'f']]));
		const { rows, cols } = grid(ed.model, t);
		const texts = (): string[][] => grid(ed.model, t).rows.map((row) => row.cells.map((cell) => cell.html));
		await openHandle(ed, user, cellKey(t, rows[0].id, cols[0].id), 'ch');
		await pick(user, 'Clear contents');
		await vi.waitFor(() => expect(texts()).toEqual([['', 'd'], ['', 'e'], ['', 'f']]));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(texts()).toEqual([['a', 'd'], ['b', 'e'], ['c', 'f']]));
	});

	it('Header row from the menu draws row 0 as th and keeps the caret in its cell and offset', async () => {
		// Mutation caught: the caret lost when `td` becomes `th` (TODO's hole); the item not checked once on.
		const { ed, user, t } = await tablePage(cellsOf([['abc', ''], ['', '']]));
		const { rows, cols } = grid(ed.model, t);
		const key = cellKey(t, rows[0].id, cols[0].id);
		await focusAt(user, cellEl(ed.container, key), 2);
		await openHandle(ed, user, key, 'rh');
		expect((await rowLabelled('Header row')).querySelector('.mk')).toBeNull();
		await pick(user, 'Header row');
		await vi.waitFor(() =>
			expect([...ed.container.querySelectorAll('.tbl tr')[0].children].map((el) => el.tagName)).toEqual(['TH', 'TH'])
		);
		expect(grid(ed.model, t).hrow).toBe(true);
		await vi.waitFor(() => expect(caretState()).toEqual([key, 2]));
		await openHandle(ed, user, key, 'rh');
		expect((await rowLabelled('Header row')).querySelector('.mk')).not.toBeNull();
	});

	it('a peer moving the row under the caret keeps the caret in its cell; a peer deleting its column moves it to the neighbour', async () => {
		// Mutation caught: no `restoreCaret`; a focus to the deleted cell.
		const { ed, user, t } = await tablePage(cellsOf([['', ''], ['cd', 'ab'], ['', '']]));
		const { rows, cols } = grid(ed.model, t);
		const [r0, r1, c0, c1] = [rows[0].id, rows[1].id, cols[0].id, cols[1].id];
		await focusAt(user, cellEl(ed.container, cellKey(t, r1, c1)), 1);
		const peer = peerOf(ed);
		peer.model.editTable(t, (table) => {
			table.moveRow(r1, { before: r0 });
		});
		syncInto(peer.doc, ed.doc);
		await tick();
		expect(grid(ed.model, t).rows[0].id).toBe(r1);
		await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t, r1, c1), 1]));
		peer.model.editTable(t, (table) => {
			table.removeCol(c1);
		});
		syncInto(peer.doc, ed.doc);
		await tick();
		await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t, r1, c0), 2]));
	});
});

describe('the handles following their cell', () => {
	/** A spot outside the table for the pointer, so no hover re-places the handles. */
	let away: HTMLElement | null = null;
	beforeEach(() => {
		away = document.createElement('div');
		away.style.cssText = 'position: fixed; left: 0; bottom: 0; width: 8px; height: 8px; z-index: 1000';
		document.body.append(away);
	});
	afterEach(() => {
		away?.remove();
		away = null;
	});

	/** The horizontal and vertical middle of `el`, viewport px. */
	const mid = (el: Element): { x: number; y: number } => {
		const r = el.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	};

	it('the handles follow their cell when the table scrolls sideways and when its row grows, and a column scrolled out of sight has no handle', async () => {
		// Mutation caught: no re-placing on the scroll or on the table's resize (the handles left where the cell was);
		// the column handle drawn for a column the scroll hides.
		const widths = Array.from({ length: 8 }, () => ({ width: 120 }));
		const { ed, user, t } = await tablePage(cellsOf([Array(8).fill('x'), Array(8).fill('y')], widths));
		const { rows, cols } = grid(ed.model, t);
		const key = cellKey(t, rows[1].id, cols[1].id);
		await focusAt(user, cellEl(ed.container, key), 1);
		await user.hover(away as HTMLElement);
		const td = cellEl(ed.container, key).closest('td') as HTMLElement;
		const colHandle = (): HTMLElement | null => ed.container.querySelector<HTMLElement>('.tbl-ch');
		const rowHandle = (): HTMLElement | null => ed.container.querySelector<HTMLElement>('.tbl-rh');
		await expect.poll(() => colHandle()).not.toBeNull();
		expect(Math.abs(mid(colHandle() as HTMLElement).x - mid(td).x)).toBeLessThan(2);

		const scroller = ed.container.querySelector<HTMLElement>('.tbl-scroll') as HTMLElement;
		scroller.scrollLeft = 60;
		await expect.poll(() => Math.abs(mid(colHandle() as HTMLElement).x - mid(td).x)).toBeLessThan(2);

		await user.keyboard('{Shift>}{Enter}{/Shift}more');
		await vi.waitFor(() => expect(td.getBoundingClientRect().height).toBeGreaterThan(50));
		await expect.poll(() => Math.abs(mid(rowHandle() as HTMLElement).y - mid(td).y)).toBeLessThan(2);

		scroller.scrollLeft = 600;
		await expect.poll(() => colHandle()).toBeNull();
		expect(rowHandle()).not.toBeNull();
	});

	it("a column's border line scrolled out of sight is not drawn", async () => {
		// Mutation caught: the line kept at its old place while the scroll moved its border out of the table's view.
		const widths = Array.from({ length: 8 }, () => ({ width: 120 }));
		const { ed, user, t } = await tablePage(cellsOf([Array(8).fill('x'), Array(8).fill('y')], widths));
		const { rows, cols } = grid(ed.model, t);
		const first = cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id));
		await user.hover(first, { position: { x: first.getBoundingClientRect().width - 1, y: 10 } });
		await expect.poll(() => ed.container.querySelector('.tbl-rz')).not.toBeNull();
		const scroller = ed.container.querySelector<HTMLElement>('.tbl-scroll') as HTMLElement;
		scroller.scrollLeft = 200;
		await expect.poll(() => ed.container.querySelector('.tbl-rz')).toBeNull();
	});
});

describe('the menus from the keyboard', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('Shift+F10 or the ContextMenu key in a cell opens its row and column entries as a keyboard menu; Escape gives the caret back', async () => {
		// Mutation caught: the key left to the browser (no menu); the menu taking the focus out of the cell, so Escape
		// loses the caret; a colour row whose submenu the keys cannot open.
		const { ed, user, t } = await tablePage(cellsOf([['ab', 'cd'], ['ef', 'gh']]));
		const { rows, cols } = grid(ed.model, t);
		const key = cellKey(t, rows[1].id, cols[1].id);
		await focusAt(user, cellEl(ed.container, key), 1);
		await user.keyboard('{Shift>}{F10}{/Shift}');
		await expect.poll(() => sections()).toEqual(['Cell', 'Row 2', 'Column 2', 'Table options']);
		expect(labels()).toEqual(expect.arrayContaining(['Insert above', 'Delete row', 'Insert left', 'Delete column']));
		expect(caretState()).toEqual([key, 1]);
		await user.keyboard('{Escape}');
		await expect.poll(() => menuRows().length).toBe(0);
		expect(caretState()).toEqual([key, 1]);
		expect(ed.container.querySelector('.blk.sel')).toBeNull();

		await user.keyboard('{ContextMenu}');
		await expect.poll(() => sections()[0]).toBe('Cell');
		await user.keyboard('{Enter}'); // the first row: Cell colour, its colours as a keyboard menu
		await expect.poll(() => labels()).toContain('Red');
		const red = labels().indexOf('Red');
		for (let i = 0; i < red; i++) await user.keyboard('{ArrowDown}');
		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(cellEl(ed.container, key).closest('td')?.getAttribute('data-color')).toBe('red'));
		await vi.waitFor(() => expect(caretState()).toEqual([key, 1]));
	});

	it('the `contextmenu` a browser sends after the menu key is swallowed: one keyboard menu, not a second pointer one', async () => {
		// Mutation caught: the key's own `contextmenu` let through — the cell's menu opened again as a pointer menu at
		// the event's point, the keyboard menu (and its keys) gone; a right-click after the key swallowed too.
		const { ed, user, t } = await tablePage(cellsOf([['ab', 'cd'], ['ef', 'gh']]));
		const { rows, cols } = grid(ed.model, t);
		const key = cellKey(t, rows[1].id, cols[1].id);
		const cell = cellEl(ed.container, key);
		await focusAt(user, cell, 1);
		await user.keyboard('{ContextMenu}');
		await expect.poll(() => sections()[0]).toBe('Cell');
		const opened = menuState.generation;
		const echo = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
		cell.dispatchEvent(echo); // as a browser that still sends it after the prevented keydown
		expect(echo.defaultPrevented).toBe(true); // nor the browser's own menu
		await tick();
		expect(menuState.generation).toBe(opened);
		expect(menuState.keyboard).toBe(true);
		const rect = cell.getBoundingClientRect();
		const at = { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 4, clientY: rect.top + 4 };
		cell.dispatchEvent(new PointerEvent('pointerdown', at));
		cell.dispatchEvent(new MouseEvent('contextmenu', at)); // a right-click: its press came first
		await tick();
		expect(menuState.generation).toBe(opened + 1);
		expect(menuState.keyboard).toBe(false);
	});
});

describe('a peer under the caret', () => {
	it('a peer deleting the last row under the caret moves it to the row now last, and the next letter lands there', async () => {
		// Mutation caught: the neighbour picked by the old row index (no row there, the caret lost and the letter typed
		// nowhere).
		const { ed, user, t } = await tablePage(cellsOf([['a', 'b'], ['c', 'd']]));
		const { rows, cols } = grid(ed.model, t);
		await focusAt(user, cellEl(ed.container, cellKey(t, rows[1].id, cols[1].id)), 1);
		const peer = peerOf(ed);
		peer.model.editTable(t, (table) => {
			table.removeRow(rows[1].id);
		});
		syncInto(peer.doc, ed.doc);
		await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t, rows[0].id, cols[1].id), 1]));
		await user.keyboard('x');
		await vi.waitFor(() => expect(grid(ed.model, t).rows.map((row) => row.cells.map((c) => c.html))).toEqual([['a', 'bx']]));
	});
});

describe('the read-only preview', () => {
	const previews: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
		while (previews.length > 0) {
			const p = previews.pop() as (typeof previews)[number];
			void unmount(p.app);
			p.undo.destroy();
			p.doc.destroy();
			p.container.remove();
		}
	});

	it('the menus and the handles stand only while editing', async () => {
		// Mutation caught: handles in the preview; the cell menu opened there.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.insert({}, [{ type: 'table', indent: 0, table: cellsOf([['a', 'b'], ['c', 'd']]) }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		previews.push({ app, undo, doc, container });
		await tick();
		const user = userEvent.setup();
		const cell = container.querySelector<HTMLElement>('.tbl td') as HTMLElement;
		await user.hover(cell);
		await tick();
		expect(container.querySelector('.tbl-h')).toBeNull();
		await user.click(cell, { button: 'right' });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(menuRows().length).toBe(0);
	});
});
