/**
 * The keys of a table cell and the page's arrows into and out of a table, in real Chromium (D-031, offidia's
 * `tblKeydown`): Tab, Enter and the arrows across cells, a row added at the end as one step, Escape selecting the
 * table, the swallowed chords, and Backspace / Delete next to a table selecting it. Driven by real keys over the
 * shared harness; each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../app.css';
import { setCaret } from './caret';
import { caretState, focusAt, setup, shape } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import type { PageModel } from './model/page';
import type { NewBlock, TableData, TableView } from './model/schema';
import { cellKey } from './table-cell';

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

/** A table block from `data`. */
function tableBlock(data: TableData): NewBlock {
	return { type: 'table', indent: 0, table: data };
}

/** A paragraph holding `html`. */
function para(html: string): NewBlock {
	return { type: 'p', html, indent: 0 };
}

/** A grid of `rows` × `cols` whose cells hold the given texts, row by row. */
function data(texts: string[][], widths?: number[]): TableData {
	return {
		cols: texts[0].map((_, x) => (widths === undefined ? {} : { width: widths[x] })),
		rows: texts.map((row) => ({ cells: row.map((html) => ({ html })) }))
	};
}

/** A page of `blocks`, their ids in order, and the user. */
async function page(blocks: NewBlock[]): Promise<{ ed: Editor; user: ReturnType<typeof userEvent.setup>; ids: string[] }> {
	let ids: string[] = [];
	const ed = setup((model) => {
		ids = model.insert({}, blocks);
	});
	await tick();
	return { ed, user: userEvent.setup(), ids };
}

/** The cell key of (`r`, `c`) in table `t` by index. */
function keyAt(model: PageModel, t: string, r: number, c: number): string {
	const { rows, cols } = grid(model, t);
	return cellKey(t, rows[r].id, cols[c].id);
}

