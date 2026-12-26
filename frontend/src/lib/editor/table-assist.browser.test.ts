/**
 * The typing assists in a table cell, in real Chromium (D-031, offidia's cell assists, edit-input.js:50-62): inline
 * Markdown, auto-replace and its Backspace, the closing `:name:` and the emoji menu, the `[[` / `@` page mention, no
 * slash menu and no Markdown line start, a peer's change closing the menu listening in its cell only — and a
 * paragraph's typing still running every assist through the same dispatcher. Driven by real typing over an editor
 * mounted with `ops`; a peer is a second `Y.Doc` synced with `syncInto`. Each test names in a comment the mutation it
 * catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import { emojiByName } from '#lib/ui/emoji';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, shape, syncInto } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock, TableData, TableView } from './model/schema';
import { PageUndo } from './model/undo';
import type { MentionPage, MentionPerson, PageOps } from './page-ops';
import { setCaret } from './caret';
import { cellKey } from './table-cell';

/** The open menu's content, or null while none stands. */
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');

/** The open menu once it stands, past its opening pop. */
async function opened(): Promise<HTMLElement> {
	await expect.poll(() => menuBox() !== null).toBe(true);
	const box = menuBox() as HTMLElement;
	await expect
		.poll(() => box.getAnimations().every((one) => one.playState === 'finished'), { timeout: 3000 })
		.toBe(true);
	return box;
}

/** A closed menu, polled past the exit animation. */
async function closedMenu(): Promise<void> {
	await expect.poll(() => menuBox() === null).toBe(true);
}

/** A `PageOps` for these tests (`mention.browser.test.ts`'s): `pages()` answers `list`, `append` and `createChild`
 * answer nothing, `people()` answers `members` (no `people` without), and `fire` wakes the `watchPages` subscribers as a
 * fresh tree answer does. */
function mentionOps(
	list: () => MentionPage[] | undefined,
	members?: () => MentionPerson[] | undefined
): { ops: PageOps; fire: () => void } {
	const subs = new Set<() => void>();
	const ops: PageOps = {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		createDatabase: async () => null,
		pages: list,
		watchPages: (cb) => {
			subs.add(cb);
			return () => subs.delete(cb);
		},
		...(members === undefined ? {} : { people: members })
	};
	return { ops, fire: () => subs.forEach((cb) => cb()) };
}

/** A grid of `rows` × `cols` whose cells hold the given texts, row by row. */
function data(texts: string[][]): TableData {
	return { cols: texts[0].map(() => ({})), rows: texts.map((row) => ({ cells: row.map((html) => ({ html })) })) };
}

/** A table block from `texts`. */
function tableBlock(texts: string[][]): NewBlock {
	return { type: 'table', indent: 0, table: data(texts) };
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];
const peers: Y.Doc[] = [];

/** A page of `blocks` under an editor answering `ops` (none without), the blocks' ids in order, and the user. */
async function page(blocks: NewBlock[], ops?: PageOps) {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, {
		target: container,
		props: ops === undefined ? { model, undo, pageId: 'page-1' } : { model, undo, pageId: 'page-1', ops }
	});
	editors.push({ app, undo, doc, container });
	await tick();
	const grid = (id: string): TableView => {
		const table = model.block(id)?.table;
		if (table === undefined) throw new Error(`no table ${id}`);
		return table;
	};
	return {
		doc,
		model,
		ids,
		container,
		user: userEvent.setup(),
		/** The cell key of (`r`, `c`) in table `t` by index. */
		keyAt: (t: string, r: number, c: number): string => {
			const { rows, cols } = grid(t);
			return cellKey(t, rows[r].id, cols[c].id);
		},
		/** The stored text of (`r`, `c`) in table `t` by index. */
		cellAt: (t: string, r: number, c: number): string | undefined => {
			const { rows, cols } = grid(t);
			return model.cell(t, rows[r].id, cols[c].id);
		},
		/** The editable keyed `key`. */
		el: (key: string): HTMLElement => {
			const el = container.querySelector<HTMLElement>(`[data-edit="${key}"]`);
			if (el === null) throw new Error(`no editable ${key}`);
			return el;
		},
		/** The row and column ids of (`r`, `c`) in table `t`. */
		rowCol: (t: string, r: number, c: number): [string, string] => {
			const { rows, cols } = grid(t);
			return [rows[r].id, cols[c].id];
		}
	};
}

