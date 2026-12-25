/**
 * The format bar, the inline-format chords and links in a table cell, in real Chromium (D-031): every step stores
 * through `textStep` into the cell it stands in, never into the table block's own text, and a crossing cell is made
 * outside the step. Driven by real keys and clicks over the shared harness; a peer is a second `Y.Doc` synced with
 * `syncInto`. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { isSection } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import { rangeOf, textStep } from './assist';
import { caretState, focusAt, setup, shape, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock, TableData, TableView } from './model/schema';
import type { EditorNav } from './nav';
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

/** A grid of `rows` × `cols` whose cells hold the given texts, row by row. */
function data(texts: string[][]): TableData {
	return {
		cols: texts[0].map(() => ({})),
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

/** Every cell's stored text of table `t`, row by row. */
function cells(model: PageModel, t: string): Array<Array<string | undefined>> {
	const { rows, cols } = grid(model, t);
	return rows.map((row) => cols.map((col) => model.cell(t, row.id, col.id)));
}

/** Select the plain-text characters `from..to` of `el`, the caret first put in it by a click. */
async function select(user: ReturnType<typeof userEvent.setup>, el: HTMLElement, from: number, to: number): Promise<void> {
	await focusAt(user, el, from);
	const sel = document.getSelection();
	sel?.removeAllRanges();
	sel?.addRange(rangeOf(el, from, to));
	await tick();
}

/** The bar in the document, null when it does not show. */
function fmtbar(): HTMLElement | null {
	return document.querySelector('.fmtbar');
}

/** The bar's button named by its `data-fmt`; throws when the bar does not stand. */
function btn(name: string): HTMLElement {
	const el = document.querySelector<HTMLElement>(`.fmtbar [data-fmt="${name}"]`);
	if (el === null) throw new Error(`no ${name} button on the format bar`);
	return el;
}

/** The bar's address field, null while it does not stand. */
function linkInput(): HTMLInputElement | null {
	return document.querySelector<HTMLInputElement>('.fmtbar [data-fmt="link-input"]');
}

/** Pick the open menu's row by its label (the module store holds the entries). */
function pickRow(label: string): void {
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
	if (host !== null) void unmount(host);
	host = null;
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
});

describe('inline formatting in a table cell', () => {
	it('Ctrl+E over a selection in a cell wraps it in code in that cell only, as one step whose Ctrl+Z puts the caret back in the cell', async () => {
		// Mutation caught: the step storing through `setText(id)` (the table's hidden text); `caretAt` without `cell`.
		const { ed, user, ids } = await page([tableBlock(data([['a', 'abcd'], ['c', 'd']]))]);
		const [t] = ids;
		const key = keyAt(ed.model, t, 0, 1);
		await select(user, cellEl(ed.container, key), 1, 3);
		await user.keyboard('{Control>}e{/Control}');
		await tick();
		expect(cells(ed.model, t)).toEqual([
			['a', 'a<code>bc</code>d'],
			['c', 'd']
		]);
		expect(ed.model.block(t)?.html ?? '').toBe('');
		// The caret leaves for another cell, so only the step's own anchor can bring it back.
		await focusAt(user, cellEl(ed.container, keyAt(ed.model, t, 1, 0)), 0);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(cells(ed.model, t)[0][1]).toBe('abcd'));
		expect(caretState()).toEqual([key, 1]);
	});

	it('Ctrl+Shift+S, Ctrl+Shift+X and Ctrl+Shift+H toggle s and mark in a cell, and Ctrl+D and Ctrl+Enter are prevented', async () => {
		// Mutation caught: a chord left swallowed; X not mapped to `s`; the `d` or Enter branch deleted (the chord left
		// unprevented).
		const { ed, user, ids } = await page([tableBlock(data([['abcd', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		const el = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		const stored = (): string | undefined => cells(ed.model, t)[0][0];
		const chords: Array<[string, string]> = [
			['s', 'a<s>bc</s>d'],
			['x', 'a<s>bc</s>d'],
			['h', 'a<mark>bc</mark>d']
		];
		for (const [key, wrapped] of chords) {
			await select(user, el, 1, 3);
			await user.keyboard(`{Control>}{Shift>}${key}{/Shift}{/Control}`);
			await vi.waitFor(() => expect(stored()).toBe(wrapped));
			await user.keyboard(`{Control>}{Shift>}${key}{/Shift}{/Control}`);
			await vi.waitFor(() => expect(stored()).toBe('abcd'));
		}
		const before = shape(ed.model);
		await select(user, el, 1, 3);
		await user.keyboard('{Control>}d{/Control}');
		await tick();
		expect(shape(ed.model)).toEqual(before);
		expect(stored()).toBe('abcd');
		for (const key of ['d', 'Enter']) {
			const event = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true });
			el.dispatchEvent(event);
			expect(event.defaultPrevented, key).toBe(true);
		}
	});

	it('the format bar stands over a selection in a cell, without Turn into, and its Code and Colour act on the cell', async () => {
		// Mutation caught: `update` hiding over a cell; `turnable` true for a cell; `barCtx` building the block's
		// context.
		const { ed, user, ids } = await page([tableBlock(data([['abcd', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		const el = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		const stored = (): string | undefined => cells(ed.model, t)[0][0];
		await select(user, el, 1, 3);
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		expect(document.querySelector('.fmtbar [data-fmt="turn"]')).toBeNull();
		await user.click(btn('code'));
		await vi.waitFor(() => expect(stored()).toBe('a<code>bc</code>d'));
		expect(ed.model.block(t)?.html ?? '').toBe('');
		ed.undo.undo();
		await vi.waitFor(() => expect(stored()).toBe('abcd'));

		await select(user, el, 1, 3);
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		await user.click(btn('color'));
		pickRow(m.color_red());
		await vi.waitFor(() => expect(stored()).toBe('a<span data-color="red">bc</span>d'));
		expect(ed.model.block(t)?.html ?? '').toBe('');
	});

	it('the format bar over a selection in a cell goes when a peer deletes the cell\'s row', async () => {
		// Mutation caught: the bar not put down when the cell under its selection goes (its `textLive` check for a cell
		// dropped, or no refresh on the page's change) — it would stand over a cell no longer drawn, its buttons writing
		// nowhere.
		const { ed, user, ids } = await page([tableBlock(data([['abcd', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		const el = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		await select(user, el, 1, 3);
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		const doc = new Y.Doc();
		peers.push(doc);
		syncInto(ed.doc, doc);
		new PageModel(doc).editTable(t, (edit) => { edit.removeRow(grid(ed.model, t).rows[0].id); });
		syncInto(doc, ed.doc);
		await vi.waitFor(() => expect(fmtbar()).toBeNull());
		expect(cells(ed.model, t)).toEqual([['c', 'd']]);
	});

	it('Ctrl+K over a selection in a cell links it through the bar\'s field, and an empty address removes the link', async () => {
		// Mutation caught: `startLink` refusing a cell; `applyLink` / `removeLink` writing the block.
		const { ed, user, ids } = await page([tableBlock(data([['abcd', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		const el = cellEl(ed.container, keyAt(ed.model, t, 0, 0));
		const stored = (): string | undefined => cells(ed.model, t)[0][0];
		await select(user, el, 1, 3);
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.type(linkInput() as HTMLInputElement, 'https://x.y{Enter}');
		await vi.waitFor(() => expect(stored()).toBe('a<a href="https://x.y">bc</a>d'));
		expect(ed.model.block(t)?.html ?? '').toBe('');

		await focusAt(user, el, 2); // the caret inside the link's `bc`
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.clear(linkInput() as HTMLInputElement);
		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(stored()).toBe('abcd'));
		expect(ed.model.block(t)?.html ?? '').toBe('');
	});

	it('a step over a crossing cell makes it outside the step: Ctrl+Z takes the text back but not the cell', async () => {
		// Mutation caught: `makeCell` run inside the step (its making joins the `LOCAL` step and the undo removes the
		// cell); `textStep` writing nothing for a missing cell.
		const { ed, ids } = await page([tableBlock(data([['a', 'b'], ['c', 'd']]))]);
		const [t] = ids;
		const peerDoc = new Y.Doc();
		peers.push(peerDoc);
		syncInto(ed.doc, peerDoc);
		const peer = new PageModel(peerDoc);
		let col = '';
		let row = '';
		peer.editTable(t, (table) => {
			col = table.addCol({});
		});
		ed.model.editTable(t, (table) => {
			row = table.addRow({});
		});
		syncInto(peerDoc, ed.doc);
		syncInto(ed.doc, peerDoc);
		await tick();
		expect(ed.model.cell(t, row, col)).toBe('');
		const el = cellEl(ed.container, cellKey(t, row, col));
		const nav = {} as EditorNav; // `textStep` reads no nav
		const ran = textStep({ model: ed.model, undo: ed.undo, nav, id: t, el, cell: [row, col] }, 0, () => {
			el.textContent = 'x';
		});
		expect(ran).toBe(true);
		expect(ed.model.cell(t, row, col)).toBe('x');
		ed.undo.undo();
		await vi.waitFor(() => expect(ed.model.cell(t, row, col)).toBe(''));
		const rowMap = (ed.doc.getMap('blocks').get(t) as Y.Map<unknown>).get('rows') as Y.Map<Y.Map<unknown>>;
		const made = rowMap.get(row)?.get('cells') as Y.Map<unknown>;
		expect(made.get(col)).toBeInstanceOf(Y.Text);
	});

	it("a block's Ctrl+E still stores in the block", async () => {
		// Mutation caught: `textStep` sending a block's write to `setCell`.
		const { ed, user, ids } = await page([{ type: 'p', html: 'abcd', indent: 0 }]);
		const [p] = ids;
		await select(user, ed.txt(p), 1, 3);
		await user.keyboard('{Control>}e{/Control}');
		await vi.waitFor(() => expect(ed.model.block(p)?.html).toBe('a<code>bc</code>d'));
	});
});
