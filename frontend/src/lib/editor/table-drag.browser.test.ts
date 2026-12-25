/**
 * A table's drags in real Chromium (`table-drag.ts`, `TableBlock.svelte`): a handle dragged moves its row or column,
 * the border line resizes its column and fits it on a double-click, a `+` bar dragged adds or removes several rows or
 * columns — each one undo step on release, a press without travel still the click. A drag is `PointerEvent`s
 * dispatched on the pressed element and on `window`, coordinates read from the drawn boxes. Each test names in a
 * comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { TABLE_MAX_WIDTH, TABLE_MIN_WIDTH } from './model/schema';
import type { TableData, TableView } from './model/schema';
import { cellKey } from './table-cell';

type User = ReturnType<typeof userEvent.setup>;

/** The cell editable keyed `key`; throws when none is drawn. */
function cellEl(container: HTMLElement, key: string): HTMLElement {
	const el = container.querySelector<HTMLElement>(`[data-edit="${key}"]`);
	if (el === null) throw new Error(`no cell ${key}`);
	return el;
}

/** The element matching `selector` in `container`; throws when none is drawn. */
function el(container: HTMLElement, selector: string): HTMLElement {
	const found = container.querySelector<HTMLElement>(selector);
	if (found === null) throw new Error(`no ${selector}`);
	return found;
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

const peers: Y.Doc[] = [];
afterEach(() => {
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
	document.body.classList.remove('tbl-resizing', 'tbl-resizing-row', 'tbl-resizing-col', 'tbl-resizing-both');
});

/** A peer over a copy of `ed`'s document. */
function peerOf(ed: Editor): { doc: Y.Doc; model: PageModel } {
	const doc = new Y.Doc();
	syncInto(ed.doc, doc);
	peers.push(doc);
	return { doc, model: new PageModel(doc) };
}

/** A primary-button pointer event of `type` at (`x`, `y`) dispatched on `target`. */
function fire(target: EventTarget, type: string, x: number, y: number): void {
	target.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			composed: true,
			button: 0,
			buttons: type === 'pointerup' ? 0 : 1,
			pointerId: 1,
			isPrimary: true,
			clientX: x,
			clientY: y
		})
	);
}

/** The centre of `target`'s drawn box. */
function centre(target: Element): [number, number] {
	const r = target.getBoundingClientRect();
	return [r.left + r.width / 2, r.top + r.height / 2];
}

/** A press on `target` at its centre; `drag.to(dx, dy)` moves the pointer by that much from the press, `drag.up()`
 * releases it there. */
function press(target: HTMLElement): { to(dx: number, dy: number): Promise<void>; up(): Promise<void> } {
	const [x0, y0] = centre(target);
	let at: [number, number] = [x0, y0];
	fire(target, 'pointerdown', x0, y0);
	return {
		async to(dx, dy) {
			at = [x0 + dx, y0 + dy];
			fire(window, 'pointermove', at[0], at[1]);
			await tick();
		},
		async up() {
			fire(window, 'pointerup', at[0], at[1]);
			await tick();
		}
	};
}

/** Escape pressed while a drag runs. */
function escape(): void {
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

/** The border line of the column whose first-row cell is `td`, shown by a mouse move onto that cell's right edge. */
async function borderOf(container: HTMLElement, td: HTMLElement): Promise<HTMLElement> {
	const r = td.getBoundingClientRect();
	td.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.right - 1, clientY: r.top + 5 }));
	await tick();
	return el(container, '.tbl-rz');
}

/** The drawn cell of the first row in column `col`. */
function firstCell(container: HTMLElement, col: string): HTMLElement {
	return el(container, `.tbl tr[data-row] > [data-col="${col}"]`);
}

/** The first column's texts, row by row. */
const column0 = (model: PageModel, t: string): string[] => grid(model, t).rows.map((row) => row.cells[0].html);

const MENU = '.menu[data-slot="menu-content"]';
const sections = (): string[] =>
	[...document.querySelectorAll<HTMLElement>(`${MENU} .sec`)].map((node) => node.textContent?.trim() ?? '');

