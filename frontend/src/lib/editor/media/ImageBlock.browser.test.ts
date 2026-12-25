/**
 * The image block in real Chromium (see `vitest.config.ts`): the states of `media/ImageBlock.svelte`
 * over the editor from `editor-test-utils.ts` — the served `src` and the unsafe one, the alignment as
 * undo steps, add and replace through the mocked picker and uploader, the broken picture, and the
 * read-only preview. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { setup } from '../editor-test-utils';
import { PageModel } from '../model/page';
import { PageUndo } from '../model/undo';
import { assetSrc } from './src';

const mocks = vi.hoisted(() => ({
	pickFile: vi.fn(),
	uploadAsset: vi.fn(),
	uploadLimit: vi.fn()
}));

vi.mock('./pick', () => ({ pickFile: mocks.pickFile }));
vi.mock('./upload', () => ({ uploadAsset: mocks.uploadAsset, uploadLimit: mocks.uploadLimit }));

/** A picture the browser loads for itself: a 1×1 png as a `data:` URL, one of the safe `src` forms. */
const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A 100×1 png as a `data:` URL: the known natural width the resize drags start from (wide enough that
 * a +40px drag stays above the 60px floor). */
const WIDE_PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAAABCAAAAAANsFRhAAAAcElEQVR4AQFlAJr/AICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDd7DIBtlYRuwAAAABJRU5ErkJggg==';

/** The pill's buttons in order: align left, centre, right, Download, Full screen, Replace, Caption. */
const pillButtons = (container: HTMLElement, id: string): NodeListOf<HTMLButtonElement> =>
	container.querySelectorAll<HTMLButtonElement>(`.blk[data-id="${id}"] .img-tools button`);

