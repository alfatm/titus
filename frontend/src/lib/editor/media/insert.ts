// Where files go (offidia's `insertImages` / `addMediaFiles`, block-image.js:33-53, block-media.js:168-182): one
// undo step writes every block — of the kind `kindOfFile` names — then each upload starts in `fill` mode, its
// block staying empty and saying it is uploading until the asset lands. A file past the install's limit makes no
// block and says so in a toast; with no file left, nothing is written.

import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

import type { NewBlock } from '../model/schema';
import type { Restore } from '../model/undo';
import { fmtBytes, kindOfFile } from './files';
import { uploadLimit } from './upload';
import type { Uploader } from './upload';
import { uploads } from './uploads.svelte';
import type { UploadCtx } from './uploads.svelte';

/** Where files go: at `at` (the model's `insert` anchor), at `indent`; `replace` names an empty paragraph the files
 * take the place of, removed in the same step. */
export interface FilePlace {
	at: { before?: string; after?: string };
	indent: number;
	replace?: string;
}

/** Put `files` into the page as ONE undo step (`before` its restore), one block per file in order, of the kind
 * `kindOfFile` names, then start each upload in `fill` mode. A file larger than `limit` (default `uploadLimit()`)
 * makes no block and toasts `media_too_large({ name, limit })`; with no file left nothing is written. Answers the
 * new ids in page order. */
export async function insertFiles(
	ctx: UploadCtx,
	files: readonly File[],
	place: FilePlace,
	before: Restore,
	upload?: Uploader,
	limit?: number
): Promise<string[]> {
	const max = limit ?? (await uploadLimit());
	const accepted: File[] = [];
	for (const file of files) {
		const big = file.size > max;
		if (big) toast(m.media_too_large({ name: file.name, limit: fmtBytes(max) }));
		else accepted.push(file);
	}
	if (accepted.length === 0) return [];
	const blocks: NewBlock[] = accepted.map((file) => ({ type: kindOfFile(file), indent: place.indent }));
	let ids: string[] = [];
	// Insert first, remove the replaced paragraph after: an anchor naming that paragraph still finds it.
	ctx.undo.structural(before, () => {
		ids = ctx.model.insert(place.at, blocks);
		if (place.replace !== undefined) ctx.model.remove([place.replace]);
	});
	const landed = ids;
	landed.forEach((id, i) => {
		const file = accepted[i];
		void uploads.start(ctx, id, kindOfFile(file), file, 'fill', upload);
	});
	return ids;
}