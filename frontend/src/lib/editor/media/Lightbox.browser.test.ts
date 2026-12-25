/**
 * The full-screen picture viewer (`Lightbox.svelte`, mounted by `open-lightbox.ts`) over a real editor in
 * Chromium: opened from the pill, under `body`, closed by Escape and the ground, keyed, and split between
 * the click of a read-only picture and the double click of an editable one. Each test names in a comment
 * the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import Lightbox from './Lightbox.svelte';
import { setup } from '../editor-test-utils';
import { PageModel } from '../model/page';
import { PageUndo } from '../model/undo';

/** A picture the browser loads for itself: a 1×1 png as a `data:` URL, one of the safe `src` forms. */
const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A 100×1 png as a `data:` URL: wide enough that its middle stands clear of the frame's edge handles. */
const WIDE_PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAAABCAAAAAANsFRhAAAAcElEQVR4AQFlAJr/AICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDd7DIBtlYRuwAAAABJRU5ErkJggg==';

/** The block with the picture and the caption `cap`, as the tests shape it. */
const PICTURE = { type: 'image', indent: 0, html: 'cap', src: PNG } as const;

describe('Lightbox', () => {
	it('opens under body from the pill, shows the caption, and Escape returns the focus to the button', async () => {
		// Mutation caught: the viewer drawn inside the row (its fixed ground under the rows after it, its
		// stacking sealed by the row's `isolation`); the focus not returned (it would fall to `<body>`).
		const user = userEvent.setup();
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ ...PICTURE }]);
			id = img as string;
		});
		await tick();
		const button = ed.container.querySelector<HTMLButtonElement>(
			`.blk[data-id="${id}"] .img-tools button[aria-label="${m.media_full_screen()}"]`
		);
		expect(button).not.toBeNull();
		button!.focus(); // the pill's press keeps the caret (mousedown prevented), so the click alone focuses nothing
		await user.click(button!);
		const lb = document.body.querySelector<HTMLElement>('.lightbox');
		expect(lb).not.toBeNull();
		expect(lb!.parentElement).toBe(document.body);
		expect(ed.container.contains(lb!)).toBe(false);
		expect(document.activeElement).toBe(lb);
		expect(lb!.querySelector('.lb-cap')?.textContent).toBe('cap');
		await user.keyboard('{Escape}');
		await vi.waitFor(() => expect(document.body.querySelector('.lightbox')).toBeNull());
		expect(document.activeElement).toBe(button);
	});

	it('zooms by + to 150% and back to fit by 0, and a click on the ground closes', async () => {
		// Mutation caught: the keys not wired (+ and 0 doing nothing, the percentage standing at fit);
		// the outside click ignored (the viewer standing over the page after the click).
		const user = userEvent.setup();
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ ...PICTURE }]);
			id = img as string;
		});
		await tick();
		const button = ed.container.querySelector<HTMLButtonElement>(
			`.blk[data-id="${id}"] .img-tools button[aria-label="${m.media_full_screen()}"]`
		);
		await user.click(button!);
		const lb = document.body.querySelector<HTMLElement>('.lightbox');
		expect(lb).not.toBeNull();
		const img = lb!.querySelector('img')!;
		await vi.waitFor(() => expect(img.getBoundingClientRect().width).toBeGreaterThan(0));
		await user.keyboard('+');
		expect(lb!.querySelector('.lb-pct')?.textContent).toBe('150%');
		await user.keyboard('0');
		expect(lb!.querySelector('.lb-pct')?.textContent).toBe(m.media_fit());
		lb!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await vi.waitFor(() => expect(document.body.querySelector('.lightbox')).toBeNull());
	});

	it('stops a key from reaching the editor behind', async () => {
		// Mutation caught: keys leaking into the editor behind (an `a` typed under the viewer riding into
		// the page, a window listener answering a key the viewer never offered it).
		const user = userEvent.setup();
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ ...PICTURE }]);
			id = img as string;
		});
		await tick();
		const button = ed.container.querySelector<HTMLButtonElement>(
			`.blk[data-id="${id}"] .img-tools button[aria-label="${m.media_full_screen()}"]`
		);
		await user.click(button!);
		expect(document.body.querySelector('.lightbox')).not.toBeNull();
		const seen = vi.fn();
		window.addEventListener('keydown', seen);
		try {
			await user.keyboard('a');
		} finally {
			window.removeEventListener('keydown', seen);
		}
		expect(seen).not.toHaveBeenCalled();
		expect(ed.model.block(id)?.html).toBe('cap');
		expect(ed.undo.canUndo()).toBe(false);
		// the viewer is closed by the teardown below, with its block
	});

	it('a read-only picture opens on its click; an editable one only on its double click', async () => {
		// Mutation caught: the click/double-click split swapped (the read-only picture demanding two taps,
		// the editable one opening on a single click that means the caret).
		const user = userEvent.setup();
		let roId = '';
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [ro] = model.insert({}, [{ ...PICTURE, src: WIDE_PNG }]);
		roId = ro as string;
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			await user.click(container.querySelector<HTMLElement>(`.blk[data-id="${roId}"] img`)!);
			await vi.waitFor(() => expect(document.body.querySelector('.lightbox')).not.toBeNull());
			await user.keyboard('{Escape}');
			await vi.waitFor(() => expect(document.body.querySelector('.lightbox')).toBeNull());
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}

		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ ...PICTURE, src: WIDE_PNG }]);
			id = img as string;
		});
		await tick();
		const picture = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] img`)!;
		await user.click(picture);
		expect(document.body.querySelector('.lightbox')).toBeNull(); // a single click is the caret's
		picture.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await vi.waitFor(() => expect(document.body.querySelector('.lightbox')).not.toBeNull());
	});
});

describe('the wheel zoom', () => {
	it('two wheel steps in one tick keep the spot under the pointer over its own spot of the picture', async () => {
		// Mutation caught: a correction dropped or measured from another box than the one its own zoom started from (the
		// two steps start from the same laid-out box; the second reads the box the first one's scroll left) — the spot
		// under the pointer would drift off its place in the picture.
		const canvas = document.createElement('canvas');
		canvas.width = 800;
		canvas.height = 600;
		const app = mount(Lightbox, {
			target: document.body,
			props: { src: canvas.toDataURL('image/png'), alt: '', caption: '', name: 'p.png', onclose: () => undefined }
		});
		try {
			const lb = document.body.querySelector<HTMLElement>('.lightbox')!;
			const img = lb.querySelector('img')!;
			await vi.waitFor(() => expect(img.getBoundingClientRect().width).toBeGreaterThan(0));
			lb.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
			lb.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
			await tick();
			await tick();
			const stage = lb.querySelector<HTMLElement>('.lb-stage')!;
			const box = stage.getBoundingClientRect();
			const px = box.left + box.width * 0.3;
			const py = box.top + box.height * 0.6;
			const before = img.getBoundingClientRect();
			const fx = (px - before.left) / before.width;
			const fy = (py - before.top) / before.height;
			const wheel = (): boolean =>
				lb.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: px, clientY: py, bubbles: true, cancelable: true }));
			wheel();
			wheel();
			await tick();
			await tick();
			expect(lb.querySelector('.lb-pct')?.textContent).toBe('351%');
			const after = img.getBoundingClientRect();
			expect(Math.abs(after.left + fx * after.width - px)).toBeLessThan(2);
			expect(Math.abs(after.top + fy * after.height - py)).toBeLessThan(2);
		} finally {
			void unmount(app);
		}
	});
});
