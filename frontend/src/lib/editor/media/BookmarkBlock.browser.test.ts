/**
 * The bookmark block in real Chromium (see `vitest.config.ts`), D-043: the card and what it falls back to, the
 * pictures shown only from uploads, an address that is no web address, *Edit bookmark* writing one undo step and
 * refusing an address that is no web address, and no tools where the page cannot change. Each test names in a comment
 * the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { setup } from '../editor-test-utils';
import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';
import { fillBookmark } from './bookmark';
import { closeBookmarkEdit } from './bookmark-edit.svelte';

const THUMB = 'asset:' + 'a'.repeat(64);
const ICON = 'asset:' + 'b'.repeat(64);

afterEach(() => {
	closeBookmarkEdit();
	vi.restoreAllMocks();
});

/** A page whose only block is a `bookmark` shaped by `fields`; its id, the editor, and its row. */
function bookmarkPage(fields: Partial<NewBlock>): { ed: ReturnType<typeof setup>; id: string; blk: () => HTMLElement } {
	let id = '';
	const ed = setup((model) => {
		[id = ''] = model.insert({}, [{ type: 'bookmark', indent: 0, html: '', ...fields }]);
	});
	const blk = (): HTMLElement => {
		const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
		if (el === null) throw new Error('no bookmark block');
		return el;
	};
	return { ed, id, blk };
}

