// The uploads of a row's files in this tab (D-059): each waits its turn in the tab's one queue (`uploadQueue`, shared
// with the blocks of pages), shows on its cell while it runs, with *Cancel*, and after it was refused, with why and
// *Try again*. When it lands, the owner adds it to the value as it stands then, one step of undo; a row trashed or a
// property deleted or retyped meanwhile drops it, and this tab says so. An editor closed meanwhile changes nothing:
// the owner, not the editor, adds it. The page holds as unsaved while any upload runs or waits for an answer to its
// refusal.

import { SvelteMap } from 'svelte/reactivity';

import { uploadAsset } from '#lib/editor/media/upload';
import type { Uploader } from '#lib/editor/media/upload';
import { uploadQueue } from '#lib/editor/media/upload-queue';
import type { UploadQueue } from '#lib/editor/media/upload-queue';
import { reasonOf } from '#lib/editor/media/uploads.svelte';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';
import { uploadedFile } from './files';
import { FILES_MAX } from './types';
import type { FileRef } from './types';

/** What a cell shows of one of its uploads. */
export type FileUpload =
	| { id: number; phase: 'uploading'; name: string; size: number }
	| { id: number; phase: 'failed'; name: string; size: number; reason: string };

/** What the owner did with an upload that landed: added it, or not, since the row or the property is gone, or the
 * value holds as many files as it may. */
export type Landed = 'added' | 'gone' | 'full';

/** The owner's adding of one file to `row`'s `prop`, read as they stand when it lands. */
export type Land = (row: string, prop: string, file: FileRef) => Landed;

interface Job {
	id: number;
	row: string;
	prop: string;
	file: File;
	land: Land;
	abort: AbortController;
}

/** A cell's key among the uploads. */
function keyOf(row: string, prop: string): string {
	return `${row}\u0000${prop}`;
}

export class FileUploads {
	readonly #cells = new SvelteMap<string, readonly FileUpload[]>();
	readonly #jobs = new Map<number, Job>();
	readonly #queue: UploadQueue;
	readonly #upload: Uploader;
	#next = 0;

	constructor(queue: UploadQueue = uploadQueue, upload: Uploader = uploadAsset) {
		this.#queue = queue;
		this.#upload = upload;
	}

	/** The uploads of `row`'s `prop` running or refused here, in the order they came. Reactive. */
	of(row: string, prop: string): readonly FileUpload[] {
		return this.#cells.get(keyOf(row, prop)) ?? [];
	}

	/** Whether an upload runs or waits for an answer to its refusal. */
	unsaved(): boolean {
		return this.#cells.size > 0;
	}

	/** Upload `files` into `row`'s `prop`, each added by `land` once it is up; resolves once all are settled. */
	start(row: string, prop: string, files: readonly File[], land: Land): Promise<void> {
		return Promise.all(files.map((file) => this.#run({ id: ++this.#next, row, prop, file, land, abort: new AbortController() }))).then(() => undefined);
	}

	/** Stop upload `id`, running or waiting: nothing of it is added. */
	cancel(id: number): void {
		const job = this.#jobs.get(id);
		if (job === undefined) return;
		job.abort.abort();
		this.#forget(job);
	}

	/** Upload `id`, refused, once more. */
	retry(id: number): Promise<void> {
		const job = this.#jobs.get(id);
		if (job === undefined) return Promise.resolve();
		return this.#run({ ...job, abort: new AbortController() });
	}

	/** Give up refused upload `id`. */
	dismiss(id: number): void {
		const job = this.#jobs.get(id);
		if (job !== undefined) this.#forget(job);
	}

	async #run(job: Job): Promise<void> {
		this.#jobs.set(job.id, job);
		this.#show(job, { id: job.id, phase: 'uploading', name: job.file.name, size: job.file.size });
		try {
			const asset = await this.#queue.run(() => this.#upload(job.file, job.abort.signal), () => job.abort.signal.aborted);
			if (asset === undefined || this.#jobs.get(job.id) !== job) return;
			this.#forget(job);
			const landed = job.land(job.row, job.prop, uploadedFile(job.file, asset, m.db_file_untitled()));
			if (landed === 'gone') toast(m.db_file_dropped({ name: job.file.name }));
			else if (landed === 'full') toast(m.db_files_full({ name: job.file.name, max: FILES_MAX }));
		} catch (error) {
			if (this.#jobs.get(job.id) !== job) return;
			const reason = await reasonOf(error);
			if (this.#jobs.get(job.id) !== job) return; // cancelled while the reason was read
			this.#show(job, { id: job.id, phase: 'failed', name: job.file.name, size: job.file.size, reason });
		}
	}

	/** Show `upload` on its cell, in place of what it showed. */
	#show(job: Job, upload: FileUpload): void {
		const key = keyOf(job.row, job.prop);
		const was = this.#cells.get(key) ?? [];
		const at = was.findIndex((one) => one.id === job.id);
		this.#cells.set(key, at < 0 ? [...was, upload] : was.map((one) => (one.id === job.id ? upload : one)));
	}

	#forget(job: Job): void {
		this.#jobs.delete(job.id);
		const key = keyOf(job.row, job.prop);
		const rest = (this.#cells.get(key) ?? []).filter((one) => one.id !== job.id);
		if (rest.length === 0) this.#cells.delete(key);
		else this.#cells.set(key, rest);
	}
}
