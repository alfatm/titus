/**
 * The client project (see `vitest.config.ts`): where files go — one undo step for every block, the uploads each
 * starts in `fill`, the paragraph a `replace` names taken for its place, and the limit that makes no block and
 * toasts instead. The toasts are stubbed (`vi.mock('#lib/ui/toast.svelte', …)` as `move-to.svelte.test.ts` does),
 * `./upload` mocked for the default limit. Each test names in a comment the mutation it catches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';
import type { UploadedAsset, Uploader } from './upload';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));
vi.mock('./upload', () => ({
	uploadAsset: vi.fn(async () => {
		throw new Error('the test supplies its own uploader');
	}),
	uploadLimit: vi.fn(async () => 10_485_760) // 10 MB: room enough for the small file, none for a big one
}));

import { insertFiles } from './insert';
import { uploads } from './uploads.svelte';
import type { UploadCtx } from './uploads.svelte';

const ASSET = 'asset:' + 'a'.repeat(64);

function page(): { model: PageModel; undo: PageUndo; ctx: UploadCtx } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const undo = new PageUndo(model);
	return { model, undo, ctx: { model, undo } };
}

/** Inserts `block` through `undo.structural`, so the undo stack starts with exactly this one step. */
function inserted(model: PageModel, undo: PageUndo, block: NewBlock): string[] {
	let ids: string[] = [];
	undo.structural(null, () => {
		ids = model.insert({}, [block]);
	});
	return ids;
}

/** Lets the started uploads' microtasks run. */
function settled(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('insertFiles', () => {
	beforeEach(() => {
		toastStub.mockReset();
	});

	it('writes one image and one file block after A as one step, each upload started in fill', async () => {
		// Mutation: a step per block — one `undo.undo()` would remove only the file block, the image standing.
		const { model, undo, ctx } = page();
		const [a] = inserted(model, undo, { type: 'p', indent: 0, html: 'A' });
		const picture = new File(['x'], 'pic.png', { type: 'image/png' });
		const sheet = new File(['y'], 'sheet.pdf', { type: 'application/pdf' });
		const waits = [deferred(), deferred()];
		let calls = 0;
		const uploader: Uploader = vi.fn((file: File) => waits[calls++].promise);
		const ids = await insertFiles(ctx, [picture, sheet], { at: { after: a }, indent: 1 }, null, uploader);
		expect(ids).toHaveLength(2);
		const order = model.blocks();
		expect(order.map((b) => b.type)).toEqual(['p', 'image', 'file']);
		expect(order[1]?.indent).toBe(1);
		expect(order[2]?.indent).toBe(1);
		expect(uploads.of(ids[0])?.phase).toBe('uploading');
		expect(uploads.of(ids[1])?.phase).toBe('uploading');
		undo.undo();
		expect(model.blocks().map((b) => b.id)).toEqual([a]);
		waits.forEach((d) => d.resolve({ src: ASSET, size: 1, mediaType: 'image/png' }));
		await settled();
	});

	it('takes an empty paragraph its place and toasts a file past the limit, making no block for it', async () => {
		// Mutation: the limit unchecked — the big file would land a block of its own too.
		const { model, undo, ctx } = page();
		const [a] = inserted(model, undo, { type: 'p', indent: 0, html: 'A' });
		const [p] = inserted(model, undo, { type: 'p', indent: 0, html: '' });
		const small = new File(['ok'], 'notes.txt', { type: 'text/plain' });
		const big = new File([new Uint8Array(11)], 'sheet.pdf', { type: 'application/pdf' });
		const d = deferred();
		const uploader: Uploader = vi.fn((file: File) => d.promise);
		const ids = await insertFiles(ctx, [small, big], { at: { after: a }, indent: 0, replace: p }, null, uploader, 10);
		expect(ids).toHaveLength(1);
		expect(model.block(p)).toBeUndefined();
		expect(model.blocks().map((b) => b.id)).toEqual([a, ids[0]]);
		expect(model.block(ids[0])?.type).toBe('file'); // text/plain is not a shown picture
		expect(uploads.of(ids[0])?.phase).toBe('uploading');
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(String(toastStub.mock.calls[0]?.[0])).toContain('sheet.pdf');
		d.resolve({ src: ASSET, size: 2, mediaType: 'text/plain' });
		await settled();
	});
});

/** A promise the test resolves when it says so. */
function deferred(): { promise: Promise<UploadedAsset>; resolve: (asset: UploadedAsset) => void } {
	let resolve!: (asset: UploadedAsset) => void;
	const promise = new Promise<UploadedAsset>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}