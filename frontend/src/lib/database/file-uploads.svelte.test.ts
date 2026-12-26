/**
 * The uploads into a row's files (D-059): through the tab's one queue, shown on their cell while they run or after they
 * were refused, added by the owner as the value stands when they land, dropped when the row or the property is gone,
 * cancelled, tried again, and holding the page as unsaved meanwhile. Each test names the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { UploadedAsset, Uploader } from '#lib/editor/media/upload';
import { UploadQueue } from '#lib/editor/media/upload-queue';
import * as m from '#lib/paraglide/messages.js';

vi.mock('#lib/editor/media/upload', () => ({
	uploadAsset: vi.fn(async () => {
		throw new Error('the test supplies its own uploader');
	}),
	uploadLimit: vi.fn(async () => 1024)
}));
const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

import { FileUploads } from './file-uploads.svelte';
import type { Land } from './file-uploads.svelte';
import type { FileRef } from './types';

const ASSET = `asset:${'c'.repeat(64)}`;

/** An uploader whose answers the test gives, one call at a time. */
function held(): { upload: Uploader; calls: { file: File; signal?: AbortSignal; answer: (a: UploadedAsset) => void; fail: (e: unknown) => void }[] } {
	const calls: { file: File; signal?: AbortSignal; answer: (a: UploadedAsset) => void; fail: (e: unknown) => void }[] = [];
	const upload: Uploader = (file, signal) =>
		new Promise((answer, fail) => {
			calls.push({ file, signal, answer, fail });
		});
	return { upload, calls };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const png = (name: string): File => new File(['xx'], name, { type: 'image/png' });

describe('the uploads into a row’s files', () => {
	it('shows each upload on its cell, adds it when it lands, named as it came, and leaves nothing unsaved', async () => {
		// Mutation: the landing not handed to the owner, or handed the browser's type in place of the server's, the
		// name left raw (a line break kept), or the upload left on the cell (the page unsaved for ever).
		const { upload, calls } = held();
		const uploads = new FileUploads(new UploadQueue(), upload);
		const landed: FileRef[] = [];
		const land: Land = (_row, _prop, file) => {
			landed.push(file);
			return 'added';
		};
		const done = uploads.start('r1', 'att', [png('a\nb.png')], land);
		await tick();
		expect(uploads.of('r1', 'att').map((one) => one.phase)).toEqual(['uploading']);
		expect(uploads.unsaved()).toBe(true);
		calls[0]?.answer({ src: ASSET, size: 2, mediaType: 'image/webp' });
		await done;
		expect(landed).toEqual([{ src: ASSET, name: 'a b.png', type: 'image/webp', size: 2 }]);
		expect(uploads.of('r1', 'att')).toEqual([]);
		expect(uploads.unsaved()).toBe(false);
	});

	it('runs two at once through the queue it is given, the third once one is done', async () => {
		// Mutation: a queue of its own per cell, or none, so a drop of many files sends them all at once.
		const { upload, calls } = held();
		const uploads = new FileUploads(new UploadQueue(), upload);
		const done = uploads.start('r1', 'att', [png('1.png'), png('2.png'), png('3.png')], () => 'added');
		await tick();
		expect(calls).toHaveLength(2);
		calls[0]?.answer({ src: ASSET, size: 2, mediaType: 'image/png' });
		await tick();
		expect(calls).toHaveLength(3);
		calls[1]?.answer({ src: ASSET, size: 2, mediaType: 'image/png' });
		calls[2]?.answer({ src: ASSET, size: 2, mediaType: 'image/png' });
		await done;
	});

	it('says a landing the owner dropped, the row or the property gone, or the value full', async () => {
		// Mutation: a dropped landing said nothing, so a member believes the file is in the row.
		toastStub.mockClear();
		const { upload, calls } = held();
		const uploads = new FileUploads(new UploadQueue(), upload);
		const gone = uploads.start('r1', 'att', [png('a.png')], () => 'gone');
		const full = uploads.start('r1', 'att', [png('b.png')], () => 'full');
		await tick();
		calls[0]?.answer({ src: ASSET, size: 2, mediaType: 'image/png' });
		calls[1]?.answer({ src: ASSET, size: 2, mediaType: 'image/png' });
		await Promise.all([gone, full]);
		expect(toastStub).toHaveBeenCalledWith(m.db_file_dropped({ name: 'a.png' }));
		expect(toastStub).toHaveBeenCalledWith(m.db_files_full({ name: 'b.png', max: 100 }));
	});

	it('cancels a running upload, aborting its request, and one still waiting is never sent', async () => {
		// Mutation: Cancel only hides the mark, the request running on and its answer added; or a waiting upload
		// still sent once its turn comes.
		const { upload, calls } = held();
		const uploads = new FileUploads(new UploadQueue(), upload);
		const land = vi.fn<Land>(() => 'added');
		const done = uploads.start('r1', 'att', [png('1.png'), png('2.png'), png('3.png')], land);
		await tick();
		const [first, second, third] = uploads.of('r1', 'att');
		uploads.cancel(first?.id ?? 0);
		uploads.cancel(third?.id ?? 0);
		expect(calls[0]?.signal?.aborted).toBe(true);
		calls[0]?.fail(new DOMException('aborted', 'AbortError'));
		await tick();
		expect(calls).toHaveLength(2); // the third never went
		expect(uploads.of('r1', 'att').map((one) => one.id)).toEqual([second?.id]);
		calls[1]?.answer({ src: ASSET, size: 2, mediaType: 'image/png' });
		await done;
		expect(land).toHaveBeenCalledTimes(1);
		expect(uploads.unsaved()).toBe(false);
	});

	it('says why an upload was refused, keeps it (and the page unsaved) until tried again or given up', async () => {
		// Mutation: a refusal dropped silently, its reason not said, or Try again not sending the same file.
		const { upload, calls } = held();
		const uploads = new FileUploads(new UploadQueue(), upload);
		const land = vi.fn<Land>(() => 'added');
		const done = uploads.start('r1', 'att', [png('big.png')], land);
		await tick();
		calls[0]?.fail(new RpcError(413, [{ code: 'asset_too_large' }]));
		await done;
		const [failed] = uploads.of('r1', 'att');
		expect(failed?.phase).toBe('failed');
		expect(failed?.phase === 'failed' ? failed.reason : '').toBe(m.media_reason_too_large({ limit: '1 KB' }));
		expect(uploads.unsaved()).toBe(true);
		const again = uploads.retry(failed?.id ?? 0);
		await tick();
		expect(calls[1]?.file.name).toBe('big.png');
		calls[1]?.fail(new TypeError('offline'));
		await again;
		const [still] = uploads.of('r1', 'att');
		uploads.dismiss(still?.id ?? 0);
		expect(uploads.of('r1', 'att')).toEqual([]);
		expect(uploads.unsaved()).toBe(false);
		expect(land).not.toHaveBeenCalled();
	});
});
