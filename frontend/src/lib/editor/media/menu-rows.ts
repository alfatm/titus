// The block menu's and Ctrl+/'s rows over one picture or file (offidia's `imageMenuItems`,
// block-image-tools.js:72-82): each does what the pill's own button does, through the same functions.

import { Captions, Download, Maximize2, MoveHorizontal, Replace, TextAlignCenter, TextAlignEnd, TextAlignStart } from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';

import type { ActionCtx } from '../block-actions';
import type { ActionRow } from '../block-menu';
import type { Restore } from '../model/undo';
import { openCaption } from './caption.svelte';
import { downloadUrl } from './download';
import { unnamedFile } from './files';
import { openLightbox } from './open-lightbox';
import { pickFile } from './pick';
import { mediaUrl } from './src';
import { uploads } from './uploads.svelte';
import { uploadAsset } from './upload';

/** The rows of one picture or file `id` (offidia's `imageMenuItems`, block-image-tools.js:72-82), each running
 * as the pill's button does, a change as one step restoring `before`. Empty for any other type, and for a block
 * whose `src` has no usable address (`mediaUrl` undefined): an empty block offers its own add button. */
export function mediaRows(ctx: ActionCtx, id: string, before: Restore): ActionRow[] {
	const view = ctx.model.block(id);
	if (view === undefined) return [];
	const image = view.type === 'image';
	if (!image && view.type !== 'file') return [];
	const url = mediaUrl(view.src);
	if (url === undefined) return [];
	const rows: ActionRow[] = [];

	if (image) {
		// The model keeps `left` and `right`, absent means centred; the current placement records no step.
		const now = view.align ?? 'center';
		for (const [align, label, icon] of [
			['left', m.media_align_left(), TextAlignStart],
			['center', m.media_align_center(), TextAlignCenter],
			['right', m.media_align_right(), TextAlignEnd]
		] as const) {
			rows.push({
				item: {
					label,
					icon,
					checked: now === align,
					action: () => {
						if (now === align) return;
						ctx.undo.structural(before, () => ctx.model.set(id, { align: align === 'center' ? undefined : align }));
					}
				},
				words: ['align', 'left', 'center', 'right', 'выровнять', 'влево', 'центр', 'вправо']
			});
		}
		const width = view.width;
		if (width !== undefined) {
			rows.push({
				item: {
					label: m.media_original_size(),
					icon: MoveHorizontal,
					hint: m.media_width_now({ width }),
					action: () => ctx.undo.structural(before, () => ctx.model.set(id, { width: undefined }))
				},
				words: ['original size', 'reset width', 'исходный размер', 'ширина']
			});
		}
	}

	rows.push({
		item: { label: m.media_caption(), icon: Captions, action: () => openCaption(ctx.nav, id) },
		words: ['caption', 'подпись']
	});

	if (image) {
		rows.push({
			item: { label: m.media_full_screen(), icon: Maximize2, action: () => openLightbox(view) },
			words: ['full screen', 'zoom', 'view', 'весь экран', 'увеличить']
		});
	}

	rows.push({
		item: {
			label: m.media_download(),
			icon: Download,
			action: () => downloadUrl(url, view.name || unnamedFile(view.src ?? '', image ? 'image' : 'file'))
		},
		words: ['download', 'save', 'скачать', 'сохранить']
	});

	rows.push({
		item: {
			label: m.media_replace(),
			icon: Replace,
			action: () => {
				void (async () => {
					const file = await pickFile(image ? 'image/*' : '');
					if (file === null) return;
					await uploads.start({ model: ctx.model, undo: ctx.undo }, id, image ? 'image' : 'file', file, 'replace', uploadAsset);
				})();
			}
		},
		words: ['replace', 'upload', 'заменить', 'загрузить']
	});

	return rows;
}

/** The section title for block `id`'s rows: `slash_image()` or `slash_file()`; undefined for any other type. */
export function mediaTitle(ctx: ActionCtx, id: string): string | undefined {
	const view = ctx.model.block(id);
	if (view === undefined) return undefined;
	if (view.type === 'image') return m.slash_image();
	if (view.type === 'file') return m.slash_file();
	return undefined;
}