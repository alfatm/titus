/**
 * The Chromium project (see `vitest.config.ts`): block mentions over the real editor (D-034) — a pasted address of a
 * block becomes a chip in one undo step, in a block's text and in a table cell, never in code or a caption; the chip's
 * look; the plain click that opens its block and the middle click that opens a chip in a new tab. The harness is
 * `mention.browser.test.ts`'s over `mentionOps`-backed editors; a clipboard event is a `ClipboardEvent` with its own
 * `DataTransfer`, dispatched on the focused editable as in `table-clip.browser.test.ts`. Each test names in a comment
 * the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import { rangeOf } from './assist';
import { blockJump } from './block-jump.svelte';
import { caretState, focusAt } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { MentionPage, PageOps } from './page-ops';
import { cellKey } from './table-cell';

// A chip opens through `goto`; the spy stands in for the router.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

/** The open page: a uuid, as a block address names one. */
const PAGE = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
/** Another page of the tree. */
const P2 = '7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d';
/** A page the tree does not hold. */
const UNKNOWN = '11111111-2222-4333-8444-555555555555';

const PAGES: MentionPage[] = [
	{ id: PAGE, title: 'Here', icon: null, path: '' },
	{ id: P2, title: 'Elsewhere', icon: null, path: '' }
];

/** A `PageOps` whose `pages()` answers `list`; the rest answers nothing. */
function mentionOps(list: () => MentionPage[] | undefined): PageOps {
	return {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		pages: list,
		watchPages: () => () => {}
	};
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

/** A fresh page `PAGE` holding `blocks`, over an editor answering `PAGES`; torn down by the file's `afterEach`. */
async function pageOf(blocks: NewBlock[]): Promise<{
	model: PageModel;
	undo: PageUndo;
	ids: string[];
	container: HTMLElement;
	txt: (id: string) => HTMLElement;
}> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, {
		target: container,
		props: { model, undo, pageId: PAGE, ops: mentionOps(() => PAGES) }
	});
	editors.push({ app, undo, doc, container });
	await tick();
	return {
		model,
		undo,
		ids,
		container,
		txt: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"] .txt`);
			if (el === null) throw new Error(`no editable for ${id}`);
			return el;
		}
	};
}

/** A paste of `text` dispatched on `el`; the event, to read whether it was prevented. */
function paste(el: HTMLElement, text: string): ClipboardEvent {
	const dt = new DataTransfer();
	dt.setData('text/plain', text);
	const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
	el.dispatchEvent(event);
	return event;
}

/** The stored chip of block `block` on `page` labelled `label`. */
const chipHtml = (page: string, block: string, label: string): string =>
	`<a href="#p/${page}/b/${block}" data-page="${page}" data-block="${block}">${label}</a>`;

afterEach(() => {
	gotoStub.mockClear();
	vi.restoreAllMocks();
	document.getSelection()?.removeAllRanges();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('a pasted block address', () => {
	it('a pasted address of a block of this page becomes a chip labelled with its text, in one step', async () => {
		// Mutation caught: the label not folded (the target's runs of spaces kept); the space after the chip or the
		// caret after it missing; the cut and the chip stored as two undo steps.
		const h = await pageOf([
			{ type: 'p', html: 'One', indent: 0 },
			{ type: 'p', html: '  Second   block ', indent: 0 }
		]);
		const [a, b] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.txt(a), 3);
		const event = paste(h.txt(a), `${location.origin}/p/${PAGE}#${b}`);
		expect(event.defaultPrevented).toBe(true);
		await expect.poll(() => h.model.block(a)?.html).toBe(`One${chipHtml(PAGE, b, 'Second block')} `);
		await expect.poll(caretState).toEqual([a, 3 + 'Second block'.length + 1]);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(a)?.html).toBe('One');
		expect(h.undo.canUndo()).toBe(false);
	});

	it('a selection is replaced, and a 70-character block is cut at 60 with …', async () => {
		// Mutation caught: the selection kept beside the chip; the 60-character cut missing.
		const long = 'x'.repeat(70);
		const h = await pageOf([
			{ type: 'p', html: 'keep DROP keep', indent: 0 },
			{ type: 'p', html: long, indent: 0 }
		]);
		const [a, b] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.txt(a), 0);
		const sel = document.getSelection() as Selection;
		sel.removeAllRanges();
		sel.addRange(rangeOf(h.txt(a), 5, 9)); // `DROP`
		paste(h.txt(a), `#p/${PAGE}/b/${b}`);
		const label = 'x'.repeat(60) + '…';
		await expect.poll(() => h.model.block(a)?.html).toBe(`keep ${chipHtml(PAGE, b, label)}  keep`);
	});

	it("another page's block gets the fallback label; a page the tree lacks, another origin, a bare path paste plainly", async () => {
		// Mutation caught: a chip for a page nobody has; another origin's address or a bare path taken.
		const h = await pageOf([{ type: 'p', html: '', indent: 0 }]);
		const [a] = h.ids;
		const user = userEvent.setup();
		for (const text of [`#p/${UNKNOWN}/b/x`, `https://elsewhere.example/p/${P2}#x`, `/p/${P2}#x`]) {
			await focusAt(user, h.txt(a), 0);
			const event = paste(h.txt(a), text);
			expect(event.defaultPrevented, text).toBe(false);
			expect(h.model.block(a)?.html, text).toBe('');
		}
		await focusAt(user, h.txt(a), 0);
		expect(paste(h.txt(a), `#p/${P2}/b/x`).defaultPrevented).toBe(true);
		await expect.poll(() => h.model.block(a)?.html).toBe(`${chipHtml(P2, 'x', m.block_mention_fallback())} `);
	});

	it('a code block and a caption take no chip; a code block as the target is labelled with its text', async () => {
		// Mutation caught: the chip written into code (its text would hold markup) or into a caption; a code block's
		// label read from its `html`, which it does not keep (the fallback would show).
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const h = await pageOf([
			{ type: 'code', text: 'let x', indent: 0 },
			{ type: 'image', html: 'cap', src: PNG, indent: 0 },
			{ type: 'p', html: 'target', indent: 0 }
		]);
		const [code, img, target] = h.ids;
		const user = userEvent.setup();
		for (const id of [code, img]) {
			await focusAt(user, h.txt(id), 0);
			paste(h.txt(id), `#p/${PAGE}/b/${target}`);
			await tick();
		}
		expect(h.model.block(code)?.text).toBe('let x');
		expect(h.model.block(img)?.html).toBe('cap');
		await focusAt(user, h.txt(target), 6);
		paste(h.txt(target), `#p/${PAGE}/b/${code}`);
		await expect.poll(() => h.model.block(target)?.html).toBe(`target${chipHtml(PAGE, code, 'let x')} `);
	});

	it('a table cell takes the chip as a block does', async () => {
		// Mutation caught: the cell's paste path missed (D-031): the address typed in as plain text.
		const h = await pageOf([
			{ type: 'p', html: 'Target', indent: 0 },
			{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: 'c' }] }] } }
		]);
		const [target, t] = h.ids;
		const table = h.model.block(t)?.table;
		if (table === undefined) throw new Error('no table');
		const [row, col] = [table.rows[0].id, table.cols[0].id];
		const cell = h.container.querySelector<HTMLElement>(`[data-edit="${cellKey(t, row, col)}"]`) as HTMLElement;
		const user = userEvent.setup();
		await focusAt(user, cell, 1);
		expect(paste(cell, `${location.origin}/p/${PAGE}#${target}`).defaultPrevented).toBe(true);
		await expect.poll(() => h.model.cell(t, row, col)).toBe(`c${chipHtml(PAGE, target, 'Target')} `);
		await expect.poll(caretState).toEqual([cellKey(t, row, col), 1 + 'Target'.length + 1]);
	});
});

