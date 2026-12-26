/**
 * The client project (see `vitest.config.ts`): *Turn into page* over the fake page of
 * `move-to.svelte.test.ts` with a fake `nav.ops` whose `createChild` answers `'N'` — the title, the
 * write-then-turn order over the whole subtree, what each failure leaves untouched, and where the rows
 * stand in the block menu and Ctrl+/. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { isRow } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import { toast } from '#lib/ui/toast.svelte';
import type { ActionCtx } from './block-actions';
import { blockCommandSections } from './block-command';
import { blockMenuEntries } from './block-menu';
import { moveBlocks } from './move-to';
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
 * test wires a fake in, alive until `destroy` is called. */
function page(): { model: PageModel; undo: PageUndo; ctx: ActionCtx; ids: string[]; destroy: () => void } {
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
	let alive = true;
	const nav: EditorNav = {
		pageId: 'P',
		ops: null,
		alive: () => alive,
		neighbor: (id, dir) => {
			const order = model.blocks();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return undefined;
			return order[i + dir]?.id;
		},
		el: () => undefined,
		focus: () => {}
	};
	return {
		model,
		undo,
		ctx: { model, undo, nav },
		ids,
		destroy: () => {
			alive = false;
		}
	};
}

const texts = (model: PageModel): string[] => model.blocks().map((b) => b.html ?? '');

/** The fake `ops` wired into `p`'s nav: `createChild` answers `child`, `append` records its call and
 * answers `result`. */
function turnOps(
	p: { ctx: ActionCtx },
	child: string | null = 'N',
	result: AppendResult = { ok: true, count: 2 }
): {
	creates: number;
	appends: Array<{ id: string; blocks: BlockData[]; title?: string; from?: readonly string[] }>;
} {
	const calls = {
		creates: 0,
		appends: [] as Array<{ id: string; blocks: BlockData[]; title?: string; from?: readonly string[] }>
	};
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks, title, from) => {
			calls.appends.push({ id, blocks, title, from });
			return result;
		},
		createDatabase: async () => null,
		createChild: async () => {
			calls.creates += 1;
			return child;
		},
		pages: () => undefined,
		watchPages: () => () => {}
	};
	return calls;
}

/** The same fake with the `append` answer held: the turn waits until the test `settle`s it. */
function heldTurnOps(p: { ctx: ActionCtx }): {
	creates: number;
	appends: Array<{ id: string; blocks: BlockData[]; title?: string }>;
	settle: (result: AppendResult) => void;
} {
	const calls = {
		creates: 0,
		appends: [] as Array<{ id: string; blocks: BlockData[]; title?: string }>,
		settle: (_result: AppendResult): void => {}
	};
	let settle!: (result: AppendResult) => void;
	const answer = new Promise<AppendResult>((resolve) => {
		settle = resolve;
	});
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks, title) => {
			calls.appends.push({ id, blocks, title });
			return answer;
		},
		createDatabase: async () => null,
		createChild: async () => {
			calls.creates += 1;
			return 'N';
		},
		pages: () => undefined,
		watchPages: () => () => {}
	};
	calls.settle = (result) => settle(result);
	return calls;
}

/** The same fake with the `createChild` answer held (the turn stands before `append`); `append` answers
 * `ok` when it is reached. */
function heldCreate(p: { ctx: ActionCtx }): {
	creates: number;
	appends: Array<{ id: string; blocks: BlockData[]; title?: string }>;
	settle: (child: string) => void;
} {
	const calls = {
		creates: 0,
		appends: [] as Array<{ id: string; blocks: BlockData[]; title?: string }>,
		settle: (_child: string): void => {}
	};
	let settle!: (child: string) => void;
	const answer = new Promise<string>((resolve) => {
		settle = resolve;
	});
	p.ctx.nav.ops = {
		targets: async () => [],
		append: async (id, blocks, title) => {
			calls.appends.push({ id, blocks, title });
			return { ok: true, count: 2 };
		},
		createDatabase: async () => null,
		createChild: async () => {
			calls.creates += 1;
			return answer;
		},
		pages: () => undefined,
		watchPages: () => () => {}
	};
	calls.settle = (child) => settle(child);
	return calls;
}

