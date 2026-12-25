/**
 * The Chromium project (see `vitest.config.ts`): an equation block (D-040) over the real editor — how it is drawn,
 * the editor its click, Enter over the selected block and `$$` + Enter open (the slash row is
 * `slash.browser.test.ts`'s), what a save writes and
 * undoes, the keys around it, a peer's deletion and a lock meanwhile, and the read-only and history views. Each test
 * names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import MenuHost from '#lib/ui/MenuHost.svelte';
import PageEditor from './PageEditor.svelte';
import { focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import { loadTex } from './tex';

/** A page of `blocks`, their ids in order. */
async function page(blocks: NewBlock[]): Promise<Editor & { ids: string[] }> {
	let ids: string[] = [];
	const ed = setup((model) => {
		ids = model.insert({}, blocks);
	});
	await tick();
	return { ...ed, ids };
}

const popover = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-texpop]');
const field = (): HTMLTextAreaElement => {
	const el = popover()?.querySelector<HTMLTextAreaElement>('textarea');
	if (el === undefined || el === null) throw new Error('no TeX field');
	return el;
};
/** The drawn equation block `id` inside `root`. */
const eqOf = (root: HTMLElement, id: string): HTMLElement => {
	const el = root.querySelector<HTMLElement>(`.blk[data-id="${id}"] [data-eq]`);
	if (el === null) throw new Error(`no equation block ${id}`);
	return el;
};
/** The ids of the rows the block selection covers. */
const selected = (root: HTMLElement): string[] =>
	[...root.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((row) => row.dataset.id ?? '');

describe('an equation block drawn', () => {
	it('shows its TeX as a displayed formula, a hint when empty, and its source in the danger colour when it does not parse', async () => {
		// Mutation caught: the block drawn as an inline formula (no `display="block"`), or as its bare TeX; no hint on
		// an empty block; a bad formula throwing (an empty block) or rewritten in the model; no reason as its title.
		await loadTex();
		const h = await page([
			{ type: 'equation', indent: 0, text: '\\sum_i a_i' },
			{ type: 'equation', indent: 0, text: '' },
			{ type: 'equation', indent: 0, text: '\\frac{a' }
		]);
		const [ok, empty, bad] = h.ids;
		const shown = eqOf(h.container, ok).querySelector<HTMLElement>('.tex') as HTMLElement;
		await expect.poll(() => shown.shadowRoot?.querySelector('math')?.getAttribute('display')).toBe('block');
		expect(shown.shadowRoot?.querySelector('annotation')?.textContent).toBe('\\sum_i a_i');
		expect(getComputedStyle(eqOf(h.container, ok)).textAlign).toBe('center');
		expect(eqOf(h.container, empty).textContent?.trim()).toBe(m.equation_block_empty());
		const src = eqOf(h.container, bad).querySelector<HTMLElement>('.tex') as HTMLElement;
		await expect.poll(() => src.shadowRoot?.querySelector('.bad') !== null).toBe(true);
		expect(src.shadowRoot?.querySelector('.bad')?.getAttribute('title') ?? '').not.toBe('');
		expect(h.model.block(bad)?.text).toBe('\\frac{a');
	});

	it('is drawn read-only, and a click there opens nothing', async () => {
		// Mutation caught: the read-only view drawing no formula; a click opening the editor over a page that cannot
		// change; the hint (an invitation to edit) shown there.
		await loadTex();
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a, b] = model.insert({}, [
			{ type: 'equation', indent: 0, text: 'y_1' },
			{ type: 'equation', indent: 0, text: '' }
		]);
		const undo = new PageUndo(model);
		const box = document.createElement('div');
		document.body.append(box);
		const app = mount(PageEditor, { target: box, props: { model, undo, pageId: 'p', readonly: true } });
		await tick();
		const shown = eqOf(box, a).querySelector<HTMLElement>('.tex') as HTMLElement;
		await expect.poll(() => shown.shadowRoot?.querySelector('math') !== null).toBe(true);
		await userEvent.click(eqOf(box, a));
		expect(popover()).toBe(null);
		expect(eqOf(box, b).textContent?.trim()).toBe('');
		void unmount(app);
		undo.destroy();
		doc.destroy();
		box.remove();
	});

	it('in the history, a changed equation stands struck as it was and marked as it is, each whole', async () => {
		// Mutation caught: the old equation not shown; the change marked inside the TeX instead of whole; the new one
		// unmarked.
		await loadTex();
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [{ type: 'equation', indent: 0, text: 'x^3' }]);
		const undo = new PageUndo(model);
		const box = document.createElement('div');
		document.body.append(box);
		const props = { model, undo, pageId: 'p', readonly: true, marks: new Map([[a, 'chg' as const]]), before: new Map([[a, 'x^2']]) };
		const app = mount(PageEditor, { target: box, props });
		await tick();
		const was = eqOf(box, a).querySelector<HTMLElement>('del.d-del .tex') as HTMLElement;
		const now = eqOf(box, a).querySelector<HTMLElement>('ins.d-ins .tex') as HTMLElement;
		expect(was.textContent).toBe('x^2');
		expect(now.textContent).toBe('x^3');
		await expect.poll(() => now.shadowRoot?.querySelector('math') !== null).toBe(true);
		expect(eqOf(box, a).querySelectorAll('ins, del')).toHaveLength(2);
		void unmount(app);
		undo.destroy();
		doc.destroy();
		box.remove();
	});
});

