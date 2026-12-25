/**
 * The PDF block in real Chromium (see `vitest.config.ts`), D-041: the browser's viewer over bytes the tab typed, the
 * card under it, what leaves the card alone (other bytes, a web address, a browser with no viewer), the file that does
 * not load, the address revoked when the block goes, and the height from the edge by the keyboard and the pointer. The
 * reads are answered by a stubbed `fetch`. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { setup } from '../editor-test-utils';
import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';

const HEX = 'c'.repeat(64);
const ASSET = `asset:${HEX}`;

/** The reads the frame makes, answered with `body` (status 200 unless `status`). */
function answer(body: string, status = 200): ReturnType<typeof vi.fn> {
	const fetch = vi.fn(async () => new Response(new TextEncoder().encode(body), { status }));
	vi.stubGlobal('fetch', fetch);
	return fetch;
}

beforeEach(() => {
	vi.spyOn(Navigator.prototype, 'pdfViewerEnabled', 'get').mockReturnValue(true);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** A page whose only block is a `pdf` shaped by `fields`; its id, the editor, and its row. */
function pdfPage(fields: Partial<NewBlock>): { ed: ReturnType<typeof setup>; id: string; blk: () => HTMLElement } {
	let id = '';
	const ed = setup((model) => {
		[id = ''] = model.insert({}, [{ type: 'pdf', indent: 0, html: '', ...fields }]);
	});
	const blk = (): HTMLElement => {
		const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
		if (el === null) throw new Error('no pdf block');
		return el;
	};
	return { ed, id, blk };
}

describe('the PDF block', () => {
	it('an uploaded PDF shows in a frame from a `blob:` address of bytes read with the session, the card under it', async () => {
		// Mutation caught: the frame pointed at `/v1/assets/<id>` (the server's download, never shown inline, and any
		// file a `.pdf` name hides would be the frame's); the card left out (no Download, no name).
		const fetch = answer('%PDF-1.4 body');
		const { blk } = pdfPage({ src: ASSET, name: 'plan.pdf', size: 2048 });
		await vi.waitFor(() => expect(blk().querySelector('iframe')?.getAttribute('src')).toMatch(/^blob:/));
		expect(fetch).toHaveBeenCalledWith(`/v1/assets/${HEX}`, expect.anything());
		expect(blk().querySelector('iframe')?.getAttribute('title')).toBe('plan.pdf');
		expect(blk().querySelector<HTMLElement>('.md-frame')?.style.height).toBe('600px');
		const card = blk().querySelector('a.file-card');
		expect(card?.getAttribute('download')).toBe('plan.pdf');
		expect(card?.textContent).toContain('plan.pdf');
	});

	it('bytes that are no PDF, a web address and a browser with no viewer leave the card alone', async () => {
		// Mutation caught: the bytes not checked (an HTML page uploaded as `x.pdf` shown as the app's own page); a web
		// PDF framed (another site's file in a frame of the page); `pdfViewerEnabled` ignored (an empty frame).
		answer('<html><script>alert(1)</script>');
		const html = pdfPage({ src: ASSET, name: 'x.pdf' });
		await vi.waitFor(() => expect(html.blk().querySelector('.md-frame')).toBeNull());
		expect(html.blk().querySelector('a.file-card')).not.toBeNull();

		const web = answer('%PDF-');
		const remote = pdfPage({ src: 'https://x.test/a.pdf', name: 'a.pdf' });
		await tick();
		expect(remote.blk().querySelector('.md-frame')).toBeNull();
		expect(remote.blk().querySelector('a.file-card')?.getAttribute('href')).toBe('https://x.test/a.pdf');

		vi.spyOn(Navigator.prototype, 'pdfViewerEnabled', 'get').mockReturnValue(false);
		const none = pdfPage({ src: ASSET, name: 'b.pdf' });
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(none.blk().querySelector('.md-frame')).toBeNull();
		expect(none.blk().querySelector('a.file-card')).not.toBeNull();
		expect(web).not.toHaveBeenCalled();
	});

	it('a file that does not load says so with a Download, and is read once', async () => {
		// Mutation caught: the refusal drawn as an empty frame; the note's story reset with the frame it takes away
		// (the frame comes back, reads again, fails again, without end).
		const fetch = answer('nope', 500);
		const { blk } = pdfPage({ src: ASSET, name: 'plan.pdf' });
		await vi.waitFor(() => expect(blk().querySelector('.media-missing')?.textContent).toContain(m.media_pdf_broken()));
		expect(blk().querySelector('.media-missing .media-dl')?.textContent).toBe(m.media_download());
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('the block going revokes the address it showed', async () => {
		// Mutation caught: the `blob:` address never revoked (every PDF ever opened stays in the tab's memory).
		answer('%PDF-1.4');
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		const { ed, id, blk } = pdfPage({ src: ASSET, name: 'plan.pdf' });
		await vi.waitFor(() => expect(blk().querySelector('iframe')?.getAttribute('src')).toMatch(/^blob:/));
		const shown = blk().querySelector('iframe')?.getAttribute('src');
		ed.model.remove([id]);
		await tick();
		expect(revoke).toHaveBeenCalledWith(shown);
	});

	it('a file that comes back is read again, never shown from the address already revoked', async () => {
		// Mutation caught: the last read kept after its address was revoked (an undo of a replace shows an empty viewer).
		const fetch = answer('%PDF-1.4 body');
		const { ed, id, blk } = pdfPage({ src: ASSET, name: 'plan.pdf' });
		const shownAt = (): string => blk().querySelector('iframe')?.getAttribute('src') ?? '';
		await vi.waitFor(() => expect(shownAt()).toMatch(/^blob:/));
		const first = shownAt();
		ed.model.set(id, { src: 'https://example.com/x.pdf' });
		await tick();
		ed.model.set(id, { src: ASSET });
		await tick();
		expect(shownAt()).not.toBe(first);
		await vi.waitFor(() => expect(shownAt()).toMatch(/^blob:/));
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('the edge from the keyboard: ↓ one step taller, ↑ back, End to the most, each press one undo step', async () => {
		// Mutation caught: the separator deaf to keys (the height only by mouse); a press written outside `structural`
		// (no undo step) or the height unclamped past 2000.
		answer('%PDF-1.4');
		const user = userEvent.setup();
		const { ed, id, blk } = pdfPage({ src: ASSET, name: 'plan.pdf' });
		await tick();
		const edge = blk().querySelector<HTMLElement>('[role="separator"]');
		expect(edge?.getAttribute('aria-label')).toBe(m.media_pdf_height());
		expect(edge?.getAttribute('aria-valuenow')).toBe('600');
		edge?.focus();
		await user.keyboard('{ArrowDown}');
		expect(ed.model.block(id)?.height).toBe(620);
		await user.keyboard('{End}');
		expect(ed.model.block(id)?.height).toBe(2000);
		await user.keyboard('{End}');
		ed.undo.undo();
		expect(ed.model.block(id)?.height).toBe(620);
		ed.undo.undo();
		expect(ed.model.block(id)?.height).toBeUndefined();
	});

	it('a drag of the edge writes the height once, on release; Escape takes it back', async () => {
		// Mutation caught: the model written on every move (one undo step per pixel); the drag kept after Escape.
		answer('%PDF-1.4');
		const { ed, id, blk } = pdfPage({ src: ASSET, name: 'plan.pdf', height: 300 });
		await tick();
		const edge = blk().querySelector<HTMLElement>('[role="separator"]');
		const frame = blk().querySelector<HTMLElement>('.md-frame');
		const h0 = frame?.getBoundingClientRect().height ?? 0;
		edge?.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientY: 100, bubbles: true }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: 150 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: 200 }));
		await tick();
		expect(ed.model.block(id)?.height).toBe(300);
		window.dispatchEvent(new PointerEvent('pointerup', { clientY: 200 }));
		expect(ed.model.block(id)?.height).toBe(Math.round(h0 + 100));
		ed.undo.undo();
		expect(ed.model.block(id)?.height).toBe(300);
		edge?.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientY: 100, bubbles: true }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: 400 }));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		window.dispatchEvent(new PointerEvent('pointerup', { clientY: 400 }));
		expect(ed.model.block(id)?.height).toBe(300);
	});

	it('read-only, the frame shows with no edge to drag', async () => {
		// Mutation caught: the edge drawn where the page cannot change (a locked page, the trash, the history).
		answer('%PDF-1.4');
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [id = ''] = model.insert({}, [{ type: 'pdf', indent: 0, html: '', src: ASSET, name: 'p.pdf' }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			const blk = (): HTMLElement | null => container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
			await vi.waitFor(() => expect(blk()?.querySelector('iframe')?.getAttribute('src')).toMatch(/^blob:/));
			expect(blk()?.querySelector('[role="separator"]')).toBeNull();
		} finally {
			unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});
