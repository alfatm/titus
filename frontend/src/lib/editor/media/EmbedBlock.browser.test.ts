/**
 * The embed block in real Chromium (see `vitest.config.ts`), D-043: a service's frame and its rights, another site's
 * frame without its own origin, the link card for an address of this install and while offline, the frame kept across
 * re-renders, the height from the shared edge, and no edge where the page cannot change. The addresses used never
 * answer (`.invalid`, or a service's frame that may load nothing): only the attributes are read. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { setup } from '../editor-test-utils';
import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';
import { SERVICE_SANDBOX, SITE_SANDBOX } from './embed-url';

afterEach(() => {
	vi.restoreAllMocks();
});

/** A page whose blocks are an `embed` shaped by `fields`, then a paragraph; the embed's id, the editor, its row. */
function embedPage(fields: Partial<NewBlock>): { ed: ReturnType<typeof setup>; id: string; p: string; blk: () => HTMLElement } {
	let id = '';
	let p = '';
	const ed = setup((model) => {
		[id = '', p = ''] = model.insert({}, [
			{ type: 'embed', indent: 0, html: '', ...fields },
			{ type: 'p', indent: 0, html: 'after' }
		]);
	});
	const blk = (): HTMLElement => {
		const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
		if (el === null) throw new Error('no embed block');
		return el;
	};
	return { ed, id, p, blk };
}

describe('the embed block', () => {
	it("a service's address is framed at its embed address with offidia's rights, its name and address under it", async () => {
		// Mutation caught: the watch page framed (refused by the service); the sandbox, `allow`, the referrer rule or
		// lazy loading left off the frame; the line under it missing.
		const { blk } = embedPage({ src: 'https://youtu.be/dQw4w9WgXcQ' });
		await tick();
		const frame = blk().querySelector('iframe');
		expect(frame?.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
		expect(frame?.getAttribute('sandbox')).toBe(SERVICE_SANDBOX);
		expect(frame?.getAttribute('allow')).toBe('fullscreen; picture-in-picture; encrypted-media; clipboard-write');
		expect(frame?.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
		expect(frame?.getAttribute('loading')).toBe('lazy');
		expect(frame?.getAttribute('title')).toBe(m.embed_title({ name: 'YouTube' }));
		expect(blk().querySelector<HTMLElement>('.md-frame')?.style.aspectRatio).toBe('16 / 9');
		const line = blk().querySelector('.md-src');
		expect(line?.textContent).toContain('YouTube');
		expect(line?.querySelector('a')?.getAttribute('href')).toBe('https://youtu.be/dQw4w9WgXcQ');
	});

	it("another site's page is framed without `allow-same-origin`", async () => {
		// Mutation caught: an arbitrary site handed its own origin in the frame — its address may redirect to this
		// install, which would then run as the app beside the editor.
		const { blk } = embedPage({ src: 'https://board.example.invalid/x' });
		await tick();
		const frame = blk().querySelector('iframe');
		expect(frame?.getAttribute('src')).toBe('https://board.example.invalid/x');
		expect(frame?.getAttribute('sandbox')).toBe(SITE_SANDBOX);
		expect(frame?.getAttribute('sandbox')?.split(' ')).not.toContain('allow-same-origin');
		expect(blk().querySelector<HTMLElement>('.md-frame')?.style.height).toBe('480px');
	});

	it('an address of this install is never framed: the link card says why', async () => {
		// Mutation caught: the install's own page framed with scripts and its own origin (the app inside the app).
		const { blk } = embedPage({ src: `${location.origin}/p/other` });
		await tick();
		expect(blk().querySelector('iframe')).toBeNull();
		const card = blk().querySelector('a.md-card');
		expect(card?.getAttribute('href')).toBe(`${location.origin}/p/other`);
		expect(card?.textContent).toContain(m.embed_card_own());
	});

	it('offline the card stands, and the frame comes when the browser is back online', async () => {
		// Mutation caught: a frame drawn offline (an empty box), or the card kept once connected.
		const online = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);
		const { blk } = embedPage({ src: 'https://board.example.invalid/x' });
		await tick();
		expect(blk().querySelector('iframe')).toBeNull();
		expect(blk().textContent).toContain(m.embed_card_offline());
		online.mockReturnValue(true);
		window.dispatchEvent(new Event('online'));
		await vi.waitFor(() => expect(blk().querySelector('iframe')).not.toBeNull());
	});

	it('an edit of the page, of its caption or of another block keeps the very same frame', async () => {
		// Mutation caught: the frame made again on a re-render (a playing video starting over at each keystroke).
		const { ed, id, p, blk } = embedPage({ src: 'https://board.example.invalid/x' });
		await tick();
		const first = blk().querySelector('iframe');
		ed.model.setText(p, 'after, typed');
		ed.model.setText(id, 'a caption');
		ed.model.set(id, { color: 'blue' });
		await tick();
		expect(blk().querySelector('iframe')).toBe(first);
		ed.model.set(id, { src: 'https://other.example.invalid/' });
		await tick();
		expect(blk().querySelector('iframe')).not.toBe(first);
	});

	it('the edge from the keyboard: ↓ one step taller from the height shown, one undo step each press', async () => {
		// Mutation caught: the embed given an edge of its own that writes on every key without a step, or none at all;
		// the step taken from a stale height rather than the one shown.
		const user = userEvent.setup();
		const { ed, id, blk } = embedPage({ src: 'https://board.example.invalid/x' });
		await tick();
		const edge = blk().querySelector<HTMLElement>('[role="separator"]');
		expect(edge?.getAttribute('aria-label')).toBe(m.embed_height());
		edge?.focus();
		await user.keyboard('{ArrowDown}');
		await vi.waitFor(() => expect(ed.model.block(id)?.height).toBe(500));
		await user.keyboard('{ArrowUp}{ArrowUp}');
		expect(ed.model.block(id)?.height).toBe(460);
		ed.undo.undo();
		expect(ed.model.block(id)?.height).toBe(480);
	});

	it('read-only, the frame shows with no edge and no tools', async () => {
		// Mutation caught: the edge or the caption tool drawn where the page cannot change (a locked page, the trash).
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [id = ''] = model.insert({}, [{ type: 'embed', indent: 0, html: '', src: 'https://board.example.invalid/x' }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			const blk = container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
			expect(blk?.querySelector('iframe')).not.toBeNull();
			expect(blk?.querySelector('[role="separator"]')).toBeNull();
			expect(blk?.querySelector('.md-tools')).toBeNull();
		} finally {
			unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});