describe('the keys of a table cell', () => {
	it('Tab and Shift+Tab walk the cells in reading order, wrapping rows, the caret at the end', async () => {
		// Mutation caught: no wrap from a row's last cell to the next row's first; the caret at 0 instead of the end;
		// Shift+Tab in the first cell leaving the table.
		const { ed, user, ids } = await page([tableBlock(data([['a', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 1)), 0);
		await user.keyboard('{Tab}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 1, 0), 1]);
		await user.keyboard('{Shift>}{Tab}{/Shift}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 0, 1), 1]);
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 0)), 0);
		await user.keyboard('{Shift>}{Tab}{/Shift}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 0, 0), 0]);
	});

	it('Tab in the last cell adds a row as one step, the caret in its first cell; Ctrl+Z takes it back to the last cell', async () => {
		// Mutation caught: no row added past the last cell; the add's step not anchored at the cell (the caret lost
		// on undo).
		const { ed, user, ids } = await page([tableBlock(data([['a', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		const last = keyAt(ed.model, t, 1, 1);
		await focusAt(user, cellEl(ed.container, last), 1);
		await user.keyboard('{Tab}');
		await tick();
		expect(grid(ed.model, t).rows.length).toBe(3);
		expect(caretState()).toEqual([keyAt(ed.model, t, 2, 0), 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).rows.length).toBe(2));
		expect(caretState()).toEqual([last, 1]);
	});

	it('Enter goes to the cell below, in the last row adds a row in the same column, and Shift+Enter breaks the line', async () => {
		// Mutation caught: Enter left to the browser (a `<div>` in the cell); the new row's caret in the first column;
		// Shift+Enter prevented.
		const { ed, user, ids } = await page([tableBlock(data([['ab', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 1)), 0);
		await user.keyboard('{Enter}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 1, 1), 1]);
		await user.keyboard('{Enter}');
		await tick();
		expect(grid(ed.model, t).rows.length).toBe(3);
		expect(caretState()).toEqual([keyAt(ed.model, t, 2, 1), 0]);
		const { rows, cols } = grid(ed.model, t);
		expect(ed.model.cell(t, rows[0].id, cols[1].id)).toBe('b');
		expect(ed.model.cell(t, rows[1].id, cols[1].id)).toBe('d');
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 0)), 1);
		await user.keyboard('{Shift>}{Enter}{/Shift}');
		await tick();
		expect(ed.model.cell(t, rows[0].id, cols[0].id)).toBe('a<br>b');
		expect(grid(ed.model, t).rows.length).toBe(3);
	});

	it('↑ and ↓ move by row in the column, and leave the table only from its first and last rows', async () => {
		// Mutation caught: the page's block arrows used inside the table (↓ leaves it from the first row); a middle
		// row leaving it.
		const { ed, user, ids } = await page([
			para('above'),
			tableBlock(data([['a', 'b'], ['c', 'd'], ['e', 'f']])),
			para('below')
		]);
		const [above, t, below] = ids;
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 1)), 1);
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(keyAt(ed.model, t, 1, 1));
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(keyAt(ed.model, t, 2, 1));
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(below);
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 0)), 0);
		await user.keyboard('{ArrowUp}');
		expect(caretState()[0]).toBe(above);
	});

	it('↓ from above lands in the first row\'s cell under the caret, ↑ from below in the last row, ↓ from the title in a first-block table', async () => {
		// Mutation caught: the table passed over as a divider is (no `tableEntry` in the walk); the x ignored (the
		// first cell taken); the title skipping a table that is the page's first block.
		const { ed, user, ids } = await page([
			para('x'.repeat(20)),
			tableBlock(data([['a', 'b'], ['c', 'd'], ['e', 'f']], [60, 300])),
			para('below')
		]);
		const [above, t, below] = ids;
		await focusAt(user, ed.txt(above), 20);
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(keyAt(ed.model, t, 0, 1));
		await focusAt(user, ed.txt(below), 0);
		await user.keyboard('{ArrowUp}');
		expect([keyAt(ed.model, t, 2, 0), keyAt(ed.model, t, 2, 1)]).toContain(caretState()[0]);

		const first = await page([tableBlock(data([['a', 'b'], ['c', 'd']])), para('after')]);
		const t2 = first.ids[0];
		const title = first.ed.title();
		await focusAt(first.user, title, (title.textContent ?? '').length);
		await first.user.keyboard('{ArrowDown}');
		expect([keyAt(first.ed.model, t2, 0, 0), keyAt(first.ed.model, t2, 0, 1)]).toContain(caretState()[0]);
	});

	it('← and → at the text\'s edges walk the cells and leave the table at its ends', async () => {
		// Mutation caught: `arrowHorizontal` run from a cell (its neighbour walk does not know a cell key and lands in
		// the title); the walk not wrapping rows; the page's ← not entering a table from below.
		const { ed, user, ids } = await page([para('above'), tableBlock(data([['a', 'b'], ['c', 'd']])), para('below')]);
		const [above, t, below] = ids;
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 0)), 1);
		await user.keyboard('{ArrowRight}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 0, 1), 0]);
		setCaret(cellEl(ed.container, keyAt(ed.model, t, 0, 1)), 1);
		await user.keyboard('{ArrowRight}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 1, 0), 0]);
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 1, 1)), 1);
		await user.keyboard('{ArrowRight}');
		expect(caretState()).toEqual([below, 0]);
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 0)), 0);
		await user.keyboard('{ArrowLeft}');
		expect(caretState()).toEqual([above, 5]);
		await focusAt(user, ed.txt(below), 0);
		await user.keyboard('{ArrowLeft}');
		expect(caretState()).toEqual([keyAt(ed.model, t, 1, 1), 1]);
	});

	it('Escape in a cell selects the table block', async () => {
		// Mutation caught: Escape unhandled in a cell.
		const { ed, user, ids } = await page([tableBlock(data([['a', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 0, 0)), 0);
		await user.keyboard('{Escape}');
		await tick();
		const selected = [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.getAttribute('data-id'));
		expect(selected).toEqual([t]);
	});

	it('Ctrl+Shift+E over a cell\'s words makes them an equation of the cell, and Enter on it opens its editor', async () => {
		// Mutation caught: the chord unhandled in a cell (falling to the page or the browser); the equation written
		// into the block's own text instead of the cell's; Enter on a selected equation moving to the cell below.
		const { ed, user, ids } = await page([tableBlock(data([['ab', 'c'], ['d', 'e']]))]);
		const [t] = ids;
		const el = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		await focusAt(user, el, 0);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await user.keyboard('{Control>}{Shift>}e{/Shift}{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).rows[0].cells[0].html).toBe('<span data-tex="">ab</span>'));
		const field = (): HTMLTextAreaElement | null => document.querySelector('[data-texpop] textarea');
		expect(field()?.value).toBe('ab');
		await user.keyboard('{Escape}');
		await vi.waitFor(() => expect(field()).toBeNull());
		const live = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		const chip = live.querySelector('span[data-tex]') as HTMLElement;
		const range = document.createRange();
		range.selectNode(chip);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(field()?.value).toBe('ab'));
		await user.keyboard('{Escape}');
		expect(grid(ed.model, t).rows[1].cells[0].html).toBe('d');
	});

	it('Ctrl+D in a cell changes nothing', async () => {
		// Mutation caught: the chord falling through to a block-level duplicate.
		const { ed, user, ids } = await page([para('top'), tableBlock(data([['ab', 'b'], ['c', 'd']]))]);
		const [, t] = ids;
		const before = shape(ed.model);
		const el = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		await focusAt(user, el, 0);
		const range = document.createRange();
		range.selectNodeContents(el);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		await user.keyboard('{Control>}d{/Control}');
		await tick();
		expect(shape(ed.model)).toEqual(before);
		expect(ed.model.blocks().filter((b) => b.type === 'table').length).toBe(1);
		expect(ed.model.block(t)?.html ?? '').toBe('');
		const { rows, cols } = grid(ed.model, t);
		expect(ed.model.cell(t, rows[0].id, cols[0].id)).toBe('ab');
		expect(el.innerHTML).toBe('ab');
	});
});

describe('Backspace and Delete next to a table', () => {
	it('Backspace at the start of the paragraph after a table selects the table, an empty paragraph going first; Delete before one selects it', async () => {
		// Mutation caught: the old "remove the block above" rule deleting the table on one key; the empty paragraph
		// left standing; Delete pulling the table in or deleting it.
		const { ed, user, ids } = await page([para('top'), tableBlock(data([['a', 'b'], ['c', 'd']])), para(''), para('end')]);
		const [, t, p, end] = ids;
		const was = shape(ed.model);
		await focusAt(user, ed.txt(p), 0);
		await user.keyboard('{Backspace}');
		await tick();
		expect(ed.model.blocks().map((b) => b.id)).toEqual([ids[0], t, end]);
		const selected = (): string[] =>
			[...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.getAttribute('data-id') ?? '');
		expect(selected()).toEqual([t]);
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.blocks().some((b) => b.type === 'table')).toBe(false));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.blocks().map((b) => b.id)).toEqual([ids[0], t, end]));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual(was));

		const second = await page([para('ab'), tableBlock(data([['a', 'b'], ['c', 'd']]))]);
		const [q, t2] = second.ids;
		const kept = shape(second.ed.model);
		await focusAt(second.user, second.ed.txt(q), 2);
		await second.user.keyboard('{Delete}');
		await tick();
		expect(shape(second.ed.model)).toEqual(kept);
		const selected2 = [...second.ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) =>
			el.getAttribute('data-id')
		);
		expect(selected2).toEqual([t2]);
	});

	it("Backspace in the page's last, empty paragraph under a table selects the table and keeps the paragraph", async () => {
		// Mutation caught: the "not the page's last row" check dropped (the paragraph would go and the table would end
		// the page), or the selection skipped on that path.
		const { ed, user, ids } = await page([para('top'), tableBlock(data([['a', 'b'], ['c', 'd']])), para('')]);
		const [, t, p] = ids;
		await focusAt(user, ed.txt(p), 0);
		await user.keyboard('{Backspace}');
		await tick();
		expect(ed.model.blocks().map((b) => b.id)).toEqual(ids);
		const selected = [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) =>
			el.getAttribute('data-id')
		);
		expect(selected).toEqual([t]);
		expect(ed.undo.canUndo()).toBe(false);
	});
});
