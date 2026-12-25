/**
 * Links in real Chromium: the bar's address field over a selection or a caret inside a link
 * (`format-bar.svelte.ts`'s `startLink`, `link.ts`'s `applyLink`), the card under a clicked link
 * (`LinkCard.svelte`), and the ways a link opens (`link.ts`'s `openHref`). Each test names the
 * mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';

import PageEditor from './PageEditor.svelte';
import { takeBlockJump } from './block-jump.svelte';
import { unnestLink } from './link';
import { sanitizeInline } from './model/sanitize';
import { focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

// A page mention opens through `goto`; the spy stands in for the router.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

// A refused address answers with the toast: the queue stands in as a spy, as in
// `keys-chords.browser.test.ts`; the real module still backs every other export.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

/** The bar's address field, null while it does not stand. */
function linkInput(): HTMLInputElement | null {
	return document.querySelector<HTMLInputElement>('.fmtbar input');
}

/** The link card, null while it hides. */
function card(): HTMLElement | null {
	return document.querySelector<HTMLElement>('[data-card="link"]');
}

/** The card's button named by its `data-link`; throws when the card does not stand. */
function cardBtn(name: string): HTMLElement {
	const el = card()?.querySelector<HTMLElement>(`[data-link="${name}"]`);
	if (el === undefined || el === null) throw new Error(`no ${name} button on the link card`);
	return el;
}

/** `abcd` with `bc` a link, in a fresh page; returns the editor and the block id. */
function linkPage(href = 'https://example.com'): { ed: Editor; a: string } {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html: `a<a href="${href}">bc</a>d`, indent: 0 }]);
	});
	return { ed, a };
}

/** A click on `el` with `init`'s button and keys, dispatched as the browser would; the event, to read its default. */
function clickOn(el: Element, init: MouseEventInit): MouseEvent {
	const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
	el.dispatchEvent(event);
	return event;
}

/** A read-only editor over one `p` (the history preview's shape). */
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

