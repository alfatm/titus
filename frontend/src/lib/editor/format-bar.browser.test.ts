/**
 * The format bar over a selection in real Chromium: when it shows (`format-bar.svelte.ts`'s
 * `update`), where it stands, and what its buttons write. The selection is made the way the assist
 * tests make it (a click, then Shift+arrows); the bar's menus are picked through the module store —
 * no menu host stands in an editor test. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import { isSection } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import { menuState } from '#lib/ui/menu-state.svelte';

import PageEditor from './PageEditor.svelte';
import { rangeOf } from './assist';
import { focusAt, setup, shape, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

/** The bar in the document, null when it does not show. */
function fmtbar(): HTMLElement | null {
	return document.querySelector('.fmtbar');
}

/** The bar's button named by its `data-fmt` under `root` (two editors can stand at once, each with
 * its own bar); throws when the bar does not stand. */
function btn(name: string, root: ParentNode = document): HTMLElement {
	const el = root.querySelector<HTMLElement>(`.fmtbar [data-fmt="${name}"]`);
	if (el === null) throw new Error(`no ${name} button on the format bar`);
	return el;
}

/** Pick the open menu's row by its label (the module store holds the entries; no host closes it). */
function pickRow(label: string): void {
	const rows = menuState.entries.filter((entry): entry is MenuItemData => !isSection(entry));
	const row = rows.find((item) => item.label === label);
	expect(row, `no menu row named ${label}`).toBeDefined();
	row?.action?.();
}

/** `abcd` in a fresh page, the caret at 1 and `bc` selected — the selection the assist tests use. */
async function selectBc(): Promise<{ ed: Editor; user: ReturnType<typeof userEvent.setup>; a: string }> {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	await focusAt(user, ed.txt(a), 1);
	await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
	await tick();
	return { ed, user, a };
}

/** The selection's box. */
function selRect(): DOMRect {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) throw new Error('no selection');
	return sel.getRangeAt(0).getBoundingClientRect();
}

/** How far the bar stands above the selection: 8 px wherever `place` put it over the current words. */
function gap(): number {
	const el = fmtbar();
	if (el === null) throw new Error('no format bar');
	return selRect().top - el.getBoundingClientRect().bottom;
}

/** Room for the bar above the editor and for the page to scroll under it: a block before the editor and padding
 * after, taken out and the page scrolled back by the returned function. */
function room(): () => void {
	const above = document.createElement('div');
	above.style.height = '300px';
	document.body.prepend(above);
	document.body.style.paddingBottom = '4000px';
	return () => {
		above.remove();
		document.body.style.removeProperty('padding-bottom');
		window.scrollTo(0, 0);
	};
}

const cleanups: Array<() => void> = [];

/** A read-only editor over one `p` (the history preview's shape): the bar is not mounted over it. */
const previews: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

