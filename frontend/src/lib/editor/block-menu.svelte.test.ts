/**
 * The client project (see `vitest.config.ts`): the block menu's entries over the same fake page as
 * `block-actions.svelte.test.ts` — its rows and sections, the ✓ of the current kind, what a row's action
 * runs, and the words the Ctrl+/ filter (G3C) and the slash menu (G3D) rank the rows by. Each test names
 * in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { isRow, isSection } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import type { ActionCtx } from './block-actions';
import { actionRows, blockMenuEntries, currentKind, turnRows } from './block-menu';
import { setTexBlockOpener } from './math-chip';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { Restore } from './model/undo';
import type { EditorNav } from './nav';
import { slashMenu } from './slash';
import type { PageOps } from './page-ops';

const copyStub = vi.hoisted(() => vi.fn(async () => true));
vi.mock('#lib/ui/clipboard', () => ({ copyText: copyStub }));
const openStub = vi.hoisted(() => vi.fn());
vi.mock('./link', async (original) => ({ ...(await original<typeof import('./link')>()), openHref: openStub }));

/** The page of `block-actions.svelte.test.ts`: `a` p "A", `b` p "B", `c` p "C" indent 1, `d` p "D", over
 * the same fake nav. */
function page(): {
	model: PageModel;
	undo: PageUndo;
	ctx: ActionCtx;
	ids: string[];
} {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, [
		{ type: 'p', indent: 0, html: 'A' },
		{ type: 'p', indent: 0, html: 'B' },
		{ type: 'p', indent: 1, html: 'C' },
		{ type: 'p', indent: 0, html: 'D' }
	]);
	const undo = new PageUndo(model);
	const nav: EditorNav = {
		pageId: 'P',
		ops: null,
		alive: () => true,
		neighbor: (id, dir) => {
			const order = model.blocks();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return undefined;
			return order[i + dir]?.id;
		},
		el: () => undefined,
		focus: () => {}
	};
	return { model, undo, ctx: { model, undo, nav }, ids };
}