describe('the handle drags', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('dragging the row handle below the last row moves the row there as one step, and a press without travel opens the menu', async () => {
		// Mutation caught: moving by index (the row lands elsewhere); two steps (one Ctrl+Z leaves a step behind);
		// the click path lost (no menu on a press in place).
		const { ed, user, t } = await tablePage(cellsOf([['a', ''], ['b', ''], ['c', '']]));
		const { rows, cols } = grid(ed.model, t);
		await focusAt(user, cellEl(ed.container, cellKey(t, rows[1].id, cols[1].id)), 0);
		await user.hover(cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)));
		const handle = el(ed.container, '.tbl-rh');
		const last = el(ed.container, `tr[data-row="${rows[2].id}"]`).getBoundingClientRect();
		const [, hy] = centre(handle);
		const drag = press(handle);
		await drag.to(0, 10);
		expect(document.querySelector('body > .drop-line')).not.toBeNull();
		await drag.to(0, last.top + last.height * 0.75 - hy);
		expect(document.querySelector('body > .drop-line')).not.toBeNull();
		await drag.up();
		expect(column0(ed.model, t)).toEqual(['b', 'c', 'a']);
		expect(document.querySelector('.drop-line')).toBeNull();
		expect(document.body.classList.contains('tbl-resizing')).toBe(false);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(column0(ed.model, t)).toEqual(['a', 'b', 'c']));
		expect(ed.undo.canUndo()).toBe(false);

		await user.hover(cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)));
		const click = press(el(ed.container, '.tbl-rh'));
		await click.up();
		await expect.poll(() => sections()[0]).toBe('Row 1');
		expect(column0(ed.model, t)).toEqual(['a', 'b', 'c']);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('dragging a column handle moves the column; a drop where it stands writes nothing', async () => {
		// Mutation caught: a no-op step recorded (the undo stack holds a step after a drop in place).
		const { ed, user, t } = await tablePage(cellsOf([['a', 'b', 'c'], ['', '', '']]));
		const { rows, cols } = grid(ed.model, t);
		await user.hover(cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)));
		const stay = press(el(ed.container, '.tbl-ch'));
		await stay.to(10, 0);
		expect(document.querySelector('body > .drop-line')).not.toBeNull();
		await stay.up();
		expect(grid(ed.model, t).cols.map((c) => c.id)).toEqual(cols.map((c) => c.id));
		expect(ed.undo.canUndo()).toBe(false);

		await user.hover(cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)));
		const handle = el(ed.container, '.tbl-ch');
		const [hx] = centre(handle);
		const third = firstCell(ed.container, cols[2].id).getBoundingClientRect();
		const move = press(handle);
		await move.to(10, 0);
		await move.to(third.left + third.width * 0.75 - hx, 0);
		await move.up();
		expect(grid(ed.model, t).cols.map((c) => c.id)).toEqual([cols[1].id, cols[2].id, cols[0].id]);
		expect(grid(ed.model, t).rows[0].cells.map((c) => c.html)).toEqual(['b', 'c', 'a']);
		expect(ed.undo.canUndo()).toBe(true);
	});

	it("a row dropped by its handle lands between the line's two neighbours, or before the one after it once a peer parted them", async () => {
		// Mutation caught: the drop placed by the gap's index in the live order rather than by its neighbour (the
		// row lands one off once a peer moved a row before the gap).
		const cases: Array<{ peer: (ids: string[]) => [string, { before?: string; after?: string }]; out: string[] }> = [
			// the neighbours c and d still stand together: between them
			{ peer: ([, b, , d]) => [b, { after: d }], out: ['c', 'a', 'd', 'b'] },
			// d moved to the top: before d, where it now stands
			{ peer: ([a, , , d]) => [d, { before: a }], out: ['a', 'd', 'b', 'c'] }
		];
		for (const { peer: change, out } of cases) {
			const { ed, user, t } = await tablePage(cellsOf([['a'], ['b'], ['c'], ['d']]));
			const ids = grid(ed.model, t).rows.map((row) => row.id);
			await user.hover(cellEl(ed.container, cellKey(t, ids[0], grid(ed.model, t).cols[0].id)));
			const handle = el(ed.container, '.tbl-rh');
			const [, hy] = centre(handle);
			const d = el(ed.container, `tr[data-row="${ids[3]}"]`).getBoundingClientRect();
			const move = press(handle);
			await move.to(0, 10);
			await move.to(0, d.top + d.height * 0.25 - hy);
			const peer = peerOf(ed);
			const [row, place] = change(ids);
			peer.model.editTable(t, (table) => {
				table.moveRow(row, place);
			});
			syncInto(peer.doc, ed.doc);
			await tick();
			await move.up();
			expect(column0(ed.model, t)).toEqual(out);
		}
	});
});

