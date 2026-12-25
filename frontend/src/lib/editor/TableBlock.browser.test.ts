/**
 * The table block in real Chromium (D-031): `/table`, the grid drawn, typing in a cell through its own typing path,
 * a peer's change re-read into the cell it touched, the crossing cell, the `+` bars, the read-only preview and a
 * link's click in a cell. Driven by real typing over the shared harness; a peer is a second `Y.Doc` synced with
 * `syncInto`. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretOffset } from './caret';
import { caretState, focusAt, setup, shape, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { TABLE_MAX_COLS, TABLE_MAX_ROWS } from './model/schema';
import type { TableData, TableView } from './model/schema';
import { PageUndo } from './model/undo';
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

/** A page holding one table made from `data` (the default 3 × 2 without), its id, and the user. */
async function tablePage(data?: TableData): Promise<{ ed: Editor; user: ReturnType<typeof userEvent.setup>; t: string }> {
	let t = '';
	const ed = setup((model) => {
		[t] = model.insert({}, [data === undefined ? { type: 'table', indent: 0 } : { type: 'table', indent: 0, table: data }]);
	});
	await tick();
	return { ed, user: userEvent.setup(), t };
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

describe('/table', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('/table in an empty paragraph puts a 3 × 2 table in its place, the caret in its first cell, and one Ctrl+Z brings the paragraph back', async () => {
		// Mutation caught: the row run through `convertTo` (refused, nothing happens); the paragraph left standing;
		// the caret left nowhere.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('/table');
		await expect.poll(() => document.querySelector('.menu-slash[data-slot="menu-content"]') !== null).toBe(true);
		await user.keyboard('{Enter}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks.map((b) => b.type)).toEqual(['table']);
		const t = blocks[0].id;
		const table = grid(ed.model, t);
		expect([table.rows.length, table.cols.length]).toEqual([3, 2]);
		expect(caretState()).toEqual([cellKey(t, table.rows[0].id, table.cols[0].id), 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '/table', 0]]));
	});

	it('/table after text puts the table right after its block, the text kept', async () => {
		// Mutation caught: the written paragraph removed.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('/table');
		await expect.poll(() => document.querySelector('.menu-slash[data-slot="menu-content"]') !== null).toBe(true);
		await user.keyboard('{Enter}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks.map((b) => [b.id === a, b.type, b.html ?? ''])).toEqual([
			[true, 'p', 'ab'],
			[false, 'table', '']
		]);
		const table = grid(ed.model, blocks[1].id);
		expect(caretState()).toEqual([cellKey(blocks[1].id, table.rows[0].id, table.cols[0].id), 0]);
	});
});

