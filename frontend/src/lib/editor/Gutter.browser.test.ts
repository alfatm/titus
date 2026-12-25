/**
 * The gutter in real Chromium (`Gutter.svelte`): how it follows the row under the pointer and when it hides,
 * `+` — the block it adds, the slash menu in it and the `/` taken back on a bare Escape — and `⋮⋮` — press
 * against move, the block menu, the picked look and Copy link to block, and the drag: the pair moved as one,
 * the sideways depth, Escape, the in-place drop and the closed toggle. The menu host is mounted into
 * `document.body` beside the editor, as `slash.browser.test.ts` does; the page is `a` p "A", `b` p "B",
 * `c` p "C" indent 1, `e` p empty; the drag pages add `d` p "D" (`dragPage`) and the closed toggle `t` (`togglePage`).
 * Each test names in a comment the mutation it catches.
 */
import { page as screen, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { caretState, focusAt, setup, shape } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { placesOf } from './model/columns';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import PageEditor from './PageEditor.svelte';

const ids = { a: '', b: '', c: '', e: '' };
const dids = { a: '', b: '', c: '', d: '' };
const tids = { a: '', x: '', d: '' };

/** A page of the four blocks above; their ids land in `ids`. */
function page(): Editor {
	return setup((model) => {
		[ids.a, ids.b, ids.c, ids.e] = model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'B', indent: 0 },
			{ type: 'p', html: 'C', indent: 1 },
			{ type: 'p', html: '', indent: 0 }
		]);
	});
}

/** The page the drag tests use: `a` p "A", `b` p "B", `c` p "C" indent 1, `d` p "D"; ids in `dids`. */
function dragPage(): Editor {
	return setup((model) => {
		[dids.a, dids.b, dids.c, dids.d] = model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'B', indent: 0 },
			{ type: 'p', html: 'C', indent: 1 },
			{ type: 'p', html: 'D', indent: 0 }
		]);
	});
}

/** The closed toggle the drop-into test uses: `a` toggle "A" (closed, so its child `x` renders not at all),
 * `x` p "X" indent 1 under it, `d` p "D"; ids in `tids`. */
function togglePage(): Editor {
	return setup((model) => {
		[tids.a, tids.x, tids.d] = model.insert({}, [
			{ type: 'toggle', html: 'A', indent: 0 },
			{ type: 'p', html: 'X', indent: 1 },
			{ type: 'p', html: 'D', indent: 0 }
		]);
	});
}

const blk = (ed: Editor, id: string): HTMLElement => {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
};
const gutter = (ed: Editor): HTMLElement => {
	const el = ed.container.querySelector<HTMLElement>('.gutter');
	if (el === null) throw new Error('no gutter');
	return el;
};
const shown = (ed: Editor): boolean => !gutter(ed).hasAttribute('hidden');
const addBtn = (ed: Editor): HTMLElement => {
	const el = gutter(ed).querySelector<HTMLElement>('.add');
	if (el === null) throw new Error('no + button');
	return el;
};
const gripBtn = (ed: Editor): HTMLElement => {
	const el = gutter(ed).querySelector<HTMLElement>('.grip');
	if (el === null) throw new Error('no ⋮⋮ button');
	return el;
};

/** The open menu's content, or null while none stands. */
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The row drawn with `label`, or null. */
function rowFor(label: string): HTMLElement | null {
	const box = menuBox();
	if (box === null) return null;
	return (
		[...box.querySelectorAll<HTMLElement>('.item')].find(
			(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === label
		) ?? null
	);
}
/** The open menu once it stands. */
async function opened(): Promise<HTMLElement> {
	await expect.poll(() => menuBox() !== null).toBe(true);
	return menuBox() as HTMLElement;
}
/** A closed menu, polled. */
async function closedMenu(): Promise<void> {
	await expect.poll(() => menuBox() === null).toBe(true);
}

/** The pointer moves to (x, y), as a `pointermove` over the page carries it there. */
function pointerTo(x: number, y: number): void {
	document
		.querySelector<HTMLElement>('.page')
		?.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
}

/** The pointer moves over the middle of `el`. */
function moveTo(el: HTMLElement): void {
	const rect = el.getBoundingClientRect();
	pointerTo(rect.left + rect.width / 2, rect.top + rect.height / 2);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The press of `⋮⋮` on the row `id` stands on, at the handle's own centre; the drag's moves go on `window`. */
function pressGrip(ed: Editor, id: string): { x0: number; y0: number } {
	const btn = gripBtn(ed);
	const rect = btn.getBoundingClientRect();
	const x0 = rect.left + rect.width / 2;
	const y0 = rect.top + rect.height / 2;
	btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x0, clientY: y0 }));
	return { x0, y0 };
}
const dragTo = (x: number, y: number): void => {
	window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
};
const release = (x: number, y: number): void => {
	window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y }));
};
const ghost = (): HTMLElement | null => document.querySelector<HTMLElement>('.drag-ghost');
const line = (): HTMLElement | null => document.querySelector<HTMLElement>('.drop-line');
const order = (ed: Editor): string[] => ed.model.blocks().map((b) => b.id);

