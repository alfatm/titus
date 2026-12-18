// The upload pipeline of every file entering a page: at most `UPLOAD_CONCURRENCY` uploads run at once in a tab and
// the rest wait in the order they came (a drop of twenty photos does not hold twenty bodies in the server's
// memory), what this tab shows on a block while one runs or after it failed, and the model write when one lands —
// the block first, as one undo step, then the upload, then M4's `attachAsset`, which carries no undo step of its
// own. A block a peer filled meanwhile is never overwritten: a `fill` upload that finds the block taken lands in a
// new block right after it; a `replace` keeps the old picture until the new one is up and is one undo step, so
// Ctrl+Z brings the old one back. On failure the block stays empty and this tab says why, with Retry.

import { SvelteMap } from 'svelte/reactivity';

import { RpcError } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';

import type { PageModel } from '../model/page';
import type { PageUndo } from '../model/undo';
import { fmtBytes } from './files';
import type { MediaKind } from './files';
import { uploadAsset, uploadLimit } from './upload';
import type { UploadedAsset, Uploader } from './upload';

/** What this tab shows on a block while its upload runs, or after it failed. */
export type UploadPhase =
	| { phase: 'uploading'; name: string; size: number }
	| { phase: 'failed'; name: string; size: number; reason: string };

/** What a write needs: the page's model and this person's undo. */
export interface UploadCtx {
	model: PageModel;
	undo: PageUndo;
}

/** `fill`: the block is an empty media block, written with `attachAsset` (no undo step). `replace`: the block shows
 * a file already; the new fields are one `undo.structural` step (`width`, `align` and the caption kept). */
export type UploadMode = 'fill' | 'replace';

/** At most this many uploads run at once in a tab; the rest wait in the order they came. */
export const UPLOAD_CONCURRENCY = 2;

/** One upload through the queue: its block, its file and the write it answers to. */
interface Job {
	ctx: UploadCtx;
	id: string;
	kind: MediaKind;
	file: File;
	mode: UploadMode;
	uploader?: Uploader;
	resolve: () => void;
}

export class Uploads {
	private readonly phases = new SvelteMap<string, UploadPhase>();
	/** The jobs that failed, kept whole for `retry`: same file, same mode, same block. */
	private readonly failedJobs = new Map<string, Job>();
	private readonly queue: Job[] = [];
	private running = 0;

	/** Block `id`'s phase in this tab; undefined when nothing runs or failed there. Reactive (a `SvelteMap`). */
	of(id: string): UploadPhase | undefined {
		return this.phases.get(id);
	}

	/** Upload `file` for block `id` of kind `kind`; resolves once it landed or failed (never rejects). */
	start(ctx: UploadCtx, id: string, kind: MediaKind, file: File, mode: UploadMode, upload?: Uploader): Promise<void> {
		return this.enqueue({ ctx, id, kind, file, mode, uploader: upload, resolve: () => {} });
	}

	/** Run block `id`'s failed upload again, same file, same mode. */
	retry(id: string): Promise<void> {
		const job = this.failedJobs.get(id);
		if (job === undefined) return Promise.resolve();
		return this.enqueue(job);
	}

	/** Forget block `id`'s failed upload. */
	dismiss(id: string): void {
		this.failedJobs.delete(id);
		this.phases.delete(id);
	}

	private enqueue(job: Job): Promise<void> {
		this.failedJobs.delete(job.id);
		this.phases.set(job.id, { phase: 'uploading', name: job.file.name, size: job.file.size });
		return new Promise<void>((resolve) => {
			job.resolve = resolve;
			this.queue.push(job);
			this.pump();
		});
	}

	private pump(): void {
		while (this.running < UPLOAD_CONCURRENCY && this.queue.length > 0) {
			const job = this.queue.shift() as Job;
			this.running += 1;
			void this.run(job);
		}
	}

	private async run(job: Job): Promise<void> {
		try {
			const uploader = job.uploader ?? uploadAsset;
			const asset = await uploader(job.file);
			this.land(job, asset);
		} catch (error) {
			await this.markFailed(job, error);
		} finally {
			this.running -= 1;
			job.resolve();
			this.pump();
		}
	}

	/** The upload answered: the block gets the fields it asked for — never over a peer's — and the phase clears. */
	private land(job: Job, asset: UploadedAsset): void {
		const model = job.ctx.model;
		const name = job.file.name === '' ? undefined : job.file.name;
		if (job.mode === 'fill') {
			const result = model.attachAsset(job.id, job.kind, { src: asset.src, name, size: asset.size });
			if (result === 'taken') {
				// A peer filled the block first: the upload lands in a new block of the same kind right after it,
				// at the same indent, as one undo step.
				const indent = model.block(job.id)?.indent ?? 0;
				job.ctx.undo.structural(null, () => {
					model.insert(
						{ after: job.id },
						[{ type: job.kind, indent, html: '', src: asset.src, name, size: asset.size }]
					);
				});
			}
		} else {
			// A replace: one undo step over the block it still is, so Ctrl+Z brings the old picture back.
			const block = model.block(job.id);
			const there = block !== undefined && block.type === job.kind;
			if (there) {
				job.ctx.undo.structural(null, () => model.set(job.id, { src: asset.src, name, size: asset.size }));
			}
		}
		this.phases.delete(job.id);
	}

	private async markFailed(job: Job, error: unknown): Promise<void> {
		const reason = await reasonOf(error);
		this.failedJobs.set(job.id, job);
		this.phases.set(job.id, { phase: 'failed', name: job.file.name, size: job.file.size, reason });
	}
}

/** Why the upload failed, in words: the refusal's code, or no answer at all, or nothing known. */
async function reasonOf(error: unknown): Promise<string> {
	if (error instanceof RpcError) {
		const tooLarge = error.is('asset_too_large');
		if (tooLarge) {
			let limit: number | undefined;
			try {
				limit = await uploadLimit();
			} catch {
				limit = undefined; // the limit itself could not be read: say the plain refusal
			}
			return limit === undefined ? m.media_reason_refused() : m.media_reason_too_large({ limit: fmtBytes(limit) });
		}
		const signedOut = error.is('unauthorized');
		if (signedOut) return m.media_reason_signed_out();
		return m.media_reason_refused();
	}
	const silent = error instanceof TypeError;
	if (silent) return m.media_reason_offline();
	return m.media_reason_refused();
}

/** The tab's one pipeline, shared by every way a file enters a page. */
export const uploads: Uploads = new Uploads();