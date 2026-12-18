/**
 * The gutter in real Chromium (`Gutter.svelte`): how it follows the row under the pointer and when it hides,
 * `+` — the block it adds, the slash menu in it and the `/` taken back on a bare Escape — and `⋮⋮` — press
 * against move, the block menu, the picked look and Copy link to block. The menu host is mounted into
 * `document.body` beside the editor, as `slash.browser.test.ts` does; the page is `a` p "A", `b` p "B",
 * `c` p "C" indent 1, `e` p empty. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { caretState, setup, shape } from './editor-test-utils';
import type { Editor } from './editor-test-utils';

const ids = { a: '', b: '', c: '', e: '' };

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
});