describe('the column border', () => {
	it('dragging a column border sets its width once on release, Escape cancels', async () => {
		// Mutation caught: a write per move (more than one step); the preview left standing after Escape.
		const { ed, user, t } = await tablePage(cellsOf([['', ''], ['', '']]));
		const { rows, cols } = grid(ed.model, t);
		const c0 = cols[0].id;
		await focusAt(user, cellEl(ed.container, cellKey(t, rows[1].id, cols[1].id)), 0);
		const td = firstCell(ed.container, c0);
		const drawn = Math.round(td.getBoundingClientRect().width);
		const want = Math.max(TABLE_MIN_WIDTH, Math.min(TABLE_MAX_WIDTH, drawn + 80));
		const drag = press(await borderOf(ed.container, td));
		await drag.to(40, 0);
		await drag.to(80, 0);
		expect(firstCell(ed.container, c0).style.width).toBe(`${want}px`);
		expect(grid(ed.model, t).cols[0].width).toBeUndefined();
		await drag.up();
		expect(grid(ed.model, t).cols[0].width).toBe(want);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).cols[0].width).toBeUndefined());
		expect(ed.undo.canUndo()).toBe(false);

		const again = press(await borderOf(ed.container, firstCell(ed.container, c0)));
		await again.to(50, 0);
		expect(firstCell(ed.container, c0).style.width).not.toBe('');
		escape();
		await tick();
		await again.up();
		expect(grid(ed.model, t).cols[0].width).toBeUndefined();
		expect(firstCell(ed.container, c0).style.width).toBe('');
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('a double-click on the border fits the column to its longest line, and an empty column goes automatic', async () => {
		// Mutation caught: the measure taken at the drawn width (the text still wraps); an empty column clamped to 60
		// instead of going automatic.
		const long = 'w'.repeat(40);
		const { ed, t } = await tablePage(cellsOf([[long, ''], ['', '']], [{}, { width: 200 }]));
		const { rows, cols } = grid(ed.model, t);
		const fit = await borderOf(ed.container, firstCell(ed.container, cols[0].id));
		fit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
		await vi.waitFor(() => expect(grid(ed.model, t).cols[0].width ?? 0).toBeGreaterThan(120));
		expect(grid(ed.model, t).cols[0].width).toBeLessThanOrEqual(TABLE_MAX_WIDTH);
		await tick();
		const text = cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)).firstChild as Node;
		const range = document.createRange();
		range.selectNodeContents(text);
		expect(range.getClientRects().length).toBe(1);

		// the fitted first column pushes the second's border past the table's visible part, where no line is drawn
		const scroller = el(ed.container, '.tbl-scroll');
		scroller.scrollLeft = scroller.scrollWidth;
		const auto = await borderOf(ed.container, firstCell(ed.container, cols[1].id));
		auto.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
		await vi.waitFor(() => expect(grid(ed.model, t).cols[1].width).toBeUndefined());
	});
});