/** The rows' labels, the section headings left out. */
const labels = (entries: MenuEntry[]): string[] =>
	entries.filter((entry) => isRow(entry)).map((entry) => (isRow(entry) ? entry.label : ''));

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

	it('takes an equation block’s first line of TeX', () => {
		// Mutation caught: an equation block read from its `html`, which it does not keep (an empty title).
		expect(pageTitleOf(view({ type: 'equation', text: 'e^{i\\pi}\n+ 1' }))).toBe('e^{i\\pi}');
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

	it('the turned block’s children go with their own ids', async () => {
		// Mutation caught: the turned block itself forwarded (it stays here as the page block).
		const p = page();
		const calls = turnOps(p);
		const [, b, c, e] = p.ids;
		await turnIntoPage(p.ctx, b, null);
		expect(calls.appends[0]?.from).toEqual([c, e]);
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

	it('keeps the block and its children when a nested block changed while the calls ran: the copy toast, nothing turned', async () => {
		// Mutations caught: the comparison of the sent blocks with the page dropped — the children are
		// removed under the turn despite the edit, and the writer is told nothing.
		const p = page();
		const calls = heldTurnOps(p);
		const [a, b, c] = p.ids;
		const turn = turnIntoPage(p.ctx, b, { caret: { id: a, offset: 1 } });
		p.model.setText(c, 'typed meanwhile');
		calls.settle({ ok: true, count: 2 });
		await turn;
		expect(calls.appends.length).toBe(1);
		expect(p.model.block(b)?.type).toBe('p');
		expect(texts(p.model)).toEqual(['A', 'B', 'typed meanwhile', 'E', '', 'D']); // the source stands
		expect(toastSpy).toHaveBeenCalledWith(
			'The sub-page “B” was made. The blocks changed meanwhile, so they stay here too.'
		);
		// the only step on the stack is the typing: undo takes the edit back and the turn added nothing
		p.undo.undo();
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'E', '', 'D']);
		expect(p.undo.canUndo()).toBe(false);
	});

	it('answers nothing when the editor was destroyed before the answer: no turn, no step, no toast', async () => {
		// Mutations caught: the `alive` check dropped — a dead editor turns and toasts.
		const p = page();
		const calls = heldTurnOps(p);
		const [, b] = p.ids;
		const turn = turnIntoPage(p.ctx, b, null);
		p.destroy();
		calls.settle({ ok: true, count: 2 });
		await turn;
		expect(calls.appends.length).toBe(0);
		expect(texts(p.model)).toEqual(['A', 'B', 'C', 'E', '', 'D']);
		expect(p.undo.canUndo()).toBe(false);
		expect(toastSpy).not.toHaveBeenCalled();
	});

	it('turns one block once: the second *Turn into page* before the first answer creates nothing', async () => {
		// Mutations caught: the claim dropped — the second turn makes a second sub-page of the same blocks.
		const p = page();
		const calls = heldCreate(p);
		const [, b] = p.ids;
		const first = turnIntoPage(p.ctx, b, null);
		const second = turnIntoPage(p.ctx, b, null);
		calls.settle('N');
		await Promise.all([first, second]);
		expect(calls.creates).toBe(1);
		expect(p.model.block(b)?.type).toBe('page');
	});

	it('a *Move to* of a block while its *Turn into page* runs writes nothing of its own', async () => {
		// Mutations caught: the two flows each keep their own set — the move appends the same blocks again.
		const p = page();
		const calls = heldCreate(p);
		const [, b, c, e] = p.ids;
		const turn = turnIntoPage(p.ctx, b, null);
		await moveBlocks(p.ctx, [b, c, e], { id: 'T', title: 'Target', icon: null, parentTitle: '' }, null);
		calls.settle('N');
		await turn;
		// the only write is the turn's own, to the new sub-page: the move was refused while it ran
		expect(calls.appends.map((one) => one.id)).toEqual(['N']);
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
