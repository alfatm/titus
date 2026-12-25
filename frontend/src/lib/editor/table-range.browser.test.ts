/**
 * A range of cells in real Chromium (`table-range.svelte.ts`, `TableBlock.svelte`, `table-keys.ts`): a drag, a
 * Shift+click and a Shift+arrow at the text's edge standing a range, the keys the table's sink takes while it stands,
 * the range's right-click menu, and what puts it down. A drag is pointer events on the cells and the window; a key on
 * the range goes to the focused sink through `userEvent.keyboard`. Each test names in a comment the mutation it
 * catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { isSection } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { TableData, TableView } from './model/schema';
import { PageUndo } from './model/undo';
import { cellKey } from './table-cell';
import { clearRange, range } from './table-range.svelte';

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

/** A grid of plain columns whose cells hold `rows`' strings. */
function cellsOf(rows: string[][]): TableData {
	return { cols: rows[0].map(() => ({})), rows: rows.map((row) => ({ cells: row.map((html) => ({ html })) })) };
}

/** A page holding one table made from `data`, then a paragraph when `para`; the table's id and the user. */
async function tablePage(data: TableData, para = false): Promise<{ ed: Editor; user: User; t: string; p: string }> {
	let t = '';
	let p = '';
	const ed = setup((model) => {
		[t] = model.insert({}, [{ type: 'table', indent: 0, table: data }]);
		if (para) [p] = model.insert({ after: t }, [{ type: 'p', indent: 0, html: 'x' }]);
	});
	await tick();
	return { ed, user: userEvent.setup(), t, p };
}

/** The key of cell (`r`, `c`) of table `t` by index. */
function keyAt(ed: Editor, t: string, r: number, c: number): string {
	const g = grid(ed.model, t);
	return cellKey(t, g.rows[r].id, g.cols[c].id);
}

/** The cells wearing `.tsel`, as `r,c` by their drawn position. */
function picked(ed: Editor): string[] {
	const out: string[] = [];
	ed.container.querySelectorAll<HTMLTableRowElement>('.tbl > tbody > tr').forEach((tr, r) => {
		[...tr.cells].forEach((cell, c) => {
			if (cell.classList.contains('tsel')) out.push(`${r},${c}`);
		});
	});
	return out;
}

/** The drawn cell (`r`, `c`). */
function tdAt(ed: Editor, r: number, c: number): HTMLTableCellElement {
	return ed.container.querySelectorAll<HTMLTableRowElement>('.tbl > tbody > tr')[r].cells[c];
}

/** The texts of the table's cells, row by row. */
function texts(ed: Editor, t: string): string[][] {
	return grid(ed.model, t).rows.map((row) => row.cells.map((cell) => cell.html));
}

/** The table's sink. */
function sink(ed: Editor): HTMLTextAreaElement {
	const el = ed.container.querySelector<HTMLTextAreaElement>('.tbl-sink');
	if (el === null) throw new Error('no table sink');
	return el;
}

/** A pointer event of `type` on `el` at its middle. */
function pointer(el: Element, type: string, init: PointerEventInit = {}): void {
	const box = el.getBoundingClientRect();
	el.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			button: 0,
			buttons: type === 'pointerup' ? 0 : 1,
			clientX: box.left + box.width / 2,
			clientY: box.top + box.height / 2,
			...init
		})
	);
}

/** A press in `from`, a move over `to`, a release on the window. */
async function dragCells(from: HTMLElement, to: HTMLElement): Promise<void> {
	pointer(from, 'pointerdown');
	pointer(to, 'pointermove');
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
	await tick();
}

/** A range from cell (`r0`, `c0`) to (`r1`, `c1`) by a drag, the sink holding the focus. */
async function standRange(ed: Editor, t: string, a: [number, number], b: [number, number]): Promise<void> {
	await dragCells(cellEl(ed.container, keyAt(ed, t, ...a)), cellEl(ed.container, keyAt(ed, t, ...b)));
	await vi.waitFor(() => expect(document.activeElement).toBe(sink(ed)));
}

const MENU = '.menu[data-slot="menu-content"]';
const menuRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`${MENU} .item`)];
const labelOf = (row: HTMLElement): string => row.querySelector('.lb')?.firstChild?.textContent?.trim() ?? '';
const labels = (): string[] => menuRows().map(labelOf);
const sections = (): string[] =>
	[...document.querySelectorAll<HTMLElement>(`${MENU} .sec`)].map((el) => el.textContent?.trim() ?? '');