afterEach(() => {
	closeMenu();
	document.getSelection()?.removeAllRanges();
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('the typing assists in a table cell', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('**b** typed in a cell becomes bold in that cell, one step that Ctrl+Z takes back to the typed marks', async () => {
		// Mutation caught: `inlineMarkdown` refusing a cell (its block type is `table`); the store going to the block.
		const h = await page([tableBlock([['', ''], ['', '']])]);
		const [t] = h.ids;
		await focusAt(h.user, h.el(h.keyAt(t, 0, 0)), 0);
		await h.user.keyboard('x **b**');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('x <b>b</b>');
		expect(h.model.block(t)?.html ?? '').toBe('');
		await h.user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('x **b**');
	});

	it('-> typed in a cell becomes an arrow, and a Backspace right after takes it back — only in that cell', async () => {
		// Mutation caught: `lastAuto` keyed by the table's id (the Backspace in another cell undoes the replacement);
		// `cellKeydown` not calling `undoAutoReplace`.
		const h = await page([tableBlock([['', ''], ['qq', '']])]);
		const [t] = h.ids;
		await focusAt(h.user, h.el(h.keyAt(t, 0, 0)), 0);
		await h.user.keyboard('a->');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('a→');
		await h.user.keyboard('{Backspace}');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('a-&gt;'); // the stored HTML escapes the `>`
		await expect.poll(caretState).toEqual([h.keyAt(t, 0, 0), 3]);
		await focusAt(h.user, h.el(h.keyAt(t, 0, 1)), 0);
		await h.user.keyboard('b->');
		await expect.poll(() => h.cellAt(t, 0, 1)).toBe('b→');
		// (r1, c0) holds two characters, so its end is the replacement's own offset (2): only the key tells the
		// two cells apart. A click is no key: the replacement's chance stands.
		await focusAt(h.user, h.el(h.keyAt(t, 1, 0)), 2);
		await h.user.keyboard('{Backspace}');
		await expect.poll(() => h.cellAt(t, 1, 0)).toBe('q');
		expect(h.cellAt(t, 0, 1)).toBe('b→');
	});

	it(':fire: typed in a cell becomes its emoji, and the emoji menu’s pick lands in the cell', async () => {
		// Mutation caught: `emojiTrigger` not run for a cell; `menuKeydown` after the cell's Enter (the caret moves
		// down, the menu stays).
		const h = await page([tableBlock([['', ''], ['', '']])]);
		const [t] = h.ids;
		const fire = emojiByName('fire');
		await focusAt(h.user, h.el(h.keyAt(t, 0, 0)), 0);
		await h.user.keyboard(':fire:');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe(fire);
		const key = h.keyAt(t, 0, 1);
		await focusAt(h.user, h.el(key), 0);
		await h.user.keyboard(':fir');
		const box = await opened();
		const icon = box.querySelector('.item .ic')?.textContent?.trim() ?? '';
		expect(icon).not.toBe('');
		await h.user.keyboard('{Enter}');
		await expect.poll(() => h.cellAt(t, 0, 1)).toBe(icon);
		await closedMenu();
		await expect.poll(caretState).toEqual([key, icon.length]);
		expect(h.cellAt(t, 1, 1)).toBe('');
	});

	it('[[ and @ in a cell open the page mention menu, and a pick puts the chip in the cell', async () => {
		// Mutation caught: `mentionTrigger` not run for a cell.
		const pages: MentionPage[] = [{ id: 'p1', title: 'P', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await page([tableBlock([['', ''], ['', '']])], ops);
		const [t] = h.ids;
		const chip = '<a href="#p/p1" data-page="p1">P</a> ';
		const first = h.keyAt(t, 0, 0);
		await focusAt(h.user, h.el(first), 0);
		// `[` is reserved to user-event's chord syntax: two key descriptors make the `[[`.
		await h.user.keyboard('{[}{[}');
		await opened();
		expect(menuBox()?.querySelector('.item .lb')?.firstChild?.textContent?.trim()).toBe('P');
		await h.user.keyboard('{Enter}');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe(chip);
		await expect.poll(caretState).toEqual([first, 2]);
		await closedMenu();
		const second = h.keyAt(t, 0, 1);
		await focusAt(h.user, h.el(second), 0);
		await h.user.keyboard('@P'); // an empty query lists the days before the pages
		await opened();
		await expect.poll(() => menuBox()?.querySelector('.item .lb')?.firstChild?.textContent?.trim()).toBe('P');
		await h.user.keyboard('{Enter}');
		await expect.poll(() => h.cellAt(t, 0, 1)).toBe(chip);
		await expect.poll(caretState).toEqual([second, 2]);
	});

	it('the mention menu open in a cell refills as a composition types its query', async () => {
		// Mutation caught: the cell's input path skipping the menus while composing (the rows would stay those of the
		// empty query, and Enter would pick a page the member did not mean).
		const pages: MentionPage[] = [
			{ id: 'p1', title: 'Annual plan', icon: null, path: '' },
			{ id: 'p2', title: 'Budget', icon: null, path: '' }
		];
		const { ops } = mentionOps(() => pages);
		const h = await page([tableBlock([['', ''], ['', '']])], ops);
		const [t] = h.ids;
		const el = h.el(h.keyAt(t, 0, 0));
		await focusAt(h.user, el, 0);
		await h.user.keyboard('{[}{[}');
		const box = await opened();
		const labels = (): string[] =>
			[...box.querySelectorAll('.item .lb')].map((lb) => lb.firstChild?.textContent?.trim() ?? '');
		expect(labels()).toEqual(['Annual plan', 'Budget']);
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
		el.textContent = '[[bu';
		setCaret(el, 4);
		el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'bu', isComposing: true }));
		await expect.poll(labels).toEqual(['Budget']);
		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'bu' }));
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('[[bu');
	});

	it('a person picked in a cell is stored in the cell', async () => {
		// Mutation caught: the person's chip stored anywhere but the cell; the cell's `TextSync` given no `people` (its
		// chip would keep the stored name after a rename).
		const P = '33333333-3333-4333-8333-333333333333';
		const pages: MentionPage[] = [{ id: 'p1', title: 'Annual plan', icon: null, path: '' }];
		let people: MentionPerson[] = [{ id: P, name: 'Ann', email: null }];
		const { ops, fire } = mentionOps(
			() => pages,
			() => people
		);
		const h = await page([tableBlock([['', ''], ['', '']])], ops);
		const [t] = h.ids;
		const cell = h.keyAt(t, 1, 0);
		await focusAt(h.user, h.el(cell), 0);
		await h.user.keyboard('@an');
		await opened();
		await h.user.keyboard('{Enter}');
		await expect.poll(() => h.cellAt(t, 1, 0)).toBe(`<span data-person="${P}">@Ann</span> `);
		await expect.poll(caretState).toEqual([cell, 5]);
		expect(h.cellAt(t, 0, 0)).toBe('');
		await closedMenu();
		people = [{ id: P, name: 'Anna', email: null }];
		fire();
		await expect.poll(() => h.el(cell).querySelector('span[data-person]')?.textContent).toBe('@Anna');
		expect(h.cellAt(t, 1, 0)).toBe(`<span data-person="${P}">@Ann</span> `);
	});

	it('/ in a cell types a slash and opens no menu, and # at a cell’s start stays text', async () => {
		// Mutation caught: `slashTrigger` run for a cell; `markdownLineStart` reaching a cell (writing the table's
		// hidden text).
		const h = await page([tableBlock([['', ''], ['', '']])]);
		const [t] = h.ids;
		await focusAt(h.user, h.el(h.keyAt(t, 0, 0)), 0);
		await h.user.keyboard('/');
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('/');
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(document.querySelector('.menu-slash')).toBeNull();
		await focusAt(h.user, h.el(h.keyAt(t, 0, 1)), 0);
		await h.user.keyboard('# x');
		await expect.poll(() => h.cellAt(t, 0, 1)).toBe('# x');
		expect(h.model.block(t)?.type).toBe('table');
		expect(h.model.block(t)?.html ?? '').toBe('');
	});

	it('a peer typing into the cell where the mention menu listens closes it; a peer typing in another cell leaves it open', async () => {
		// Mutation caught: `syncCells` not closing menus; closing on every change of the table.
		const pages: MentionPage[] = [{ id: 'p1', title: 'P', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await page([tableBlock([['', ''], ['', '']])], ops);
		const [t] = h.ids;
		await focusAt(h.user, h.el(h.keyAt(t, 0, 0)), 0);
		await h.user.keyboard('@');
		await opened();
		const doc = new Y.Doc();
		peers.push(doc);
		syncInto(h.doc, doc);
		const peer = new PageModel(doc);
		const [r1, c1] = h.rowCol(t, 1, 1);
		peer.setCell(t, r1, c1, 'q');
		syncInto(doc, h.doc);
		await expect.poll(() => h.cellAt(t, 1, 1)).toBe('q');
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(menuBox()).not.toBeNull();
		const [r0, c0] = h.rowCol(t, 0, 0);
		peer.setCell(t, r0, c0, 'Z@');
		syncInto(doc, h.doc);
		await expect.poll(() => h.cellAt(t, 0, 0)).toBe('Z@');
		await closedMenu();
	});

	it('a peer deleting the row of the cell where the mention menu listens closes it', async () => {
		// Mutation caught: the cell's `destroy` leaving the menu standing (its pick would write into a cell no longer
		// drawn, or nowhere).
		const pages: MentionPage[] = [{ id: 'p1', title: 'P', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await page([tableBlock([['', ''], ['', '']])], ops);
		const [t] = h.ids;
		await focusAt(h.user, h.el(h.keyAt(t, 0, 0)), 0);
		await h.user.keyboard('@');
		await opened();
		const doc = new Y.Doc();
		peers.push(doc);
		syncInto(h.doc, doc);
		const [r0] = h.rowCol(t, 0, 0);
		new PageModel(doc).editTable(t, (edit) => { edit.removeRow(r0); });
		syncInto(doc, h.doc);
		await closedMenu();
		expect(h.cellAt(t, 0, 0)).toBe('');
	});

	it('a person picked in a cell whose row went while the menu stood is written nowhere and told nothing', async () => {
		// Mutation caught: `tellNamed` called whatever `putChip` answered — the member would be told of a name that
		// stands nowhere; `textStep` writing although `makeCell` refused (the chip lands in the deleted row's cell).
		const P = '33333333-3333-4333-8333-333333333333';
		const { ops } = mentionOps(() => [], () => [{ id: P, name: 'Ann', email: null }]);
		const told = vi.fn<NonNullable<PageOps['tellNamed']>>();
		ops.tellNamed = told;
		const h = await page([tableBlock([['', ''], ['', '']])], ops);
		const [t] = h.ids;
		const key = h.keyAt(t, 0, 0);
		const [r0] = h.rowCol(t, 0, 0);
		await focusAt(h.user, h.el(key), 0);
		await h.user.keyboard('@an');
		await opened();
		const cell = h.el(key);
		// the row goes in the model, and Enter comes before the page has redrawn
		h.model.editTable(t, (edit) => { edit.removeRow(r0); });
		expect(menuBox()).not.toBeNull();
		const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
		cell.dispatchEvent(enter);
		expect(enter.defaultPrevented).toBe(true); // the menu took the key: the pick ran
		await tick();
		expect(told).not.toHaveBeenCalled();
		// nothing written, not even into the deleted row's own cell (which comes back if the deletion is undone)
		const rows = (h.doc.getMap('blocks').get(t) as Y.Map<unknown>).get('rows') as Y.Map<Y.Map<unknown>>;
		const [, c0] = h.rowCol(t, 0, 0);
		expect(((rows.get(r0)?.get('cells') as Y.Map<Y.Text>).get(c0) ?? '').toString()).toBe('@an');
	});

	it('typing in a paragraph still runs every assist', async () => {
		// Mutation caught: `afterInput`'s `text` place losing an assist; `Block.svelte` calling it as `cell`.
		const p = (): NewBlock => ({ type: 'p', html: '', indent: 0 });
		const h = await page([p(), p(), p()]);
		const [a, b, c] = h.ids;
		await focusAt(h.user, h.el(a), 0);
		await h.user.keyboard('- ');
		await expect.poll(() => h.model.block(a)?.type).toBe('bullet');
		await focusAt(h.user, h.el(b), 0);
		await h.user.keyboard('/');
		await expect.poll(() => document.querySelector('.menu-slash[data-slot="menu-content"]') !== null).toBe(true);
		await h.user.keyboard('{Escape}');
		await closedMenu();
		await focusAt(h.user, h.el(c), 0);
		await h.user.keyboard('a->');
		await expect.poll(() => h.model.block(c)?.html).toBe('a→');
		expect(shape(h.model).map(([type]) => type)).toEqual(['bullet', 'p', 'p']);
	});
});
