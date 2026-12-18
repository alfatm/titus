/**
 * The Chromium project (see `vitest.config.ts`): Ctrl+/ in real Chromium — the filter command over the
 * caret's block, its sections, the pick through typed text, and the caret and the `data-picked` mark it
 * leaves behind. The menu host is mounted into `document.body` beside the editor, as
 * `Gutter.browser.test.ts` does; the page is `a` p "Alpha", `b` p "Bee", `c` p "C" indent 1. Each test
 * names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { caretState, focusAt, setup, shape } from './editor-test-utils';
import type { Editor } from './editor-test-utils';

const ids = { a: '', b: '', c: '' };

/** The page of the three blocks above; their ids land in `ids`. */
function page(): Editor {
	return setup((model) => {
		[ids.a, ids.b, ids.c] = model.insert({}, [
			{ type: 'p', html: 'Alpha', indent: 0 },
			{ type: 'p', html: 'Bee', indent: 0 },
			{ type: 'p', html: 'C', indent: 1 }
		]);
	});
}

const blk = (ed: Editor, id: string): HTMLElement => {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
};
const filter = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.menu-filter');
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The open menu's row labels, in place; [] while none stands. */
function rowLabels(): string[] {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.item .lb')].map(
		(lb) => lb.firstChild?.textContent?.trim() ?? ''
	);
}
/** The open menu's section headings, in place. */
function sectionTitles(): string[] {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.sec')].map((sec) => sec.textContent?.trim() ?? '');
}
/** Whether the open menu's row `label` carries the ✓ mark; false while no such row stands. */
function rowChecked(label: string): boolean {
	const box = menuBox();
	if (box === null) return false;
	const row = [...box.querySelectorAll<HTMLElement>('.item')].find(
		(one) => one.querySelector('.lb')?.firstChild?.textContent?.trim() === label
	);
	return row !== undefined && row.querySelector('.mk') !== null;
}
/** The command is open: its input stands and holds the focus. */
async function opened(): Promise<void> {
	await expect.poll(() => filter() !== null && document.activeElement === filter()).toBe(true);
}
/** The command is gone: no input, no menu. */
async function closed(): Promise<void> {
	await expect.poll(() => filter() === null && menuBox() === null).toBe(true);
}

const COMMAND = '{Control>}/{/Control}';

describe('the block command', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
		filter()?.remove();
	});

	it('Ctrl+/ opens it over the caret’s block; “heading 2” + Enter turns the block, one Ctrl+Z brings it back', async () => {
		// Mutation caught: the caret not given back; the mark left.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(ids.b), 1);
		await user.keyboard(COMMAND);
		await opened();
		expect(blk(ed, ids.b).hasAttribute('data-picked')).toBe(true);
		await expect.poll(() => sectionTitles()).toEqual(['Turn into', 'Actions', 'Text color', 'Background color']);
		await expect.poll(() => rowChecked('Text')).toBe(true);
		await user.keyboard('heading 2');
		await expect.poll(() => rowLabels()[0]).toBe('Heading 2');
		await user.keyboard('{Enter}');
		await expect.poll(() => shape(ed.model)[1]).toEqual(['h2', 'Bee', 0]);
		expect(filter()).toBeNull();
		expect(ed.container.querySelector('[data-picked]')).toBeNull();
		expect(caretState()).toEqual([ids.b, 3]);
		await user.keyboard('{Control>}z{/Control}');
		await expect
			.poll(() => shape(ed.model))
			.toEqual([
				['p', 'Alpha', 0],
				['p', 'Bee', 0],
				['p', 'C', 1]
			]);
		expect(caretState()).toEqual([ids.b, 1]);
	});

	it('Escape gives everything back, and Ctrl+/ in the input closes the command', async () => {
		// Mutation caught: Ctrl+/ in the input not closing.
		const ed = page();
		await tick();
		const was = shape(ed.model);
		const user = userEvent.setup();
		await focusAt(user, ed.txt(ids.b), 1);
		await user.keyboard(COMMAND);
		await opened();
		await user.keyboard('{Escape}');
		await closed();
		expect(shape(ed.model)).toEqual(was);
		expect(caretState()).toEqual([ids.b, 1]);
		await user.keyboard(COMMAND);
		await opened();
		await user.keyboard(COMMAND);
		await closed();
		expect(caretState()).toEqual([ids.b, 1]);
	});

	it('the colour rows are wired: “red” + Enter paints the row and keeps the caret', async () => {
		// Mutation caught: the colour rows not wired.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(ids.b), 1);
		await user.keyboard(COMMAND);
		await opened();
		await user.keyboard('red');
		await expect.poll(() => rowLabels()[0]).toBe('Red');
		await user.keyboard('{Enter}');
		await expect.poll(() => blk(ed, ids.b).getAttribute('data-fg')).toBe('red');
		expect(caretState()).toEqual([ids.b, 1]);
	});

	it('“delete” + Enter takes the block and its child, and the caret lands at the end of the row above', async () => {
		// Mutation caught: the close’s caret restore overriding the action’s caret.
		const ed = page();
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(ids.b), 1);
		await user.keyboard(COMMAND);
		await opened();
		await user.keyboard('delete');
		await expect.poll(() => rowLabels()[0]).toBe('Delete');
		await user.keyboard('{Enter}');
		await expect.poll(() => ed.model.blocks().map((v) => v.id)).toEqual([ids.a]);
		expect(caretState()).toEqual([ids.a, 5]);
	});
});