/** The gutter shows beside `id`, having followed the pointer there. */
async function hover(ed: Editor, id: string): Promise<void> {
	moveTo(ed.txt(id));
	await expect.poll(() => shown(ed)).toBe(true);
}

describe('the gutter', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('follows the row under the pointer, honours the indent, and hides past the right edge', async () => {
		// Mutation caught: the indent ignored; the x-range missing.
		const ed = page();
		await tick();
		await hover(ed, ids.c);
		const rowLeft = blk(ed, ids.c).getBoundingClientRect().left;
		const addLeft = addBtn(ed).getBoundingClientRect().left;
		expect(Math.abs(addLeft - (rowLeft + 26 - 48))).toBeLessThanOrEqual(1);
		const txt = ed.txt(ids.c);
		const txtTop = txt.getBoundingClientRect().top;
		const lineHeight = parseFloat(getComputedStyle(txt).lineHeight);
		const centre = (addBtn(ed).getBoundingClientRect().top + addBtn(ed).getBoundingClientRect().bottom) / 2;
		expect(centre).toBeGreaterThanOrEqual(txtTop);
		expect(centre).toBeLessThanOrEqual(txtTop + lineHeight);
		const atC = addLeft;
		await hover(ed, ids.a);
		expect(Math.abs(addBtn(ed).getBoundingClientRect().left - atC)).toBeGreaterThan(20);
		const box = ed.container.querySelector<HTMLElement>('.blocks');
		if (box === null) throw new Error('no .blocks');
		pointerTo(box.getBoundingClientRect().right + 60, blk(ed, ids.a).getBoundingClientRect().top);
		await expect.poll(() => shown(ed)).toBe(false);
	});

	it('hides on a key pressed in the page, and not on Control alone', async () => {
		// Mutation caught: the typing rule missing, or too wide.
		const ed = page();
		await tick();
		await hover(ed, ids.a);
		ed.txt(ids.a).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'x' }));
		await expect.poll(() => shown(ed)).toBe(false);
		await hover(ed, ids.a);
		ed.txt(ids.a).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Control', ctrlKey: true }));
		expect(shown(ed)).toBe(true);
	});

	it('`+` adds a `/` block after the whole subtree, and a bare Escape takes the `/` back', async () => {
		// Mutation caught: the block put inside the subtree; the `/` left after Escape.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await hover(ed, ids.b);
		addBtn(ed).click();
		await opened();
		const list = ed.model.blocks().map((b) => b.id);
		expect(list.length).toBe(5);
		const nw = list[3];
		expect(list).toEqual([ids.a, ids.b, ids.c, nw, ids.e]);
		expect(shape(ed.model)[3]).toEqual(['p', '/', 0]);
		expect(caretState()).toEqual([nw, 1]);
		await user.keyboard('{Escape}');
		await closedMenu();
		await expect.poll(() => ed.txt(nw).textContent).toBe('');
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => ed.txt(nw).textContent).toBe('/');
		await user.keyboard('{Control>}z{/Control}');
		await expect
			.poll(() => ed.model.blocks().map((b) => b.id))
			.toEqual([ids.a, ids.b, ids.c, ids.e]);
	});

	it('a pick keeps what it wrote: one Ctrl+Z brings the `/` back, and Heading 1 turns the block', async () => {
		// Mutation caught: the cleanup running after a pick (`picked` not set) and eating the pick's `/`.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await hover(ed, ids.b);
		addBtn(ed).click();
		await opened();
		await user.keyboard('{Enter}'); // the first row, Text
		await closedMenu();
		await expect.poll(() => ed.model.blocks().length).toBe(5);
		const first = ed.model.blocks()[3].id;
		expect(shape(ed.model)[3]).toEqual(['p', '', 0]);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => ed.txt(first).textContent).toBe('/');
		await hover(ed, ids.b);
		addBtn(ed).click();
		await opened();
		await user.keyboard('{ArrowDown}');
		await user.keyboard('{Enter}'); // Heading 1
		await closedMenu();
		await expect.poll(() => ed.model.blocks().length).toBe(6);
		// the fresh block stands before the first one (which `afterSubtree(b)` now finds), and turned h1
		expect(shape(ed.model)[3]).toEqual(['h1', '', 0]);
	});

	it('Alt+click on `+` puts the block right before the row', async () => {
		// Mutation caught: Alt ignored.
		const ed = page();
		await tick();
		await hover(ed, ids.b);
		addBtn(ed).dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }));
		await opened();
		const list = ed.model.blocks().map((b) => b.id);
		const known = new Set([ids.a, ids.b, ids.c, ids.e]);
		const fresh = list.filter((id) => !known.has(id));
		expect(fresh.length).toBe(1);
		expect(list.indexOf(fresh[0])).toBe(1);
		expect(list[2]).toBe(ids.b);
	});

	it('`+` beside an empty `p` opens the menu in that line, adding no block', async () => {
		// Mutation caught: the in-place rule missing.
		const ed = page();
		await tick();
		await hover(ed, ids.e);
		addBtn(ed).click();
		await opened();
		expect(ed.model.blocks().length).toBe(4);
		expect(ed.txt(ids.e).textContent).toBe('/');
		expect(caretState()).toEqual([ids.e, 1]);
	});

	it('a click on `⋮⋮` opens the block menu on the row; Delete takes it and its child', async () => {
		// Mutation caught: the menu not opening; the mark left after close.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await hover(ed, ids.b);
		await user.click(gripBtn(ed));
		await opened();
		expect(rowFor('Delete')).not.toBeNull();
		expect(rowFor('Toggle heading 3')).not.toBeNull();
		expect(blk(ed, ids.b).hasAttribute('data-picked')).toBe(true);
		await user.click(rowFor('Delete') as HTMLElement);
		await closedMenu();
		await expect
			.poll(() => ed.model.blocks().map((b) => b.id))
			.toEqual([ids.a, ids.e]);
		expect(caretState()).toEqual([ids.a, 1]);
		await user.keyboard('{Control>}z{/Control}');
		await expect
			.poll(() => ed.model.blocks().map((b) => b.id))
			.toEqual([ids.a, ids.b, ids.c, ids.e]);
		await hover(ed, ids.b);
		await user.click(gripBtn(ed));
		await opened();
		expect(blk(ed, ids.b).hasAttribute('data-picked')).toBe(true);
		await user.keyboard('{Escape}');
		await closedMenu();
		expect(ed.container.querySelector('[data-picked]')).toBeNull();
	});

	it('the Color row of the block menu opens its submenu, and Red paints the row', async () => {
		// Mutation caught: the submenu not wired.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await hover(ed, ids.b);
		await user.click(gripBtn(ed));
		await opened();
		await user.click(rowFor('Color') as HTMLElement);
		// the submenu's rows wait out their opening stagger before they hold still
		await expect
			.poll(() => {
				const row = rowFor('Red');
				return row !== null && row.getAnimations().every((one) => one.playState === 'finished');
			})
			.toBe(true);
		rowFor('Red')?.click();
		await expect.poll(() => blk(ed, ids.b).getAttribute('data-fg')).toBe('red');
	});

	it('the submenu keeps the gutter on its row: a pointer leaving the page between the two closes nothing', async () => {
		// Mutation caught: the first menu's `onClose` run as the submenu opens, so the gutter lets go of its row, a move
		// of the pointer hides the handle, and the submenu, its anchor gone, closes by itself.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await hover(ed, ids.b);
		await user.click(gripBtn(ed));
		await opened();
		(rowFor('Color') as HTMLElement).click();
		await expect.poll(() => rowFor('Red') !== null).toBe(true);
		const area = ed.container.querySelector<HTMLElement>('.blocks')?.parentElement;
		for (let el = area ?? null; el !== null; el = el.parentElement) el.dispatchEvent(new PointerEvent('pointerleave'));
		await wait(300);
		expect(gripBtn(ed).getBoundingClientRect().width).toBeGreaterThan(0);
		expect(rowFor('Red')).not.toBeNull();
		expect(blk(ed, ids.b).hasAttribute('data-picked')).toBe(true);
		rowFor('Red')?.click();
		await closedMenu();
		expect(blk(ed, ids.b).hasAttribute('data-picked')).toBe(false);
		expect(blk(ed, ids.b).getAttribute('data-fg')).toBe('red');
	});

	it('a press on `⋮⋮` that moved 10px opens no menu', async () => {
		// Mutation caught: the 4px rule missing.
		const ed = page();
		await tick();
		await hover(ed, ids.b);
		const grip = gripBtn(ed);
		const rect = grip.getBoundingClientRect();
		const x0 = rect.left + rect.width / 2;
		const y0 = rect.top + rect.height / 2;
		grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x0, clientY: y0 }));
		window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + 10, clientY: y0 }));
		window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x0 + 10, clientY: y0 }));
		await wait(300);
		expect(menuBox()).toBeNull();
	});

	it('Copy link to block names the page the editor edits', async () => {
		// Mutation caught: the page id not reaching the menu.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		const spy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
		try {
			await hover(ed, ids.b);
			await user.click(gripBtn(ed));
			await opened();
			await user.click(rowFor('Copy link to block') as HTMLElement);
			await expect
				.poll(() => spy.mock.calls.map((call) => call[0]))
				.toEqual([location.origin + '/p/page-1#' + ids.b]);
		} finally {
			spy.mockRestore();
		}
	});

	it('the dragged block goes with what is nested under it, in one step, and the drag leaves nothing behind', async () => {
		// Mutation caught: the subtree left behind; leftovers after the drop; two steps.
		const ed = dragPage();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(dids.a), 1);
		await hover(ed, dids.b);
		const { x0, y0 } = pressGrip(ed, dids.b);
		const bottom = blk(ed, dids.d).getBoundingClientRect().bottom - 2; // past d's middle
		dragTo(x0, bottom);
		expect(ghost()).not.toBeNull();
		expect(line()).not.toBeNull();
		expect(blk(ed, dids.b).hasAttribute('data-dragging')).toBe(true);
		expect(blk(ed, dids.c).hasAttribute('data-dragging')).toBe(true);
		expect(document.body.classList.contains('block-dragging')).toBe(true);
		release(x0, bottom);
		await expect.poll(() => order(ed)).toEqual([dids.a, dids.d, dids.b, dids.c]);
		expect(shape(ed.model).slice(2)).toEqual([
			['p', 'B', 0],
			['p', 'C', 1]
		]);
		expect(ghost()).toBeNull();
		expect(line()).toBeNull();
		expect(document.body.classList.contains('block-dragging')).toBe(false);
		expect(ed.container.querySelector('[data-dragging]')).toBeNull();
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => order(ed)).toEqual([dids.a, dids.b, dids.c, dids.d]);
	});

	it('the distance dragged sideways sets the depth: d lands one step deeper under a', async () => {
		// Mutation caught: the sideways depth lost.
		const ed = dragPage();
		await tick();
		await hover(ed, dids.d);
		const { x0 } = pressGrip(ed, dids.d);
		const gap = (blk(ed, dids.a).getBoundingClientRect().bottom + blk(ed, dids.b).getBoundingClientRect().top) / 2;
		dragTo(x0 + 70, gap); // dx 70 > 60: one step in, the gap between a and b
		release(x0 + 70, gap);
		await expect.poll(() => shape(ed.model)).toEqual([
			['p', 'A', 0],
			['p', 'D', 1],
			['p', 'B', 0],
			['p', 'C', 1]
		]);
	});

	it('Escape during the drag takes it back: nothing moves, no step stands, no ghost', async () => {
		// Mutation caught: Escape not cancelling.
		const ed = dragPage();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(dids.a), 1);
		await hover(ed, dids.b);
		const { x0 } = pressGrip(ed, dids.b);
		const bottom = blk(ed, dids.d).getBoundingClientRect().bottom - 2; // a real drop: past d's middle
		dragTo(x0 + 10, bottom);
		expect(ghost()).not.toBeNull();
		window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
		release(x0 + 10, bottom);
		expect(ghost()).toBeNull();
		expect(line()).toBeNull();
		expect(order(ed)).toEqual([dids.a, dids.b, dids.c, dids.d]);
		expect(ed.undo.canUndo()).toBe(false);
		await user.keyboard('{Control>}z{/Control}');
		expect(order(ed)).toEqual([dids.a, dids.b, dids.c, dids.d]);
	});

	it('a drag that ends where it began records no step', async () => {
		// Mutation caught: an in-place drop recorded.
		const ed = dragPage();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(dids.a), 1);
		await hover(ed, dids.b);
		const { x0 } = pressGrip(ed, dids.b);
		const gap = (blk(ed, dids.c).getBoundingClientRect().bottom + blk(ed, dids.d).getBoundingClientRect().top) / 2;
		dragTo(x0, gap); // the drop before d is where b already stands, at its own depth
		release(x0, gap);
		await tick();
		expect(ghost()).toBeNull();
		expect(order(ed)).toEqual([dids.a, dids.b, dids.c, dids.d]);
		expect(ed.undo.canUndo()).toBe(false); // the drop stood where the blocks already stand
		await user.keyboard('{Control>}z{/Control}');
		expect(order(ed)).toEqual([dids.a, dids.b, dids.c, dids.d]);
	});

	it('a drop into the closed toggle opens it: the block lands after its hidden child, at the child\u2019s depth', async () => {
		// Mutation caught: the toggle left closed over the dropped block.
		const ed = togglePage();
		await tick();
		const user = userEvent.setup();
		await hover(ed, tids.d); // the closed toggle hides x, so a is the only row the drop sees
		const { x0 } = pressGrip(ed, tids.d);
		const row = blk(ed, tids.a).getBoundingClientRect();
		dragTo(x0 + 50, row.top + 10); // dx > 30 over a's text, inside its band
		release(x0 + 50, row.top + 10);
		await expect.poll(() => ed.model.block(tids.a)?.open).toBe(true);
		expect(order(ed)).toEqual([tids.a, tids.x, tids.d]);
		expect(shape(ed.model)[2]).toEqual(['p', 'D', 1]);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => shape(ed.model)).toEqual([
			['toggle', 'A', 0],
			['p', 'X', 1],
			['p', 'D', 0]
		]);
	});
});
describe('the gutter of a destroyed editor', () => {
	it('an editor destroyed during a handle press or drag leaves no listener, ghost, drop line or body class', async () => {
		// Mutation caught: the destroy not ending the press — its window listeners would start a drag over a gone
		// editor on the next move, and a drag in flight would leave its ghost, its drop line and `block-dragging`.
		for (const moved of [false, true]) {
			const doc = new Y.Doc();
			const model = new PageModel(doc);
			const [a, b] = model.insert({}, [
				{ type: 'p', html: 'A', indent: 0 },
				{ type: 'p', html: 'B', indent: 0 }
			]);
			const undo = new PageUndo(model);
			const container = document.createElement('div');
			document.body.append(container);
			const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1' } });
			try {
				await tick();
				const find = (key: string): HTMLElement => {
					const el = container.querySelector<HTMLElement>(`[data-edit="${CSS.escape(key)}"]`);
					if (el === null) throw new Error(`no editable for ${key}`);
					return el;
				};
				const ed: Editor = { doc, model, undo, container, app, txt: find, title: () => find('title') };
				moveTo(ed.txt(b));
				await expect.poll(() => shown(ed)).toBe(true);
				const { x0, y0 } = pressGrip(ed, b);
				const top = blk(ed, a).getBoundingClientRect().top + 2;
				if (moved) {
					dragTo(x0, top);
					expect(ghost()).not.toBeNull();
				}
				await unmount(app);
				dragTo(x0, y0 - 40);
				release(x0, y0 - 40);
				expect(ghost()).toBeNull();
				expect(line()).toBeNull();
				expect(document.body.classList.contains('block-dragging')).toBe(false);
				expect(model.blocks().map((one) => one.id)).toEqual([a, b]);
			} finally {
				undo.destroy();
				doc.destroy();
				container.remove();
			}
		}
	});

	it('an editor destroyed during a `+` press or its band leaves no listener, box or `sel-dragging`', async () => {
		// Mutation caught: the destroy not ending the `+` press (`endBand` never called, or `startRubberBand`
		// answering nothing to end) — its window listeners would draw a band over a gone editor on the next move,
		// and a band in flight would leave its box and `sel-dragging` on the body, no text selectable anywhere.
		for (const moved of [false, true]) {
			const doc = new Y.Doc();
			const model = new PageModel(doc);
			const [, b] = model.insert({}, [
				{ type: 'p', html: 'A', indent: 0 },
				{ type: 'p', html: 'B', indent: 0 }
			]);
			const undo = new PageUndo(model);
			const container = document.createElement('div');
			document.body.append(container);
			const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1' } });
			try {
				await tick();
				const find = (key: string): HTMLElement => {
					const el = container.querySelector<HTMLElement>(`[data-edit="${CSS.escape(key)}"]`);
					if (el === null) throw new Error(`no editable for ${key}`);
					return el;
				};
				const ed: Editor = { doc, model, undo, container, app, txt: find, title: () => find('title') };
				moveTo(ed.txt(b));
				await expect.poll(() => shown(ed)).toBe(true);
				const rect = addBtn(ed).getBoundingClientRect();
				const x0 = rect.left + rect.width / 2;
				const y0 = rect.top + rect.height / 2;
				addBtn(ed).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x0, clientY: y0 }));
				const mouseTo = (x: number, y: number): void => {
					window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
				};
				if (moved) {
					mouseTo(x0 + 20, y0 - 30);
					expect(document.querySelector('.rubber')).not.toBeNull();
					expect(document.body.classList.contains('sel-dragging')).toBe(true);
				}
				await unmount(app);
				expect(document.querySelector('.rubber')).toBeNull();
				expect(document.body.classList.contains('sel-dragging')).toBe(false);
				mouseTo(x0 + 40, y0 - 60); // a band still listening would draw its box now
				expect(document.querySelector('.rubber')).toBeNull();
				expect(document.body.classList.contains('sel-dragging')).toBe(false);
				window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x0 + 40, clientY: y0 - 60 }));
			} finally {
				undo.destroy();
				doc.destroy();
				container.remove();
			}
		}
	});
});

