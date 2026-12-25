/**
 * The client project (see `vitest.config.ts`): the block command's sections over the same fake page as
 * `block-menu.svelte.test.ts` — their titles and counts, what the slash menu's rule makes of a typed
 * query, and the Ctrl+/ key test. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import type { ActionCtx } from './block-actions';
import { blockCommandSections, isCommandKey } from './block-command';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import { slashMenu } from './slash';

/** The page of `block-menu.svelte.test.ts`: `a` p "A", `b` p "B", `c` p "C" indent 1, `d` p "D", over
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

/** The first row's label of a ranked menu; a failure naming the entry when it is a section or none. */
function firstLabel(entries: MenuEntry[]): string {
	const entry = entries[0];
	if (entry === undefined || isSection(entry)) throw new Error('no first row');
	return entry.label;
}

describe('the block command', () => {
	it('its sections are Turn into (14), Actions (5), Text color (10) and Background color (9), the actions named', () => {
		// Mutation caught: the colour split off by one; an action missing.
		const { ctx, ids } = page();
		const sections = blockCommandSections(ctx, [ids[0]], 'P', null);
		expect(sections.map((section) => section.title)).toEqual([
			'Turn into',
			'Actions',
			'Text color',
			'Background color'
		]);
		expect(sections.map((section) => section.rows.length)).toEqual([14, 5, 10, 9]);
		expect(sections[1]?.rows.map((row) => row.item.label)).toEqual([
			'Delete',
			'Duplicate',
			'Move up',
			'Move down',
			'Copy link to block'
		]);
	});

	it('typed text ranks the rows as the slash menu does: "h2" leads to Heading 2, "red" to Red, "del" to Delete', () => {
		// Mutation caught: the words not reaching the filter.
		const { ctx, ids } = page();
		const sections = blockCommandSections(ctx, [ids[0]], 'P', null);
		expect(firstLabel(slashMenu('h2', sections))).toBe('Heading 2');
		expect(firstLabel(slashMenu('red', sections))).toBe('Red');
		expect(firstLabel(slashMenu('del', sections))).toBe('Delete');
	});

	it('isCommandKey is Ctrl+/ or Cmd+/ on any layout, and never with Alt', () => {
		// Mutation caught: the key read by `key` only; Alt let through.
		const key = (init: KeyboardEventInit): KeyboardEvent => new KeyboardEvent('keydown', init);
		// a Russian layout: the physical Slash key answers `.`
		expect(isCommandKey(key({ ctrlKey: true, code: 'Slash', key: '.' }))).toBe(true);
		expect(isCommandKey(key({ metaKey: true, key: '/' }))).toBe(true);
		expect(isCommandKey(key({ ctrlKey: true, altKey: true, code: 'Slash' }))).toBe(false);
		expect(isCommandKey(key({ key: '/' }))).toBe(false);
	});

	it('the command over one file carries a File section after Actions, and none over a selection of two', () => {
		// Mutation caught: the media section shown for a multi-block selection, or placed after the turn rows.
		const { ctx, ids, model } = page();
		const [file] = model.insert({}, [{ type: 'file', indent: 0, src: 'https://example.com/a.pdf', name: 'a.pdf' }]);
		const titles = (blocks: string[]): string[] =>
			blockCommandSections(ctx, blocks, 'P', null).map((section) => section.title);
		expect(titles([file])).toEqual(['Turn into', 'Actions', 'File', 'Text color', 'Background color']);
		expect(titles([ids[0], file])).not.toContain('File');
	});

	it('Move up and Move down over a selection move it whole, and stand disabled when it is not one run', () => {
		// Mutations caught: the command's rows moving the first head alone; enabled rows over a broken selection.
		const { ctx, ids, model } = page();
		const row = (blocks: string[], label: string) =>
			blockCommandSections(ctx, blocks, 'P', { selection: blocks })[1]?.rows.find((r) => r.item.label === label)?.item;
		row([ids[0], ids[1]], 'Move down')?.action?.();
		expect(model.blocks().map((v) => v.html)).toEqual(['D', 'A', 'B', 'C']);
		expect(row([ids[3], ids[1]], 'Move up')?.disabled).toBe(true);
		expect(row([ids[3], ids[1]], 'Move down')?.disabled).toBe(true);
	});

	it('Comment is found by its words among the Actions', () => {
		// Mutation caught: the words missing.
		const { ctx, ids } = page();
		const nav: EditorNav = { ...ctx.nav, comments: { writable: () => true, open: () => {}, openText: () => {}, openTexts: () => new Set(), watchTexts: () => () => {}, pasteMarks: () => () => false } };
		const sections = blockCommandSections({ ...ctx, nav }, [ids[0]], 'P', null);
		expect(sections[1]?.rows.map((row) => row.item.label)).toEqual([
			'Delete',
			'Duplicate',
			'Move up',
			'Move down',
			'Comment',
			'Copy link to block'
		]);
		expect(firstLabel(slashMenu('комм', sections))).toBe('Comment');
		expect(firstLabel(slashMenu('comment', sections))).toBe('Comment');
	});
});
