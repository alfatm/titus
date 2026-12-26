// A row's files as a member sees and changes them (D-059): how each shows (a picture by its type, a link by its
// address's extension; any other by its name's shape), and the steps the editor, a drop and an upload take over the
// list as it stands at that moment. No DOM: the components call these and hand the answer on.

import { fileShape, IMAGE_TYPES, kindOfFile } from '#lib/editor/media/files';
import type { FileShape } from '#lib/editor/media/files';
import { mediaUrl } from '#lib/editor/media/src';
import type { UploadedAsset } from '#lib/editor/media/upload';
import { FILE_TYPE_MAX, FILES_MAX } from './types';
import type { FileRef, Value } from './types';
import { cleanFileName, isFileLink, isUploadSrc, linkName } from './values';

/** How one file of a value shows. */
export interface FileShown {
	/** Its place in the value. */
	at: number;
	name: string;
	/** Where it is served from or leads; undefined when nothing can be (never for a value as read). */
	url: string | undefined;
	/** Shown as a thumbnail and opened in the viewer. */
	picture: boolean;
	/** An address elsewhere, opened in a new tab. */
	link: boolean;
	/** Its mark when it is no picture. */
	shape: FileShape;
}

/** The path of a link, for its extension; empty when it reads as no address. */
function linkPath(src: string): string {
	try {
		return new URL(src).pathname;
	} catch {
		return '';
	}
}

/** Whether a file shows as a picture: an upload by the type the server answered, a link by its path's extension. */
function isPicture(file: FileRef): boolean {
	if (isUploadSrc(file.src)) return IMAGE_TYPES.has((file.type ?? '').split(';')[0]?.trim().toLowerCase() ?? '');
	return kindOfFile({ type: '', name: linkPath(file.src) }) === 'image';
}

/** How each file of `files` shows, in order. */
export function filesShown(files: readonly FileRef[]): FileShown[] {
	return files.map((file, at) => ({
		at,
		name: file.name,
		url: mediaUrl(file.src),
		picture: isPicture(file),
		link: !isUploadSrc(file.src),
		shape: fileShape(file.name)
	}));
}

/** The files of `value`; none for no value or another kind. */
export function filesOf(value: Value | undefined): readonly FileRef[] {
	return value !== undefined && 'files' in value ? value.files : [];
}

/** `value` with `added` after its files: null when nothing is added, 'full' when more than `FILES_MAX` would stand. */
export function withFiles(value: Value | undefined, added: readonly FileRef[]): Value | 'full' | null {
	if (added.length === 0) return null;
	const files = [...filesOf(value), ...added];
	return files.length > FILES_MAX ? 'full' : { files };
}

/** `files` without the one at `at`; null when none is left. */
export function withoutFile(files: readonly FileRef[], at: number): Value | null {
	const rest = files.filter((_, i) => i !== at);
	return rest.length === 0 ? null : { files: rest };
}

/** `files` with the one at `at` named `typed`, cleaned as a title is; null when the name is empty or unchanged. */
export function renamedFile(files: readonly FileRef[], at: number, typed: string): Value | null {
	const name = cleanFileName(typed);
	const file = files[at];
	if (file === undefined || name === '' || name === file.name) return null;
	return { files: files.map((f, i) => (i === at ? { ...f, name } : f)) };
}

/** `files` with the one at `from` moved to `to` (both places in the list as it stands); null when nothing moves. */
export function movedFile(files: readonly FileRef[], from: number, to: number): Value | null {
	const file = files[from];
	if (file === undefined || to < 0 || to >= files.length || to === from) return null;
	const rest = files.filter((_, i) => i !== from);
	rest.splice(to, 0, file);
	return { files: rest };
}

/** A typed address as a link to add, named by its path or host; undefined when it is no address a value takes. */
export function typedLink(text: string): FileRef | undefined {
	const src = text.trim();
	return isFileLink(src) ? { src, name: linkName(src) } : undefined;
}

/** What an upload of `file` answered, as a file of a value: named as the file came (`untitled` for no name), with the
 * type the server answered and its size. */
export function uploadedFile(file: { name: string }, asset: UploadedAsset, untitled: string): FileRef {
	const name = cleanFileName(file.name);
	const out: FileRef = { src: asset.src, name: name === '' ? untitled : name };
	const type = asset.mediaType;
	if (type !== '' && [...type].length <= FILE_TYPE_MAX && !/\p{Cc}/u.test(type)) out.type = type;
	if (Number.isSafeInteger(asset.size) && asset.size >= 0) out.size = asset.size;
	return out;
}

/** The files a drag or a paste carries; none when it carries none (a text, the table's own drag). */
export function filesIn(data: DataTransfer | null): File[] {
	if (data === null || !data.types.includes('Files')) return [];
	return [...data.files];
}