describe('ImageBlock', () => {
	it('an asset: image draws the served address with no referrer; an unsafe src says so and draws no img', () => {
		// Mutation caught: `view.src` put into the `src` attribute unfiltered — the `javascript:` src
		// would ride into the attribute, and the asset's raw `asset:` never becomes `/v1/assets/<id>`.
		// Asserted before any load can finish: the mount renders synchronously, the error event cannot
		// have arrived yet.
		const assetId = 'a'.repeat(64);
		let asset = '';
		const first = setup((model) => {
			const [id] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: assetSrc(assetId) }]);
			asset = id as string;
		});
		const img = first.container.querySelector<HTMLImageElement>(`.blk[data-id="${asset}"] img`);
		expect(img?.getAttribute('src')).toBe(`/v1/assets/${assetId}`);
		expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');

		let unsafe = '';
		const second = setup((model) => {
			const [id] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: 'javascript:alert(1)' }]);
			unsafe = id as string;
		});
		const note = second.container.querySelector<HTMLElement>(`.blk[data-id="${unsafe}"] .media-missing`);
		expect(note?.textContent).toContain(m.media_image_unreadable());
		expect(note?.textContent).toContain('javascript:alert(1)');
		expect(second.container.querySelector(`.blk[data-id="${unsafe}"] img`)).toBeNull();
	});

	it('the align buttons draw the usual three signs: the middle bar flush left, centred, flush right', async () => {
		// Mutation caught: the icons swapped back to `Align*Horizontal`'s boxes on a line (or one button given
		// another's sign), which read as distributing objects, not placing the picture.
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		const middle = (button: HTMLButtonElement | undefined): string | null | undefined =>
			button?.querySelectorAll('svg path')[1]?.getAttribute('d');
		const [left, center, right] = pillButtons(ed.container, id);
		expect(middle(left)).toBe('M15 12H3');
		expect(middle(center)).toBe('M17 12H7');
		expect(middle(right)).toBe('M21 12H9');
	});

	it('Download saves a picture without a name as `image-<8 hex>` with its type\'s extension', async () => {
		// Mutation caught: the nameless picture saved as the bare word `image`, with no hex and no extension, where
		// a nameless file takes `file-<8 hex>`.
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		const saved: string[] = [];
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			saved.push(this.download);
		});
		try {
			pillButtons(ed.container, id)[3]!.click();
		} finally {
			click.mockRestore();
		}
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatch(/^image-[0-9a-f]{8}\.png$/);
	});

	it('align right is one undo step and back, the pressed button marks the current one, and a repeat records no step', async () => {
		// Mutation caught: the align written outside `structural` — one Ctrl+Z would not bring it back;
		// a step recorded for no change — the repeat of the current align would take back the real one.
		const user = userEvent.setup();
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		const figure = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] figure`);
		expect(figure?.hasAttribute('data-align')).toBe(false); // centred by default
		const buttons = pillButtons(ed.container, id);
		expect(buttons).toHaveLength(7);
		expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true'); // centre is the current placement
		await user.click(buttons[2]! as HTMLElement);
		expect(ed.model.block(id)?.align).toBe('right');
		expect(ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] figure`)?.getAttribute('data-align')).toBe(
			'right'
		);
		expect(pillButtons(ed.container, id)[2]!.getAttribute('aria-pressed')).toBe('true');
		ed.undo.undo();
		await tick();
		expect(ed.model.block(id)?.align).toBeUndefined();
		await user.click(pillButtons(ed.container, id)[2]! as HTMLElement);
		expect(ed.model.block(id)?.align).toBe('right');
		const step = vi.spyOn(ed.undo, 'structural');
		await user.click(pillButtons(ed.container, id)[2]! as HTMLElement);
		step.mockRestore();
		expect(step).not.toHaveBeenCalled();
		expect(ed.model.block(id)?.align).toBe('right');
	});

	it('Add an image picks a file and the landed upload fills the block with the picture', async () => {
		// Mutation caught: the Add button not wired to a `fill` upload — nothing would ever pick or land.
		const user = userEvent.setup();
		mocks.pickFile.mockResolvedValue(new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' }));
		mocks.uploadAsset.mockResolvedValue({ src: PNG, size: 25, mediaType: 'image/png' });
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '' }]);
			id = img as string;
		});
		await tick();
		const add = ed.container.querySelector<HTMLButtonElement>(`.blk[data-id="${id}"] .media-add`);
		expect(add).not.toBeNull();
		await user.click(add!);
		expect(mocks.pickFile).toHaveBeenCalledWith('image/*');
		await vi.waitFor(() => expect(ed.model.block(id)?.src).toBe(PNG));
		const img = ed.container.querySelector<HTMLImageElement>(`.blk[data-id="${id}"] img`);
		expect(img?.getAttribute('src')).toBe(PNG);
	});

	it('Replace keeps the old picture while the upload runs and swaps it when the new one lands', async () => {
		// Mutation caught: the old `src` cleared before the new one lands — the block would show nothing
		// (or a broken icon) for the length of the upload.
		const user = userEvent.setup();
		let land: ((asset: { src: string; size: number; mediaType: string }) => void) | undefined;
		mocks.pickFile.mockResolvedValue(new File([new Uint8Array([2])], 'new.png', { type: 'image/png' }));
		mocks.uploadAsset.mockImplementation(
			() =>
				new Promise((resolve) => {
					land = resolve;
				})
		);
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		await user.click(pillButtons(ed.container, id)[5]! as HTMLElement);
		await vi.waitFor(() => expect(ed.container.querySelector(`.blk[data-id="${id}"] [role="status"]`)).not.toBeNull());
		expect(ed.container.querySelector<HTMLImageElement>(`.blk[data-id="${id}"] img`)?.getAttribute('src')).toBe(PNG);
		const landed = land as (asset: { src: string; size: number; mediaType: string }) => void;
		landed({ src: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', size: 1, mediaType: 'image/gif' });
		await vi.waitFor(() =>
			expect(ed.container.querySelector<HTMLImageElement>(`.blk[data-id="${id}"] img`)?.getAttribute('src')).toBe(
				'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='
			)
		);
		expect(ed.model.block(id)?.src).toBe('data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==');
	});

	it('an error on the picture says so with its src instead of leaving the broken icon', async () => {
		// Mutation caught: the error ignored — the browser's broken icon stays where the note should be.
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG, name: 'photo.png' }]);
			id = img as string;
		});
		await tick();
		const img = ed.container.querySelector<HTMLImageElement>(`.blk[data-id="${id}"] img`);
		expect(img).not.toBeNull();
		img!.dispatchEvent(new Event('error'));
		await tick();
		const note = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .media-missing`);
		expect(note?.textContent).toContain(m.media_image_broken());
		expect(note?.textContent).toContain(PNG);
		expect(ed.container.querySelector(`.blk[data-id="${id}"] img`)).toBeNull();
	});

	it('the read-only preview shows the picture with Download and Full screen, and nothing on an empty block', async () => {
		// Mutation caught: the tools drawn in the history preview — an align or Replace button in a
		// page that cannot change, or the Add button on its empty block.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [shown, empty] = model.insert({}, [
			{ type: 'image', indent: 0, html: '', src: PNG, name: 'photo.png' },
			{ type: 'image', indent: 0, html: '' }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			const emptyBlk = container.querySelector<HTMLElement>(`.blk[data-id="${empty}"]`);
			expect(emptyBlk?.querySelector('.media-add')).toBeNull();
			expect(emptyBlk?.querySelector('figure')).toBeNull();
			const shownBlk = container.querySelector<HTMLElement>(`.blk[data-id="${shown}"]`);
			expect(shownBlk?.querySelector('img')?.getAttribute('src')).toBe(PNG);
			const buttons = pillButtons(container, shown as string);
			expect(buttons).toHaveLength(2);
			expect(buttons[0]!.getAttribute('aria-label')).toBe(m.media_download());
			expect(buttons[1]!.getAttribute('aria-label')).toBe(m.media_full_screen());
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});

	it('a drag of the right handle writes the width as one undo step on release', async () => {
		// Mutation caught: nothing written at release — the drag stays a line no peer and no undo ever
		// sees; one step per move — every pixel of the drag its own Ctrl+Z.
		let id = '';
		const ed = setup((model) => {
			// left-placed: the drag grows the picture on the held side only, +40px for a +40px travel
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: WIDE_PNG, align: 'left' }]);
			id = img as string;
		});
		ed.container.style.width = '640px'; // the fixed column the drag is clamped to
		await tick();
		const frame = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .img-frame`);
		expect(frame).not.toBeNull();
		// the picture loads for itself (a data: URL); the frame takes its known natural width once it has
		await vi.waitFor(() => expect(Math.round(frame!.getBoundingClientRect().width)).toBe(100));
		const w0 = 100;
		const handle = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .img-rs.r`);
		expect(handle).not.toBeNull();
		handle!.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 300, bubbles: true }));
		await tick();
		expect(frame!.classList.contains('resizing')).toBe(true);
		expect(document.body.classList.contains('img-resizing')).toBe(true);
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 340, bubbles: true }));
		await tick();
		expect(frame!.style.width).toBe(`${w0 + 40}px`);
		expect(frame!.querySelector('.img-size')?.textContent).toBe(`${w0 + 40}px`);
		expect(ed.model.block(id)?.width).toBeUndefined(); // the model waits for the release
		window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
		await tick();
		expect(frame!.classList.contains('resizing')).toBe(false);
		expect(document.body.classList.contains('img-resizing')).toBe(false);
		expect(ed.model.block(id)?.width).toBe(w0 + 40);
		expect(frame!.style.width).toBe(`${w0 + 40}px`); // the model's width now, the same one
		ed.undo.undo();
		await tick();
		expect(ed.model.block(id)?.width).toBeUndefined();
		expect(frame!.style.width).toBe('');
	});

	it('Escape takes the drag back: nothing written, no step, the frame at its first width', async () => {
		// Mutation caught: Escape ignored — the drag written anyway, a step nobody asked for.
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: WIDE_PNG, align: 'left' }]);
			id = img as string;
		});
		ed.container.style.width = '640px'; // the fixed column the drag is clamped to
		await tick();
		const frame = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .img-frame`);
		await vi.waitFor(() => expect(Math.round(frame!.getBoundingClientRect().width)).toBe(100));
		const w0 = 100; // the picture's known natural width
		const handle = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .img-rs.r`);
		handle!.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 300, bubbles: true }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 340, bubbles: true }));
		await tick();
		expect(frame!.style.width).toBe(`${w0 + 40}px`);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		await tick();
		expect(frame!.style.width).toBe('');
		expect(frame!.classList.contains('resizing')).toBe(false);
		expect(document.body.classList.contains('img-resizing')).toBe(false);
		expect(ed.model.block(id)?.width).toBeUndefined();
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('a press and release without moving records no step', async () => {
		// Mutation caught: a no-op resize recorded — an undo step that takes back nothing.
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		expect(ed.undo.canUndo()).toBe(false); // a fresh page
		const frame = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .img-frame`);
		const handle = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .img-rs.r`);
		handle!.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 300, bubbles: true }));
		window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
		await tick();
		expect(ed.undo.canUndo()).toBe(false);
		expect(ed.model.block(id)?.width).toBeUndefined();
		expect(frame!.style.width).toBe('');
	});

	it('the read-only preview draws no resize handles', async () => {
		// Mutation caught: handles in the history preview — a page that cannot change offering a drag.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [shown] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			expect(container.querySelector(`.blk[data-id="${shown}"] .img-rs`)).toBeNull();
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});