/**
 * The client project (see `vitest.config.ts`): *Turn into page* over the fake page of
 * `move-to.svelte.test.ts` with a fake `nav.ops` whose `createChild` answers `'N'` — the title, the
 * write-then-turn order over the whole subtree, what each failure leaves untouched, and where the rows
 * stand in the block menu and Ctrl+/. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import { toast } from '#lib/ui/toast.svelte';
import type { ActionCtx } from './block-actions';
import { blockCommandSections } from './block-command';
import { blockMenuEntries } from './block-menu';
import { PageModel } from './model/page';
import type { BlockData } from './model/page';
import type { BlockView, NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import type { AppendResult } from './page-ops';
import { pageTitleOf, turnIntoPage } from './turn-page';

// The toast is another lane's component: what these tests pin is *that* the action speaks and with what
// words (as in `keys-chords.browser.test.ts`).
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

afterEach(() => {
	toastSpy.mockClear();
});

/** The page of `move-to.svelte.test.ts` grown: `a` p "A", `b` p "B" with child `c` p "C" indent 1 and
 * grandchild `e` p "E" indent 2, a divider `v`, `d` p "D" — over the same fake nav, `ops` null until a
 * test wires a fake in. */
function page(): { model: PageModel; undo: PageUndo; ctx: ActionCtx; ids: string[] } {
	const blocks: NewBlock[] = [
		{ type: 'p', indent: 0, html: 'A' },
		{ type: 'p', indent: 0, html: 'B' },
		{ type: 'p', indent: 1, html: 'C' },
		{ type: 'p', indent: 2, html: 'E' },
		{ type: 'divider', indent: 0 },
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

const texts = (model: PageModel): string[] => model.blocks().map((b) => b.html ?? '');

/** The fake `ops` wired into `p`'s nav: `createChild` answers `child`, `append` records its call and
 * answers `result`. */
function turnOps(
	p: { ctx: ActionCtx },
	child: string | null = 'N',
	result: AppendResult = { ok: true, count: 2 }
): { creates: number; appends: Array<{ id: string; blocks: BlockData[]; title?: string }> } {
	const calls = { creates: 0, appends: [] as Array<{ id: string; blocks: BlockData[]; title?: string }> };
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks, title) => {
			calls.appends.push({ id, blocks, title });
			return result;
		},
		createChild: async () => {
			calls.creates += 1;
			return child;
		}
	};
	return calls;
}

/** The rows' labels, the section headings left out. */
const labels = (entries: MenuEntry[]): string[] =>
	entries.filter((entry) => !isSection(entry)).map((entry) => (isSection(entry) ? '' : entry.label));

const view = (over: Partial<BlockView> & Pick<BlockView, 'type'>): BlockView => ({
	id: 'x',
	pos: 'a',
	indent: 0,
	...over
});

describe('the title', () => {
	it('folds a text block’s HTML to plain words and takes only a code block’s first line', () => {
		// Mutations caught: the HTML kept in the title; a code block's whole text taken.
		expect(pageTitleOf(view({ type: 'p', html: '  Plan <b>A</b> now ' }))).toBe('Plan A now');
		expect(pageTitleOf(view({ type: 'code', text: 'first line\nsecond' }))).toBe('first line');
	});
});

describe('the turn', () => {
	it('writes the nested blocks one level shallower with the title to the new child page, then turns the block and drops the children as ONE step', async () => {
		// Mutations caught: the depths not lowered; two steps; the children kept.
		const p = page();
		const calls = turnOps(p);
		const [a, b, c, e] = p.ids;
		await turnIntoPage(p.ctx, b, { caret: { id: a, offset: 1 } });
		expect(calls.creates).toBe(1);
		expect(calls.appends.length).toBe(1);
		const written = calls.appends[0];
		expect(written?.id).toBe('N');
		expect(written?.blocks.map((one) => [one.html, one.indent])).toEqual([
			['C', 0],
			['E', 1]
		]);
		expect(written?.title).toBe('B');
		expect(p.model.block(b)?.type).toBe('page');
		expect(p.model.block(b)?.page).toBe('N');
		expect(p.model.block(c)).toBeUndefined();
		expect(p.model.block(e)).toBeUndefined();
		expect(p.undo.undo()).toEqual({ caret: { id: a, offset: 1 } });
		expect(p.model.block(b)?.type).toBe('p');
		expect(p.model.block(b)?.html).toBe('B');
		expect(p.model.block(c)?.html).toBe('C');
		expect(p.model.block(e)?.html).toBe('E');
	});

	it('changes nothing when the page cannot be made or the write fails, and calls nothing further', async () => {
		// Mutations caught: the block turned after a failure.
		const noPage = page();
		const noCalls = turnOps(noPage, null);
		await turnIntoPage(noPage.ctx, noPage.ids[1], null);
		expect(noCalls.appends.length).toBe(0);
		expect(texts(noPage.model)).toEqual(['A', 'B', 'C', 'E', '', 'D']);
		expect(noPage.undo.canUndo()).toBe(false);

		const failed = page();
		turnOps(failed, 'N', { ok: false, reason: 'failed' });
		await turnIntoPage(failed.ctx, failed.ids[1], null);
		expect(texts(failed.model)).toEqual(['A', 'B', 'C', 'E', '', 'D']);
		expect(failed.model.block(failed.ids[1])?.type).toBe('p');
		expect(failed.undo.canUndo()).toBe(false);
	});

	it('offers nothing and says only blocks with text turn, for a block that shows none', async () => {
		// Mutations caught: a page made from an empty kind.
		const p = page();
		const calls = turnOps(p);
		await turnIntoPage(p.ctx, p.ids[4], null); // the divider
		expect(calls.creates).toBe(0);
		expect(calls.appends.length).toBe(0);
		expect(toastSpy).toHaveBeenCalledWith('Only blocks with text can be turned into pages.');
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'E', '', 'D']);
	});

	it('the block menu row stands right after Move to and the Ctrl+/ Turn into ends with Page, only when the editor can make pages', () => {
		// Mutations caught: the row placed wrong or offered with no way to make a page.
		const without = page();
		expect(labels(blockMenuEntries(without.ctx, [without.ids[1]], 'P', null))).not.toContain(
			'Turn into page'
		);
		const turn0 = blockCommandSections(without.ctx, [without.ids[1]], 'P', null)[0];
		const pages0 = turn0?.rows.filter((row) => row.item.label === 'Page') ?? [];
		expect(pages0.length).toBe(0);

		const withOps = page();
		turnOps(withOps);
		const names = labels(blockMenuEntries(withOps.ctx, [withOps.ids[1]], 'P', null));
		expect(names.indexOf('Turn into page')).toBe(names.indexOf('Move to') + 1);
		const turn = blockCommandSections(withOps.ctx, [withOps.ids[1]], 'P', null)[0];
		const last = turn?.rows[turn.rows.length - 1];
		expect(last?.item.label).toBe('Page');
	});
});