describe('typing in a cell', () => {
	it('typing in a cell is stored in that cell only, as one step whose Ctrl+Z puts the caret back in the cell', async () => {
		// Mutation caught: the cell written through the block's text; `applyRestore` ignoring `cell`; `verify` not
		// run after a cell's write.
		const { ed, user, t } = await tablePage({
			cols: [{}, {}],
			rows: [{ cells: [{ html: 'p' }, { html: 'q' }] }, { cells: [{ html: 'r' }, { html: 'ab' }] }]
		});
		const { rows, cols } = grid(ed.model, t);
		const [r0, r1] = [rows[0].id, rows[1].id];
		const [c0, c1] = [cols[0].id, cols[1].id];
		const key = cellKey(t, r1, c1);
		await focusAt(user, cellEl(ed.container, key), 1);
		await user.keyboard('XY');
		expect(ed.model.cell(t, r1, c1)).toBe('aXYb');
		expect([ed.model.cell(t, r0, c0), ed.model.cell(t, r0, c1), ed.model.cell(t, r1, c0)]).toEqual(['p', 'q', 'r']);
		expect(ed.model.block(t)?.html ?? '').toBe('');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.cell(t, r1, c1)).toBe('ab'));
		expect(caretState()).toEqual([key, 1]);
		const el = cellEl(ed.container, key);
		expect(el.innerHTML).toBe('ab');
		document.execCommand('insertHTML', false, '<img src="x">Z');
		await tick();
		expect(el.querySelector('img')).toBeNull();
		expect(el.innerHTML).toBe(ed.model.cell(t, r1, c1));
		expect(ed.model.cell(t, r1, c1)).toBe('aZb');
	});

	it("a peer's typing shows in its cell with the caret after the same character, and the next keystroke keeps it", async () => {
		// Mutation caught: no table observer (a cell never re-reads); the caret not mapped; a stale cell whose
		// keystroke writes over the peer's `P`.
		const { ed, user, t } = await tablePage({
			cols: [{}, {}],
			rows: [{ cells: [{ html: 'abcd' }, { html: '' }] }, { cells: [{ html: '' }, { html: '' }] }]
		});
		const { rows, cols } = grid(ed.model, t);
		const [r0, r1, c0] = [rows[0].id, rows[1].id, cols[0].id];
		const el = cellEl(ed.container, cellKey(t, r0, c0));
		await focusAt(user, el, 2);
		const peer = peerOf(ed);
		peer.model.setCell(t, r0, c0, 'Pabcd');
		peer.model.setCell(t, r1, c0, 'xy');
		syncInto(peer.doc, ed.doc);
		await tick();
		expect(el.textContent).toBe('Pabcd');
		expect(caretOffset(el)).toBe(3);
		expect(cellEl(ed.container, cellKey(t, r1, c0)).textContent).toBe('xy');
		await user.keyboard('Z');
		expect(ed.model.cell(t, r0, c0)).toBe('PabZcd');
	});

	it("a peer's typing in a cell mid-composition waits for its end, and the composed word goes in whole", async () => {
		// Mutation caught: the table's observer redrawing a composing cell (the IME loses its node); the cell's write
		// made "the text equal to the DOM" (the peer's `P` and `Z` taken back); `compositionend` not drawing the cell.
		const { ed, user, t } = await tablePage({
			cols: [{}, {}],
			rows: [{ cells: [{ html: 'ab' }, { html: '' }] }, { cells: [{ html: '' }, { html: '' }] }]
		});
		const { rows, cols } = grid(ed.model, t);
		const [r0, c0] = [rows[0].id, cols[0].id];
		const el = cellEl(ed.container, cellKey(t, r0, c0));
		await focusAt(user, el, 2);
		const peer = peerOf(ed);
		const step = async (shown: string): Promise<void> => {
			el.textContent = shown;
			const range = document.createRange();
			range.selectNodeContents(el);
			range.collapse(false);
			document.getSelection()?.removeAllRanges();
			document.getSelection()?.addRange(range);
			el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
			await tick();
		};
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		await step('ab日');
		syncInto(ed.doc, peer.doc);
		peer.model.setCell(t, r0, c0, 'Pab日');
		peer.model.setCell(t, r0, c0, 'Pab日Z');
		syncInto(peer.doc, ed.doc);
		await tick();
		expect(el.textContent).toBe('ab日');
		await step('ab日本');
		expect(ed.model.cell(t, r0, c0)).toBe('Pab日本Z');
		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		await tick();
		expect(el.textContent).toBe('Pab日本Z');
		expect(caretOffset(el)).toBe(5);
	});

	it('two keystrokes into a crossing cell stay in order, and Ctrl+Z takes them back but not the cell', async () => {
		// Mutation caught: `syncCells` skipping only `LOCAL` writes (the `CROSSING` making re-reads the cell
		// mid-keystroke: `wq`); the making inside the undo step.
		const { ed, user, t } = await tablePage();
		const peer = peerOf(ed);
		let col = '';
		let row = '';
		peer.model.editTable(t, (table) => {
			col = table.addCol({});
		});
		ed.model.editTable(t, (table) => {
			row = table.addRow({});
		});
		syncInto(peer.doc, ed.doc);
		syncInto(ed.doc, peer.doc);
		await tick();
		expect(ed.model.cell(t, row, col)).toBe('');
		const key = cellKey(t, row, col);
		await focusAt(user, cellEl(ed.container, key), 0);
		await user.keyboard('qw');
		expect(ed.model.cell(t, row, col)).toBe('qw');
		expect(caretState()).toEqual([key, 2]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.cell(t, row, col)).toBe(''));
		const rowMap = (ed.doc.getMap('blocks').get(t) as Y.Map<unknown>).get('rows') as Y.Map<Y.Map<unknown>>;
		const cells = rowMap.get(row)?.get('cells') as Y.Map<unknown>;
		expect(cells.get(col)).toBeInstanceOf(Y.Text);
	});
});