describe('the + bars', () => {
	/** The drawn height of the last row of `container`'s table. */
	const rowHeight = (container: HTMLElement): number =>
		Math.max(24, [...container.querySelectorAll('.tbl tr[data-row]')].at(-1)?.getBoundingClientRect().height ?? 0);

	it('dragging the row bar down adds rows in one step; dragging it up removes only trailing empty rows', async () => {
		// Mutation caught: a row with text removed; more than one step; the first row removed.
		const grow = await tablePage();
		const { rows, cols } = grid(grow.ed.model, grow.t);
		await focusAt(grow.user, cellEl(grow.ed.container, cellKey(grow.t, rows[0].id, cols[0].id)), 0);
		const h = rowHeight(grow.ed.container);
		const down = press(el(grow.ed.container, '.tbl-add-row'));
		await down.to(0, 10);
		await down.to(0, 2 * h);
		expect(grow.ed.container.querySelectorAll('.tbl tr.tbl-new').length).toBe(2);
		expect(el(grow.ed.container, '.tbl-add-row').classList.contains('drag')).toBe(true);
		await down.up();
		expect(grid(grow.ed.model, grow.t).rows.length).toBe(5);
		expect(grow.ed.container.querySelectorAll('.tbl tr.tbl-new').length).toBe(0);
		await grow.user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(grow.ed.model, grow.t).rows.length).toBe(3));
		expect(grow.ed.undo.canUndo()).toBe(false);

		const cases: Array<{ cells: string[]; by: number; left: string[] }> = [
			{ cells: ['x', '', ''], by: 3, left: ['x'] },
			{ cells: ['x', 'y', ''], by: 2, left: ['x', 'y'] },
			{ cells: ['', '', ''], by: 5, left: [''] }
		];
		for (const { cells, by, left } of cases) {
			const { ed, t } = await tablePage(cellsOf(cells.map((html) => [html, ''])));
			const first = grid(ed.model, t).rows[0].id;
			const up = press(el(ed.container, '.tbl-add-row'));
			await up.to(0, -10);
			await up.to(0, -by * rowHeight(ed.container));
			await up.up();
			expect(column0(ed.model, t)).toEqual(left);
			expect(grid(ed.model, t).rows[0].id).toBe(first);
		}
	});

	it("a peer's typing into a trailing row during the drag keeps that row", async () => {
		// Mutation caught: the emptiness taken at the press instead of the release (the peer's row removed).
		const { ed, t } = await tablePage(cellsOf([['x', ''], ['', ''], ['', '']]));
		const { rows, cols } = grid(ed.model, t);
		const peer = peerOf(ed);
		const up = press(el(ed.container, '.tbl-add-row'));
		await up.to(0, -10);
		await up.to(0, -2 * rowHeight(ed.container));
		expect(ed.container.querySelectorAll('.tbl tr[data-row][hidden]').length).toBe(2);
		peer.model.setCell(t, rows[2].id, cols[0].id, 'p');
		syncInto(peer.doc, ed.doc);
		await tick();
		await up.up();
		expect(column0(ed.model, t)).toEqual(['x', '', 'p']);
	});

	it('a bar dragged back takes away the uneven rows and columns the pointer passed, by their drawn edges', async () => {
		// Mutation caught: the inward steps the last row's height (last column's width) for every row (column) — the
		// tall row (wide column) before it taken away once the pointer passed the short one only; a row passed by its
		// top edge rather than its middle.
		const { ed, t } = await tablePage(cellsOf([['x', '', ''], ['', '', ''], ['', '', '']], [{ width: 60 }, { width: 200 }, { width: 60 }]));
		const { rows, cols } = grid(ed.model, t);
		el(ed.container, `tr[data-row="${rows[1].id}"]`).style.height = '120px';
		const tall = el(ed.container, `tr[data-row="${rows[1].id}"]`).getBoundingClientRect();
		const hidden = (): number => ed.container.querySelectorAll('.tbl tr[data-row][hidden]').length;
		const bar = el(ed.container, '.tbl-add-row');
		const [, by] = centre(bar);
		const up = press(bar);
		await up.to(0, -10);
		await up.to(0, tall.bottom - 10 - by);
		expect(hidden()).toBe(1);
		await up.to(0, tall.top + tall.height / 2 + 5 - by);
		expect(hidden()).toBe(1);
		await up.to(0, tall.top + tall.height / 2 - 5 - by);
		expect(hidden()).toBe(2);
		await up.to(0, tall.bottom - 10 - by);
		await up.up();
		expect(column0(ed.model, t)).toEqual(['x', '']);

		const wide = firstCell(ed.container, cols[1].id).getBoundingClientRect();
		const right = el(ed.container, '.tbl-add-col');
		const [bx] = centre(right);
		const back = press(right);
		await back.to(-10, 0);
		await back.to(wide.right - 60 - bx, 0);
		await back.up();
		expect(grid(ed.model, t).cols.map((c) => c.id)).toEqual([cols[0].id, cols[1].id]);
	});

	it('a peer adding or removing rows during a bar drag leaves the release adding or taking away what the preview showed', async () => {
		// Mutation caught: the release bringing the table to the previewed count rather than by the previewed
		// difference (one row too few added after a peer's add; none taken away after a peer's removal).
		const grow = await tablePage(cellsOf([['x', ''], ['', ''], ['', '']]));
		const g = grid(grow.ed.model, grow.t);
		const h = rowHeight(grow.ed.container);
		const down = press(el(grow.ed.container, '.tbl-add-row'));
		await down.to(0, 10);
		await down.to(0, 2 * h);
		expect(grow.ed.container.querySelectorAll('.tbl tr.tbl-new').length).toBe(2);
		const adder = peerOf(grow.ed);
		adder.model.editTable(grow.t, (table) => {
			table.addRow({});
		});
		syncInto(adder.doc, grow.ed.doc);
		await tick();
		await down.up();
		expect(grid(grow.ed.model, grow.t).rows.length).toBe(6);
		expect(grid(grow.ed.model, grow.t).rows.slice(0, 3).map((row) => row.id)).toEqual(g.rows.map((row) => row.id));

		const shrink = await tablePage(cellsOf([['x', ''], ['', ''], ['', '']]));
		const s = grid(shrink.ed.model, shrink.t);
		const bar = el(shrink.ed.container, '.tbl-add-row');
		const [, by] = centre(bar);
		const last = el(shrink.ed.container, `tr[data-row="${s.rows[2].id}"]`).getBoundingClientRect();
		const up = press(bar);
		await up.to(0, -10);
		await up.to(0, last.top + 5 - by);
		expect(shrink.ed.container.querySelectorAll('.tbl tr[data-row][hidden]').length).toBe(1);
		const remover = peerOf(shrink.ed);
		remover.model.editTable(shrink.t, (table) => {
			table.removeRow(s.rows[1].id);
		});
		syncInto(remover.doc, shrink.ed.doc);
		await tick();
		await up.up();
		expect(grid(shrink.ed.model, shrink.t).rows.map((row) => row.id)).toEqual([s.rows[0].id]);
	});

	it('dragging the corner bar adds rows and columns together, and a column bar drag stops at the limit', async () => {
		// Mutation caught: the corner adding one dimension only; the column limit passed.
		const { ed, user, t } = await tablePage();
		const { rows, cols } = grid(ed.model, t);
		await focusAt(user, cellEl(ed.container, cellKey(t, rows[0].id, cols[0].id)), 0);
		const w = Math.max(60, firstCell(ed.container, cols[1].id).getBoundingClientRect().width);
		const h = rowHeight(ed.container);
		const corner = press(el(ed.container, '.tbl-add-both'));
		await corner.to(10, 10);
		await corner.to(w, h);
		await corner.up();
		const now = grid(ed.model, t);
		expect([now.rows.length, now.cols.length]).toEqual([4, 3]);
		expect(ed.model.cell(t, now.rows[3].id, now.cols[2].id)).toBe('');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(grid(ed.model, t).cols.length).toBe(2));
		expect(grid(ed.model, t).rows.length).toBe(3);
		expect(ed.undo.canUndo()).toBe(false);

		const wide = await tablePage(cellsOf([Array.from({ length: 59 }, () => '')]));
		const g = grid(wide.ed.model, wide.t);
		const step = Math.max(60, firstCell(wide.ed.container, g.cols[58].id).getBoundingClientRect().width);
		const right = press(el(wide.ed.container, '.tbl-add-col'));
		await right.to(10, 0);
		await right.to(3 * step, 0);
		await right.up();
		expect(grid(wide.ed.model, wide.t).cols.length).toBe(60);
	});
});
