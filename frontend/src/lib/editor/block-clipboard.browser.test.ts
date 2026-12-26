/**
 * Copy, cut and paste of a block selection in real Chromium: the sink's `copy`, `cut` and `paste`
 * events, and a paste of Titus's own blocks into a block's text. `DataTransfer`, `ClipboardEvent`,
 * the sink and the caret exist only in a browser, which is why this file runs in the `browser`
 * project (`*.browser.test.ts`). Each test names the mutation it would catch.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { BLOCKS_MIME, readBlocks } from './block-clipboard';
import { columnsOf, isRow } from './model/columns';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { PageOps } from './page-ops';
import type { NewBlock } from './model/schema';
import { tableData } from './model/table';
import { caretState, focusAt, setup, shape, type Editor } from './editor-test-utils';
import { cellKey } from './table-cell';

// A refused paste answers with the toast: the queue stands in as a spy, as in `link.browser.test.ts`;
// the real module still backs every other export.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

/** The selection's sink. */
function sink(): HTMLTextAreaElement {
	const el = document.querySelector<HTMLTextAreaElement>('.sel-sink:not(.tbl-sink)');
	if (el === null) throw new Error('no sink');
	return el;
}

/** The rows wearing `data-selected`, in page order. */
function selected(ed: Editor): string[] {
	return [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map(
		(el) => el.getAttribute('data-id') ?? ''
	);
}

/** The live block whose text is `html`, for reaching the ids a paste gave out. */
function idOf(ed: Editor, html: string): string {
	const b = ed.model.blocks().find((one) => (one.html ?? one.text ?? '') === html);
	if (b === undefined) throw new Error(`no block ${html}`);
	return b.id;
}

/** A clipboard holding Titus's own JSON of these blocks (lane CP2 will stand in foreign ones). */
function ownDt(blocks: readonly unknown[]): DataTransfer {
	const dt = new DataTransfer();
	dt.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks }));
	return dt;
}

/** A clipboard event dispatched on `el`, coming back so the test can read whether it was prevented. */
function fire(el: HTMLElement, kind: 'copy' | 'cut' | 'paste', dt: DataTransfer): ClipboardEvent {
	const event = new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: dt });
	el.dispatchEvent(event);
	return event;
}