describe('the grid drawn', () => {
	it('header row and column draw as th, a cell shows its own colour else its row\'s else its column\'s, a width sets the column', async () => {
		// Mutation caught: header cells as `td`; the colour precedence reversed; the width ignored.
		const { ed, t } = await tablePage({
			hrow: true,
			hcol: true,
			cols: [{}, { width: 200, color: 'green' }],
			rows: [
				{ color: 'red_bg', cells: [{ html: 'a' }, { html: 'b' }] },
				{ cells: [{ html: 'c', color: 'blue' }, { html: 'd' }] },
				{ cells: [{ html: 'e' }, { html: 'f', color: 'blue' }] }
			]
		});
		const trs = [...ed.container.querySelectorAll<HTMLElement>('.tbl tr')];
		const drawn = trs.map((tr) =>
			[...tr.children].map((cell) => [cell.tagName.toLowerCase(), cell.getAttribute('data-color')])
		);
		expect(drawn).toEqual([
			[['th', 'red_bg'], ['th', 'red_bg']],
			[['th', 'blue'], ['td', 'green']],
			[['th', null], ['td', 'blue']]
		]);
		const { cols } = grid(ed.model, t);
		for (const tr of trs) {
			const second = tr.querySelector<HTMLElement>(`[data-col="${cols[1].id}"]`) as HTMLElement;
			expect(second.style.width).toBe('200px');
			expect(Math.round(second.getBoundingClientRect().width)).toBeGreaterThanOrEqual(200);
			const first = tr.querySelector<HTMLElement>(`[data-col="${cols[0].id}"]`) as HTMLElement;
			expect(first.style.width).toBe('');
		}
	});

	it('the + bars add a row, a column, or both, one step each, the caret in the new cell', async () => {
		// Mutation caught: a bar wired to the wrong change; the corner as two steps or without the crossing cell;
		// the caret not placed.
		const { ed, user, t } = await tablePage();
		const start = grid(ed.model, t);
		const [r0, c0] = [start.rows[0].id, start.cols[0].id];
		await focusAt(user, cellEl(ed.container, cellKey(t, r0, c0)), 0);
		const bar = (which: string): HTMLElement =>
			ed.container.querySelector<HTMLElement>(`.tbl-add-${which}`) as HTMLElement;

		await user.click(bar('row'));
		let now = grid(ed.model, t);
		expect([now.rows.length, now.cols.length]).toEqual([4, 2]);
		expect(caretState()).toEqual([cellKey(t, now.rows[3].id, c0), 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).rows.length).toBe(3));
		expect(caretState()).toEqual([cellKey(t, r0, c0), 0]);

		await user.click(bar('col'));
		now = grid(ed.model, t);
		expect([now.rows.length, now.cols.length]).toEqual([3, 3]);
		expect(caretState()).toEqual([cellKey(t, r0, now.cols[2].id), 0]);

		await user.click(bar('both'));
		now = grid(ed.model, t);
		expect([now.rows.length, now.cols.length]).toEqual([4, 4]);
		const [newRow, newCol] = [now.rows[3].id, now.cols[3].id];
		expect(caretState()).toEqual([cellKey(t, newRow, c0), 0]);
		const rowMap = (ed.doc.getMap('blocks').get(t) as Y.Map<unknown>).get('rows') as Y.Map<Y.Map<unknown>>;
		const cells = rowMap.get(newRow)?.get('cells') as Y.Map<unknown>;
		expect(cells.get(newCol)).toBeInstanceOf(Y.Text);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => {
			const back = grid(ed.model, t);
			expect([back.rows.length, back.cols.length]).toEqual([3, 3]);
		});
	});

	it('the corner bar at a limit adds what it can, as one step whose Ctrl+Z takes back exactly that', async () => {
		// Mutation caught: the corner adding nothing at one limit (both or nothing); the column added and marked deleted
		// again in the step at the row limit (its Ctrl+Z changing nothing on screen, a step left behind).
		const wide = await tablePage({
			cols: Array.from({ length: TABLE_MAX_COLS }, () => ({})),
			rows: [{ cells: Array.from({ length: TABLE_MAX_COLS }, () => ({ html: '' })) }]
		});
		const w0 = grid(wide.ed.model, wide.t);
		await focusAt(wide.user, cellEl(wide.ed.container, cellKey(wide.t, w0.rows[0].id, w0.cols[0].id)), 0);
		await wide.user.click(wide.ed.container.querySelector<HTMLElement>('.tbl-add-both') as HTMLElement);
		const w1 = grid(wide.ed.model, wide.t);
		expect([w1.rows.length, w1.cols.length]).toEqual([2, TABLE_MAX_COLS]);
		expect(caretState()).toEqual([cellKey(wide.t, w1.rows[1].id, w1.cols[0].id), 0]);
		await wide.user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(wide.ed.model, wide.t).rows.length).toBe(1));
		expect(wide.ed.undo.canUndo()).toBe(false);

		const tall = await tablePage({
			cols: [{}],
			rows: Array.from({ length: TABLE_MAX_ROWS }, () => ({ cells: [{ html: '' }] }))
		});
		const t0 = grid(tall.ed.model, tall.t);
		await focusAt(tall.user, cellEl(tall.ed.container, cellKey(tall.t, t0.rows[0].id, t0.cols[0].id)), 0);
		await tall.user.click(tall.ed.container.querySelector<HTMLElement>('.tbl-add-both') as HTMLElement);
		const t1 = grid(tall.ed.model, tall.t);
		expect([t1.rows.length, t1.cols.length]).toEqual([TABLE_MAX_ROWS, 2]);
		expect(caretState()).toEqual([cellKey(tall.t, t1.rows[0].id, t1.cols[1].id), 0]);
		await tall.user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(tall.ed.model, tall.t).cols.length).toBe(1));
		expect(tall.ed.undo.canUndo()).toBe(false);
	});

	it('a table with no live row draws an empty grid whose row bar brings one back', async () => {
		// Mutation caught: the view assuming a first row; the bars hidden on an empty grid.
		const { ed, user, t } = await tablePage({ cols: [{}], rows: [{ cells: [{ html: 'a' }] }, { cells: [{ html: 'b' }] }] });
		const { rows } = grid(ed.model, t);
		const peer = peerOf(ed);
		ed.model.editTable(t, (table) => {
			table.removeRow(rows[0].id);
		});
		peer.model.editTable(t, (table) => {
			table.removeRow(rows[1].id);
		});
		syncInto(peer.doc, ed.doc);
		syncInto(ed.doc, peer.doc);
		await tick();
		expect(grid(ed.model, t).rows).toEqual([]);
		expect(ed.container.querySelectorAll('.tbl tr').length).toBe(0);
		expect(ed.container.querySelectorAll('.tbl-add').length).toBe(3);
		await user.click(ed.container.querySelector<HTMLElement>('.tbl-add-row') as HTMLElement);
		await tick();
		expect(grid(ed.model, t).rows.length).toBe(1);
		expect(ed.container.querySelectorAll('.tbl tr').length).toBe(1);
	});
});