let openSpy: ReturnType<typeof vi.spyOn> | null = null;
afterEach(() => {
	openSpy?.mockRestore();
	openSpy = null;
	vi.clearAllMocks();
	while (previews.length > 0) {
		const e = previews.pop() as (typeof previews)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('links', () => {
	it('Ctrl+K over a selected word opens the field; an address and Enter wrap the word, one undo step', async () => {
		// Mutation caught: the Ctrl+K branch not standing the field (nothing to type into), the wrap
		// recording no step of its own or two (one Ctrl+Z would not leave `abcd`), or the address
		// never reaching the model's html.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.type(linkInput() as HTMLInputElement, 'https://example.com{Enter}');
		await vi.waitFor(() =>
			expect(ed.model.block(a)?.html).toBe('a<a href="https://example.com">bc</a>d')
		);
		ed.undo.undo();
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('abcd'));
		expect(ed.undo.canUndo()).toBe(false); // the wrap was the one step
	});

	it('a javascript: address is refused: no <a>, the word, and the field stays open', async () => {
		// Mutation caught: `safeHref` bypassed (the link would stand), the refusal answering without
		// the word, or the field being put down on a refused address.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.type(linkInput() as HTMLInputElement, 'javascript:alert(1){Enter}');
		await vi.waitFor(() => expect(toastSpy).toHaveBeenCalledWith(m.link_unsafe()));
		expect(ed.model.block(a)?.html).toBe('abcd');
		expect(ed.txt(a).querySelector('a')).toBeNull();
		expect(linkInput()).not.toBeNull();
	});

	it('Ctrl+K inside a link prefills its href; an empty field and Enter removes the link, text kept', async () => {
		// Mutation caught: the prefill dropped (the old address lost), the empty address wrapping an
		// empty link instead of removing (or taking a character with the link).
		const { ed, a } = linkPage('https://old.example');
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2); // the caret inside the link's `bc`
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		expect((linkInput() as HTMLInputElement).value).toBe('https://old.example');
		await user.clear(linkInput() as HTMLInputElement);
		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('abcd'));
		expect(linkInput()).toBeNull();
	});

	it('a link over words partly in another link covers exactly them; the old one keeps the rest, one undo step', async () => {
		// Mutation caught: the new `<a>` left inside the old one (a nested link the sanitiser cuts, losing the address of
		// the words after it); the remnants not keeping the old address; a remnant with no characters left standing;
		// the split recorded as a step of its own (one Ctrl+Z would not give the old link back).
		const old = 'https://old.example';
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: `a<a href="${old}">bcde</a>f`, indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2); // `cd`, inside the link
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.clear(linkInput() as HTMLInputElement);
		await user.type(linkInput() as HTMLInputElement, 'https://new.example{Enter}');
		await vi.waitFor(() =>
			expect(ed.model.block(a)?.html).toBe(
				`a<a href="${old}">b</a><a href="https://new.example">cd</a><a href="${old}">e</a>f`
			)
		);
		expect(ed.txt(a).querySelector('a a')).toBeNull();
		ed.undo.undo();
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe(`a<a href="${old}">bcde</a>f`));
		expect(ed.undo.canUndo()).toBe(false); // the split and the wrap were the one step
		// from the link's own start: no empty remnant before the new link
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.clear(linkInput() as HTMLInputElement);
		await user.type(linkInput() as HTMLInputElement, 'https://new.example{Enter}');
		await vi.waitFor(() =>
			expect(ed.model.block(a)?.html).toBe(`a<a href="https://new.example">bc</a><a href="${old}">de</a>f`)
		);
	});

	it('a press outside the standing link field puts it down; the address typed there is dropped', async () => {
		// Mutation caught: the outside press left unheard (the field standing over a selection gone elsewhere), or the
		// press applying the typed address instead of dropping it as Escape does.
		let a = '';
		let b = '';
		const ed = setup((model) => {
			[a, b] = model.insert({}, [
				{ type: 'p', html: 'abcd', indent: 0 },
				{ type: 'p', html: 'other', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		await user.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(linkInput()).not.toBeNull());
		await user.type(linkInput() as HTMLInputElement, 'https://example.com');
		await user.click(ed.txt(b));
		await vi.waitFor(() => expect(linkInput()).toBeNull());
		expect(ed.model.block(a)?.html).toBe('abcd');
	});

	it('a plain click on a link shows the card with its address; Escape hides it; Remove unwraps it', async () => {
		// Mutation caught: the card never standing on a plain click (nothing to open the link from),
		// Escape leaving it standing, or *Remove* deleting the characters instead of unwrapping.
		const { ed, a } = linkPage();
		const user = userEvent.setup();
		await tick();
		const link = ed.txt(a).querySelector('a') as HTMLElement;
		await user.click(link);
		await vi.waitFor(() => expect(card()).not.toBeNull());
		expect(card()?.textContent).toContain('https://example.com');
		await user.keyboard('{Escape}');
		await vi.waitFor(() => expect(card()).toBeNull());
		await user.click(link);
		await vi.waitFor(() => expect(card()).not.toBeNull());
		await user.click(cardBtn('remove'));
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('abcd'));
		expect(card()).toBeNull();
	});

	it('the card\'s Edit over a link in a table cell changes its address in that cell', async () => {
		// Mutation caught: *Edit* selecting anything but the link's characters, or its field writing the table block's own
		// text instead of the cell (the new address lost, the old one kept).
		let t = '';
		const ed = setup((model) => {
			[t] = model.insert({}, [{
				type: 'table', indent: 0,
				table: { cols: [{}], rows: [{ cells: [{ html: 'a<a href="https://old.example">bc</a>d' }] }] }
			}]);
		});
		const user = userEvent.setup();
		await tick();
		const view = ed.model.block(t)?.table;
		const [row, col] = [view?.rows[0].id ?? '', view?.cols[0].id ?? ''];
		const cell = ed.container.querySelector<HTMLElement>(`[data-edit="${t}:${row}:${col}"]`) as HTMLElement;
		await user.click(cell.querySelector('a') as HTMLElement);
		await vi.waitFor(() => expect(card()).not.toBeNull());
		await user.click(cardBtn('edit'));
		await vi.waitFor(() => expect(linkInput()?.value).toBe('https://old.example'));
		await user.clear(linkInput() as HTMLInputElement);
		await user.type(linkInput() as HTMLInputElement, 'https://new.example{Enter}');
		await vi.waitFor(() => expect(ed.model.cell(t, row, col)).toBe('a<a href="https://new.example">bc</a>d'));
		expect(ed.model.block(t)?.html ?? '').toBe('');
	});

	it('Ctrl+click opens with window.open and no card, a page mention too', async () => {
		// Mutation caught: the Ctrl branch showing the card instead of opening, the mention opened in
		// this tab instead of a new one, or the default navigation not prevented.
		openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const { ed, a } = linkPage();
		const user = userEvent.setup();
		await tick();
		await user.keyboard('{Control>}');
		await user.click(ed.txt(a).querySelector('a') as HTMLElement);		await user.keyboard('{/Control}');
		await tick();
		expect(openSpy).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
		expect(card()).toBeNull();

		const mention = linkPage('#p/p-9');
		const mentionUser = userEvent.setup();
		await tick();
		await mentionUser.keyboard('{Control>}');
		await mentionUser.click(mention.ed.txt(mention.a).querySelector('a') as HTMLElement);
		await mentionUser.keyboard('{/Control}');
		await tick();
		expect(openSpy).toHaveBeenLastCalledWith('/p/p-9', '_blank', 'noopener');
		expect(gotoStub).not.toHaveBeenCalled();
		expect(card()).toBeNull();
		expect(mention.ed.model.block(mention.a)?.html).toBe('a<a href="#p/p-9">bc</a>d');
	});

	it('a middle click or a Shift+click on a link stands no card', async () => {
		// Mutation caught: the button left unchecked (a middle click, the browser's open-in-new-tab, standing the card),
		// or the Shift branch standing it (a selection being extended).
		const { ed, a } = linkPage();
		await tick();
		const link = ed.txt(a).querySelector('a') as HTMLElement;
		clickOn(link, { button: 1 });
		await tick();
		expect(card()).toBeNull();
		clickOn(link, { button: 0, shiftKey: true });
		await tick();
		expect(card()).toBeNull();
		await userEvent.setup().click(link); // a plain click still stands it
		await vi.waitFor(() => expect(card()).not.toBeNull());
	});

	it('the card goes the moment a peer takes its link out', async () => {
		// Mutation caught: the card noticing a gone link only at the next selection change or click (left standing over
		// nothing, its Remove acting on a node out of the document).
		const { ed, a } = linkPage();
		const user = userEvent.setup();
		await tick();
		await user.click(ed.txt(a).querySelector('a') as HTMLElement);
		await vi.waitFor(() => expect(card()).not.toBeNull());
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(a, 'abcd');
		syncInto(peer, ed.doc);
		await vi.waitFor(() => expect(ed.txt(a).querySelector('a')).toBeNull());
		await tick();
		expect(card()).toBeNull();
		peer.destroy();
	});

	it('an address in the mention shape naming no page goes nowhere and says so', async () => {
		// Mutation caught: `#p/` sent to `goto('/p/')`, or a block address whose block is no id sent to
		// `/p/<page>/b/<block>` (no route); the click saying nothing; a Ctrl+click on a mention taking this tab away.
		openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const page = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const { ed, a } = linkPage('#p/');
		await tick();
		clickOn(ed.txt(a).querySelector('a') as HTMLElement, { button: 0, ctrlKey: true });
		expect(toastSpy).toHaveBeenCalledWith(m.mention_missing());
		const block = linkPage(`#p/${page}/b/${'x'.repeat(65)}`);
		await tick();
		clickOn(block.ed.txt(block.a).querySelector('a') as HTMLElement, { button: 0, ctrlKey: true });
		expect(toastSpy).toHaveBeenCalledWith(m.block_mention_missing());
		expect(gotoStub).not.toHaveBeenCalled();
		const fine = linkPage(`#p/${page}`); // a mention still goes, a Ctrl+click to a new tab
		await tick();
		clickOn(fine.ed.txt(fine.a).querySelector('a') as HTMLElement, { button: 0, ctrlKey: true });
		expect(openSpy).toHaveBeenLastCalledWith(`/p/${page}`, '_blank', 'noopener');
		const there = linkPage(`#p/${page}/b/b-1`);
		await tick();
		clickOn(there.ed.txt(there.a).querySelector('a') as HTMLElement, { button: 0, ctrlKey: true });
		expect(openSpy).toHaveBeenLastCalledWith(`/p/${page}#b-1`, '_blank', 'noopener');
		expect(takeBlockJump(page)).toBeNull();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('a plain click in a read-only editor opens the link at once', async () => {
		// Mutation caught: the read-only branch left out (the click would do nothing, or navigate the
		// preview itself), or the card mounting over a preview.
		openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const txt = mountReadonly('a<a href="https://example.com">bc</a>d');
		const user = userEvent.setup();
		await tick();
		await user.click(txt.querySelector('a') as HTMLElement);
		expect(openSpy).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
		expect(card()).toBeNull();
	});

	it("a web address of this workspace's page or block opens in this tab; Ctrl+click puts it in a new one", async () => {
		// Mutation caught: the own-origin rule left out (the page would open in a new tab, as before), the block's
		// jump not asked (the same address twice would not scroll), the Ctrl+click not asking for a new tab, or another
		// path or another origin taken for a page of this workspace.
		openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const page = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const pageUrl = `${location.origin}/p/${page}`;
		const plain = mountReadonly(`a<a href="${pageUrl}">bc</a>d`);
		const user = userEvent.setup();
		await tick();
		await user.click(plain.querySelector('a') as HTMLElement);
		expect(gotoStub).toHaveBeenCalledWith(`/p/${page}`);
		expect(openSpy).not.toHaveBeenCalled();

		const block = mountReadonly(`a<a href="${pageUrl}#b-1">bc</a>d`);
		await tick();
		await user.click(block.querySelector('a') as HTMLElement);
		expect(gotoStub).toHaveBeenCalledWith(`/p/${page}#b-1`);
		expect(takeBlockJump(page)?.blockId).toBe('b-1');
		expect(openSpy).not.toHaveBeenCalled();

		const { ed, a } = linkPage(pageUrl);
		await tick();
		gotoStub.mockClear();
		clickOn(ed.txt(a).querySelector('a') as HTMLElement, { button: 0, ctrlKey: true });
		expect(openSpy).toHaveBeenCalledWith(pageUrl, '_blank', 'noopener,noreferrer');
		expect(gotoStub).not.toHaveBeenCalled();

		openSpy.mockClear();
		for (const other of [`${location.origin}/s/${page}`, `${location.origin}/p/${page}/x`, `https://example.com/p/${page}`]) {
			const elsewhere = mountReadonly(`a<a href="${other}">bc</a>d`);
			await tick();
			await user.click(elsewhere.querySelector('a') as HTMLElement);
			expect(openSpy).toHaveBeenLastCalledWith(other, '_blank', 'noopener,noreferrer');
		}
		expect(gotoStub).not.toHaveBeenCalled();
	});
});

describe('a link split around a run', () => {
	it('leaves no emptied formatting in a piece that kept other characters, and the sanitiser drops one too', () => {
		// Mutation caught: the split's emptied `<b></b>` / `<i></i>` left in the piece before the run (it stands in
		// the live text until the next store); a piece of nothing but shells kept; a `<br>` taken for a shell. The
		// sanitiser's own handling is pinned beside it: a stored shell goes, a break inside one stays.
		const href = 'https://e.x/';
		const split = (html: string, word: string): string => {
			const el = document.createElement('div');
			el.innerHTML = html;
			const run = [...el.querySelectorAll('*')].flatMap((one) => [...one.childNodes]).find((n) => n.textContent === word);
			if (run === undefined) throw new Error(`no ${word}`);
			unnestLink(el, run);
			return el.innerHTML;
		};
		expect(split(`<a href="${href}">ab<b>c</b>de</a>`, 'c')).toBe(`<a href="${href}">ab</a><b>c</b><a href="${href}">de</a>`);
		expect(split(`<a href="${href}">ab<i><b>c</b></i></a>`, 'c')).toBe(`<a href="${href}">ab</a><i><b>c</b></i>`);
		expect(split(`<a href="${href}">a<br><b>c</b></a>`, 'c')).toBe(`<a href="${href}">a<br></a><b>c</b>`);
		expect(sanitizeInline(`<a href="${href}">ab<b></b></a>c`)).toBe(`<a href="${href}">ab</a>c`);
		expect(sanitizeInline(`<a href="${href}">ab<b><br></b></a>`)).toBe(`<a href="${href}">ab<b><br></b></a>`);
	});
});
