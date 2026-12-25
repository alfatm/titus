// The block menu's and Ctrl+/'s rows over one picture, file, video, audio or PDF (offidia's `imageMenuItems`,
// block-image-tools.js:72-82): each does what the block's own button does, through the same functions; the rows
// that show a file as its player or a player as a file (D-041); and over a bookmark or an embed offidia's
// `mediaMenuItems` (block-media.js:645-665) (D-043).

import {
	Bookmark,
	Captions,
	Download,
	File,
	FileText,
	Globe,
	Link,
	Maximize2,
	MoveVertical,
	Pencil,
	RefreshCw,
	MoveHorizontal,
	Music,
	Replace,
	TextAlignCenter,
	TextAlignEnd,
	TextAlignStart,
	Video
} from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';
import { copyText } from '#lib/ui/clipboard';

import type { ActionCtx } from '../block-actions';
import type { ActionRow } from '../block-menu';
import type { Restore } from '../model/undo';
import { fillBookmark, refreshBookmark } from './bookmark';
import { editBookmark } from './bookmark-edit.svelte';
import { openCaption } from './caption.svelte';
import { downloadUrl } from './download';
import { webAddress } from './embed-url';
import { ACCEPT, playedKindOfName, unnamedFile } from './files';
import { changeAddress } from './link-place';
import type { MediaKind, PlayedKind } from './files';
import { openLightbox } from './open-lightbox';
import { pickFile } from './pick';
import { assetIdOf, isRemote, mediaUrl } from './src';
import { uploads } from './uploads.svelte';
import { uploadAsset } from './upload';

/** The rows of one media block `id` (offidia's `imageMenuItems`, block-image-tools.js:72-82), each running as the
 * block's own button does, a change as one step restoring `before`: a picture's placement and size, Caption, a
 * picture's full screen, Download, Replace (the picker offering the block's kind), then *Show as a file* on a video, an
 * audio or a PDF, and *Show as a video* / *audio* / *PDF* on a file its name says is one (D-041). Empty for any other
 * type, and for a block whose `src` has no usable address (`mediaUrl` undefined): an empty block offers its own add
 * button. */
export function mediaRows(ctx: ActionCtx, id: string, before: Restore): ActionRow[] {
	const view = ctx.model.block(id);
	if (view === undefined) return [];
	if (view.type === 'bookmark' || view.type === 'embed') return linkRows(ctx, id, view.type, view.src, view.height, before);
	const kind = mediaKindOf(view.type);
	if (kind === undefined) return [];
	const image = kind === 'image';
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
					const file = await pickFile(ACCEPT[kind]);
					if (file === null) return;
					await uploads.start({ model: ctx.model, undo: ctx.undo }, id, kind, file, 'replace', uploadAsset);
				})();
			}
		},
		words: ['replace', 'upload', 'заменить', 'загрузить']
	});

	rows.push(...showAsRows(ctx, id, kind, view.name ?? '', view.src ?? '', before));
	return rows;
}

/** The rows of bookmark or embed `id` (offidia's `mediaMenuItems`, block-media.js:645-665), a change as one step
 * restoring `before`: a bookmark's *Edit bookmark*, *Refresh* and *Turn into embed*; an embed's *Change address*,
 * *Default height* (while it keeps one) and *Turn into bookmark*; then Caption and *Copy address*. Empty for a block
 * whose `src` is no web address: its own offer asks for one. */