/** The entries' shape as one list: section titles and row labels alike. */
const shown = (entries: MenuEntry[]): string[] => entries.map((entry) => (isSection(entry) ? entry.section : isRow(entry) ? entry.label : entry.note));
/** The row drawn with `label`, or a failure naming it. */
function rowOf(entries: MenuEntry[], label: string): MenuItemData {
	for (const entry of entries) {
		if (isRow(entry) && entry.label === label) return entry;
	}
	throw new Error(`no row ${label}`);
}
const TURN_LABELS = [
	'Text', 'Heading 1', 'Heading 2', 'Heading 3', 'Bulleted list', 'Numbered list', 'To-do list',
	'Toggle list', 'Quote', 'Callout', 'Code', 'Toggle heading 1', 'Toggle heading 2', 'Toggle heading 3', 'Block equation'
];
const NAMES = ['Gray', 'Brown', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink', 'Red'];

describe('the menu', () => {
	it('its entries are Delete, Duplicate, Move up, Move down, Color, Copy link to block, then the Turn into section and its fifteen rows', () => {
		// Mutation caught: the divider in the turn list; a colour section head missing; the order changed.
		const { ctx, ids } = page();
		const entries = blockMenuEntries(ctx, [ids[0]], 'P', null);
		expect(shown(entries)).toEqual([
			'Delete',
			'Duplicate',
			'Move up',
			'Move down',
			'Color',
			'Copy link to block',
			'Turn into',
			...TURN_LABELS
		]);
		expect(rowOf(entries, 'Delete').danger).toBe(true);
		expect(rowOf(entries, 'Delete').hint).toBe('Delete');
		expect(rowOf(entries, 'Duplicate').hint).toBe('Ctrl+D');
		expect(rowOf(entries, 'Move up').hint).toBe('Ctrl+Shift+↑');
		expect(rowOf(entries, 'Move down').hint).toBe('Ctrl+Shift+↓');
		expect(rowOf(entries, 'Color').hint).toBe('Text color · Background color');

		const sub = rowOf(entries, 'Color').submenu ?? [];
		expect(shown(sub)).toEqual([
			'Text color',
			'Default',
			...NAMES,
			'Background color',
			...NAMES.map((name) => `${name} background`)
		]);
	});

	it('the turn rows check the block’s own kind — the toggle heading as itself — and a selection of two checks none', () => {
		// Mutation caught: the toggle heading read as its plain heading.
		const { ctx, ids } = page();
		const checked = (entries: MenuEntry[]): string[] =>
			entries.filter((entry) => isRow(entry) && entry.checked === true).map((entry) => (isRow(entry) ? entry.label : ''));
		const rows = (current: ReturnType<typeof currentKind>): MenuEntry[] => turnRows(current, () => {}).map((row) => row.item);
		expect(checked(rows(currentKind(ctx, [ids[0]])))).toEqual(['Text']);

		const toggle = page();
		const [h] = toggle.model.insert({}, [{ type: 'h2', indent: 0, html: 'H', toggle: true, open: true }]);
		expect(currentKind(toggle.ctx, [h])).toBe('th2');
		const onToggle = rows(currentKind(toggle.ctx, [h]));
		expect(checked(onToggle)).toEqual(['Toggle heading 2']);
		expect(rowOf(onToggle, 'Heading 2').checked).toBe(false);

		expect(currentKind(ctx, [ids[0], ids[1]])).toBeUndefined();
	});

	it('Block equation turns a text into an equation block, its plain text kept, and Text turns it back; the block is checked as itself', () => {
		// Mutation caught: the equation block missing from the turn list, or unchecked over one; the text's tags or an
		// equation's span kept in the block's TeX; the TeX lost on the way back; a turn taking more than one undo step.
		const { model, undo, ctx } = page();
		const [a, b] = model.insert({}, [
			{ type: 'p', indent: 0, html: '<b>area</b> = r^2' },
			{ type: 'p', indent: 0, html: '<span data-tex="">\\pi r^2</span>' }
		]);
		rowOf(blockMenuEntries(ctx, [a], 'P', null), 'Block equation').action?.();
		expect(model.block(a)).toMatchObject({ type: 'equation', text: 'area = r^2' });
		rowOf(blockMenuEntries(ctx, [b], 'P', null), 'Block equation').action?.();
		expect(model.block(b)).toMatchObject({ type: 'equation', text: '\\pi r^2' });
		expect(rowOf(blockMenuEntries(ctx, [b], 'P', null), 'Block equation').checked).toBe(true);

		rowOf(blockMenuEntries(ctx, [b], 'P', null), 'Text').action?.();
		expect(model.block(b)).toMatchObject({ type: 'p', html: '\\pi r^2' });
		undo.undo();
		expect(model.block(b)).toMatchObject({ type: 'equation', text: '\\pi r^2' });
	});

	it('over one equation block Edit equation stands before Turn into and opens its editor; over text, none', async () => {
		// Mutation caught: the row missing (offidia's registered extra); shown over another type or over a selection of two;
		// its action opening nothing, or another block's editor.
		const { ctx, model, ids } = page();
		const [eq] = model.insert({ after: ids[3] }, [{ type: 'equation', indent: 0, text: 'x^2' }]);
		const opened: string[] = [];
		const stop = setTexBlockOpener(eq, () => opened.push(eq) > 0);
		const entries = blockMenuEntries(ctx, [eq], 'P', null);
		const names = shown(entries);
		expect(names.indexOf('Edit the equation')).toBe(names.indexOf('Turn into') - 1);
		rowOf(entries, 'Edit the equation').action?.();
		await expect.poll(() => opened).toEqual([eq]);
		expect(shown(blockMenuEntries(ctx, [ids[0]], 'P', null))).not.toContain('Edit the equation');
		expect(shown(blockMenuEntries(ctx, [eq, ids[0]], 'P', null))).not.toContain('Edit the equation');
		stop();
	});

	it('the rows run their plans: Delete takes the subtree in one undo step, Red paints, Heading 1 turns', () => {
		// Mutation caught: a row wired to the wrong plan.
		const { model, undo, ctx, ids } = page();
		const [a, b] = ids;
		const entries = blockMenuEntries(ctx, [b], 'P', { caret: { id: b, offset: 1 } });

		rowOf(entries, 'Delete').action?.();
		expect(model.blocks().map((v) => v.html)).toEqual(['A', 'D']);
		expect(undo.undo()).toEqual({ caret: { id: b, offset: 1 } });
		expect(model.blocks().map((v) => v.html)).toEqual(['A', 'B', 'C', 'D']);

		const sub = rowOf(entries, 'Color').submenu ?? [];
		rowOf(sub, 'Red').action?.();
		expect(model.block(b)?.color).toBe('red');
		undo.undo();
		expect(model.block(b)?.color).toBeUndefined();

		rowOf(entries, 'Heading 1').action?.();
		expect(model.block(b)?.type).toBe('h1');
		expect(model.block(a)?.type).toBe('p');
	});

	it('Move down and Move up over a selection move all its blocks, the last head’s subtree with them, in one step', () => {
		// Mutations caught: the rows moving `ids[0]` alone; the one-run check counting the last head without its
		// subtree (a selection ending on a parent would move nothing); the move not one undo step.
		const { model, undo, ctx, ids } = page();
		const [a, b] = ids;
		const before: Restore = { selection: [a, b, ids[2]] };
		const entries = blockMenuEntries(ctx, [a, b], 'P', before);
		expect(rowOf(entries, 'Move down').disabled).toBeUndefined();
		rowOf(entries, 'Move down').action?.();
		expect(model.blocks().map((v) => v.html)).toEqual(['D', 'A', 'B', 'C']);
		rowOf(blockMenuEntries(ctx, [a, b], 'P', before), 'Move up').action?.();
		expect(model.blocks().map((v) => v.html)).toEqual(['A', 'B', 'C', 'D']);
		undo.undo();
		expect(model.blocks().map((v) => v.html)).toEqual(['D', 'A', 'B', 'C']);
	});

	it('over a selection that is not one run Move up and Move down stand disabled and move nothing', () => {
		// Mutation caught: the rows left enabled over a broken selection, or their action moving a part of it.
		const { model, undo, ctx, ids } = page();
		const entries = blockMenuEntries(ctx, [ids[0], ids[3]], 'P', { selection: [ids[0], ids[3]] });
		expect(rowOf(entries, 'Move up').disabled).toBe(true);
		expect(rowOf(entries, 'Move down').disabled).toBe(true);
		rowOf(entries, 'Move down').action?.();
		expect(model.blocks().map((v) => v.html)).toEqual(['A', 'B', 'C', 'D']);
		expect(undo.undo()).toBeUndefined();
	});

	it('the rows enter a slash filter by their words: "turn" finds the fifteen turn rows, "удалить" only Delete', () => {
		// Mutation caught: the words missing (the filters of G3C and G3D would not find the rows).
		const turn = slashMenu('turn', [{ title: 'T', rows: turnRows(undefined, () => {}) }]);
		expect(turn.length).toBe(15);

		const { ctx, ids } = page();
		const rows = Object.values(actionRows(ctx, [ids[0]], 'P', null));
		expect(shown(slashMenu('удалить', [{ title: 'A', rows }]))).toEqual(['Delete']);
	});

	it('the block menu over one image carries an Image section before Turn into, and none over a selection of two', () => {
		// Mutation caught: the media section shown for a multi-block selection, or placed after the turn rows.
		const { ctx, ids, model } = page();
		const [one, two] = model.insert({}, [
			{ type: 'image', indent: 0, src: 'asset:' + 'a'.repeat(64) },
			{ type: 'image', indent: 0, src: 'asset:' + 'b'.repeat(64) }
		]);
		const single = shown(blockMenuEntries(ctx, [one], 'P', null));
		expect(single).toContain('Image');
		expect(single.indexOf('Image')).toBeLessThan(single.indexOf('Turn into'));
		expect(single[single.indexOf('Turn into') - 1]).toBe('Replace');
		expect(shown(blockMenuEntries(ctx, [one, two], 'P', null))).not.toContain('Image');
		expect(shown(blockMenuEntries(ctx, ids, 'P', null))).not.toContain('Image');
	});

	it('Comment stands after Color where comments can be written, and nowhere else', () => {
		// Mutations caught: the row always shown; the wrong block or no `before`.
		const { ctx, ids } = page();
		let writable = true;
		const opened: Array<[string, Restore]> = [];
		const nav: EditorNav = {
			...ctx.nav,
			comments: { writable: () => writable, open: (id, before) => opened.push([id, before]), openText: () => {}, openTexts: () => new Set(), watchTexts: () => () => {}, pasteMarks: () => () => false }
		};
		const withComments: ActionCtx = { ...ctx, nav };
		const before: Restore = { selection: [ids[1], ids[3]] };
		const entries = blockMenuEntries(withComments, [ids[1], ids[3]], 'P', before);
		expect(shown(entries).slice(0, 7)).toEqual([
			'Delete',
			'Duplicate',
			'Move up',
			'Move down',
			'Color',
			'Comment',
			'Copy link to block'
		]);
		const row = rowOf(entries, 'Comment');
		expect(row.hint).toBe('Ctrl+Shift+M');
		row.action?.();
		expect(opened).toEqual([[ids[1], before]]);

		writable = false;
		expect(shown(blockMenuEntries(withComments, [ids[1]], 'P', null))).not.toContain('Comment');
		expect(shown(blockMenuEntries(ctx, [ids[1]], 'P', null))).not.toContain('Comment');
	});
});

describe('the block menu over a table', () => {
	it('the block menu over one table offers Table options in place of Turn into', () => {
		// Mutation caught: turn rows offered for a table; the Header row action not one step, or not setting `hrow`.
		const { model, undo, ctx } = page();
		const [t] = model.insert({}, [{ type: 'table', indent: 0 }]);
		const entries = blockMenuEntries(ctx, [t], 'P', null);
		const list = shown(entries);
		expect(list).not.toContain('Turn into');
		for (const label of TURN_LABELS) expect(list).not.toContain(label);
		expect(list.slice(list.indexOf('Table options'))).toEqual(['Table options', 'Header row', 'Header column']);
		expect(rowOf(entries, 'Header row').checked).toBe(false);

		rowOf(entries, 'Header row').action?.();
		expect(model.block(t)?.table?.hrow).toBe(true);
		undo.undo();
		expect(model.block(t)?.table?.hrow).toBeUndefined();
		expect(undo.canUndo()).toBe(true);
		undo.undo();
		expect(model.block(t)).toBeUndefined();
	});
});

describe('the block menu over a database block', () => {
	it('offers its database\'s Open as page and Copy link to database in place of Turn into, and no Turn into page', () => {
		// Mutation caught: turn rows offered for a database block (a pick would turn the view into text); the database's
		// rows missing, or opening and copying the block's page instead of the database; *Turn into page* offered (it
		// would make a page of a view).
		const { model, ctx } = page();
		const [d] = model.insert({}, [{ type: 'database', indent: 0, page: 'db-1', set: 'SETaaaaaaaaa' }]);
		const withOps: ActionCtx = { ...ctx, nav: { ...ctx.nav, ops: {} as PageOps } };
		const entries = blockMenuEntries(withOps, [d], 'P', null);
		const list = shown(entries);
		expect(list).not.toContain('Turn into');
		expect(list).not.toContain('Turn into page');
		for (const label of TURN_LABELS) expect(list).not.toContain(label);
		expect(list).toContain('Copy link to block');
		expect(list.slice(list.indexOf('Database'))).toEqual(['Database', 'Open as page', 'Copy link to database']);
		rowOf(entries, 'Open as page').action?.();
		expect(openStub).toHaveBeenCalledWith('#p/db-1');
		rowOf(entries, 'Copy link to database').action?.();
		expect(copyStub).toHaveBeenCalledWith(`${location.origin}/p/db-1`, expect.any(String));
	});

	it('Duplicate gives a block of the same database and the same place among its views', () => {
		// Mutation caught: the copy dropping `page` (a block naming nothing) or `set` (it would show the database's own
		// views), or drawing a fresh `set` (a copy showing an empty place, D-056).
		const { model, ctx } = page();
		const [d] = model.insert({}, [{ type: 'database', indent: 0, page: 'db-1', set: 'SETaaaaaaaaa' }]);
		rowOf(blockMenuEntries(ctx, [d], 'P', null), 'Duplicate').action?.();
		const copies = model.blocks().filter((b) => b.type === 'database');
		expect(copies).toHaveLength(2);
		expect(copies.map((b) => [b.page, b.set])).toEqual([
			['db-1', 'SETaaaaaaaaa'],
			['db-1', 'SETaaaaaaaaa']
		]);
	});

	it('a turn over a selection holding a database block turns the text and leaves the database block as it is', () => {
		// Mutation caught: the database block turned into a heading along with the text (its view gone from the page), or
		// the model letting a turn write a database block's type at all.
		const { model, ctx, ids } = page();
		const [d] = model.insert({ after: ids[0] }, [{ type: 'database', indent: 0, page: 'db-1' }]);
		rowOf(blockMenuEntries(ctx, [ids[0], d], 'P', null), 'Heading 1').action?.();
		expect(model.block(ids[0])?.type).toBe('h1');
		expect(model.block(d)?.type).toBe('database');
		expect(model.block(d)?.page).toBe('db-1');
		model.convert(d, 'p');
		model.convert(ids[1], 'database');
		expect(model.block(d)?.type).toBe('database');
		expect(model.block(ids[1])?.type).toBe('p');
	});
});
