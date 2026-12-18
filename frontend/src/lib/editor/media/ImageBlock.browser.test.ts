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

/** The pill's buttons in order: align left, centre, right, Download, Replace. */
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
		expect(buttons).toHaveLength(5);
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
		await user.click(pillButtons(ed.container, id)[4]! as HTMLElement);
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

	it('the read-only preview shows the picture with Download only, and nothing on an empty block', async () => {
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
			expect(buttons).toHaveLength(1);
			expect(buttons[0]!.getAttribute('aria-label')).toBe(m.media_download());
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});