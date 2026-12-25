/**
 * A range's clipboard and a cell's paste in real Chromium (`table-clip.ts`, the sink's handlers in `TableBlock.svelte`,
 * the cell's `paste` in `table-cell.ts`): a copy and a cut of a range, a grid pasted onto a range or at a caret in a
 * cell, the table grown to fit and cut at its limits, a one-line paste with its inline marks, the 1 MiB refusal, and
 * a picture pasted into a cell. A clipboard event is a `ClipboardEvent` with its own `DataTransfer` dispatched on the
 * focused sink or cell; `./media/upload` is mocked as in `media/paste.browser.test.ts`. Each test names in a comment
 * the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { BLOCKS_MIME, readBlocks } from './block-clipboard';
import { caretState, focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { TableData, TableView } from './model/schema';
import { PASTE_MAX_BYTES } from './paste-blocks';
import { clipGrid, putGrid } from './table-clip';
import { cellKey } from './table-cell';
import { clearRange, setRange } from './table-range.svelte';
import type { CellId, RangeHost } from './table-range.svelte';

// A refused paste answers with the toast: the queue stands in as a spy, as in `link.browser.test.ts`.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

const uploadMocks = vi.hoisted(() => ({
	asset: vi.fn(() => new Promise(() => {})),
	limit: vi.fn(async () => 10_485_760)
}));
vi.mock('./media/upload', () => ({ uploadAsset: uploadMocks.asset, uploadLimit: uploadMocks.limit }));

type User = ReturnType<typeof userEvent.setup>;

const peers: Y.Doc[] = [];
afterEach(() => {
	clearRange();
	toastSpy.mockClear();
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
});

/** The live grid of table `id`; throws when it is not a table. */
function grid(ed: Editor, id: string): TableView {
	const table = ed.model.block(id)?.table;
	if (table === undefined) throw new Error(`no table ${id}`);
	return table;
}

/** A grid of plain columns whose cells hold `rows`' strings. */
function cellsOf(rows: string[][]): TableData {
	return { cols: rows[0].map(() => ({})), rows: rows.map((row) => ({ cells: row.map((html) => ({ html })) })) };
}

/** A page holding one table made from `data`; the table's id and the user. */
async function tablePage(data: TableData): Promise<{ ed: Editor; user: User; t: string }> {
	let t = '';
	const ed = setup((model) => {
		[t] = model.insert({}, [{ type: 'table', indent: 0, table: data }]);
	});
	await tick();
	return { ed, user: userEvent.setup(), t };
}

/** Cell (`r`, `c`) of table `t` by index, as ids. */
function idAt(ed: Editor, t: string, r: number, c: number): CellId {
	const g = grid(ed, t);
	return [g.rows[r].id, g.cols[c].id];
}

/** The editable of cell (`r`, `c`). */
function cellEl(ed: Editor, t: string, r: number, c: number): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>(`[data-edit="${cellKey(t, ...idAt(ed, t, r, c))}"]`);
	if (el === null) throw new Error(`no cell ${r},${c}`);
	return el;
}

/** The texts of the table's cells, row by row. */
function texts(ed: Editor, t: string): string[][] {
	return grid(ed, t).rows.map((row) => row.cells.map((cell) => cell.html));
}

/** The sink of table `t`, or the page's first table's. */
function sink(ed: Editor, t?: string): HTMLTextAreaElement {
	const scope = t === undefined ? '' : `.blk[data-id="${t}"] `;
	const el = ed.container.querySelector<HTMLTextAreaElement>(`${scope}.tbl-sink`);
	if (el === null) throw new Error('no table sink');
	return el;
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

/** A range on table `t` from cell `a` to cell `b` (indexes), as `setRange` stands one: the sink focused. */
async function rangeOn(ed: Editor, t: string, a: [number, number], b: [number, number]): Promise<void> {
	const host = { id: t, nav: { selection: null } } as unknown as Pick<RangeHost, 'nav' | 'id'>;
	setRange(host, sink(ed, t), idAt(ed, t, ...a), idAt(ed, t, ...b));
	await tick();
	expect(document.activeElement).toBe(sink(ed, t));
}

/** A clipboard event of `kind` dispatched on `el`, its clipboard holding `data` and `files`. */
function fire(
	el: HTMLElement,
	kind: 'copy' | 'cut' | 'paste',
	data: Record<string, string> = {},
	files: readonly File[] = []
): { event: ClipboardEvent; dt: DataTransfer } {
	const dt = new DataTransfer();
	for (const file of files) dt.items.add(file);
	for (const [type, value] of Object.entries(data)) dt.setData(type, value);
	const event = new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: dt });
	el.dispatchEvent(event);
	return { event, dt };
}

