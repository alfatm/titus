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
import { focusAt, setup } from './editor-test-utils';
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

	it('Ctrl+click opens with window.open and no card; a page mention goes to goto, no card', async () => {
		// Mutation caught: the Ctrl branch showing the card instead of opening, the mention routed to
		// a new tab instead of this one, or the default navigation not prevented.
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
		expect(gotoStub).toHaveBeenCalledWith('/p/p-9');
		expect(card()).toBeNull();
		expect(mention.ed.model.block(mention.a)?.html).toBe('a<a href="#p/p-9">bc</a>d');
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
});