describe('the editor of an equation block', () => {
	it('opens on a click; Enter saves one undo step, Escape puts it back, an empty save leaves the block empty', async () => {
		// Mutation caught: a click opening nothing; the save written in several steps, or with no undo step; Escape
		// saving what was typed; an emptied block removed or turned into another type; the field opening empty.
		const user = userEvent.setup();
		const h = await page([{ type: 'equation', indent: 0, text: 'x' }]);
		const [a] = h.ids;
		const open = async (): Promise<void> => {
			await user.click(eqOf(h.container, a));
			await expect.poll(() => popover() !== null).toBe(true);
		};
		await open();
		expect(field().value).toBe('x');
		await user.keyboard('{Control>}a{/Control}y{Shift>}{Enter}{/Shift}z{Enter}');
		await expect.poll(() => h.model.block(a)?.text).toBe('y\nz');
		expect(popover()).toBe(null);
		expect(selected(h.container)).toEqual([a]);
		await open();
		await user.keyboard('{Control>}a{/Control}q{Escape}');
		await expect.poll(() => popover()).toBe(null);
		expect(h.model.block(a)?.text).toBe('y\nz');
		await open();
		await user.keyboard('{Control>}a{/Control}{Backspace}{Enter}');
		await expect.poll(() => h.model.block(a)?.text).toBe('');
		expect(h.model.block(a)?.type).toBe('equation');
		h.undo.undo();
		expect(h.model.block(a)?.text).toBe('y\nz');
		h.undo.undo();
		expect(h.model.block(a)?.text).toBe('x');
	});

	it('redraws as its TeX is typed, storing nothing until the save, and Escape draws it as stored again', async () => {
		// Mutation caught: the block keeping its stored drawing while its editor is open; the typed TeX stored before the
		// save; the draft left drawn after Escape.
		const user = userEvent.setup();
		const h = await page([{ type: 'equation', indent: 0, text: 'x' }]);
		const [a] = h.ids;
		const tex = (): string => eqOf(h.container, a).querySelector('.tex')?.textContent ?? '';
		await user.click(eqOf(h.container, a));
		await expect.poll(() => popover() !== null).toBe(true);
		await user.keyboard('{Control>}a{/Control}y^2');
		await expect.poll(tex).toBe('y^2');
		expect(h.model.block(a)?.text).toBe('x');
		await user.keyboard('{Escape}');
		await expect.poll(tex).toBe('x');
		expect(h.model.block(a)?.text).toBe('x');
	});

	it('Backspace after it selects it, and Enter over the selected block opens its editor', async () => {
		// Mutation caught: the block deleted by the first Backspace (not one that selects first); Enter over the
		// selection putting a caret nowhere instead of opening the editor.
		const user = userEvent.setup();
		const h = await page([
			{ type: 'equation', indent: 0, text: 'e^x' },
			{ type: 'p', indent: 0, html: 'after' }
		]);
		const [a, b] = h.ids;
		await focusAt(user, h.txt(b), 0);
		await user.keyboard('{Backspace}');
		await expect.poll(() => selected(h.container)).toEqual([a]);
		expect(h.model.blocks()).toHaveLength(2);
		await user.keyboard('{Enter}');
		await expect.poll(() => popover() !== null).toBe(true);
		expect(field().value).toBe('e^x');
		await user.keyboard('{Escape}');
		await expect.poll(() => selected(h.container)).toEqual([a]);
	});

	it('saves what was typed when a lock arrives meanwhile', async () => {
		// Mutation caught: the block's editor going with the lock and the typed TeX with it.
		const user = userEvent.setup();
		const h = await page([{ type: 'equation', indent: 0, text: 'x' }]);
		const [a] = h.ids;
		await user.click(eqOf(h.container, a));
		await expect.poll(popover).not.toBe(null);
		await user.fill(field(), 'x + y');
		h.model.setLocked(true);
		expect(h.model.block(a)?.text).toBe('x + y');
	});

	it('stays open, saying so, when a peer deletes the block meanwhile', async () => {
		// Mutation caught: the typed TeX vanishing with the block; Enter closing over nothing; no line telling the
		// member.
		const user = userEvent.setup();
		const h = await page([
			{ type: 'equation', indent: 0, text: 'x' },
			{ type: 'p', indent: 0, html: 'other' }
		]);
		const [a] = h.ids;
		await user.click(eqOf(h.container, a));
		await expect.poll(() => popover() !== null).toBe(true);
		await user.keyboard('{Control>}a{/Control}k');
		const peer = new Y.Doc();
		syncInto(h.doc, peer);
		new PageModel(peer).remove([a]);
		syncInto(peer, h.doc);
		await expect.poll(() => popover()?.textContent ?? '').toContain(m.tex_block_gone());
		await user.keyboard('{Enter}');
		expect(popover()).not.toBe(null);
		expect(field().value).toBe('k');
		await user.keyboard('{Escape}');
		await expect.poll(() => popover()).toBe(null);
		peer.destroy();
	});

	it('gone and still open, it keeps what was typed when another equation is clicked', async () => {
		// Mutation caught: the popover moving to the other equation, the typed TeX dropped with no word; both equations
		// open at once, a save of one written over the other.
		const user = userEvent.setup();
		const h = await page([
			{ type: 'equation', indent: 0, text: 'x' },
			{ type: 'equation', indent: 0, text: 'y' }
		]);
		const [a, b] = h.ids;
		await user.click(eqOf(h.container, a));
		await expect.poll(() => popover() !== null).toBe(true);
		await user.fill(field(), 'k');
		const peer = new Y.Doc();
		syncInto(h.doc, peer);
		new PageModel(peer).remove([a]);
		syncInto(peer, h.doc);
		await expect.poll(() => popover()?.textContent ?? '').toContain(m.tex_block_gone());
		eqOf(h.container, b).click();
		await tick();
		expect(field().value).toBe('k');
		await user.click(field());
		await user.keyboard('{Escape}');
		await expect.poll(() => popover()).toBe(null);
		expect(h.model.block(b)?.text).toBe('y');
		eqOf(h.container, b).click();
		await expect.poll(() => popover() !== null).toBe(true);
		expect(field().value).toBe('y');
		peer.destroy();
	});
});