function linkRows(
	ctx: ActionCtx,
	id: string,
	type: 'bookmark' | 'embed',
	src: string | undefined,
	height: number | undefined,
	before: Restore
): ActionRow[] {
	const url = src === undefined ? undefined : webAddress(src) === undefined ? undefined : src;
	if (url === undefined) return [];
	const rows: ActionRow[] = [];
	const turn = (to: 'bookmark' | 'embed') => (): void => {
		ctx.undo.structural(before, () => {
			ctx.model.turnLink(id, to);
		});
		if (to === 'bookmark') void fillBookmark(ctx.model, id);
	};
	if (type === 'bookmark') {
		rows.push(
			{
				item: { label: m.bookmark_edit(), icon: Pencil, hint: m.bookmark_edit_hint(), action: () => editBookmark(id, before) },
				words: ['edit bookmark', 'edit', 'title', 'изменить закладку', 'изменить', 'заголовок']
			},
			{
				item: { label: m.bookmark_refresh(), icon: RefreshCw, action: () => void refreshBookmark(ctx, id, before) },
				words: ['refresh', 'reload', 'обновить']
			},
			{
				item: { label: m.bookmark_turn_embed(), icon: Globe, action: turn('embed') },
				words: ['turn into embed', 'embed', 'встроить']
			}
		);
	} else {
		rows.push({
			item: { label: m.embed_change_address(), icon: Pencil, action: () => changeAddress(ctx, id, 'embed', before) },
			words: ['change address', 'address', 'url', 'изменить адрес', 'адрес']
		});
		if (height !== undefined) {
			rows.push({
				item: {
					label: m.embed_default_height(),
					icon: MoveVertical,
					action: () => ctx.undo.structural(before, () => ctx.model.set(id, { height: undefined }))
				},
				words: ['default height', 'height', 'высота', 'высота по умолчанию']
			});
		}
		rows.push({
			item: { label: m.embed_turn_bookmark(), icon: Bookmark, action: turn('bookmark') },
			words: ['turn into bookmark', 'bookmark', 'закладка']
		});
	}
	rows.push(
		{
			item: { label: m.media_caption(), icon: Captions, action: () => openCaption(ctx.nav, id) },
			words: ['caption', 'подпись']
		},
		{
			item: { label: m.link_copy_address(), icon: Link, action: () => void copyText(url, m.link_copied()) },
			words: ['copy address', 'copy url', 'копировать адрес']
		}
	);
	return rows;
}

/** The kind of a media block's type; undefined for any other type. */
function mediaKindOf(type: string): MediaKind | undefined {
	switch (type) {
		case 'image':
		case 'file':
		case 'video':
		case 'audio':
		case 'pdf':
			return type;
		default:
			return undefined;
	}
}

/** Each player's *Show as* row: its look and the words it is typed as. */
const SHOW_AS: Readonly<Record<PlayedKind, { label: () => string; icon: typeof File; words: readonly string[] }>> = {
	video: {
		label: m.media_show_as_video,
		icon: Video,
		words: ['show as video', 'video', 'play', 'видео', 'показать как видео']
	},
	audio: {
		label: m.media_show_as_audio,
		icon: Music,
		words: ['show as audio', 'audio', 'play', 'аудио', 'показать как аудио']
	},
	pdf: { label: m.media_show_as_pdf, icon: FileText, words: ['show as pdf', 'pdf', 'пдф', 'показать как pdf'] }
};

/** The *Show as* rows of block `id` of `kind` (D-041): *Show as a file* on a player; on a file, the player its `name`
 * says it is — a video or an audio only from an uploaded file or a web address, which a player reads. Each is one undo
 * step through `PageModel.showAs`. */
function showAsRows(ctx: ActionCtx, id: string, kind: MediaKind, name: string, src: string, before: Restore): ActionRow[] {
	const show = (to: 'file' | PlayedKind) => (): void => {
		ctx.undo.structural(before, () => {
			ctx.model.showAs(id, to);
		});
	};
	if (kind === 'video' || kind === 'audio' || kind === 'pdf') {
		return [
			{
				item: { label: m.media_show_as_file(), icon: File, action: show('file') },
				words: ['show as file', 'file', 'card', 'файл', 'показать как файл']
			}
		];
	}
	if (kind !== 'file') return [];
	const played = playedKindOfName(name);
	if (played === undefined) return [];
	const playable = played === 'pdf' || assetIdOf(src) !== undefined || isRemote(src);
	if (!playable) return [];
	const look = SHOW_AS[played];
	return [{ item: { label: look.label(), icon: look.icon, action: show(played) }, words: look.words }];
}

/** The section title for block `id`'s rows: the slash menu's name of its type; undefined for any other type. */
export function mediaTitle(ctx: ActionCtx, id: string): string | undefined {
	const view = ctx.model.block(id);
	if (view === undefined) return undefined;
	switch (view.type) {
		case 'image':
			return m.slash_image();
		case 'file':
			return m.slash_file();
		case 'video':
			return m.slash_video();
		case 'audio':
			return m.slash_audio();
		case 'pdf':
			return m.slash_pdf();
		case 'bookmark':
			return m.slash_bookmark();
		case 'embed':
			return m.slash_embed();
		default:
			return undefined;
	}
}
