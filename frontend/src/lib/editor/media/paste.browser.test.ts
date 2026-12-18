/**
 * The Chromium project (see `vitest.config.ts`): pasting files into a block — a copied picture goes in as
 * blocks after the one it lands in, or takes an empty paragraph's place; the upload starts there in `fill`
 * and fills the block when the asset lands. A paste that also carries plain text is left to the browser.
 * `./upload` is mocked, its answer held on a gate the test opens. Each test names in a comment the
 * mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import { focusAt, setup, shape } from '../editor-test-utils';
import { uploads } from './uploads.svelte';
import type { UploadedAsset } from './upload';

const MOCK_SRC = 'asset:' + 'f'.repeat(64);

const uploadMocks = vi.hoisted(() => ({
	asset: vi.fn(),
	limit: vi.fn(async () => 10_485_760)
}));
vi.mock('./upload', () => ({ uploadAsset: uploadMocks.asset, uploadLimit: uploadMocks.limit }));

/** A copied picture, as a paste carries it. */
function png(): File {
	return new File(['x'], 'p.png', { type: 'image/png' });
}

/** A `paste` whose clipboard carries `files` and, with `text`, plain text beside them. */
function pasteOf(files: readonly File[], text = ''): ClipboardEvent {
	const dt = new DataTransfer();
	for (const file of files) dt.items.add(file);
	if (text !== '') dt.setData('text/plain', text);
	return new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
}

/** A resolved-later asset, as the upload answers it. */
function deferred(): { promise: Promise<UploadedAsset>; resolve: (asset: UploadedAsset) => void } {
	let resolve!: (asset: UploadedAsset) => void;
	const promise = new Promise<UploadedAsset>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

describe('pasting files into a block', () => {
	it('a picture pasted into an empty paragraph takes its place, uploading, then filled', async () => {
		// Mutation caught: the empty paragraph kept (or the image inserted before it).
		const up = deferred();
		uploadMocks.asset.mockImplementation(() => up.promise);
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		await tick();
		const event = pasteOf([png()]);
		ed.txt(a).dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['image', '', 0]]));
		const img = ed.model.blocks()[0];
		expect(uploads.of(img?.id ?? '')?.phase).toBe('uploading');
		up.resolve({ src: MOCK_SRC, size: 3, mediaType: 'image/png' });
		await vi.waitFor(() => expect(ed.model.blocks()[0]?.src).toBe(MOCK_SRC));
	});

	it('a picture pasted into written text lands after the block, prevented; text beside the file is left to the browser', async () => {
		// Mutation caught: `preventDefault` missing (the browser pastes its own data-URL picture into the
		// text); the text-beside rule dropped (cells copied from a spreadsheet carry a rendered picture,
		// and the text is what was meant).
		const up = deferred();
		uploadMocks.asset.mockImplementation(() => up.promise);
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abc', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 3);
		const event = pasteOf([png()]);
		ed.txt(a).dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'abc', 0], ['image', '', 0]]));
		expect(ed.txt(a).textContent).toBe('abc');
		// The same PNG with plain text beside it is not the editor's: nothing prevented, nothing placed.
		const withText = pasteOf([png()], 'x');
		ed.txt(a).dispatchEvent(withText);
		expect(withText.defaultPrevented).toBe(false);
		expect(shape(ed.model)).toEqual([['p', 'abc', 0], ['image', '', 0]]);
		up.resolve({ src: MOCK_SRC, size: 3, mediaType: 'image/png' });
		await vi.waitFor(() => expect(ed.model.blocks()[1]?.src).toBe(MOCK_SRC));
	});
});