describe('the ways to an equation block', () => {
	it('`$$` alone in a paragraph and Enter make an empty equation block, one undo step, and open its editor', async () => {
		// Mutation caught: Enter splitting the `$$` paragraph instead; the `$$` kept as the block's TeX; the turn in two
		// steps; the editor not opening; a paragraph holding more than `$$` turned too.
		const user = userEvent.setup();
		const h = await page([
			{ type: 'p', indent: 0, html: '$$' },
			{ type: 'p', indent: 0, html: 'a $$' }
		]);
		const [a, b] = h.ids;
		await focusAt(user, h.txt(a), 2);
		await user.keyboard('{Enter}');
		await expect.poll(() => popover() !== null).toBe(true);
		expect(h.model.block(a)).toMatchObject({ type: 'equation', text: '' });
		expect(h.model.blocks()).toHaveLength(2);
		await user.keyboard('{Escape}');
		h.undo.undo();
		expect(h.model.block(a)).toMatchObject({ type: 'p', html: '$$' });
		await focusAt(user, h.txt(b), 4);
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.blocks()).toHaveLength(3);
		expect(h.model.block(b)?.type).toBe('p');
	});

	it('a text turned into one opens its editor on the text it held, and closed, the block stands selected', async () => {
		// Mutation caught: the focus left nowhere after the turn (no editor, no selection): the keys go to the page.
		const user = userEvent.setup();
		const host = mount(MenuHost, { target: document.body });
		const h = await page([{ type: 'p', indent: 0, html: 'a^2' }]);
		const [a] = h.ids;
		await focusAt(user, h.txt(a), 3);
		await user.keyboard('{Control>}/{/Control}');
		await expect.poll(() => document.activeElement?.classList.contains('menu-filter') === true).toBe(true);
		await user.keyboard('block equation');
		await user.keyboard('{Enter}');
		await expect.poll(() => popover() !== null).toBe(true);
		await expect.poll(() => document.querySelector('.menu[data-slot="menu-content"]')).toBe(null);
		await expect.poll(() => document.activeElement === field()).toBe(true);
		expect(field().value).toBe('a^2');
		await user.keyboard('{Escape}');
		await expect.poll(() => selected(h.container)).toEqual([a]);
		void unmount(host);
	});
});
