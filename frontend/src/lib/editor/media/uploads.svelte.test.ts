/**
 * The client project (see `vitest.config.ts`): the upload pipeline over a fake `Uploader` of deferred promises —
 * the phase this tab shows while one runs, the write when one lands (never over a peer's), the failure's reason
 * and the retry, and the queue's cap of two. `./upload` is mocked for the limit the reason quotes. Each test names
 * in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { RpcError } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';

import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';
import { uploadLimit } from './upload';
import type { UploadedAsset, Uploader } from './upload';

vi.mock('./upload', () => ({
	uploadAsset: vi.fn(async () => {
		throw new Error('the test supplies its own uploader');
	}),
	uploadLimit: vi.fn(async () => 10_485_760) // 10 MB: the limit the reason quotes
}));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

import { coverKey, uploads } from './uploads.svelte';
import type { UploadCtx } from './uploads.svelte';

/** An update from the server carries any origin but `LOCAL`; this stands for the peer. */
const REMOTE = Symbol('titus.test.remote');

const ASSET = 'asset:' + 'a'.repeat(64);
const PEER = 'asset:' + 'b'.repeat(64);
const FRESH = 'asset:' + 'c'.repeat(64);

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

const png = (name: string): File => new File(['x'], name, { type: 'image/png' });

/** A promise the test resolves or rejects when it says so, and an uploader that hands it out. */
function deferred(): {
	promise: Promise<UploadedAsset>;
	uploader: Uploader;
	resolve: (asset: UploadedAsset) => void;
	reject: (error: unknown) => void;
} {
	let resolve!: (asset: UploadedAsset) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<UploadedAsset>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, uploader: () => promise, resolve, reject };
}