function mountReadonly(html: string): HTMLElement {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [id] = model.insert({}, [{ type: 'p', html, indent: 0 }]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
	previews.push({ app, undo, doc, container });
	return container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .txt`) as HTMLElement;
}

afterEach(() => {
	while (cleanups.length > 0) (cleanups.pop() as () => void)();
	while (previews.length > 0) {
		const e = previews.pop() as (typeof previews)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('the format bar', () => {
	it('selecting a word in a paragraph shows the bar above it; collapsing the selection hides it', async () => {
		// Mutation caught: the `isCollapsed` gate dropped (a bare caret would show the bar), the
		// placement over the selection instead of 8 px above it, or the bar never recomputing on
		// `selectionchange`.
		const { user } = await selectBc();
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		await vi.waitFor(() => {
			const barRect = fmtbar()?.getBoundingClientRect();
			const selRect = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
			expect(barRect).not.toBeNull();
			expect((barRect as DOMRect).bottom).toBeLessThanOrEqual((selRect as DOMRect).top);
		});
		await user.keyboard('{ArrowLeft}'); // the selection collapses to the caret
		await vi.waitFor(() => expect(fmtbar()).toBeNull());
	});

	it('no bar over a selection in a code block, in the title, in a read-only editor, or spanning two blocks', async () => {
		// Mutation caught: any gate of `update` dropped — the code/type gate (a bar over code or the
		// title), the this-editor gate (a selection spanning two blocks), or the read-only mount
		// carrying a bar at all.
		let c = '';
		const ed = setup((model) => {
			[c] = model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(c), 0);
		await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
		await tick();
		expect(fmtbar()).toBeNull();

		await user.click(ed.title());
		await user.keyboard('ab');
		await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
		await tick();
		expect(fmtbar()).toBeNull();

		const second = setup((model) => {
			model.insert({}, [
				{ type: 'p', html: 'aaa', indent: 0 },
				{ type: 'p', html: 'bbb', indent: 0 }
			]);
		});
		await tick();
		const [x, y] = second.model.blocks().map((b) => b.id);
		// a range reaching from one block's editable into the next: its common ancestor stands
		// outside any `.txt`
		const across = document.createRange();
		across.setStart(second.txt(x).firstChild as Node, 2);
		across.setEnd(second.txt(y).firstChild as Node, 1);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(across);
		await tick();
		expect(fmtbar()).toBeNull();

		const ro = mountReadonly('abcd');
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(rangeOf(ro, 1, 3));
		await tick();
		expect(fmtbar()).toBeNull();
	});

	it('Code wraps the selection in <code> as one undo step; one undo takes it back', async () => {
		// Mutation caught: the toggle recorded no step of its own (one undo would take the typed
		// text back too), the button acting on mousedown (the selection gone by the click), or the
		// wrong tag wrapped.
		const { ed, user, a } = await selectBc();
		await user.click(btn('code'));
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a<code>bc</code>d'));
		ed.undo.undo();
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]);
	});

	it('√x stands right after Code and turns the selection into an equation of its text, its editor open, as one undo step', async () => {
		// Mutation caught: the button missing or out of its place after Code; the selection's text not taken as the
		// TeX; the editor not opened on it; the change recorded with no step of its own (one undo taking more back).
		const { ed, user, a } = await selectBc();
		expect(btn('code').nextElementSibling?.getAttribute('data-fmt')).toBe('equation');
		expect(btn('equation').getAttribute('title')).toContain(m.format_equation({ key: '' }).replace(/\(.*\)/, '').trim());
		await user.click(btn('equation'));
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a<span data-tex="">bc</span>d'));
		const field = document.querySelector<HTMLTextAreaElement>('[data-texpop] textarea');
		expect(field?.value).toBe('bc');
		await user.keyboard('{Escape}');
		await vi.waitFor(() => expect(document.querySelector('[data-texpop]')).toBeNull());
		ed.undo.undo();
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]);
	});

	it('Colour → Red wraps the selection, Default unwraps it, and a recolour never nests a span in another', async () => {
		// Mutation caught: `liftOut` dropped (the blue span nested inside the red one), the default
		// left the spans standing, or the colour never reached the model's html.
		const { ed, user, a } = await selectBc();
		await user.click(btn('color'));
		pickRow(m.color_red());
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a<span data-color="red">bc</span>d'));
		await user.click(btn('color'));
		pickRow(m.color_default());
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('abcd'));

		// part of a red span recoloured: the red one splits around the blue, none nested in another
		let p = '';
		const second = setup((model) => {
			[p] = model.insert({}, [{ type: 'p', html: '<span data-color="red">abcd</span>', indent: 0 }]);
		});
		const secondUser = userEvent.setup();
		await tick();
		await focusAt(secondUser, second.txt(p), 1);
		await secondUser.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		await secondUser.click(btn('color', second.container));
		pickRow(m.color_blue());
		await vi.waitFor(() =>
			expect(second.model.block(p)?.html).toBe(
				'<span data-color="red">a</span><span data-color="blue">bc</span><span data-color="red">d</span>'
			)
		);
		expect(second.txt(p).querySelector('span span')).toBeNull();
	});

	it("bold and a colour over a person's chip leave the chip whole, its name inside it as stored", async () => {
		// Mutation caught: a format the browser or the colour writes inside the chip's `contenteditable="false"` span kept
		// (the chip's name split by a tag, read back as a broken chip), or the chip unwrapped to plain text.
		const P = '33333333-3333-4333-8333-333333333333';
		const chip = `<span data-person="${P}">@Ann</span>`;
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: `a ${chip} b`, indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const el = ed.txt(a);
		const all = async (): Promise<void> => {
			await focusAt(user, el, 0);
			document.getSelection()?.removeAllRanges();
			document.getSelection()?.addRange(rangeOf(el, 0, (el.textContent ?? '').length));
			await tick();
		};
		await all();
		document.execCommand('bold'); // Ctrl+B is the browser's own
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toContain('<b>'));
		expect(ed.model.block(a)?.html).toContain(chip);
		await all();
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		await user.click(btn('color'));
		pickRow(m.color_red());
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toContain('data-color="red"'));
		const html = ed.model.block(a)?.html ?? '';
		expect(html).toContain(chip);
		expect(html.replace(/<[^>]+>/g, '')).toBe('a @Ann b');
	});

	it('Turn into → Heading 1 turns the block into an h1 with its text; one undo takes it back', async () => {
		// Mutation caught: the turn recorded no step of its own, the text lost in the conversion, or
		// the menu's row running the wrong kind.
		const { ed, user } = await selectBc();
		await user.click(btn('turn'));
		pickRow(m.slash_h1());
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['h1', 'abcd', 0]]));
		ed.undo.undo();
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]);
	});

	it('the Highlight button is pressed with the selection inside a <mark>', async () => {
		// Mutation caught: `insideTag` reading the wrong element or the mark gate always false — the
		// button would stand unpressed over highlighted text.
		let p = '';
		const ed = setup((model) => {
			[p] = model.insert({}, [{ type: 'p', html: 'a<mark>bc</mark>d', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(p), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		expect(fmtbar()?.querySelector('[data-fmt="highlight"]')?.getAttribute('aria-pressed')).toBe('true');
		expect(fmtbar()?.querySelector('[data-fmt="bold"]')?.getAttribute('aria-pressed')).toBe('false');
	});

	it('the bar follows its words as the page scrolls, and hides while they stand out of view', async () => {
		// Mutation caught: the bar recomputing only on `selectionchange` (left standing where the words were before the
		// scroll), or standing over words scrolled out of the editor's view.
		cleanups.push(room());
		await selectBc();
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		window.scrollBy(0, 100);
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		window.scrollBy(0, 600); // the words above the viewport's top
		await vi.waitFor(() => expect(fmtbar()).toBeNull());
		window.scrollTo(0, 0);
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
	});

	it('the bar follows its words when the window changes size or a peer’s edit moves them', async () => {
		// Mutation caught: no `resize` listener, or no watch over the blocks (a peer's block put in above leaving the bar
		// over the line the words stood on before).
		cleanups.push(room());
		const { ed, a } = await selectBc();
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		ed.container.style.paddingTop = '60px';
		cleanups.push(() => ed.container.style.removeProperty('padding-top'));
		window.dispatchEvent(new Event('resize'));
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).insert({ before: a }, [{ type: 'p', html: 'from a peer', indent: 0 }]);
		const before = selRect().top;
		syncInto(peer, ed.doc);
		await vi.waitFor(() => expect(selRect().top).toBeGreaterThan(before));
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		peer.destroy();
	});

	it("the bar stays over its words while a peer types elsewhere in the same block", async () => {
		// Mutation caught: the redraw after a peer's change leaving a caret instead of the selection (the bar goes, and
		// the next format touches nothing).
		const { ed, a } = await selectBc();
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		const words = document.getSelection()?.toString();
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(a, (ed.model.block(a)?.html ?? '') + ' from a peer');
		syncInto(peer, ed.doc);
		await new Promise((resolve) => setTimeout(resolve, 100)); // the bar closes a moment after its selection goes
		expect(document.getSelection()?.toString()).toBe(words);
		expect(fmtbar()).not.toBeNull();
		peer.destroy();
	});

	it('a bar shown over fresh words is never seen at the place it stood before', async () => {
		// Mutation caught: the bar painted with the last selection's `left` / `top` before `place` measured it (one
		// frame at the old spot), instead of laid out unseen until placed over the new words.
		cleanups.push(room());
		let a = '';
		let b = '';
		const ed = setup((model) => {
			[a, b] = model.insert({}, [
				{ type: 'p', html: 'abcd', indent: 0 },
				{ type: 'p', html: 'one two three four five six', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		const old = (fmtbar() as HTMLElement).getAttribute('style') ?? '';
		await user.keyboard('{ArrowLeft}');
		await vi.waitFor(() => expect(fmtbar()).toBeNull());
		const records: MutationRecord[] = [];
		const watch = new MutationObserver((list) => records.push(...list));
		watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'], attributeOldValue: true });
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(rangeOf(ed.txt(b), 14, 27));
		await vi.waitFor(() => expect(Math.abs(gap() - 8)).toBeLessThan(1));
		records.push(...watch.takeRecords());
		watch.disconnect();
		const shown = fmtbar() as HTMLElement;
		const first = records.find((one) => one.type === 'attributes' && one.target === shown);
		const inserted = first?.oldValue ?? shown.getAttribute('style') ?? '';
		expect(shown.getAttribute('style')).not.toBe(old); // it did move
		expect(/visibility:\s*hidden/.test(inserted) || inserted === shown.getAttribute('style'), inserted).toBe(true);
	});

	it('Escape hides the bar wherever the focus is, until the selection changes', async () => {
		// Mutation caught: only an Escape reaching a block hiding the bar (one with the focus elsewhere leaving it up), or
		// a scroll right after bringing a bar put away back.
		const { user } = await selectBc();
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await vi.waitFor(() => expect(fmtbar()).toBeNull());
		document.dispatchEvent(new Event('scroll'));
		await new Promise((done) => requestAnimationFrame(() => done(null)));
		await tick();
		expect(fmtbar()).toBeNull();
		await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
	});

	it('💬 stands over text where comments can be written', async () => {
		// Mutation caught: shown in the wrong place.
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [p, img, tbl] = model.insert({}, [
			{ type: 'p', html: 'abcd', indent: 0 },
			{ type: 'image', html: 'caption', src: PNG, indent: 0 },
			{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: 'abcd' }] }] } }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const ok = async (): Promise<{ ok: true }> => ({ ok: true });
		const ops = { create: ok, reply: ok, setBody: ok, remove: ok, setResolved: ok, createOnText: async () => ({ ok: true as const, thread: 't' }), people: async () => [] };
		const app = mount(PageEditor, {
			target: container,
			props: { model, undo, pageId: 'page-1', comments: { threads: new Map(), me: 'u-1', ops, drafts: new Map() } }
		});
		previews.push({ app, undo, doc, container });
		await tick();
		const user = userEvent.setup();
		const field = (): HTMLTextAreaElement | null => document.querySelector<HTMLTextAreaElement>('.comments-pop textarea.cm-input');
		const editable = (selector: string): HTMLElement => container.querySelector<HTMLElement>(selector) as HTMLElement;

		for (const el of [editable(`.blk[data-id="${p}"] .txt`), editable(`[data-table="${tbl}"]`)]) {
			await focusAt(user, el, 1);
			document.getSelection()?.removeAllRanges();
			document.getSelection()?.addRange(rangeOf(el, 1, 3));
			await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
			await user.click(btn('comment', container));
			await vi.waitFor(() => expect(document.activeElement).toBe(field()));
			expect(field()?.placeholder).toBe(m.comments_add());
			await vi.waitFor(() => expect(fmtbar()).toBeNull());
			await user.keyboard('{Escape}');
			await vi.waitFor(() => expect(field()).toBeNull());
		}

		const caption = editable(`.blk[data-id="${img}"] .txt`);
		await focusAt(user, caption, 1);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(rangeOf(caption, 1, 3));
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		expect(container.querySelector('.fmtbar [data-fmt="comment"]')).toBeNull();

		const { ed } = await selectBc(); // an editor shown without comments
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		expect(btn('link', ed.container)).not.toBeNull();
		expect(ed.container.querySelector('.fmtbar [data-fmt="comment"]')).toBeNull();
	});
});