const GRID = [
	['a', 'b', 'c'],
	['d', 'e', 'f'],
	['g', 'h', 'i']
];

describe('a range on the clipboard', () => {
	it('copy of a range writes the box as a table, HTML and tab-separated text', async () => {
		// Mutation caught: the whole table copied; `hrow` carried from a box below the first row; a cell's line break
		// left in the TSV.
		const data = cellsOf([['a', 'b', 'c'], ['d', 'e', 'f<br>g'], ['g', 'h', 'i']]);
		data.hrow = true;
		data.cols[1].width = 200;
		data.rows[1].color = 'orange';
		data.rows[2].cells[2].color = 'brown';
		const { ed, t } = await tablePage(data);
		await rangeOn(ed, t, [1, 1], [2, 2]);
		const { event, dt } = fire(sink(ed), 'copy');
		expect(event.defaultPrevented).toBe(true);
		const blocks = readBlocks(dt);
		expect(blocks).toEqual([
			{
				type: 'table',
				indent: 0,
				html: '',
				table: {
					cols: [{ width: 200 }, {}],
					rows: [
						{ color: 'orange', cells: [{ html: 'e' }, { html: 'f<br>g' }] },
						{ cells: [{ html: 'h' }, { html: 'i', color: 'brown' }] }
					]
				}
			}
		]);
		expect(dt.getData('text/plain')).toBe('e\tf g\nh\ti');
		const html = dt.getData('text/html');
		expect(html).toContain('<td data-color="orange">e</td>');
		expect(html).not.toContain('<th');
		expect(html).not.toContain('>a<');

		await rangeOn(ed, t, [0, 0], [0, 1]);
		const top = fire(sink(ed), 'copy');
		expect(readBlocks(top.dt)?.[0].table?.hrow).toBe(true);
		expect(top.dt.getData('text/plain')).toBe('a\tb');
	});

	it('cut writes the clipboard and clears the range in one step; Ctrl+Z brings the text back', async () => {
		// Mutation caught: cut without the clear; a clear per cell.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await rangeOn(ed, t, [0, 0], [1, 1]);
		const { event, dt } = fire(sink(ed), 'cut');
		expect(event.defaultPrevented).toBe(true);
		expect(dt.getData('text/plain')).toBe('a\tb\nd\te');
		expect(readBlocks(dt)).not.toBeNull();
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['', '', 'c'], ['', '', 'f'], ['g', 'h', 'i']]));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual(GRID));
	});
});