/** Lets the queue's microtasks run: a settled upload's write and the next start behind it. */
function settled(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Uploads', () => {
	it('fills the block it was inserted for and clears the phase, the insert alone an undo step', async () => {
		// Mutations: the phase never cleared (`of` stays `uploading` after the answer); the write made as an undo
		// step of its own (one `undo.undo()` takes the fields back and the block stays).
		const { model, undo, ctx } = page();
		const [id] = inserted(model, undo, { type: 'image', indent: 0 });
		const file = png('pic.png');
		const d = deferred();
		const done = uploads.start(ctx, id, 'image', file, 'fill', d.uploader);
		expect(uploads.of(id)).toEqual({ phase: 'uploading', name: 'pic.png', size: file.size });
		d.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await done;
		expect(model.block(id)).toMatchObject({ src: ASSET, name: 'pic.png', size: 42 });
		expect(uploads.of(id)).toBeUndefined();
		undo.undo();
		expect(model.block(id)).toBeUndefined();
	});

	it('fails with the limit in its reason, writes nothing, and retries with the same file', async () => {
		// Mutations: `src` written on failure (the block would point at nothing); `retry` forgetting the file (the
		// second call would carry another File, or none).
		const { model, undo, ctx } = page();
		const [id] = inserted(model, undo, { type: 'image', indent: 0 });
		const file = png('pic.png');
		const first = deferred();
		const second = deferred();
		let calls = 0;
		const uploader = vi.fn((file: File) => {
			calls += 1;
			return calls === 1 ? first.promise : second.promise;
		});
		const done = uploads.start(ctx, id, 'image', file, 'fill', uploader);
		first.reject(new RpcError(200, [{ code: 'asset_too_large' }]));
		await done;
		const failed = uploads.of(id);
		expect(failed?.phase).toBe('failed');
		expect(failed?.phase === 'failed' ? failed.reason : '').toContain('10 MB');
		expect(model.block(id)?.src).toBeUndefined();
		second.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await uploads.retry(id);
		expect(model.block(id)?.src).toBe(ASSET);
		expect(uploads.of(id)).toBeUndefined();
		expect(calls).toBe(2);
		expect(uploader.mock.calls[1]?.[0]).toBe(file);
	});

	it('lands in a new block right after one a peer filled meanwhile', async () => {
		// Mutation: `taken` overwritten — the peer's `src` replaced by the upload's.
		const { model, undo, ctx } = page();
		const [id] = inserted(model, undo, { type: 'image', indent: 0 });
		const file = png('pic.png');
		const d = deferred();
		const done = uploads.start(ctx, id, 'image', file, 'fill', d.uploader);
		// A peer fills the block first, under a non-local origin: undo does not track it.
		model.doc.transact(() => {
			model.doc.getMap<Y.Map<unknown>>('blocks').get(id)?.set('src', PEER);
		}, REMOTE);
		d.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await done;
		expect(model.block(id)?.src).toBe(PEER);
		const order = model.blocks();
		expect(order.map((b) => b.id)).toEqual([id, expect.any(String)]);
		expect(order[1]).toMatchObject({ type: 'image', src: ASSET, name: 'pic.png', size: 42 });
		undo.undo();
		expect(model.blocks().map((b) => b.id)).toEqual([id]);
		expect(model.block(id)?.src).toBe(PEER);
	});

	it('replaces one undo step over the old picture, keeping its width and align', async () => {
		// Mutations: replace written with `attachAsset` (no undo) — the old `src` reads as `taken`, nothing
		// lands; the replace writing `align` back to its default (the seed's `right` lost).
		const { model, undo, ctx } = page();
		const [id] = inserted(model, undo, { type: 'image', indent: 0, html: '', src: PEER, width: 300, align: 'right' });
		const file = png('pic.png');
		const d = deferred();
		const done = uploads.start(ctx, id, 'image', file, 'replace', d.uploader);
		d.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await done;
		expect(model.block(id)).toMatchObject({ src: ASSET, width: 300, align: 'right' });
		undo.undo();
		expect(model.block(id)?.src).toBe(PEER);
	});

	it('a replace over a picture a peer changed lands beside it', async () => {
		// Mutation: `was` not compared — the peer's new picture overwritten with the upload's.
		const { model, undo, ctx } = page();
		const [id] = inserted(model, undo, { type: 'image', indent: 0, html: '', src: ASSET, width: 300 });
		const file = png('pic.png');
		const d = deferred();
		const done = uploads.start(ctx, id, 'image', file, 'replace', d.uploader);
		// A peer replaces the picture first, under a non-local origin: undo does not track it.
		model.doc.transact(() => {
			model.doc.getMap<Y.Map<unknown>>('blocks').get(id)?.set('src', PEER);
		}, REMOTE);
		d.resolve({ src: FRESH, size: 42, mediaType: 'image/png' });
		await done;
		expect(model.block(id)?.src).toBe(PEER);
		const order = model.blocks();
		expect(order.map((b) => b.id)).toEqual([id, expect.any(String)]);
		expect(order[1]).toMatchObject({ type: 'image', src: FRESH, name: 'pic.png', size: 42 });
		undo.undo();
		expect(model.blocks().map((b) => b.id)).toEqual([id]);
	});

	it('a later start supersedes an earlier one', async () => {
		// Mutation: the `current` check dropped — the earlier job lands a block of its own over the later one's
		// write, or its failure sets a `failed` phase over a block whose upload already landed.
		const { model, ctx } = page();
		const [id] = inserted(model, ctx.undo, { type: 'image', indent: 0, html: '', src: PEER });
		const first = deferred();
		const second = deferred();
		let calls = 0;
		const uploader = vi.fn((file: File) => {
			calls += 1;
			return calls === 1 ? first.promise : second.promise;
		});
		const doneA = uploads.start(ctx, id, 'image', png('a.png'), 'replace', uploader);
		const doneB = uploads.start(ctx, id, 'image', png('b.png'), 'replace', uploader);
		second.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await doneB;
		first.resolve({ src: FRESH, size: 7, mediaType: 'image/png' });
		await doneA;
		expect(model.block(id)?.src).toBe(ASSET); // the later upload's
		expect(model.block(id)?.name).toBe('b.png');
		expect(model.blocks().map((b) => b.id)).toEqual([id]); // the earlier one writes no block of its own
		expect(uploads.of(id)).toBeUndefined();
		// A third pair over the same block: the first rejects after the second landed — no `failed` phase.
		const third = deferred();
		const fourth = deferred();
		let calls2 = 0;
		const again = vi.fn((file: File) => {
			calls2 += 1;
			return calls2 === 1 ? third.promise : fourth.promise;
		});
		const doneC = uploads.start(ctx, id, 'image', png('c.png'), 'replace', again);
		const doneD = uploads.start(ctx, id, 'image', png('d.png'), 'replace', again);
		fourth.resolve({ src: FRESH, size: 1, mediaType: 'image/png' });
		await doneD;
		third.reject(new RpcError(200, [{ code: 'asset_too_large' }]));
		await doneC;
		expect(uploads.of(id)).toBeUndefined();
	});

	it('an earlier replace landing first writes nothing, and two fills of one block both land', async () => {
		// Mutation: the `current` check dropped — the earlier replace writes its file into the block, and the later one,
		// finding the picture changed, lands beside it; or a superseded `fill` dropped, its file shown nowhere.
		const { model, ctx } = page();
		const [id] = inserted(model, ctx.undo, { type: 'image', indent: 0, html: '', src: PEER });
		const first = deferred(), second = deferred();
		const doneA = uploads.start(ctx, id, 'image', png('a.png'), 'replace', first.uploader);
		const doneB = uploads.start(ctx, id, 'image', png('b.png'), 'replace', second.uploader);
		first.resolve({ src: FRESH, size: 7, mediaType: 'image/png' });
		await doneA;
		expect(model.block(id)?.src).toBe(PEER);
		second.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await doneB;
		expect(model.blocks().map((b) => [b.id, b.src])).toEqual([[id, ASSET]]);

		const [empty] = inserted(model, ctx.undo, { type: 'image', indent: 0 });
		const third = deferred(), fourth = deferred();
		const doneC = uploads.start(ctx, empty, 'image', png('c.png'), 'fill', third.uploader);
		const doneD = uploads.start(ctx, empty, 'image', png('d.png'), 'fill', fourth.uploader);
		third.resolve({ src: FRESH, size: 7, mediaType: 'image/png' });
		fourth.resolve({ src: ASSET, size: 42, mediaType: 'image/png' });
		await Promise.all([doneC, doneD]);
		expect(model.blocks().slice(1).map((b) => [b.src, b.name])).toEqual([[FRESH, 'c.png'], [ASSET, 'd.png']]);
		expect(uploads.of(empty)).toBeUndefined();
	});

	it('a failure whose reason waits on the network never covers a later start', async () => {
		// Mutation: the `current` check made before `reasonOf` — the earlier failure, resuming after the limit
		// is read, sets `failed` over the later upload, drops it from `current`, and the later replace writes nothing.
		const { model, ctx } = page();
		const [id] = inserted(model, ctx.undo, { type: 'image', indent: 0, html: '', src: PEER });
		let openGate!: (limit: number) => void;
		vi.mocked(uploadLimit).mockImplementationOnce(() => new Promise<number>((resolve) => (openGate = resolve)));
		const first = deferred();
		const second = deferred();
		const doneA = uploads.start(ctx, id, 'image', png('a.png'), 'replace', first.uploader);
		first.reject(new RpcError(200, [{ code: 'asset_too_large' }]));
		await settled(); // A's failure now waits on the limit
		const doneC = uploads.start(ctx, id, 'image', png('c.png'), 'replace', second.uploader);
		openGate(10_485_760);
		await doneA;
		second.resolve({ src: ASSET, size: 3, mediaType: 'image/png' });
		await doneC;
		expect(model.block(id)?.src).toBe(ASSET);
		expect(uploads.of(id)).toBeUndefined();
	});

	it('says so when the block went while its upload ran', async () => {
		// Mutation: the `gone` answer dropped in silence — the file is on the server and nothing tells the person.
		toastStub.mockClear();
		const { model, ctx } = page();
		const [id] = inserted(model, ctx.undo, { type: 'image', indent: 0, html: '' });
		const wait = deferred();
		const done = uploads.start(ctx, id, 'image', png('gone.png'), 'fill', wait.uploader);
		ctx.undo.undo(); // the block the upload was for goes
		wait.resolve({ src: ASSET, size: 3, mediaType: 'image/png' });
		await done;
		expect(toastStub).toHaveBeenCalledWith(m.media_upload_dropped({ name: 'gone.png' }));
		expect(uploads.of(id)).toBeUndefined();
	});

	it('a cover lands as one undo step over the cover it was started from; one changed meanwhile stays, said', async () => {
		// Mutations: the cover written outside the undo, or without a step of its own; a cover set meanwhile overwritten
		// by the upload; the overtaken upload dropped in silence; a superseded cover upload still landing; the phase not
		// filed under the cover's key.
		toastStub.mockClear();
		const { model, undo, ctx } = page();
		model.setLook({ cover: 'preset:red' });
		const key = coverKey('p1');
		const first = deferred();
		const done = uploads.start(ctx, key, 'image', png('sea.png'), 'cover', first.uploader);
		expect(uploads.of(key)).toMatchObject({ phase: 'uploading', name: 'sea.png' });
		first.resolve({ src: ASSET, size: 3, mediaType: 'image/png' });
		await done;
		expect(model.look().cover).toBe(ASSET);
		expect(uploads.of(key)).toBeUndefined();
		undo.undo();
		expect(model.look().cover).toBe('preset:red');

		const late = deferred();
		const overtaken = uploads.start(ctx, key, 'image', png('late.png'), 'cover', late.uploader);
		model.doc.transact(() => model.setLook({ cover: 'preset:blue' }), REMOTE);
		late.resolve({ src: PEER, size: 3, mediaType: 'image/png' });
		await overtaken;
		expect(model.look().cover).toBe('preset:blue');
		expect(toastStub).toHaveBeenCalledWith(m.cover_upload_overtaken());

		const older = deferred();
		const newer = deferred();
		const one = uploads.start(ctx, key, 'image', png('a.png'), 'cover', older.uploader);
		const two = uploads.start(ctx, key, 'image', png('b.png'), 'cover', newer.uploader);
		older.resolve({ src: PEER, size: 3, mediaType: 'image/png' });
		await one;
		expect(model.look().cover).toBe('preset:blue');
		newer.resolve({ src: FRESH, size: 3, mediaType: 'image/png' });
		await two;
		expect(model.look().cover).toBe(FRESH);
	});

	it('runs at most two uploads at once, the third starting when one resolves', async () => {
		// Mutation: no queue — three `start`s would call the uploader three times at once.
		const { ctx } = page();
		const waits = [deferred(), deferred(), deferred()];
		let calls = 0;
		const uploader: Uploader = vi.fn((file: File) => waits[calls++].promise);
		const dones = ['a.png', 'b.png', 'c.png'].map((name, i) =>
			uploads.start(ctx, `block-${i}`, 'image', png(name), 'fill', uploader)
		);
		expect(uploader).toHaveBeenCalledTimes(2);
		waits[0].resolve({ src: ASSET, size: 1, mediaType: 'image/png' });
		await settled();
		expect(uploader).toHaveBeenCalledTimes(3);
		waits[1].resolve({ src: ASSET, size: 1, mediaType: 'image/png' });
		waits[2].resolve({ src: ASSET, size: 1, mediaType: 'image/png' });
		await Promise.all(dones);
	});
});