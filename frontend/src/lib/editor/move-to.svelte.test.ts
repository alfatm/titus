/**
 * The client project (see `vitest.config.ts`): *Move to* over the fake page of
 * `block-actions.svelte.test.ts` with a fake `nav.ops` — the picker's entries, the write-then-remove order,
 * what a failed write leaves untouched, and where the row stands in the block menu. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import type { ActionCtx } from './block-actions';
import { blockMenuEntries } from './block-menu';
import { moveBlocks, moveToEntries } from './move-to';
import { PageModel } from './model/page';
import type { BlockData } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import type { AppendResult, PageTarget } from './page-ops';

/** The page of `block-actions.svelte.test.ts`: `a` p "A", `b` p "B", `c` p "C" indent 1, `d` p "D", over
 * the same fake nav — `ops` null until a test wires a fake in. */
function page(): { model: PageModel; undo: PageUndo; ctx: ActionCtx; ids: string[] } {
	const blocks: NewBlock[] = [
		{ type: 'p', indent: 0, html: 'A' },
		{ type: 'p', indent: 0, html: 'B' },
		{ type: 'p', indent: 1, html: 'C' },
		{ type: 'p', indent: 0, html: 'D' }
	];
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const nav: EditorNav = {
		pageId: 'P',
		ops: null,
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

const target = (id: string, title = '', icon: string | null = null, parentTitle = ''): PageTarget => ({
	id,
	title,
	icon,
	parentTitle
});

const texts = (model: PageModel): string[] => model.blocks().map((b) => b.html ?? '');

/** The fake `append` answer `result`, wired into `p`'s nav; each call records the page standing at the
 * moment of the write — a removal made before the answer cannot hide from the test. */
function appendOps(
	p: { model: PageModel; ctx: ActionCtx },
	result: AppendResult
): { calls: Array<{ id: string; blocks: BlockData[]; live: string[] }> } {
	const calls: Array<{ id: string; blocks: BlockData[]; live: string[] }> = [];
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks) => {
			calls.push({ id, blocks, live: texts(p.model) });
			return result;
		},
		createChild: async () => null
	};
	return { calls };
}

/** The rows' labels, the section headings left out. */
const labels = (entries: MenuEntry[]): string[] =>
	entries.filter((entry) => !isSection(entry)).map((entry) => (isSection(entry) ? '' : entry.label));
/** The entries as one list, sections and labels alike. */
const shown = (entries: MenuEntry[]): string[] =>
	entries.map((entry) => (isSection(entry) ? entry.section : entry.label));

describe('the picker', () => {
	it('cuts the targets to the section and 30 rows, finds by title and by “Untitled”, gives the mark and the parent hint, runs pick, and offers one disabled row when none stands', () => {
		// Mutations caught: the cap; an untitled page unfindable.
		const many = Array.from({ length: 35 }, (_, i) => target(`p${i}`, `Page ${i}`));
		const all = moveToEntries(many, '', () => {});
		expect(all.length).toBe(31); // the section and the first 30 rows
		expect(all[0]).toEqual({ section: 'Move block to' });
		expect(labels(all)[0]).toBe('Page 0');

		const two = [target('x', 'One'), target('y', 'Two Pages', '🌿', 'Under R'), target('z')];
		expect(labels(moveToEntries(two, 'two', () => {}))).toEqual(['Two Pages']);
		expect(labels(moveToEntries(two, 'untit', () => {}))).toEqual(['Untitled']);

		let picked: PageTarget | null = null;
		const rows = moveToEntries(two, '', (t) => {
			picked = t;
		});
		const second = rows[2];
		if (second === undefined || isSection(second)) throw new Error('no second row');
		expect(second.label).toBe('Two Pages');
		expect(second.icon).toBe('🌿');
		expect(second.hint).toBe('Under R');
		second.action?.();
		expect(picked).toBe(two[1]);

		const none = moveToEntries([], 'anything', () => {});
		expect(none.length).toBe(2);
		expect(none[0]).toEqual({ section: 'Move block to' });
		const disabled = none[1];
		if (disabled === undefined || isSection(disabled)) throw new Error('no disabled row');
		expect(disabled.label).toBe('No pages to move to');
		expect(disabled.disabled).toBe(true);
	});
});

describe('the move', () => {
	it('writes first and removes the source as ONE undo step only after the answer, restoring the caret it was given', async () => {
		// Mutations caught: the removal before the write (the page stands at `append`); the removal as
		// two steps (one undo brings both `b` and `c` back); the write to another page.
		const p = page();
		const { calls } = appendOps(p, { ok: true, count: 2 });
		const [a, b] = p.ids;
		const expected = p.model.blockData([b]);
		await moveBlocks(p.ctx, [b], target('T', 'Target'), { caret: { id: a, offset: 1 } });
		expect(calls.length).toBe(1);
		expect(calls[0]?.id).toBe('T');
		expect(calls[0]?.blocks).toEqual(expected);
		expect(calls[0]?.live).toEqual(['A', 'B', 'C', 'D']); // the write goes first
		expect(texts(p.model)).toEqual(['A', 'D']);
		expect(p.undo.undo()).toEqual({ caret: { id: a, offset: 1 } });
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']); // one step brought both back
		expect(p.undo.canUndo()).toBe(false);
	});

	it('removes nothing and records no step when the write answers gone or too-large', async () => {
		// Mutations caught: the source removed on a failure.
		for (const reason of ['gone', 'too-large'] as const) {
			const p = page();
			appendOps(p, { ok: false, reason });
			await moveBlocks(p.ctx, [p.ids[1]], target('T', 'Target'), null);
			expect(texts(p.model)).toEqual(['A', 'B', 'C', 'D']);
			expect(p.undo.canUndo()).toBe(false);
		}
	});
});

describe('the row in the menu', () => {
	it('stands right after Copy link to block when the editor can reach other pages, and not when it cannot', () => {
		// Mutations caught: the row offered where nothing can answer it; the row out of its place.
		const without = page();
		expect(shown(blockMenuEntries(without.ctx, [without.ids[1]], 'P', null))).not.toContain('Move to');
		const withOps = page();
		appendOps(withOps, { ok: true, count: 0 });
		const names = shown(blockMenuEntries(withOps.ctx, [withOps.ids[1]], 'P', null));
		expect(names.indexOf('Move to')).toBe(names.indexOf('Copy link to block') + 1);
	});
});