describe('the bookmark block', () => {
	it('the card: title, description, address with the icon, the picture, opening in a new tab with no referrer', async () => {
		// Mutation caught: the card not a link, opening in this tab or sending the page's address along; the icon or the
		// picture drawn from their stored `asset:` name instead of the served address.
		const { blk } = bookmarkPage({ src: 'https://example.com/a', name: 'Example', desc: 'About it', thumb: THUMB, icon: ICON });
		await tick();
		const card = blk().querySelector('a.bm');
		expect(card?.getAttribute('href')).toBe('https://example.com/a');
		expect(card?.getAttribute('target')).toBe('_blank');
		expect(card?.getAttribute('rel')).toBe('noopener noreferrer');
		expect(card?.querySelector('.bm-title')?.textContent).toBe('Example');
		expect(card?.querySelector('.bm-desc')?.textContent).toBe('About it');
		expect(card?.querySelector('.bm-url')?.textContent).toContain('https://example.com/a');
		expect(card?.querySelector('.bm-url img')?.getAttribute('src')).toBe(`/v1/assets/${'b'.repeat(64)}`);
		expect(card?.querySelector('.bm-img img')?.getAttribute('src')).toBe(`/v1/assets/${'a'.repeat(64)}`);
	});

	it('with no title the host stands in its place, and no picture is drawn', async () => {
		// Mutation caught: an empty title line for a page the server could not read; an empty picture box.
		const { blk } = bookmarkPage({ src: 'https://www.example.com/deep/path' });
		await tick();
		expect(blk().querySelector('.bm-title')?.textContent).toBe('example.com');
		expect(blk().querySelector('.bm-img')).toBeNull();
		expect(blk().querySelector('.bm-desc')).toBeNull();
	});

	it("a peer's address that is no web address never reaches `href`: the block says so", async () => {
		// Mutation caught: a `javascript:` address put on the card's link (a click runs it on the app's origin); one hiding
		// an `<iframe>` with a web address read as that address and put there as it stands.
		for (const src of ['javascript:alert(1)', 'javascript:alert(1)//<iframe src="https://example.com/">']) {
			const { blk } = bookmarkPage({ src });
			await tick();
			expect(blk().querySelector('a')).toBeNull();
			expect(blk().textContent).toContain(m.bookmark_unreadable());
		}
	});

	it('*Edit bookmark* writes the title, the description and the address as one undo step; a wrong address stays open', async () => {
		// Mutation caught: each field written as a step of its own (Ctrl+Z taking back half an edit); an address that
		// is no web address saved; the old site's icon kept on a new address; the dialog closing on a refusal.
		const preview = vi.spyOn(api.linksservice.preview, 'call').mockRejectedValue(new Error('refused'));
		const user = userEvent.setup();
		const { ed, id, blk } = bookmarkPage({ src: 'https://example.com/a', name: 'Old', icon: ICON });
		await tick();
		blk().querySelector<HTMLButtonElement>(`button[aria-label="${m.bookmark_edit()}"]`)?.click();
		await expect.poll(() => document.querySelector('.bm-edit') !== null).toBe(true);
		const dialog = document.querySelector('.bm-edit') as HTMLElement;
		const field = (name: string): HTMLInputElement | HTMLTextAreaElement =>
			dialog.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLTextAreaElement;
		await user.clear(field('bm-address'));
		await user.type(field('bm-address'), 'nowhere');
		await user.click(dialog.querySelector('button.save') as HTMLElement);
		expect(dialog.textContent).toContain(m.bookmark_address_invalid());
		expect(ed.model.block(id)?.src).toBe('https://example.com/a');
		await user.clear(field('bm-address'));
		await user.type(field('bm-address'), 'https://example.org/b');
		await user.clear(field('bm-title'));
		await user.type(field('bm-title'), 'New');
		await user.type(field('bm-desc'), 'Said');
		await user.click(dialog.querySelector('button.save') as HTMLElement);
		await expect.poll(() => document.querySelector('.bm-edit') === null).toBe(true);
		expect(ed.model.block(id)).toMatchObject({ src: 'https://example.org/b', name: 'New', desc: 'Said' });
		expect(ed.model.block(id)?.icon).toBeUndefined();
		expect(preview).toHaveBeenCalledWith({ url: 'https://example.org/b' });
		ed.undo.undo();
		expect(ed.model.block(id)).toMatchObject({ src: 'https://example.com/a', name: 'Old', icon: ICON });
	});

	it('*Edit bookmark* writes only what was changed in it: a title that arrived meanwhile stays', async () => {
		// Mutation caught: every field written as the dialog opened with it, erasing what the preview or another person
		// filled while it stood open.
		const user = userEvent.setup();
		const { ed, id, blk } = bookmarkPage({ src: 'https://example.com/a' });
		await tick();
		blk().querySelector<HTMLButtonElement>(`button[aria-label="${m.bookmark_edit()}"]`)?.click();
		await expect.poll(() => document.querySelector('.bm-edit') !== null).toBe(true);
		ed.model.fillPreview(id, 'https://example.com/a', { name: 'Read', thumb: THUMB });
		const dialog = document.querySelector('.bm-edit') as HTMLElement;
		await user.type(dialog.querySelector('[name="bm-desc"]') as HTMLElement, 'Said');
		await user.click(dialog.querySelector('button.save') as HTMLElement);
		await expect.poll(() => document.querySelector('.bm-edit') === null).toBe(true);
		expect(ed.model.block(id)).toMatchObject({ name: 'Read', desc: 'Said', thumb: THUMB });
	});

	it('a preview that answered while the bookmark was gone is asked again once it is back, and only once', async () => {
		// Mutation caught: the answer dropped for good (the card stays the address alone until *Refresh*); the preview
		// asked at every return of the card, not once.
		let answer: (value: { title: string }) => void = () => undefined;
		const preview = vi
			.spyOn(api.linksservice.preview, 'call')
			.mockImplementation(() => new Promise((resolve) => (answer = resolve as typeof answer)) as never);
		const { ed, id, blk } = bookmarkPage({ src: 'https://example.com/' });
		await tick();
		const asked = fillBookmark(ed.model, id);
		ed.undo.structural(null, () => ed.model.remove([id]));
		answer({ title: 'Lost on the way' });
		await asked;
		expect(ed.model.block(id)).toBeUndefined();
		ed.undo.undo();
		await expect.poll(() => preview.mock.calls.length).toBe(2);
		answer({ title: 'Example' });
		await expect.poll(() => ed.model.block(id)?.name).toBe('Example');
		await expect.poll(() => blk().textContent).toContain('Example');
		ed.undo.structural(null, () => ed.model.remove([id]));
		ed.undo.undo();
		await expect.poll(() => blk().textContent).toContain('Example');
		expect(preview.mock.calls.length).toBe(2);
	});

	it('read-only, the card stands with no tools', async () => {
		// Mutation caught: *Edit* or *Caption* drawn where the page cannot change (a locked page, the trash, the history).
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [id = ''] = model.insert({}, [{ type: 'bookmark', indent: 0, html: '', src: 'https://example.com/' }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			const blk = container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
			expect(blk?.querySelector('a.bm')).not.toBeNull();
			expect(blk?.querySelector('.md-tools')).toBeNull();
		} finally {
			unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});
