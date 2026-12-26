/**
 * The Chromium project (see `vitest.config.ts`): block mentions over the real editor (D-034) — a pasted address of a
 * block becomes a chip in one undo step, in a block's text and in a table cell, never in code or a caption; the chip's
 * look, live from the block answers `PageOps.block` holds (a test fills them); the plain click that opens its block and
 * the middle click that opens a chip in a new tab. The harness is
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
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { rangeOf } from './assist';
import { blockJump } from './block-jump.svelte';
import { blockLabel } from './block-mention';
import { caretState, focusAt } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { BlockLanding, MentionPage, PageOps } from './page-ops';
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

/** The block answers `block` reads, keyed `<page>/<block>`; filled by a test, emptied after each. */
const landings = new Map<string, BlockLanding>();
/** The editor's `watchBlocks` subscribers. */
const blockWatchers = new Set<() => void>();
/** A changed block answer told to the editor, as the cache tells it after a call. */
function fire(): void {
	for (const cb of blockWatchers) cb();
}

/** A `PageOps` whose `pages()` answers `list` and `block` reads `landings`; the rest answers nothing. */
function mentionOps(list: () => MentionPage[] | undefined): PageOps {
	return {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		createDatabase: async () => null,
		pages: list,
		watchPages: () => () => {},
		block: (pageId, blockId) => landings.get(`${pageId}/${blockId}`),
		watchBlocks: (cb) => {
			blockWatchers.add(cb);
			return () => blockWatchers.delete(cb);
		}
	};
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

/** A fresh page `PAGE` holding `blocks`, over an editor answering `PAGES`, read-only with `readonly`; torn down by
 * the file's `afterEach`. */
async function pageOf(blocks: NewBlock[], readonly = false): Promise<{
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
		props: { model, undo, pageId: PAGE, ops: mentionOps(() => PAGES), readonly }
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
	landings.clear();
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

	it("another page's block gets the fallback label; a page the tree lacks and a bare path paste plainly, another origin as a link", async () => {
		// Mutation caught: a chip for a page nobody has; another origin's address or a bare path taken for a chip.
		const h = await pageOf([{ type: 'p', html: '', indent: 0 }]);
		const [a] = h.ids;
		const user = userEvent.setup();
		for (const text of [`#p/${UNKNOWN}/b/x`, `/p/${P2}#x`]) {
			await focusAt(user, h.txt(a), 0);
			const event = paste(h.txt(a), text);
			expect(event.defaultPrevented, text).toBe(false);
			expect(h.model.block(a)?.html, text).toBe('');
		}
		// another site's address is a web address like any other: a link (D-043), never a chip
		const elsewhere = `https://elsewhere.example/p/${P2}#x`;
		await focusAt(user, h.txt(a), 0);
		paste(h.txt(a), elsewhere);
		await expect.poll(() => h.model.block(a)?.html).toBe(`<a href="${elsewhere}">${elsewhere}</a>`);
		closeMenu();
		h.model.setText(a, '');
		await tick();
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

	it('an equation block as the target is labelled with its TeX', () => {
		// Mutation caught: an equation block's label read from its `html`, which it does not keep (the fallback shows).
		const view = { id: 'e', type: 'equation', pos: 'a', indent: 0, text: 'e^{i\\pi}  + 1' } as const;
		expect(blockLabel(view, undefined)).toBe('e^{i\\pi} + 1');
	});

	it('a paste with the caret inside a link splits the link around the chip, in one step', async () => {
		// Mutation caught: the chip left inside the link (a nested anchor: the stored HTML re-parses it and the words
		// after the chip lose their address); the words before or after not keeping the address; the split recorded
		// outside the paste's one step.
		const link = (text: string): string => `<a href="https://x.example">${text}</a>`;
		const h = await pageOf([
			{ type: 'p', html: 'Target', indent: 0 },
			{ type: 'p', html: link('abcd'), indent: 0 }
		]);
		const [target, host] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.txt(host), 2);
		paste(h.txt(host), `#p/${PAGE}/b/${target}`);
		await expect
			.poll(() => h.model.block(host)?.html)
			.toBe(`${link('ab')}${chipHtml(PAGE, target, 'Target')} ${link('cd')}`);
		expect(h.txt(host).querySelector('a a')).toBeNull();
		h.undo.undo();
		await expect.poll(() => h.model.block(host)?.html).toBe(link('abcd'));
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

describe('the chip as its block stands', () => {
	it('a chip shows its block’s current text; rendering it stores nothing and re-renders nothing', async () => {
		// Mutation caught: the label not live (the stored one kept, or not re-painted on a changed answer); the
		// decoration compared raw — the stored label against the live one shown — so an editable re-renders under the
		// caret whenever it is checked: a cell re-read when another cell of its table changes, the chip node replaced.
		landings.set(`${P2}/c`, { state: 'live', text: '  New   text ' });
		const h = await pageOf([
			{ type: 'p', html: `Before ${chipHtml(P2, 'b1', 'Old')} after`, indent: 0 },
			{
				type: 'table',
				indent: 0,
				table: { cols: [{}, {}], rows: [{ cells: [{ html: chipHtml(P2, 'c', 'Old') }, { html: 'z' }] }] }
			}
		]);
		const [a, t] = h.ids;
		const chip = h.txt(a).querySelector<HTMLElement>('a[data-block]') as HTMLElement;
		expect(chip.textContent).toBe('Old'); // no answer yet: the stored label
		landings.set(`${P2}/b1`, { state: 'live', text: 'New text' });
		fire();
		await expect.poll(() => chip.textContent).toBe('New text');
		expect(h.model.block(a)?.html).toBe(`Before ${chipHtml(P2, 'b1', 'Old')} after`);
		// typing elsewhere in the block: the chip node stays, the caret after the typed character
		const user = userEvent.setup();
		await focusAt(user, h.txt(a), 'Before '.length);
		await user.keyboard('x');
		await expect.poll(() => h.model.block(a)?.html).toBe(`Before x${chipHtml(P2, 'b1', 'New text')} after`);
		expect(h.txt(a).contains(chip)).toBe(true);
		expect(caretState()).toEqual([a, 'Before x'.length]);
		// a cell: its chip live, the model untouched; typing in the other cell re-renders nothing in this one
		const table = h.model.block(t)?.table;
		if (table === undefined) throw new Error('no table');
		const [row, c0, c1] = [table.rows[0].id, table.cols[0].id, table.cols[1].id];
		const cellOf = (col: string): HTMLElement =>
			h.container.querySelector<HTMLElement>(`[data-edit="${cellKey(t, row, col)}"]`) as HTMLElement;
		const cellChip = cellOf(c0).querySelector<HTMLElement>('a[data-block]') as HTMLElement;
		expect(cellChip.textContent).toBe('New text');
		await focusAt(user, cellOf(c1), 1);
		await user.keyboard('y');
		await expect.poll(() => h.model.cell(t, row, c1)).toBe('zy');
		expect(h.model.cell(t, row, c0)).toBe(chipHtml(P2, 'c', 'Old'));
		expect(cellOf(c0).contains(cellChip)).toBe(true);
	});

	it('a chip in a read-only table cell repaints when its answer comes, and its watch goes with the cell', async () => {
		// Mutation caught: the read-only cell returning before it watches the block answers (the chip keeps its stored
		// label); its watch left behind when the cell goes (a watcher still registered after the unmount).
		const h = await pageOf(
			[{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: chipHtml(P2, 'c', 'Old') }] }] } }],
			true
		);
		const chip = h.container.querySelector<HTMLElement>('.tbl a[data-block]') as HTMLElement;
		expect(chip.closest('[contenteditable="false"]')).not.toBeNull();
		expect(chip.textContent).toBe('Old');
		expect(blockWatchers.size).toBeGreaterThan(0);
		landings.set(`${P2}/c`, { state: 'live', text: 'New text' });
		fire();
		await expect.poll(() => chip.textContent).toBe('New text');
		const table = h.model.block(h.ids[0])?.table;
		if (table === undefined) throw new Error('no table');
		expect(h.model.cell(h.ids[0], table.rows[0].id, table.cols[0].id)).toBe(chipHtml(P2, 'c', 'Old'));
		const e = editors.pop() as (typeof editors)[number];
		await unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
		expect(blockWatchers.size).toBe(0);
	});

	it('a gone block reads as missing, a pending one keeps its stored label', async () => {
		// Mutation caught: pending drawn missing (or given an empty live label); a gone block drawn live; a missing
		// chip's text replaced.
		landings.set(`${P2}/g`, { state: 'missing', text: '' });
		landings.set(`${P2}/p`, { state: 'pending', text: '' });
		const h = await pageOf([
			{ type: 'p', html: `${chipHtml(P2, 'g', 'Gone one')} ${chipHtml(P2, 'p', 'Stored')}`, indent: 0 }
		]);
		const [a] = h.ids;
		const [gone, pending] = Array.from(h.txt(a).querySelectorAll<HTMLElement>('a[data-block]'));
		await expect.poll(() => gone.classList.contains('missing')).toBe(true);
		expect(gone.getAttribute('title')).toBe(m.block_mention_missing());
		expect(gone.textContent).toBe('Gone one');
		expect(pending.classList.contains('missing')).toBe(false);
		expect(pending.getAttribute('title')).toBe(m.block_mention_open({ title: 'Elsewhere' }));
		expect(pending.textContent).toBe('Stored');
		// the block comes back: the chip is no longer missing
		landings.set(`${P2}/g`, { state: 'live', text: 'Back' });
		fire();
		await expect.poll(() => gone.textContent).toBe('Back');
		expect(gone.classList.contains('missing')).toBe(false);
		expect(gone.getAttribute('title')).toBe(m.block_mention_open({ title: 'Elsewhere' }));
	});

	it('a live label keeps a stored date as the text holds it', async () => {
		// Mutation caught: the date said in this reader's words, which the next edit of the text would store for all (D-044).
		landings.set(`${P2}/d`, { state: 'live', text: 'call by 2031-03-05 15:00' });
		const h = await pageOf([{ type: 'p', html: chipHtml(P2, 'd', 'Stored'), indent: 0 }]);
		const chip = h.txt(h.ids[0]).querySelector<HTMLElement>('a[data-block]') as HTMLElement;
		await expect.poll(() => chip.textContent?.replace(/\s/gu, ' ')).toBe('call by 2031-03-05 15:00');
	});

	it('a chip that showed a live label shows its stored one again once missing or pending', async () => {
		// Mutation caught: the last live label kept on screen once the block reads as missing or pending (the live DOM
		// no longer knowing the stored text); the stored label written into the model.
		landings.set(`${P2}/b`, { state: 'live', text: 'Live text' });
		const h = await pageOf([{ type: 'p', html: chipHtml(P2, 'b', 'Stored'), indent: 0 }]);
		const [a] = h.ids;
		const chip = h.txt(a).querySelector<HTMLElement>('a[data-block]') as HTMLElement;
		await expect.poll(() => chip.textContent).toBe('Live text');
		landings.set(`${P2}/b`, { state: 'missing', text: '' });
		fire();
		await expect.poll(() => chip.classList.contains('missing')).toBe(true);
		expect(chip.textContent).toBe('Stored');
		landings.set(`${P2}/b`, { state: 'live', text: 'Live text' });
		fire();
		await expect.poll(() => chip.textContent).toBe('Live text');
		landings.set(`${P2}/b`, { state: 'pending', text: '' });
		fire();
		await expect.poll(() => chip.textContent).toBe('Stored');
		expect(chip.classList.contains('missing')).toBe(false);
		expect(h.model.block(a)?.html).toBe(chipHtml(P2, 'b', 'Stored'));
		expect(h.txt(a).contains(chip)).toBe(true); // painted in place, not re-rendered
	});

	it('a paste labels another page’s block from a known answer', async () => {
		// Mutation caught: the cache not read at paste (the fallback stored); its text stored unfolded.
		landings.set(`${P2}/x`, { state: 'live', text: '  Far   away ' });
		const h = await pageOf([{ type: 'p', html: '', indent: 0 }]);
		const [a] = h.ids;
		const user = userEvent.setup();
		await focusAt(user, h.txt(a), 0);
		expect(paste(h.txt(a), `#p/${P2}/b/x`).defaultPrevented).toBe(true);
		await expect.poll(() => h.model.block(a)?.html).toBe(`${chipHtml(P2, 'x', 'Far away')} `);
	});
});