describe('the block clipboard', () => {
	it('copy of a 2-block selection writes all three types, the JSON keeps the child at its relative indent and the Markdown starts with the first text', async () => {
		// Mutation caught: one of the three `setData` calls dropped (its type missing), the JSON written
		// from the views with absolute indents (the child reads 1 off), or the selection cleared by the
		// copy (the rows stand unpainted afterwards).
		let a = '';
		let kid = '';
		let c = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			[kid] = model.insert({ after: a }, [{ type: 'p', html: 'kid', indent: 1 }]);
			[c] = model.insert({ after: kid }, [{ type: 'bullet', html: 'two', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(selected(ed)).toEqual([a, kid, c]);
		const dt = new DataTransfer();
		const event = fire(sink(), 'copy', dt);
		expect(event.defaultPrevented).toBe(true);
		expect([...dt.types].sort()).toEqual([BLOCKS_MIME, 'text/html', 'text/plain'].sort());
		const clip = JSON.parse(dt.getData(BLOCKS_MIME)) as { titus: number; blocks: Array<{ type: string; indent: number }> };
		expect(clip.titus).toBe(1);
		expect(clip.blocks.map((b) => [b.type, b.indent])).toEqual([['p', 0], ['p', 1], ['bullet', 0]]);
		expect(dt.getData('text/plain').startsWith('one')).toBe(true);
		expect(dt.getData('text/html').startsWith('<p>one</p>')).toBe(true);
		expect(selected(ed)).toEqual([a, kid, c]);
	});

	it('a copied sub-page block is named by its title; a page the tree does not hold stays untitled', async () => {
		// Catches: `titleOf` answering null, so every copied sub-page reads *Untitled* in the Markdown and the HTML; a
		// page the tree does not hold given another page's title.
		const KNOWN = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const UNKNOWN = '1f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [
			{ type: 'p', html: 'one', indent: 0 },
			{ type: 'page', indent: 0, page: KNOWN },
			{ type: 'page', indent: 0, page: UNKNOWN }
		]);
		const undo = new PageUndo(model);
		const ops: PageOps = {
			targets: async () => [],
			append: async () => ({ ok: true, count: 0 }),
			createChild: async () => null,
			createDatabase: async () => null,
			pages: () => [{ id: KNOWN, title: 'Plans', icon: null, path: '' }],
			watchPages: () => () => {}
		};
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops } });
		try {
			await tick();
			const txt = container.querySelector<HTMLElement>(`.blk[data-id="${a}"] .txt`);
			if (txt === null) throw new Error('no editable');
			const user = userEvent.setup();
			await focusAt(user, txt, 0);
			await user.keyboard('{Escape}');
			await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
			const dt = new DataTransfer();
			fire(sink(), 'copy', dt);
			const untitled = m.editor_ph_title();
			expect(dt.getData('text/plain')).toContain(`[Plans](/p/${KNOWN})`);
			expect(dt.getData('text/plain')).toContain(`[${untitled}](/p/${UNKNOWN})`);
			expect(dt.getData('text/html')).toContain(`<a href="#p/${KNOWN}">Plans</a>`);
			expect(dt.getData('text/html')).toContain(`<a href="#p/${UNKNOWN}">${untitled}</a>`);
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});

	it("a copied breadcrumb writes the page's path in the Markdown and the HTML", async () => {
		// Catches: the copy handing `writeBlocks` no trail (the pasted breadcrumb would read as the bare page, its
		// ancestors lost).
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.setTitle('Me');
		const [a] = model.insert({}, [
			{ type: 'p', html: 'one', indent: 0 },
			{ type: 'breadcrumb', indent: 0 }
		]);
		const undo = new PageUndo(model);
		const ops: PageOps = {
			targets: async () => [],
			append: async () => ({ ok: true, count: 0 }),
			createChild: async () => null,
			createDatabase: async () => null,
			pages: () => [],
			trail: () => [
				{ id: 'r', title: 'Rootward', icon: null, path: '' },
				{ id: 'page-1', title: 'Me', icon: null, path: 'Rootward' }
			],
			watchPages: () => () => {}
		};
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops } });
		try {
			await tick();
			const txt = container.querySelector<HTMLElement>(`.blk[data-id="${a}"] .txt`);
			if (txt === null) throw new Error('no editable');
			const user = userEvent.setup();
			await focusAt(user, txt, 0);
			await user.keyboard('{Escape}');
			await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
			const dt = new DataTransfer();
			fire(sink(), 'copy', dt);
			expect(dt.getData('text/plain')).toContain('Rootward');
			expect(dt.getData('text/html')).toContain('Rootward');
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});

	it('cut removes the blocks in one step and writes the clipboard; Ctrl+Z brings them back selected', async () => {
		// Mutation caught: the cut deleting without writing (the JSON type missing), the delete not
		// prevented from also eating the sink's space, the delete split into per-block steps (one Ctrl+Z
		// brings back one row), or the step carrying no selection restore (Ctrl+Z would restore the row
		// unselected).
		const ids: string[] = [];
		const ed = setup((model) => {
			for (const text of ['one', 'two', 'three']) {
				ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			}
		});
		const [a] = ids;
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		const dt = new DataTransfer();
		const event = fire(sink(), 'cut', dt);
		expect(event.defaultPrevented).toBe(true);
		expect(dt.getData(BLOCKS_MIME)).toContain('"one"');
		expect(shape(ed.model)).toEqual([['p', 'two', 0], ['p', 'three', 0]]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'one', 0], ['p', 'two', 0], ['p', 'three', 0]]));
		expect(selected(ed)).toEqual([a]);
		expect(document.activeElement).toBe(sink());
	});

	it('paste of own blocks with a selection lands after the last covered row at the heads’ indent and selects the pasted heads; Ctrl+Z removes them', async () => {
		// Mutation caught: the paste anchoring after the head instead of after the last covered row (X
		// lands before `two`), the restore naming the pasted ids instead of the old selection (Ctrl+Z
		// could not reselect), or the pasted heads left unselected.
		let a = '';
		let b = '';
		let c = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			[b] = model.insert({ after: a }, [{ type: 'p', html: 'two', indent: 0 }]);
			[c] = model.insert({ after: b }, [{ type: 'p', html: 'three', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(selected(ed)).toEqual([a, b]);
		const event = fire(sink(), 'paste', ownDt([
			{ type: 'p', indent: 0, html: 'X' },
			{ type: 'p', indent: 1, html: 'Y' }
		]));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['p', 'two', 0],
			['p', 'X', 0],
			['p', 'Y', 1],
			['p', 'three', 0]
		]);
		expect(selected(ed)).toEqual([idOf(ed, 'X'), idOf(ed, 'Y')]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([['p', 'one', 0], ['p', 'two', 0], ['p', 'three', 0]])
		);
		expect(selected(ed)).toEqual([a, b]);
	});

	it('own blocks pasted into an empty paragraph take its place and into a paragraph with text land after it, the caret ending in the last pasted block', async () => {
		// Mutation caught: the empty paragraph not removed with the blocks that replaced it (a stray
		// empty row leads), the paste anchoring after its subtree instead of its very place, or the caret
		// left in the removed block instead of the end of the last pasted editable.
		{
			const ed = setup((model) => {
				const [x] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
				model.insert({ after: x }, [{ type: 'p', html: 'after', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			const empty = ed.model.blocks()[0];
			if (empty === undefined) throw new Error('no empty block');
			await focusAt(user, ed.txt(empty.id), 0);
			fire(ed.txt(empty.id), 'paste', ownDt([
				{ type: 'p', indent: 0, html: 'X' },
				{ type: 'p', indent: 1, html: 'Y' }
			]));
			await tick();
			expect(shape(ed.model)).toEqual([['p', 'X', 0], ['p', 'Y', 1], ['p', 'after', 0]]);
			expect(caretState()).toEqual([idOf(ed, 'Y'), 1]);
		}
		{
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
				model.insert({ after: a }, [{ type: 'p', html: 'after', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 3);
			fire(ed.txt(a), 'paste', ownDt([{ type: 'p', indent: 0, html: 'X' }]));
			await tick();
			expect(shape(ed.model)).toEqual([['p', 'one', 0], ['p', 'X', 0], ['p', 'after', 0]]);
			expect(caretState()).toEqual([idOf(ed, 'X'), 1]);
		}
	});

	it('readBlocks refuses a clipboard without the type, with bad JSON, with titus: 2, with an unknown type and with a negative indent', () => {
		// Mutation caught: the `titus !== 1` check relaxed to `!= null` (2 reads), the block-shape checks
		// dropped (a junk entry survives), or the refusal of one bad block letting the rest through
		// (an array answers where null must).
		const dtWith = (value: string): DataTransfer => {
			const dt = new DataTransfer();
			dt.setData(BLOCKS_MIME, value);
			return dt;
		};
		expect(readBlocks(null)).toBeNull();
		expect(readBlocks(new DataTransfer())).toBeNull();
		expect(readBlocks(dtWith('not json'))).toBeNull();
		expect(readBlocks(dtWith(JSON.stringify({ titus: 2, blocks: [{ type: 'p', indent: 0, html: '' }] })))).toBeNull();
		expect(readBlocks(dtWith(JSON.stringify({ titus: 1, blocks: [{ type: 'nope', indent: 0, html: '' }] })))).toBeNull();
		expect(readBlocks(dtWith(JSON.stringify({ titus: 1, blocks: [{ type: 'p', indent: -1, html: '' }] })))).toBeNull();
		// the same gate lets a well-formed paste through, unknown fields stripped
		const ok = dtWith(JSON.stringify({ titus: 1, blocks: [{ type: 'p', indent: 0, html: 'x', junk: 7 }] }));
		expect(readBlocks(ok)).toEqual([{ type: 'p', indent: 0, html: 'x' }]);
	});

	it('own blocks keep a bookmark\'s description, picture and height, and a pasted equation keeps its TeX plain', async () => {
		// Mutation caught: `dataBlock` or `newBlockOf` dropping `desc`, `thumb` or `height` (a copied bookmark comes back
		// without its card); an equation's stored text pasted as `html` (the model would sanitise its TeX as rich text,
		// eating `<`).
		const thumb = `asset:${'a'.repeat(64)}`;
		const bookmark = { type: 'bookmark', indent: 0, html: '', src: 'https://example.com/', desc: 'About', thumb, height: 300 };
		expect(readBlocks(ownDt([bookmark]))).toEqual([bookmark]);
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'keep', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 4);
		fire(ed.txt(a), 'paste', ownDt([{ type: 'equation', indent: 0, html: 'a&lt;b<br>c' }, bookmark]));
		await tick();
		const [, equation, card] = ed.model.blocks();
		expect(equation).toMatchObject({ type: 'equation', text: 'a<b\nc' });
		expect(card).toMatchObject({ type: 'bookmark', desc: 'About', thumb, height: 300 });
	});

	it('a copied diagram keeps the view chosen for it, and a view the editor has no name for is dropped', () => {
		// Mutation caught: `dataBlock` dropping `mview` (a copied diagram comes back with its view forgotten); the read
		// passing a peer's value through unchecked (`loose` stored on the block).
		const shown = { type: 'code', indent: 0, html: 'flowchart LR', lang: 'mermaid', mview: 'preview' };
		expect(readBlocks(ownDt([shown]))).toEqual([shown]);
		const [odd] = readBlocks(ownDt([{ ...shown, mview: 'loose' }])) ?? [];
		expect(odd).not.toHaveProperty('mview');
		expect(odd).toMatchObject({ type: 'code', lang: 'mermaid' });
	});

	it('a copied database block keeps its place among the views, and a place of no id\'s shape is dropped', () => {
		// Mutation caught: `dataBlock` dropping `set` (a copied block comes back showing the database\'s own views); the read
		// passing a peer\'s value through unchecked (`a b` stored on the block); `newBlockOf` leaving it out of the paste.
		const shown = { type: 'database', indent: 0, html: '', page: 'db-1', set: 'Ab3_-xYz09Qw' };
		expect(readBlocks(ownDt([shown]))).toEqual([shown]);
		const [odd] = readBlocks(ownDt([{ ...shown, set: 'a b' }])) ?? [];
		expect(odd).not.toHaveProperty('set');
		expect(odd).toMatchObject({ type: 'database', page: 'db-1' });
	});

	it('a copied row keeps its columns, a malformed column or share is dropped, and a paste lands as a row at full width and one block after another in a column', async () => {
		// Mutation caught: `dataBlock` dropping `col` or `colw` (a pasted row comes back as one column); a peer's
		// malformed column passed through; a row pasted at full width under its old name (pasted beside its source, the
		// two merge into one); a row pasted into a column kept as columns.
		const row = [
			{ type: 'p', indent: 0, html: 'L', col: 'r/a', colw: 2 },
			{ type: 'p', indent: 0, html: 'R', col: 'r/b' }
		];
		expect(readBlocks(ownDt(row))).toEqual(row);
		const [odd] = readBlocks(ownDt([{ ...row[0], col: 'R/a', colw: 40 }])) ?? [];
		expect(odd).not.toHaveProperty('col');
		expect(odd).not.toHaveProperty('colw');
		let wide = '';
		let inCol = '';
		const ed = setup((model) => {
			[wide] = model.insert({}, [{ type: 'p', html: 'wide', indent: 0 }]);
			[inCol] = model.insert({}, [
				{ type: 'p', html: 'one', indent: 0, col: 'r/a' },
				{ type: 'p', html: 'two', indent: 0, col: 'r/b' }
			]);
		});
		const user = userEvent.setup();
		await tick();
		const read = (): unknown =>
			columnsOf(ed.model.blocks()).map((part) =>
				isRow(part) ? part.cols.map((c) => [c.share, ...c.blocks.map((one) => one.html)]) : part.block.html
			);
		await focusAt(user, ed.txt(wide), 4);
		fire(ed.txt(wide), 'paste', ownDt(row));
		await tick();
		await focusAt(user, ed.txt(inCol), 3);
		fire(ed.txt(inCol), 'paste', ownDt(row));
		await tick();
		expect(read()).toEqual(['wide', [[2, 'L'], [1, 'R']], [[1, 'one', 'L', 'R'], [1, 'two']]]);
		const names = new Set(ed.model.blocks().map((one) => one.col?.split('/')[0]).filter((one) => one !== undefined));
		expect(names.size).toBe(2);
	});

	it('a pasted block’s html carrying a script and an onclick is stored sanitised', async () => {
		// Mutation caught: the insert writing the stored string past the model's sanitiser (the script
		// and the handler survive into the page).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'keep', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 4);
		fire(ed.txt(a), 'paste', ownDt([
			{ type: 'p', indent: 0, html: '<script>alert(1)</script>hi <b onclick="bad()">t</b>' }
		]));
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'keep', 0], ['p', 'hi <b>t</b>', 0]]);
	});

	it('copy of a selected table writes its grid in the JSON, a pipe table in the text and a table in the HTML', async () => {
		// Mutation caught: `writeBlocks` writing the table's hidden empty text (no `| --- |`, a `<p></p>`
		// instead of a `<table>`), the JSON dropping `table`, or a deleted row copied with the live ones.
		let a = '';
		let t = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			[t] = model.insert({ after: a }, [{ type: 'table', indent: 0, table: {
				hrow: true,
				cols: [{ width: 200 }, { color: 'green' }],
				rows: [
					{ cells: [{ html: 'h1' }, { html: 'h2' }] },
					{ cells: [{ html: 'gone' }, { html: 'gone too' }] },
					{ color: 'red_bg', cells: [{ html: 'a|b' }, { html: 'c', color: 'blue' }] }
				]
			} }]);
			const doomed = model.block(t)?.table?.rows[1]?.id ?? '';
			model.editTable(t, (table) => table.removeRow(doomed));
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(selected(ed)).toEqual([a, t]);
		const dt = new DataTransfer();
		fire(sink(), 'copy', dt);
		const clip = JSON.parse(dt.getData(BLOCKS_MIME)) as { blocks: Array<{ type: string; table?: unknown }> };
		const view = ed.model.block(t)?.table;
		if (view === undefined) throw new Error('no table');
		expect(view.rows).toHaveLength(2);
		expect(clip.blocks[1]?.type).toBe('table');
		expect(clip.blocks[1]?.table).toEqual(tableData(view));
		expect(JSON.stringify(clip.blocks[1]?.table)).not.toContain('gone');
		expect(dt.getData('text/plain')).toContain('| --- |');
		expect(dt.getData('text/html')).toContain('<table>');
	});

	it('a table\'s JSON pasted into an empty paragraph lands as the same grid with fresh ids', async () => {
		// Mutation caught: `dataBlock` or `newBlockOf` dropping `table` (an empty 3 × 2 comes back in its
		// place), or the pasted rows sharing the source's ids.
		let t = '';
		let x = '';
		const ed = setup((model) => {
			[t] = model.insert({}, [{ type: 'table', indent: 0, table: {
				hcol: true,
				cols: [{ width: 150 }, {}],
				rows: [{ cells: [{ html: '<b>a</b>' }, { html: 'b', color: 'blue' }] }, { color: 'gray', cells: [{ html: 'c' }, { html: '' }] }]
			} }]);
			[x] = model.insert({ after: t }, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(x), 0);
		fire(ed.txt(x), 'paste', ownDt(ed.model.blockData([t])));
		await tick();
		const source = ed.model.block(t)?.table;
		const pasted = ed.model.blocks().find((b) => b.type === 'table' && b.id !== t)?.table;
		if (source === undefined || pasted === undefined) throw new Error('no table pasted');
		expect(ed.model.blocks().map((b) => b.type)).toEqual(['table', 'table']);
		expect(tableData(pasted)).toEqual(tableData(source));
		const sourceRows = new Set(source.rows.map((row) => row.id));
		expect(pasted.rows.some((row) => sourceRows.has(row.id))).toBe(false);
	});

	it('readBlocks refuses a table without its grid, with a malformed grid, or past the limits', () => {
		// Mutation caught: a broken grid let through to `writeTable` (a missing or junk `cells`, an `html`
		// not a string), the column limit cut silently to 60 instead of refusing, a row wider than the
		// columns accepted; or a wrong optional field kept instead of dropped.
		const read = (table: unknown): unknown => {
			const dt = new DataTransfer();
			dt.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks: [{ type: 'table', indent: 0, html: '', table }] }));
			return readBlocks(dt);
		};
		expect(read(undefined)).toBeNull();
		expect(read({ cols: [{}], rows: [{ cells: 'a' }] })).toBeNull();
		expect(read({ cols: [{}], rows: [{ cells: [{ html: 7 }] }] })).toBeNull();
		expect(read({ cols: Array.from({ length: 61 }, () => ({})), rows: [{ cells: [] }] })).toBeNull();
		expect(read({ cols: [{}], rows: [{ cells: [{ html: 'a' }, { html: 'b' }] }] })).toBeNull();
		expect(read({ hrow: 'yes', cols: [{ width: -5 }], rows: [{ cells: [{ html: 'a' }] }] })).toEqual([
			{ type: 'table', indent: 0, html: '', table: { cols: [{}], rows: [{ cells: [{ html: 'a' }] }] } }
		]);
	});
});

/** Titus's own JSON of `blocks`, as a copy of them from a page would write it. */
function dataOf(blocks: NewBlock[]): unknown[] {
	const doc = new Y.Doc();
	try {
		const model = new PageModel(doc);
		return model.blockData(model.insert({}, blocks));
	} finally {
		doc.destroy();
	}
}

/** A 2 × 2 table to paste. */
const TABLE: NewBlock = {
	type: 'table',
	indent: 0,
	table: { cols: [{}, {}], rows: [{ cells: [{ html: 'a' }, { html: 'b' }] }, { cells: [{ html: 'c' }, { html: 'd' }] }] }
};

describe('own blocks: the caret after a table, and the 1 MiB bound', () => {
	it('own blocks ending with a table pasted at a caret put it in the table’s first cell', async () => {
		// Mutation caught: the caret still restricted to text and code (it stays in `one` after a table
		// tail); the last block's caret taken from the first placed block instead.
		for (const [paste, lands] of [
			[[{ type: 'p', indent: 0, html: 'X' }, TABLE], 'table'],
			[[TABLE, { type: 'p', indent: 0, html: 'Y' }], 'Y']
		] as const) {
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
				model.insert({ after: a }, [{ type: 'p', html: 'after', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 3);
			const event = fire(ed.txt(a), 'paste', ownDt(dataOf([...paste])));
			expect(event.defaultPrevented).toBe(true);
			await tick();
			const types = ed.model.blocks().map((b) => b.type);
			expect(types).toEqual(lands === 'table' ? ['p', 'p', 'table', 'p'] : ['p', 'table', 'p', 'p']);
			if (lands === 'table') {
				const t = ed.model.blocks()[2];
				const row = t?.table?.rows[0];
				const col = t?.table?.cols[0];
				if (t === undefined || row === undefined || col === undefined) throw new Error('no table');
				await vi.waitFor(() => expect(caretState()).toEqual([cellKey(t.id, row.id, col.id), 0]));
			} else {
				await vi.waitFor(() => expect(caretState()).toEqual([idOf(ed, 'Y'), 1]));
			}
		}
	});

	it('own blocks past 1 MiB are refused at a caret and on the selection sink', async () => {
		// Mutation caught: either path without the check (the blocks placed, no toast, a step on the
		// undo stack, or the selection replaced by the pasted heads). The clipboard holds the own JSON
		// only, so the plain text's check cannot stand in for the blocks' one.
		toastSpy.mockClear();
		const huge = (): DataTransfer =>
			ownDt([
				{ type: 'p', indent: 0, html: 'x'.repeat(600_000) },
				{ type: 'p', indent: 0, html: 'y'.repeat(600_000) }
			]);
		let a = '';
		let b = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			[b] = model.insert({ after: a }, [{ type: 'p', html: 'two', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 3);
		const atCaret = fire(ed.txt(a), 'paste', huge());
		expect(atCaret.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'one', 0], ['p', 'two', 0]]);
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
		await user.keyboard('{Escape}');
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(selected(ed)).toEqual([a, b]);
		const onSink = fire(sink(), 'paste', huge());
		expect(onSink.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'one', 0], ['p', 'two', 0]]);
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()], [m.toast_paste_too_large()]]);
		expect(selected(ed)).toEqual([a, b]);
		expect(ed.undo.undo()).toBeUndefined();
	});
});

describe("a comment's mark in Titus's own clipboard", () => {
	it('own blocks lose their marks unless asked', () => {
		// Catches: the JSON path forgotten, so a thread of one page pasted into another; a span holding a colour too
		// read past whole, the colour lost with the mark.
		const U = '11111111-1111-4111-8111-111111111111';
		const mk = (x: string): string => `<span data-comment="${U}">${x}</span>`;
		const dt = ownDt([
			{ type: 'p', indent: 0, html: `a${mk('b')}<span data-comment="${U}" data-color="red">c</span>` },
			{ type: 'table', indent: 0, html: '', table: { cols: [{}], rows: [{ cells: [{ html: mk('x') }] }] } }
		]);
		const plain = readBlocks(dt);
		expect(plain?.[0].html).toBe('ab<span data-color="red">c</span>');
		expect(plain?.[1].table?.rows[0].cells[0].html).toBe('x');
		const kept = readBlocks(dt, () => true);
		expect(kept?.[0].html).toBe(`a${mk('b')}${mk('<span data-color="red">c</span>')}`);
		expect(kept?.[1].table?.rows[0].cells[0].html).toBe(mk('x'));
	});
});