describe('a grid pasted', () => {
	it('a tab-separated grid pasted onto a one-cell range at the last row grows the table and selects what it wrote', async () => {
		// Mutation caught: rows added before the start; two steps.
		const { ed, user, t } = await tablePage(cellsOf([['a', 'b'], ['c', 'd']]));
		await rangeOn(ed, t, [1, 1], [1, 1]);
		const { event } = fire(sink(ed), 'paste', { 'text/plain': '1\t2\n3\t4' });
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['a', 'b', ''], ['c', '1', '2'], ['', '3', '4']]));
		await vi.waitFor(() => expect(picked(ed)).toEqual(['1,1', '1,2', '2,1', '2,2']));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['a', 'b'], ['c', 'd']]));
		await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t, ...idAt(ed, t, 1, 1)), 0]));
	});

	it('one value pasted onto a 2 × 2 range fills its four cells', async () => {
		// Mutation caught: the fill only into the anchor.
		const { ed, t } = await tablePage(cellsOf(GRID));
		await rangeOn(ed, t, [0, 1], [1, 2]);
		fire(sink(ed), 'paste', { 'text/plain': 'z' });
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['a', 'z', 'z'], ['d', 'z', 'z'], ['g', 'h', 'i']]));
		expect(picked(ed)).toEqual(['0,1', '0,2', '1,1', '1,2']);
	});

	it("a spreadsheet's grid pasted at a caret in a cell writes from that cell; a line without a tab goes in at the caret", async () => {
		// Mutation caught: a one-cell grid overwriting the cell; a grid written from (0, 0) instead of the caret's cell.
		const { ed, user, t } = await tablePage(cellsOf([['12', 'p'], ['q', 'r']]));
		await focusAt(user, cellEl(ed, t, 1, 0), 1);
		const grid2 = fire(cellEl(ed, t, 1, 0), 'paste', { 'text/plain': 'a\tb' });
		expect(grid2.event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['12', 'p'], ['a', 'b']]));
		await vi.waitFor(() => expect(picked(ed)).toEqual(['1,0', '1,1']));

		await focusAt(user, cellEl(ed, t, 0, 0), 1);
		const line = fire(cellEl(ed, t, 0, 0), 'paste', { 'text/plain': 'xy' });
		expect(line.event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['1xy2', 'p'], ['a', 'b']]));
		expect(caretState()).toEqual([cellKey(t, ...idAt(ed, t, 0, 0)), 3]);
	});

	it("a grid pasted at a caret in the second column writes from that column, the first column's text kept", async () => {
		// Mutation caught: the grid written from column 0 instead of the caret's column (the first column's text lost).
		const { ed, user, t } = await tablePage(cellsOf([['keep', 'p', 'q'], ['also', 'r', 's']]));
		await focusAt(user, cellEl(ed, t, 0, 1), 0);
		fire(cellEl(ed, t, 0, 1), 'paste', { 'text/plain': '1\t2\n3\t4' });
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['keep', '1', '2'], ['also', '3', '4']]));
	});

	it("a code editor's tab-separated text pasted at a cell's caret goes in as one line, the cells beside it kept", async () => {
		// Mutation caught: `clipGrid` without `loose` answering a grid for formatted text that is no table (its HTML
		// check dropped) — the code's tabs and lines would be written over the neighbouring cells.
		const { ed, user, t } = await tablePage(cellsOf([['', 'p'], ['q', 'r']]));
		await focusAt(user, cellEl(ed, t, 0, 0), 0);
		fire(cellEl(ed, t, 0, 0), 'paste', {
			'text/html': '<div style="white-space: pre;"><div><span>a\tb</span></div><div><span>c\td</span></div></div>',
			'text/plain': 'a\tb\nc\td'
		});
		await vi.waitFor(() => expect(texts(ed, t)).toEqual([['a\tb c\td', 'p'], ['q', 'r']]));
	});

	it('a one-line paste into a cell is an undo step of its own, between the typing before and after it', async () => {
		// Mutation caught: the paste written through the cell's typing run (one Ctrl+Z taking back the paste with the
		// letters typed before it, or the letter after it with the paste).
		const { ed, user, t } = await tablePage(cellsOf([['', '']]));
		const key = cellKey(t, ...idAt(ed, t, 0, 0));
		await focusAt(user, cellEl(ed, t, 0, 0), 0);
		await user.keyboard('ab');
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('ab'));
		fire(cellEl(ed, t, 0, 0), 'paste', { 'text/plain': 'XY' });
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('abXY'));
		await user.keyboard('c');
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('abXYc'));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('abXY'));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('ab'));
		await vi.waitFor(() => expect(caretState()).toEqual([key, 2]));
	});

	it('multi-line text pasted into a cell goes in as one line, its inline marks kept', async () => {
		// Mutation caught: the marks dropped; the line breaks kept; the HTML not sanitised.
		const { ed, user, t } = await tablePage(cellsOf([['', ''], ['', '']]));
		await focusAt(user, cellEl(ed, t, 0, 0), 0);
		fire(cellEl(ed, t, 0, 0), 'paste', { 'text/plain': 'a\n  b' });
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('a b'));

		await focusAt(user, cellEl(ed, t, 0, 1), 0);
		fire(cellEl(ed, t, 0, 1), 'paste', { 'text/html': '<p><b>x</b></p><p>y</p>', 'text/plain': 'x\ny' });
		await vi.waitFor(() => expect(texts(ed, t)[0][1]).toBe('<b>x</b> y'));

		await focusAt(user, cellEl(ed, t, 1, 0), 0);
		fire(cellEl(ed, t, 1, 0), 'paste', { 'text/html': '<script>z</script>w', 'text/plain': 'zw' });
		await vi.waitFor(() => expect(texts(ed, t)[1][0]).toBe('w'));
		expect(texts(ed, t)[1][1]).toBe('');
	});

	it('a paste past 1 MiB is refused in a cell and on a range, the table unchanged', async () => {
		// Mutation caught: either path without its check; the cell's inline HTML not measured.
		const { ed, user, t } = await tablePage(cellsOf(GRID));
		await focusAt(user, cellEl(ed, t, 0, 0), 1);
		const inCell = fire(cellEl(ed, t, 0, 0), 'paste', { 'text/plain': 'x'.repeat(PASTE_MAX_BYTES + 1) });
		expect(inCell.event.defaultPrevented).toBe(true);
		await tick();
		expect(texts(ed, t)).toEqual(GRID);
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
		toastSpy.mockClear();

		// a clipboard holding only HTML: the plain-text check sees 0 bytes, the inline HTML kept is over the limit
		const rich = fire(cellEl(ed, t, 0, 0), 'paste', { 'text/html': `<p><b>${'x'.repeat(PASTE_MAX_BYTES + 1)}</b></p>` });
		expect(rich.event.defaultPrevented).toBe(true);
		await tick();
		expect(texts(ed, t)).toEqual(GRID);
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
		toastSpy.mockClear();

		const cells = Array.from({ length: 60 }, () => `<td>${'y'.repeat(20)}</td>`).join('');
		const html = `<table><tbody>${`<tr>${cells}</tr>`.repeat(1000)}</tbody></table>`;
		await rangeOn(ed, t, [0, 0], [0, 0]);
		const onRange = fire(sink(ed), 'paste', { 'text/html': html });
		expect(onRange.event.defaultPrevented).toBe(true);
		await tick();
		expect(texts(ed, t)).toEqual(GRID);
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
	}, 60_000);

	it('a grid at the column limit is cut at the 60th column; a crossing cell stays made after Ctrl+Z', async () => {
		// Mutation caught: the limit ignored; the crossing made inside the step (the undo would delete it).
		let t = '';
		let s = '';
		const ed = setup((model) => {
			[t, s] = model.insert({}, [
				{ type: 'table', indent: 0, table: cellsOf([Array.from({ length: 59 }, (_, i) => `c${i}`)]) },
				{ type: 'table', indent: 0, table: cellsOf([['a', 'b'], ['c', 'd']]) }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await rangeOn(ed, t, [0, 58], [0, 58]);
		fire(sink(ed, t), 'paste', { 'text/plain': 'p\tq\tr' });
		await vi.waitFor(() => expect(grid(ed, t).cols.length).toBe(60));
		expect(texts(ed, t)[0].slice(57)).toEqual(['c57', 'p', 'q']);
		clearRange();

		// a row added here and a column added by a peer at once: their crossing cell is not made
		const doc2 = new Y.Doc();
		peers.push(doc2);
		syncInto(ed.doc, doc2);
		const model2 = new PageModel(doc2);
		let row = '';
		let col = '';
		ed.model.editTable(s, (table) => {
			row = table.addRow({});
		});
		model2.editTable(s, (table) => {
			col = table.addCol({});
		});
		syncInto(doc2, ed.doc);
		await tick();
		const rowCells = (): Y.Map<Y.Text> =>
			((ed.doc.getMap('blocks').get(s) as Y.Map<unknown>).get('rows') as Y.Map<Y.Map<unknown>>)
				.get(row)
				?.get('cells') as Y.Map<Y.Text>;
		expect(rowCells().has(col)).toBe(false);
		const r = grid(ed, s).rows.findIndex((one) => one.id === row);
		const c = grid(ed, s).cols.findIndex((one) => one.id === col);
		await rangeOn(ed, s, [r, c], [r, c]);
		fire(sink(ed, s), 'paste', { 'text/plain': 'v' });
		await vi.waitFor(() => expect(ed.model.cell(s, row, col)).toBe('v'));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.cell(s, row, col)).toBe(''));
		expect(rowCells().get(col)).toBeInstanceOf(Y.Text);
	});

	it('a picture pasted into a cell lands after the table', async () => {
		// Mutation caught: the file dropped; the file inserted before the table.
		const { ed, user, t } = await tablePage(cellsOf([['a', 'b'], ['c', 'd']]));
		await focusAt(user, cellEl(ed, t, 0, 0), 1);
		const png = new File(['x'], 'p.png', { type: 'image/png' });
		const { event } = fire(cellEl(ed, t, 0, 0), 'paste', {}, [png]);
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(ed.model.blocks().map((b) => b.type)).toEqual(['table', 'image']));
		expect(texts(ed, t)).toEqual([['a', 'b'], ['c', 'd']]);
	});
});