describe('the block chip', () => {
	it('the chip is one unit that opens the block on a plain click', async () => {
		// Mutation caught: the page mention's look painted over a block chip (its text replaced by the page title); the
		// jump not asked, or asked only once (the second click on the same address would not jump).
		const h = await pageOf([
			{ type: 'p', html: 'Target', indent: 0 },
			{ type: 'p', html: chipHtml(PAGE, 'b1', 'Stored label'), indent: 0 },
			{ type: 'p', html: chipHtml(UNKNOWN, 'b2', 'Gone'), indent: 0 }
		]);
		const [, host, lost] = h.ids;
		const chip = h.txt(host).querySelector<HTMLElement>('a[data-block]') as HTMLElement;
		await expect.poll(() => chip.classList.contains('blockref')).toBe(true);
		expect(chip.classList.contains('mention')).toBe(true);
		expect(chip.classList.contains('missing')).toBe(false);
		expect(chip.getAttribute('contenteditable')).toBe('false');
		expect(chip.getAttribute('title')).toBe(m.block_mention_open({ title: 'Here' }));
		expect(chip.textContent).toBe('Stored label');
		expect(chip.hasAttribute('data-icon')).toBe(false);
		const user = userEvent.setup();
		await user.click(chip);
		await tick();
		expect(gotoStub).toHaveBeenCalledWith(`/p/${PAGE}#b1`);
		const first = blockJump.pending;
		expect(first).toMatchObject({ pageId: PAGE, blockId: 'b1' });
		await user.click(chip);
		await tick();
		expect(gotoStub).toHaveBeenCalledTimes(2);
		expect(blockJump.pending).toMatchObject({ pageId: PAGE, blockId: 'b1' });
		expect(blockJump.pending).not.toBe(first); // a second jump, not the first one left standing
		const gone = h.txt(lost).querySelector<HTMLElement>('a[data-block]') as HTMLElement;
		expect(gone.classList.contains('missing')).toBe(true);
		expect(gone.getAttribute('title')).toBe(m.block_mention_missing());
		expect(gone.textContent).toBe('Gone');
		blockJump.pending = null;
	});

	it('a middle click opens a page mention and a block chip in a new tab, each once, and nothing in this one', async () => {
		// Mutation caught: the bare `#p/…` href opened (the current page in a new tab); the chip opened twice; this tab
		// navigated as on a plain click.
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const h = await pageOf([
			{ type: 'p', html: `<a href="#p/${P2}" data-page="${P2}">Elsewhere</a> and ${chipHtml(PAGE, 'b1', 'L')}`, indent: 0 }
		]);
		const [a] = h.ids;
		const middle = (el: Element): MouseEvent => {
			const event = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
			el.dispatchEvent(event);
			return event;
		};
		const page = h.txt(a).querySelector('a:not([data-block])') as HTMLElement;
		const block = h.txt(a).querySelector('a[data-block]') as HTMLElement;
		expect(middle(page).defaultPrevented).toBe(true);
		expect(open.mock.calls).toEqual([[`/p/${P2}`, '_blank', 'noopener']]);
		expect(middle(block).defaultPrevented).toBe(true);
		expect(open.mock.calls).toEqual([
			[`/p/${P2}`, '_blank', 'noopener'],
			[`/p/${PAGE}#b1`, '_blank', 'noopener']
		]);
		expect(gotoStub).not.toHaveBeenCalled();
	});
});
