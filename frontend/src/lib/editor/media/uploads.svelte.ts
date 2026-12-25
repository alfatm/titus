// The upload pipeline of every file entering a page: at most `UPLOAD_CONCURRENCY` uploads run at once in a tab and
// the rest wait in the order they came (a drop of twenty photos does not hold twenty bodies in the server's
// memory), what this tab shows on a block while one runs or after it failed, and the model write when one lands —
// the block first, as one undo step, then the upload, then M4's `attachAsset`, which carries no undo step of its
// own. A block a peer changed meanwhile is never overwritten: a `fill` upload that finds the block taken lands in
// a new block right after it; a `replace` keeps the old picture until the new one is up and is one undo step, so
// Ctrl+Z brings the old one back, and lands in a new block right after it when a peer replaced the picture in the
// meantime. One block holds at most one upload: a later `start` supersedes the earlier one, which then writes
// nothing. On failure the block stays empty and this tab says why, with Retry. A page's cover goes through the same
// queue, filed under `coverKey`: it lands as one undo step only over the cover it was started from.

import { SvelteMap } from 'svelte/reactivity';

import { RpcError } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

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
 * a file already; the new fields are one `undo.structural` step (`width`, `align` and the caption kept). `cover`: the
 * page's cover, filed under `coverKey`, one `undo.structural` step. */
export type UploadMode = 'fill' | 'replace' | 'cover';

/** The queue's key of the cover upload of page `pageId`: no block's id takes this form. */
export function coverKey(pageId: string): string {
	return `cover:${pageId}`;
}

/** At most this many uploads run at once in a tab; the rest wait in the order they came. */
export const UPLOAD_CONCURRENCY = 2;

/** One upload through the queue: its block, its file and the write it answers to. */
interface Job {
	ctx: UploadCtx;
	id: string;
	kind: MediaKind;
	file: File;
	mode: UploadMode;
	/** For `replace`, the block's `src` read at `start`, for `cover` the page's cover: written over only while it
	 * still is. */
	was?: string;
	uploader?: Uploader;
	resolve: () => void;
}

export class Uploads {
	private readonly phases = new SvelteMap<string, UploadPhase>();
	/** The jobs that failed, kept whole for `retry`: same file, same mode, same block. */
	private readonly failedJobs = new Map<string, Job>();
	/** Each block's latest job: an earlier one that finishes late is superseded and writes nothing. */
	private readonly current = new Map<string, Job>();
	private readonly queue: Job[] = [];
	private running = 0;

	/** Block `id`'s phase in this tab; undefined when nothing runs or failed there. Reactive (a `SvelteMap`). */
	of(id: string): UploadPhase | undefined {
		return this.phases.get(id);
	}

	/** Upload `file` for block `id` of kind `kind`; resolves once it landed or failed (never rejects). A later
	 * `start` for the same block supersedes the earlier one, which then writes nothing. */
	start(ctx: UploadCtx, id: string, kind: MediaKind, file: File, mode: UploadMode, upload?: Uploader): Promise<void> {
		let was: string | undefined;
		if (mode === 'replace') {
			const block = ctx.model.block(id);
			was = block?.src;
		} else if (mode === 'cover') {
			was = ctx.model.look().cover;
		}
		return this.enqueue({ ctx, id, kind, file, mode, was, uploader: upload, resolve: () => {} });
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
		this.current.set(job.id, job);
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

	/** The upload answered: the block gets the fields it asked for — never over a peer's — and the phase clears.
	 * A superseded job (a later `start` for the block came and went) writes no phase; in `replace` mode it writes
	 * no fields at all — its bytes stay on the server, nothing points at them; a superseded `fill` still lands,
	 * `attachAsset` and the new-block rule keeping it from overwriting anything. */
	private land(job: Job, asset: UploadedAsset): void {
		const superseded = this.current.get(job.id) !== job;
		if (job.mode !== 'fill' && superseded) return;
		if (job.mode === 'cover') {
			this.landCover(job, asset);
			return;
		}
		const model = job.ctx.model;
		const name = job.file.name === '' ? undefined : job.file.name;
		if (job.mode === 'fill') {
			const result = model.attachAsset(job.id, job.kind, { src: asset.src, name, size: asset.size });
			if (result === 'taken') {
				// A peer filled the block first: the upload lands in a new block of the same kind right after it.
				this.insertAfter(job, asset, name);
			} else if (result === 'gone' && !superseded) {
				// The block went (a peer, or an undo) while the upload ran: the file is up, but nothing shows it.
				toast(m.media_upload_dropped({ name: job.file.name }));
			}
		} else {
			// A replace: one undo step over the block it still is, so Ctrl+Z brings the old picture back.
			const block = model.block(job.id);
			if (block !== undefined && block.type === job.kind) {
				if (block.src === job.was) {
					job.ctx.undo.structural(null, () => model.set(job.id, { src: asset.src, name, size: asset.size }));
				} else {
					// A peer replaced the picture meanwhile: this upload lands in a new block right after it.
					this.insertAfter(job, asset, name);
				}
			} else if (!superseded) {
				// The block went, or became another type, while the upload ran: nothing is written, and this tab says so.
				toast(m.media_upload_dropped({ name: job.file.name }));
			}
		}
		if (!superseded) {
			this.phases.delete(job.id);
			this.current.delete(job.id);
		}
	}

	/** A cover upload not superseded answered: the cover, one undo step, while the page still shows the one it was
	 * started from; another set meanwhile, here or by a peer, stays, and this tab says so. */
	private landCover(job: Job, asset: UploadedAsset): void {
		const model = job.ctx.model;
		if (model.look().cover === job.was) job.ctx.undo.structural(null, () => model.setLook({ cover: asset.src }));
		else toast(m.cover_upload_overtaken());
		this.phases.delete(job.id);
		this.current.delete(job.id);
	}

	/** The upload lands in a new block of `job.kind` right after its own block, at the same indent, one undo step. */
	private insertAfter(job: Job, asset: UploadedAsset, name: string | undefined): void {
		const model = job.ctx.model;
		const indent = model.block(job.id)?.indent ?? 0;
		job.ctx.undo.structural(null, () => {
			model.insert(
				{ after: job.id },
				[{ type: job.kind, indent, html: '', src: asset.src, name, size: asset.size }]
			);
		});
	}

	private async markFailed(job: Job, error: unknown): Promise<void> {
		// The reason first: reading it can await the network, and a later start may come meanwhile. A
		// superseded job — checked after that wait — writes no failed entry and no phase: the later start holds
		// the block's story.
		const reason = await reasonOf(error);
		if (this.current.get(job.id) !== job) return;
		this.failedJobs.set(job.id, job);
		this.phases.set(job.id, { phase: 'failed', name: job.file.name, size: job.file.size, reason });
		this.current.delete(job.id);
	}
}

/** Why the upload failed, in words: the refusal's code, or no answer at all, or nothing known. */
export async function reasonOf(error: unknown): Promise<string> {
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