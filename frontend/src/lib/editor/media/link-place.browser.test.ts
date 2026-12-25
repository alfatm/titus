/**
 * One bare web address pasted into a text, in real Chromium (see `vitest.config.ts`), D-043: it lands as a link and a
 * menu offers *Keep as a link*, *Bookmark*, *Embed*, and *Video* / *Audio* for an address of such a file; a pick
 * replaces the link in one undo step while it stands, and a bookmark is then filled from the server outside undo. An
 * address of this install, a paste over selected words and an address with words around it keep the plain paste;
 * typing on closes the menu. The server's preview is a spy. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { tick } from 'svelte';

import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import { closeMenu, menuKeydown, menuState, pickRow } from '#lib/ui/menu-state.svelte';
import { focusAt, setup, shape } from '../editor-test-utils';
import { setCaret } from '../caret';

afterEach(() => {
	closeMenu();
	vi.restoreAllMocks();
});

/** A `paste` of plain `text`, with `html` beside it when given. */
function pasteOf(text: string, html = ''): ClipboardEvent {
	const dt = new DataTransfer();
	dt.setData('text/plain', text);
	if (html !== '') dt.setData('text/html', html);
	return new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
}

/** The row labels of the menu shown last. */
const labels = (): string[] => menuState.entries.flatMap((e) => ('label' in e ? [e.label] : []));

/** A page with one paragraph of `html`, the caret at `at`. */
async function para(html: string, at: number): Promise<{ ed: ReturnType<typeof setup>; a: string; user: ReturnType<typeof userEvent.setup> }> {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html, indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	await focusAt(user, ed.txt(a), at);
	return { ed, a, user };
}

describe('a pasted web address', () => {
	it('lands as a link, and the menu offers keeping it, a bookmark and an embed; Enter keeps the link', async () => {
		// Mutation caught: the address pasted as plain text (no link), the menu not offered, or Enter picking anything
		// but *Keep as a link*.
		const { ed, a } = await para('', 0);
		const generation = menuState.generation;
		const event = pasteOf('https://example.com/page');
		ed.txt(a).dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('<a href="https://example.com/page">https://example.com/page</a>'));
		expect(menuState.generation).toBe(generation + 1);
		expect(labels()).toEqual([m.link_keep(), m.link_as_bookmark(), m.link_as_embed()]);
		menuKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
		await tick();
		expect(shape(ed.model)).toEqual([['p', '<a href="https://example.com/page">https://example.com/page</a>', 0]]);
	});

	it('*Bookmark* turns the paragraph into a bookmark of the address in one step, then fills it from the server', async () => {
		// Mutation caught: the link left beside the card (the text not cut); the cut and the bookmark as two steps; the
		// server's answer written as an undo step, or not asked at all.
		const preview = vi.spyOn(api.linksservice.preview, 'call').mockResolvedValue({ url: 'https://example.com/page', title: 'Example' });
		const { ed, a } = await para('', 0);
		ed.txt(a).dispatchEvent(pasteOf('https://example.com/page'));
		await vi.waitFor(() => expect(labels()).toContain(m.link_as_bookmark()));
		pickRow(1);
		await vi.waitFor(() => expect(ed.model.block(a)).toMatchObject({ type: 'bookmark', src: 'https://example.com/page' }));
		expect(preview).toHaveBeenCalledWith({ url: 'https://example.com/page' });
		await vi.waitFor(() => expect(ed.model.block(a)?.name).toBe('Example'));
		ed.undo.undo();
		expect(ed.model.block(a)?.type).toBe('p');
		expect(ed.model.block(a)?.html).toBe('<a href="https://example.com/page">https://example.com/page</a>');
	});

	it('in a written paragraph *Embed* cuts the link and puts the embed after it; an address of a video offers *Video*', async () => {
		// Mutation caught: a written paragraph converted (its words hidden); the file rows offered for any address, or
		// never.
		vi.spyOn(api.linksservice.preview, 'call').mockRejectedValue(new Error('refused'));
		const { ed, a } = await para('see ', 4);
		ed.txt(a).dispatchEvent(pasteOf('https://youtu.be/dQw4w9WgXcQ'));
		await vi.waitFor(() => expect(labels()).toContain(m.link_as_embed()));
		expect(labels()).not.toContain(m.slash_video());
		pickRow(2);
		await vi.waitFor(() => expect(shape(ed.model).map(([type]) => type)).toEqual(['p', 'embed', 'p']));
		expect(ed.model.blocks()[0]?.html).toBe('see ');
		expect(ed.model.blocks()[1]?.src).toBe('https://youtu.be/dQw4w9WgXcQ');

		const second = await para('', 0);
		second.ed.txt(second.a).dispatchEvent(pasteOf('https://cdn.example.com/talks/intro.mp4'));
		await vi.waitFor(() => expect(labels()).toContain(m.slash_video()));
		pickRow(3);
		await vi.waitFor(() =>
			expect(second.ed.model.block(second.a)).toMatchObject({ type: 'video', src: 'https://cdn.example.com/talks/intro.mp4', name: 'intro.mp4' })
		);
	});

	it('typing on closes the menu and the link stays', async () => {
		// Mutation caught: the menu left open while the member types (the next Enter would pick a row).
		const { ed, a, user } = await para('', 0);
		ed.txt(a).dispatchEvent(pasteOf('https://example.com/'));
		await vi.waitFor(() => expect(labels()).toContain(m.link_keep()));
		const closes = menuState.closes;
		await user.keyboard('x');
		await vi.waitFor(() => expect(menuState.closes).toBeGreaterThan(closes));
		expect(ed.model.block(a)?.type).toBe('p');
	});

	it('an address of this install, one pasted over selected words, and words around an address keep the plain paste', async () => {
		// Mutation caught: the app's own pages offered as embeds, selected words replaced by a link, or a sentence
		// with an address in it taken for an address.
		const own = await para('', 0);
		const mine = pasteOf(`${location.origin}/p/abc`);
		own.ed.txt(own.a).dispatchEvent(mine);
		expect(mine.defaultPrevented).toBe(false);

		const sel = await para('words', 0);
		const range = document.createRange();
		range.selectNodeContents(sel.ed.txt(sel.a));
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		const over = pasteOf('https://example.com/');
		sel.ed.txt(sel.a).dispatchEvent(over);
		expect(over.defaultPrevented).toBe(false);

		const said = await para('', 0);
		setCaret(said.ed.txt(said.a), 0);
		const sentence = pasteOf('read https://example.com/ now');
		said.ed.txt(said.a).dispatchEvent(sentence);
		expect(sentence.defaultPrevented).toBe(false);
		// a link whose words are not its address is the page's HTML paste, as before: no menu
		const generation = menuState.generation;
		said.ed.txt(said.a).dispatchEvent(pasteOf('https://example.com/', '<a href="https://example.com/">Example site</a>'));
		await tick();
		expect(menuState.generation).toBe(generation);
		expect(said.ed.model.block(said.a)?.html).toBe('<a href="https://example.com/">Example site</a>');
	});
});