describe('a drag near the scroller’s edge', () => {
	/** Forty rows in a scroller 400px tall, the editor mounted in it. */
	function tallPage(): { ed: Editor; scroller: HTMLElement; rows: string[] } {
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const rows = model.insert({}, Array.from({ length: 40 }, (_, i) => ({ type: 'p' as const, html: `R${i}`, indent: 0 })));
		const undo = new PageUndo(model);
		const scroller = document.createElement('div');
		scroller.style.cssText = 'height:400px;overflow-y:auto';
		document.body.append(scroller);
		const app = mount(PageEditor, { target: scroller, props: { model, undo, pageId: 'page-1' } });
		const find = (key: string): HTMLElement => {
			const el = scroller.querySelector<HTMLElement>(`[data-edit="${CSS.escape(key)}"]`);
			if (el === null) throw new Error(`no editable for ${key}`);
			return el;
		};
		const ed: Editor = { doc, model, undo, container: scroller, app, txt: find, title: () => find('title') };
		return { ed, scroller, rows };
	}

	it('runs the page on under a still pointer, the drop following the rows, and stops with the drag however it ends', async () => {
		// Mutation caught: no autoscroll on the block drag (the page stands still, the drop stays where the pointer
		// first stood); the drop not read again as the page runs (the block lands by the row that stood under the
		// pointer before the run); the run outliving a drop, an Escape or the editor's end.
		for (const end of ['drop', 'escape', 'destroy'] as const) {
			const { ed, scroller, rows } = tallPage();
			let mounted = true;
			try {
				await tick();
				await hover(ed, rows[1]);
				const { x0 } = pressGrip(ed, rows[1]);
				const y = scroller.getBoundingClientRect().bottom - 4;
				dragTo(x0, y);
				const first = document.elementFromPoint(x0 + 80, y)?.closest<HTMLElement>('.blk[data-id]')?.dataset.id ?? '';
				expect(rows.indexOf(first)).toBeGreaterThan(1);
				await expect.poll(() => scroller.scrollTop, { timeout: 3000 }).toBeGreaterThan(300);
				if (end === 'drop') release(x0, y);
				else if (end === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
				else {
					await unmount(ed.app);
					mounted = false;
				}
				const stopped = scroller.scrollTop;
				await wait(150);
				expect(scroller.scrollTop).toBe(stopped);
				expect(ghost()).toBeNull();
				expect(line()).toBeNull();
				const at = order(ed).indexOf(rows[1]);
				if (end === 'drop') expect(at).toBeGreaterThan(rows.indexOf(first) + 5);
				else expect(at).toBe(1);
			} finally {
				if (mounted) await unmount(ed.app);
				ed.undo.destroy();
				ed.doc.destroy();
				scroller.remove();
			}
		}
	});
});

describe('the gutter in a row of columns (D-049)', () => {
	const cids = { top: '', one: '', two: '', three: '', end: '' };
	/** `top`, a row of two columns — `one`, `two` | `three` —, then `end`; ids in `cids`. */
	function columnsPage(): Editor {
		return setup((model) => {
			[cids.top, cids.one, cids.two, cids.three, cids.end] = model.insert({}, [
				{ type: 'p', html: 'top', indent: 0 },
				{ type: 'p', html: 'one', indent: 0, col: 'r/ka' },
				{ type: 'p', html: 'two', indent: 0, col: 'r/ka' },
				{ type: 'p', html: 'three', indent: 0, col: 'r/kb' },
				{ type: 'p', html: 'end', indent: 0 }
			]);
		});
	}

	beforeEach(async () => {
		await screen.viewport(1200, 900);
	});

	it('stands beside the row under the pointer, in the column under it, and hides at the left edge of a gap', async () => {
		// Mutation caught: the row found by y alone (the first column's `one` beside `three`); the gap's left edge
		// covered by the gutter, so the gap cannot be taken.
		const ed = columnsPage();
		await tick();
		await hover(ed, cids.three);
		expect(Math.abs(addBtn(ed).getBoundingClientRect().left - (blk(ed, cids.three).getBoundingClientRect().left - 48))).toBeLessThanOrEqual(1);
		await hover(ed, cids.one);
		expect(Math.abs(addBtn(ed).getBoundingClientRect().left - (blk(ed, cids.one).getBoundingClientRect().left - 48))).toBeLessThanOrEqual(1);
		const gap = ed.container.querySelector<HTMLElement>('.col-gap');
		if (gap === null) throw new Error('no gap');
		const g = gap.getBoundingClientRect();
		pointerTo(g.left + 3, g.top + 8);
		await expect.poll(() => shown(ed)).toBe(false);
	});

	it('a block dropped below a column’s last row lands in that column, after it', async () => {
		// Mutation caught: the drop placed before the block after the row (full width), as before columns were drawn;
		// or taken for a drop in place.
		const ed = columnsPage();
		await tick();
		await hover(ed, cids.end);
		pressGrip(ed, cids.end);
		const b = blk(ed, cids.three).getBoundingClientRect();
		const y = blk(ed, cids.two).getBoundingClientRect().top + 4; // under `three`, inside the row
		dragTo(b.left + 40, y);
		release(b.left + 40, y);
		await expect.poll(() => placesOf(ed.model.blocks()).get(cids.end)?.key).toBe('kb');
		expect(order(ed)).toEqual([cids.top, cids.one, cids.two, cids.three, cids.end]);
	});

	/** The page as drawn: each full-width row's text, or a row of columns as its columns' texts. */
	function drawn(ed: Editor): Array<string | string[][]> {
		const box = ed.container.querySelector<HTMLElement>('.blocks');
		if (box === null) throw new Error('no rows');
		return [...box.children].flatMap((child): Array<string | string[][]> => {
			if (child.matches('.blk[data-id]')) return [child.textContent?.trim() ?? ''];
			if (!child.classList.contains('cols')) return [];
			return [[...child.querySelectorAll(':scope > .col')].map((col) =>
				[...col.querySelectorAll(':scope > .blk[data-id]')].map((row) => row.textContent?.trim() ?? ''))];
		});
	}

	it('a block dropped at the right edge of a full-width block makes a row of two, the line upright as high as it', async () => {
		// Mutation caught: the line lying flat for a new column, or as high as the row under the pointer's band; the drop
		// landing between the rows; more than one undo step.
		const ed = columnsPage();
		await tick();
		await hover(ed, cids.end);
		pressGrip(ed, cids.end);
		const t = blk(ed, cids.top).getBoundingClientRect();
		dragTo(t.right - 10, t.top + t.height / 2);
		const l = line();
		expect(l?.style.width).toBe('4px');
		expect(parseFloat(l?.style.height ?? '')).toBeCloseTo(t.height, 0);
		expect(parseFloat(l?.style.left ?? '')).toBeCloseTo(t.right - 2, 0);
		release(t.right - 10, t.top + t.height / 2);
		await expect.poll(() => drawn(ed)).toEqual([[['top'], ['end']], [['one', 'two'], ['three']]]);
		ed.undo.undo();
		await expect.poll(() => drawn(ed)).toEqual(['top', [['one', 'two'], ['three']], 'end']);
	});

	it('a block dragged sideways into the gap of a row makes a column between the two', async () => {
		// Mutation caught: the gap taken for a drop into the column right of it; the new column put at the row's end.
		const ed = columnsPage();
		await tick();
		await hover(ed, cids.top);
		pressGrip(ed, cids.top);
		const gap = ed.container.querySelector<HTMLElement>('.col-gap')?.getBoundingClientRect();
		if (gap === undefined) throw new Error('no gap');
		const x = gap.left + gap.width / 2;
		const y = gap.top + 6;
		dragTo(x, y);
		expect(line()?.style.width).toBe('4px');
		release(x, y);
		await expect.poll(() => drawn(ed)).toEqual([[['one', 'two'], ['top'], ['three']], 'end']);
	});

	it('a column’s only block dropped at its own edge writes nothing and leaves the typing run open', async () => {
		// Mutation caught: the in-place column drop run as a structural step that writes nothing — it closes the typing
		// run, so one Ctrl+Z takes back only the letter typed after the drop.
		const ed = columnsPage();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(cids.one), 3);
		await user.keyboard('a');
		await hover(ed, cids.three);
		pressGrip(ed, cids.three);
		const r = blk(ed, cids.three).getBoundingClientRect();
		const right = ed.container.querySelector<HTMLElement>('.cols > .col:last-child')?.getBoundingClientRect().right ?? NaN;
		dragTo(right - 4, r.top + 4); // the row's last 12px: a new column after `one`'s, where `three`'s stands
		expect(line()?.style.width).toBe('4px');
		release(right - 4, r.top + 4);
		await tick();
		expect(drawn(ed)).toEqual(['top', [['onea', 'two'], ['three']], 'end']);
		await user.keyboard('b');
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => ed.model.block(cids.one)?.html).toBe('one');
	});

	it('in a narrow window a full-width block still takes a column beside it, a stacked column never', async () => {
		// Mutation caught: a stacked column offered a new column at its right edge, which the narrow window cannot draw
		// beside it; the side of a full-width block switched off with the columns.
		await screen.viewport(600, 900);
		const ed = columnsPage();
		await tick();
		await hover(ed, cids.end);
		pressGrip(ed, cids.end);
		const r = blk(ed, cids.three).getBoundingClientRect();
		dragTo(r.right - 4, r.top + 4);
		expect(line()?.style.height).toBe('');
		const t = blk(ed, cids.top).getBoundingClientRect();
		dragTo(t.right - 10, t.top + t.height / 2);
		expect(line()?.style.width).toBe('4px');
		release(t.right - 10, t.top + t.height / 2);
		await expect.poll(() => drawn(ed)).toEqual([[['top'], ['end']], [['one', 'two'], ['three']]]);
	});
});