/** Click the open menu's row labelled `label`, once it stands. */
async function pick(user: User, label: string): Promise<void> {
	await expect.poll(() => labels()).toContain(label);
	await user.click(menuRows().find((row) => labelOf(row) === label) as HTMLElement);
}

/** Run the open menu's row named `label` straight from the menu store, wherever the menu stands on screen. */
function runRow(label: string): void {
	const rows = menuState.entries.filter((entry): entry is MenuItemData => !isSection(entry));
	const row = rows.find((item) => item.label === label);
	expect(row, `no menu row named ${label}`).toBeDefined();
	row?.action?.();
}

const peers: Y.Doc[] = [];
let host: ReturnType<typeof mount> | null = null;
beforeEach(() => {
	host = mount(MenuHost, { target: document.body });
});
afterEach(() => {
	closeMenu();
	clearRange();
	if (host !== null) void unmount(host);
	host = null;
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
	document.body.classList.remove('tbl-cell-dragging');
});

/** A peer over a copy of `ed`'s document. */
function peerOf(ed: Editor): { doc: Y.Doc; model: PageModel } {
	const doc = new Y.Doc();
	syncInto(ed.doc, doc);
	peers.push(doc);
	return { doc, model: new PageModel(doc) };
}

const GRID = [
	['a', 'b', 'c'],
	['d', 'e', 'f'],
	['g', 'h', 'i']
];