describe('around the cells', () => {
	const previews: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];
	afterEach(() => {
		while (previews.length > 0) {
			const p = previews.pop() as (typeof previews)[number];
			void unmount(p.app);
			p.undo.destroy();
			p.doc.destroy();
			p.container.remove();
		}
	});

	it("the read-only preview shows the cells' text and takes no typing", async () => {
		// Mutation caught: `readonly` not reaching the cells or the bars.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.insert({}, [
			{ type: 'table', indent: 0, table: { cols: [{}, {}], rows: [{ cells: [{ html: 'a' }, { html: '<b>b</b>' }] }] } }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		previews.push({ app, undo, doc, container });
		await tick();
		const cells = [...container.querySelectorAll<HTMLElement>('.tbl .txt')];
		expect(cells.map((el) => el.innerHTML)).toEqual(['a', '<b>b</b>']);
		expect(cells.map((el) => el.getAttribute('contenteditable'))).toEqual(['false', 'false']);
		expect(container.querySelectorAll('.tbl-add').length).toBe(0);
	});

	it('a plain click on a link in a cell stands the card, whose Remove unwraps the link in that cell', async () => {
		// Mutation caught: the card's *Remove* writing the table block's text.
		const { ed, user, t } = await tablePage({ cols: [{}], rows: [{ cells: [{ html: '<a href="https://x.y">x</a>' }] }] });
		const card = (): Element | null => document.querySelector('[data-card="link"]');
		const { rows, cols } = grid(ed.model, t);
		const link = cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)).querySelector('a') as HTMLElement;
		await user.click(link);
		await expect.poll(card).not.toBeNull();
		await user.click(document.querySelector('[data-link="remove"]') as HTMLElement);
		await expect.poll(() => ed.model.cell(t, rows[0].id, cols[0].id)).toBe('x');
		expect(ed.model.block(t)?.html ?? '').toBe('');
	});
});