describe("a comment's mark pasted into a table", () => {
	it('one marked value over many cells carries no mark', async () => {
		// Catches: one thread standing in four places after a fill.
		const U = '11111111-1111-4111-8111-111111111111';
		const value = `a<span data-comment="${U}">b</span>`;
		const clip = new DataTransfer();
		clip.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks: [{ type: 'p', indent: 0, html: value }] }));
		expect(clipGrid(clip, true)).toEqual([['ab']]);
		const kept = clipGrid(clip, true, () => true);
		expect(kept).toEqual([[value]]);

		const { ed, t } = await tablePage(cellsOf([['', ''], ['', '']]));
		const host = { model: ed.model, undo: ed.undo, id: t } as unknown as RangeHost;
		expect(putGrid(host, null, [0, 0], kept ?? [], { r0: 0, c0: 0, r1: 1, c1: 1 }, null)).toBe(true);
		expect(texts(ed, t)).toEqual([['ab', 'ab'], ['ab', 'ab']]);
		expect(putGrid(host, null, [1, 1], kept ?? [], null, null)).toBe(true);
		expect(texts(ed, t)).toEqual([['ab', 'ab'], ['ab', value]]);
	});

	it('an equation block on the clipboard is an equation in its cell, and so is one pasted at a cell\'s caret', async () => {
		// Catches: an equation block's TeX dropped from the grid or the line (it is plain text, read under `text`, not
		// `html`), or written as escaped text instead of an equation.
		const clip = new DataTransfer();
		clip.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks: [{ type: 'equation', indent: 0, html: 'x^2' }] }));
		expect(clipGrid(clip, true)).toEqual([['<span data-tex="">x^2</span>']]);

		const { ed, user, t } = await tablePage(cellsOf([['', '']]));
		await focusAt(user, cellEl(ed, t, 0, 0), 0);
		const math = '<math display="block"><semantics><mi>y</mi><annotation encoding="application/x-tex">y_1</annotation></semantics></math>';
		fire(cellEl(ed, t, 0, 0), 'paste', { 'text/html': `<p>a</p>${math}`, 'text/plain': 'a\ny1' });
		await vi.waitFor(() => expect(texts(ed, t)[0][0]).toBe('a <span data-tex="">y_1</span>'));
	});
});
