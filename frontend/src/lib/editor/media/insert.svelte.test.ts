/**
 * The client project (see `vitest.config.ts`): where files go — one undo step for every block, the uploads each
 * starts in `fill`, the paragraph a `replace` names taken for its place only while it is still empty, the limit
 * that makes no block and toasts instead (one that cannot be read lets every file through), and the spot gone
 * that removes nothing and says so. The toasts are stubbed (`vi.mock('#lib/ui/toast.svelte', …)` as
 * `move-to.svelte.test.ts` does), `./upload` mocked for the default limit. Each test names in a comment the
 * mutation it catches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';
import { uploadLimit } from './upload';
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

/** An update from the server carries any origin but `LOCAL`; this stands for the peer. */
const REMOTE = Symbol('titus.test.remote');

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
		const sheet = new File(['y'], 'sheet.csv', { type: 'text/csv' });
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

	it('keeps a paragraph a peer typed into while the limit was read', async () => {
		// Mutation: the emptiness check dropped — the paragraph goes and the peer's text with it.
		const { model, undo, ctx } = page();
		const [a] = inserted(model, undo, { type: 'p', indent: 0, html: 'A' });
		const [p] = inserted(model, undo, { type: 'p', indent: 0, html: '' });
		const picture = new File(['x'], 'pic.png', { type: 'image/png' });
		let release!: () => void;
		const gate = new Promise<void>((res) => {
			release = res;
		});
		vi.mocked(uploadLimit).mockImplementationOnce(() => gate.then(() => 10_485_760));
		const d = deferred();
		const uploader: Uploader = () => d.promise;
		const running = insertFiles(ctx, [picture], { at: { after: p }, indent: 0, replace: p }, null, uploader);
		await settled(); // insertFiles is parked on the limit read
		// A peer types into the paragraph while the limit is unread.
		model.doc.transact(() => {
			const html = model.doc.getMap<Y.Map<unknown>>('blocks').get(p)?.get('html');
			if (html instanceof Y.Text) html.insert(0, 'typed by a peer');
		}, REMOTE);
		release();
		const ids = await running;
		expect(ids).toHaveLength(1);
		expect(model.block(p)?.html).toContain('typed by a peer'); // the peer's text stands
		expect(model.blocks().map((b) => b.id)).toEqual([a, p, ids[0]]); // the new block after the anchor
		d.resolve({ src: ASSET, size: 1, mediaType: 'image/png' });
		await settled();
	});

	it('says so when the spot is gone, and removes nothing', async () => {
		// Mutation: the `ids.length > 0` guard dropped — the paragraph is removed with no file landed, nothing said.
		const { model, undo, ctx } = page();
		const [a] = inserted(model, undo, { type: 'p', indent: 0, html: 'A' });
		const [p] = inserted(model, undo, { type: 'p', indent: 0, html: '' });
		model.remove([a]); // the anchor vanishes before the step runs
		const notes = new File(['ok'], 'notes.txt', { type: 'text/plain' });
		const uploader: Uploader = () => new Promise<UploadedAsset>(() => {});
		const ids = await insertFiles(ctx, [notes], { at: { after: a }, indent: 0, replace: p }, null, uploader, 10);
		expect(ids).toEqual([]);
		expect(model.block(p)?.html).toBe(''); // the paragraph stands, nothing removed
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(String(toastStub.mock.calls[0]?.[0])).toContain('is gone');
	});

	it('places the files when the limit cannot be read', async () => {
		// Mutation: the rejection let through — insertFiles throws and the files are lost without a word.
		const { model, undo, ctx } = page();
		const [a] = inserted(model, undo, { type: 'p', indent: 0, html: 'A' });
		const notes = new File(['ok'], 'notes.txt', { type: 'text/plain' });
		vi.mocked(uploadLimit).mockRejectedValueOnce(new TypeError('offline'));
		const d = deferred();
		const uploader: Uploader = () => d.promise;
		const ids = await insertFiles(ctx, [notes], { at: { after: a }, indent: 0 }, null, uploader);
		expect(ids).toHaveLength(1);
		expect(model.blocks().map((b) => b.id)).toEqual([a, ids[0]]);
		expect(uploads.of(ids[0])?.phase).toBe('uploading');
		expect(toastStub).not.toHaveBeenCalled();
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
describe('insertFiles of the files a browser plays (D-041)', () => {
	it('makes a video, an audio and a PDF their players, a QuickTime video a file, and each upload lands in its own', async () => {
		// Mutation caught: `kindOfFile` left at picture-or-file (every dropped video a card); the upload started with
		// the old kind (`file`), which then finds a video where it expects a file and writes nothing.
		const { model, undo, ctx } = page();
		const [a] = inserted(model, undo, { type: 'p', indent: 0, html: 'A' });
		const files = [
			new File(['v'], 'talk.mp4', { type: 'video/mp4' }),
			new File(['s'], 'song.mp3', { type: 'audio/mpeg' }),
			new File(['%PDF-'], 'doc.pdf', { type: 'application/pdf' }),
			new File(['q'], 'clip.mov', { type: 'video/quicktime' })
		];
		const uploader: Uploader = vi.fn(async (file: File) => ({ src: ASSET, size: file.size, mediaType: file.type }));
		const ids = await insertFiles(ctx, files, { at: { after: a }, indent: 0 }, null, uploader);
		expect(ids.map((id) => model.block(id)?.type)).toEqual(['video', 'audio', 'pdf', 'file']);
		await settled();
		expect(ids.map((id) => model.block(id)?.src)).toEqual([ASSET, ASSET, ASSET, ASSET]);
		expect(model.block(ids[0] ?? '')?.name).toBe('talk.mp4');
	});
});