describe('a range of cells', () => {
	it('dragging from one cell into another stands a range over the box between them, without a text selection', async () => {
		// Mutation caught: the range by DOM order instead of a box; the text selection kept.
		const { ed, t } = await tablePage(cellsOf(GRID));
		await standRange(ed, t, [0, 0], [1, 2]);
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,0', '0,1', '0,2', '1,0', '1,1', '1,2']));
		expect([0, 1, 2].every((c) => tdAt(ed, 0, c).classList.contains('ct'))).toBe(true);
		expect(tdAt(ed, 1, 0).classList.contains('ct')).toBe(false);
		expect([0, 1].every((r) => tdAt(ed, r, 2).classList.contains('cr'))).toBe(true);
		expect(tdAt(ed, 0, 1).classList.contains('cr')).toBe(false);
		expect(ed.container.querySelector('.tbl')?.classList.contains('has-tsel')).toBe(true);
		const sel = document.getSelection();
		expect(sel === null || sel.rangeCount === 0 || sel.isCollapsed).toBe(true);
		expect(document.body.classList.contains('tbl-cell-dragging')).toBe(false);
		expect(document.querySelector('.fmtbar')).toBeNull();
	});

	it('a real mouse drag from one cell into another stands the range and leaves no text selection across the cells', async () => {
		// Mutation caught: the press not prevented once the drag became a range (the browser's own text selection would run
		// across the cells under the range, and the next key would act on it, not on the range).
		const { ed, t } = await tablePage(cellsOf(GRID));
		const user = userEvent.setup();
		await user.dragAndDrop(cellEl(ed.container, keyAt(ed, t, 0, 0)), cellEl(ed.container, keyAt(ed, t, 1, 1)));
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,0', '0,1', '1,0', '1,1']));
		const sel = document.getSelection();
		expect(sel === null || sel.rangeCount === 0 || sel.isCollapsed).toBe(true);
		await user.keyboard('{Delete}');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['', '', 'c'], ['', '', 'f'], ['g', 'h', 'i']]));
	});

	it('Shift+click from the caret\'s cell stands a range, a second Shift+click moves its focus from the same anchor, and a Shift+click in the caret\'s own cell is text', async () => {
		// Mutation caught: the anchor moved by the second click; a one-cell range swallowing text selection.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await focusAt(user, cellEl(ed.container, keyAt(ed, t, 0, 0)), 0);
		await user.keyboard('{Shift>}');
		await user.click(cellEl(ed.container, keyAt(ed, t, 1, 1)));
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,0', '0,1', '1,0', '1,1']));
		expect(document.activeElement).toBe(sink(ed));
		await user.click(cellEl(ed.container, keyAt(ed, t, 2, 0)));
		await user.keyboard('{/Shift}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,0', '1,0', '2,0']));

		const fresh = await tablePage(cellsOf(GRID));
		const own = cellEl(fresh.ed.container, keyAt(fresh.ed, fresh.t, 1, 1));
		await focusAt(fresh.user, own, 0);
		await fresh.user.keyboard('{Shift>}');
		await fresh.user.click(own);
		await fresh.user.keyboard('{/Shift}');
		await tick();
		expect(picked(fresh.ed)).toEqual([]);
		expect(range.id).toBe('');
		expect(document.activeElement).toBe(own);
	});

	it('Shift+→ at a cell\'s end starts a range of two cells; Shift+→ inside the text selects text', async () => {
		// Mutation caught: every Shift+arrow starting a range; the edge read from the anchor instead of the focus.
		const { ed, user, t } = await tablePage(cellsOf([['ab', 'c'], ['d', 'e']]));
		const first = cellEl(ed.container, keyAt(ed, t, 0, 0));
		await focusAt(user, first, 0);
		await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
		expect(document.getSelection()?.toString()).toBe('a');
		expect(picked(ed)).toEqual([]);
		expect(document.activeElement).toBe(first);

		await focusAt(user, first, 2);
		await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,0', '0,1']));
		expect(document.activeElement).toBe(sink(ed));
	});

	it('arrows move the range, Shift+arrows extend it from the anchor, Tab wraps rows', async () => {
		// Mutation caught: Shift moving the anchor; Tab not wrapping.
		const { ed, user, t } = await tablePage(cellsOf(GRID.map((row) => row.slice(0, 2))));
		const second = cellEl(ed.container, keyAt(ed, t, 0, 1));
		await focusAt(user, second, 0);
		await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,0', '0,1']));
		// a range back to one cell: → from (0, 0) puts it on (0, 1)
		await user.keyboard('{ArrowRight}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,1']));
		await user.keyboard('{ArrowRight}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,1']));
		await user.keyboard('{ArrowDown}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['1,1']));
		await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['1,0', '1,1']));
		expect(range.anchor?.[1]).toBe(grid(ed.model, t).cols[1].id);
		await user.keyboard('{ArrowUp}{ArrowRight}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,1']));
		await user.keyboard('{Tab}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['1,0']));
		await user.keyboard('{Shift>}{Tab}{/Shift}');
		await vi.waitFor(() => expect(picked(ed)).toEqual(['0,1']));
	});

	it('Delete clears every cell of the range in one step, Ctrl+Z restores them with the caret in the focus cell', async () => {
		// Mutation caught: one step per cell; a clear of the whole table; the undo keys not reaching the page.
		const { ed, user, t } = await tablePage(cellsOf([['a', 'b', 'x'], ['c', 'd', 'y'], ['z', 'w', 'v']]));
		await standRange(ed, t, [0, 0], [1, 1]);
		await user.keyboard('{Delete}');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['', '', 'x'], ['', '', 'y'], ['z', 'w', 'v']]));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['a', 'b', 'x'], ['c', 'd', 'y'], ['z', 'w', 'v']]));
		await vi.waitFor(() => expect(caretState()).toEqual([keyAt(ed, t, 1, 1), 0]));
		await vi.waitFor(() => expect(picked(ed)).toEqual([]));
	});

	it('Enter edits the focus cell, Escape selects the table, Ctrl+A takes the table, a letter changes nothing', async () => {
		// Mutation caught: a printable key typed into a cell; Escape leaving the range standing.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await standRange(ed, t, [0, 0], [1, 1]);
		await user.keyboard('q');
		expect(texts(ed, t)).toEqual(GRID);
		expect(sink(ed).value).toBe('');
		expect(picked(ed).length).toBe(4);

		await user.keyboard('{Control>}a{/Control}');
		await vi.waitFor(() => expect(picked(ed).length).toBe(9));

		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(caretState()).toEqual([keyAt(ed, t, 2, 2), 1]));
		expect(picked(ed)).toEqual([]);
		expect(range.id).toBe('');

		await standRange(ed, t, [0, 0], [0, 1]);
		await user.keyboard('{Escape}');
		await vi.waitFor(() =>
			expect([...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.dataset.id)).toEqual([t])
		);
		expect(picked(ed)).toEqual([]);
		expect(range.id).toBe('');
	});

	it('the right-click on a range opens its menu: a colour paints every cell in one step, Clear contents empties them', async () => {
		// Mutation caught: the range menu painting one cell; the cell menu lost.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		const colors = (): Array<string | null> =>
			[0, 1].flatMap((r) => [0, 1].map((c) => tdAt(ed, r, c).getAttribute('data-color')));
		await standRange(ed, t, [0, 0], [1, 1]);
		await user.click(cellEl(ed.container, keyAt(ed, t, 1, 0)), { button: 'right' });
		await expect.poll(() => sections()[0]).toBe('4 cells selected');
		expect(labels()).toEqual(expect.arrayContaining(['Cell color', 'Clear contents', 'Header row']));
		await pick(user, 'Cell color');
		await pick(user, 'Red');
		await vi.waitFor(() => expect(colors()).toEqual(['red', 'red', 'red', 'red']));
		expect(tdAt(ed, 0, 2).getAttribute('data-color')).toBeNull();
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(colors()).toEqual([null, null, null, null]));

		await standRange(ed, t, [0, 0], [1, 1]);
		await user.click(cellEl(ed.container, keyAt(ed, t, 0, 1)), { button: 'right' });
		await pick(user, 'Clear contents');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['', '', 'c'], ['', '', 'f'], ['g', 'h', 'i']]));
		closeMenu();

		clearRange();
		await user.click(cellEl(ed.container, keyAt(ed, t, 2, 2)), { button: 'right' });
		await expect.poll(() => sections()[0]).toBe('Cell');
	});

	it('the range menu clears nothing once a peer has deleted the range\'s focus row under it', async () => {
		// Mutation caught: the menu's actions keeping the cells seen when it opened (the deleted row's text and the
		// anchor's row emptied).
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await standRange(ed, t, [0, 0], [1, 1]);
		await user.click(cellEl(ed.container, keyAt(ed, t, 1, 0)), { button: 'right' });
		await expect.poll(() => sections()[0]).toBe('4 cells selected');
		const focusRow = grid(ed.model, t).rows[1].id;
		const peer = peerOf(ed);
		peer.model.editTable(t, (table) => {
			table.removeRow(focusRow);
		});
		syncInto(peer.doc, ed.doc);
		await tick();
		expect(menuState.open).toBe(true);
		runRow('Clear contents');
		await tick();
		expect(texts(ed, t)).toEqual([GRID[0], GRID[2]]);
		closeMenu();
	});

	it('a press elsewhere, a block selection, or a peer deleting the anchor\'s row puts the range down', async () => {
		// Mutation caught: a stale range Delete would clear.
		const { ed, user, t, p } = await tablePage(cellsOf(GRID), true);
		await standRange(ed, t, [0, 0], [1, 1]);
		pointer(ed.txt(p), 'pointerdown');
		await tick();
		expect(picked(ed)).toEqual([]);
		expect(range.id).toBe('');

		// the page's block selection takes the focus into its own sink
		await standRange(ed, t, [0, 0], [1, 1]);
		ed.container.querySelector<HTMLTextAreaElement>('textarea.sel-sink:not(.tbl-sink)')?.focus();
		await vi.waitFor(() => expect(range.id).toBe(''));
		expect(picked(ed)).toEqual([]);

		await standRange(ed, t, [0, 0], [1, 1]);
		const anchorRow = grid(ed.model, t).rows[0].id;
		const peer = peerOf(ed);
		peer.model.editTable(t, (table) => {
			table.removeRow(anchorRow);
		});
		syncInto(peer.doc, ed.doc);
		await tick();
		expect(range.id).toBe('');
		expect(picked(ed)).toEqual([]);
		await user.keyboard('{Delete}');
		expect(texts(ed, t)).toEqual([
			['d', 'e', 'f'],
			['g', 'h', 'i']
		]);
	});

	it('a range a peer puts down leaves the caret in its focus cell, or the neighbour in its place, so the next letter types there', async () => {
		// Mutation caught: the focus left in the sink (the letter typed nowhere); the caret put in the anchor's cell, or
		// by the old row index where no row stands any more.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await standRange(ed, t, [0, 0], [1, 1]);
		const peer = peerOf(ed);
		const anchorRow = grid(ed.model, t).rows[0].id;
		peer.model.editTable(t, (table) => {
			table.removeRow(anchorRow);
		});
		syncInto(peer.doc, ed.doc);
		await vi.waitFor(() => expect(caretState()).toEqual([keyAt(ed, t, 0, 1), 1]));
		expect(range.id).toBe('');
		await user.keyboard('x');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['d', 'ex', 'f'], ['g', 'h', 'i']]));

		// the focus cell's own row gone, the last: the caret goes to the row now last, same column
		await standRange(ed, t, [0, 0], [1, 2]);
		const focusRow = grid(ed.model, t).rows[1].id;
		peer.model.editTable(t, (table) => {
			table.removeRow(focusRow);
		});
		syncInto(peer.doc, ed.doc);
		await vi.waitFor(() => expect(caretState()).toEqual([keyAt(ed, t, 0, 2), 1]));
		await user.keyboard('y');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['d', 'ex', 'fy']]));
	});

	it('Shift+F10 and the ContextMenu key on a range open its menu as a keyboard menu; Escape keeps the range', async () => {
		// Mutation caught: the key left to the browser (no menu); the cell's menu opened in place of the range's;
		// Escape putting the range down with the menu.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await standRange(ed, t, [0, 0], [1, 1]);
		await user.keyboard('{Shift>}{F10}{/Shift}');
		await expect.poll(() => sections()[0]).toBe('4 cells selected');
		expect(menuState.keyboard).toBe(true);
		expect(document.activeElement).toBe(sink(ed));
		await user.keyboard('{Escape}');
		await expect.poll(() => menuRows().length).toBe(0);
		expect(picked(ed)).toEqual(['0,0', '0,1', '1,0', '1,1']);

		await user.keyboard('{ContextMenu}');
		await expect.poll(() => sections()[0]).toBe('4 cells selected');
		await user.keyboard('{ArrowDown}{Enter}'); // Clear contents
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['', '', 'c'], ['', '', 'f'], ['g', 'h', 'i']]));
	});

	it('a read-only copy of the same table draws no range, and its mount and unmount leave the live range standing', async () => {
		// Mutation caught: the read-only table drawing the range of the live table sharing its block id; its unmount
		// (the history's preview closed) putting the live range down; its observer putting it down.
		const { ed, t } = await tablePage(cellsOf(GRID));
		await standRange(ed, t, [0, 0], [1, 1]);
		const doc = new Y.Doc();
		peers.push(doc);
		syncInto(ed.doc, doc);
		const model = new PageModel(doc);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		await tick();
		expect(container.querySelectorAll('.tbl td').length).toBe(9);
		expect(container.querySelectorAll('.tsel').length).toBe(0);
		expect(container.querySelector('.tbl.has-tsel')).toBeNull();
		model.editTable(t, (table) => {
			table.removeRow(grid(model, t).rows[0].id);
		});
		await tick();
		await unmount(app);
		undo.destroy();
		container.remove();
		await tick();
		expect(range.id).toBe(t);
		expect(picked(ed)).toEqual(['0,0', '0,1', '1,0', '1,1']);
	});

	it('a peer moving a row keeps the range on the same cells', async () => {
		// Mutation caught: a range kept by indexes (highlight and Delete).
		const { ed, user, t } = await tablePage(cellsOf([['a', 'b'], ['c', 'd']]));
		await standRange(ed, t, [0, 0], [0, 1]);
		const [r0, r1] = grid(ed.model, t).rows.map((row) => row.id);
		const peer = peerOf(ed);
		peer.model.editTable(t, (table) => {
			table.moveRow(r0, { after: r1 });
		});
		syncInto(peer.doc, ed.doc);
		await tick();
		expect(grid(ed.model, t).rows[1].id).toBe(r0);
		await vi.waitFor(() => expect(picked(ed)).toEqual(['1,0', '1,1']));
		const shown = [...ed.container.querySelectorAll<HTMLElement>('.tbl .tsel')].map((el) => el.textContent);
		expect(shown).toEqual(['a', 'b']);
		await user.keyboard('{Delete}');
		await vi.waitFor(() =>
			expect(texts(ed, t)).toEqual([
				['c', 'd'],
				['', '']
			])
		);
	});
});
