// What a chosen file becomes and how it shows: the block its type decides, the look of a file card by the
// name's extension (offidia's `fileIcon`, block-media.js:94-105) and its size written for people (offidia's
// `fmtBytes`, block-media.js:72-78) — the units through the `media_size_*` messages, the number through
// `Intl` in the interface language; and the name a file its block gives none is saved under, in a download and
// in an export alike.

import { crc32 } from '#lib/export/zip';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { assetIdOf } from './src';

/** The picture types a browser shows and the server serves inline (D-025). */
export const IMAGE_TYPES: ReadonlySet<string> = new Set([
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'image/avif',
	'image/bmp',
	'image/svg+xml'
]);

export type MediaKind = 'image' | 'file';

/** The block a file becomes: `image` for a type in IMAGE_TYPES, else `file` (a HEIC photo is a file: no browser shows it). */
export function kindOfFile(file: { type: string }): MediaKind {
	const shown = IMAGE_TYPES.has(file.type);
	return shown ? 'image' : 'file';
}

/** The look of a file card, by the name's extension, case ignored (offidia's `fileIcon`). */
export type FileShape = 'pdf' | 'video' | 'audio' | 'archive' | 'sheet' | 'slides' | 'doc' | 'image' | 'other';

/** offidia's shapes by extension (block-media.js:94-105), the extensions here already lower case. */
const SHAPE_BY_EXT: Readonly<Record<string, FileShape>> = {
	pdf: 'pdf',
	mp4: 'video',
	webm: 'video',
	mov: 'video',
	avi: 'video',
	mkv: 'video',
	m4v: 'video',
	mp3: 'audio',
	wav: 'audio',
	ogg: 'audio',
	m4a: 'audio',
	flac: 'audio',
	aac: 'audio',
	zip: 'archive',
	'7z': 'archive',
	rar: 'archive',
	gz: 'archive',
	tar: 'archive',
	tgz: 'archive',
	xls: 'sheet',
	xlsx: 'sheet',
	csv: 'sheet',
	tsv: 'sheet',
	numbers: 'sheet',
	ppt: 'slides',
	pptx: 'slides',
	key: 'slides',
	doc: 'doc',
	docx: 'doc',
	txt: 'doc',
	md: 'doc',
	rtf: 'doc',
	pages: 'doc',
	png: 'image',
	jpg: 'image',
	jpeg: 'image',
	gif: 'image',
	webp: 'image',
	svg: 'image',
	bmp: 'image',
	heic: 'image'
};

/** The extension a file of a type is saved with: the picture types a block shows, and PDF. */
const TYPE_EXT: Readonly<Record<string, string>> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/avif': 'avif',
	'image/bmp': 'bmp',
	'image/svg+xml': 'svg',
	'application/pdf': 'pdf'
};

/** The extension of `type` (its parameters and case ignored) in TYPE_EXT; undefined for any other type. */
export function typeExt(type: string): string | undefined {
	return TYPE_EXT[type.split(';')[0]?.trim().toLowerCase() ?? ''];
}

const encoder = new TextEncoder();

/** The stem of a file its block gives no name: `kind` (`file`, or `image` for a picture), `-` and the first 8 hex
 * of its asset id, or of the CRC-32 of a `data:` address. Never the card's *Untitled file*: those words are no name
 * to save a file under. */
export function unnamedStem(src: string, kind: 'file' | 'image' = 'file'): string {
	const id = assetIdOf(src);
	const hex = id === undefined ? crc32(encoder.encode(src)).toString(16).padStart(8, '0') : id.slice(0, 8);
	return `${kind}-${hex}`;
}

/** The name a file or a picture its block gives no name downloads as: `unnamedStem`, with the extension of its
 * type when the block knows it — a `data:` address names it; an asset's is known only once it is read. */
export function unnamedFile(src: string, kind: 'file' | 'image' = 'file'): string {
	const type = /^data:([^;,]*)/i.exec(src)?.[1] ?? '';
	const ext = typeExt(type);
	const stem = unnamedStem(src, kind);
	return ext === undefined ? stem : `${stem}.${ext}`;
}

export function fileShape(name: string): FileShape {
	const found = /\.(\w+)$/.exec(name.toLowerCase());
	const shape = found === null ? undefined : SHAPE_BY_EXT[found[1]];
	return shape ?? 'other';
}

/**
 * A size for people (offidia's `fmtBytes`): `''` for 0, a negative or a non-finite number; else B, KB, MB
 * or GB in steps of 1024, under 10 of a unit above bytes at most one decimal, the number in the current
 * locale's digits.
 */
export function fmtBytes(n: number): string {
	const positive = n > 0 && Number.isFinite(n);
	if (!positive) return '';
	let value = n;
	let unit = 0; // 0 B, 1 KB, 2 MB, 3 GB
	while (value >= 1024 && unit < 3) {
		value /= 1024;
		unit++;
	}
	const digits = new Intl.NumberFormat(getLocale(), {
		useGrouping: false,
		minimumFractionDigits: 0,
		maximumFractionDigits: unit > 0 ? 1 : 0
	}).format(value);
	if (unit === 0) return m.media_size_b({ n: digits });
	if (unit === 1) return m.media_size_kb({ n: digits });
	if (unit === 2) return m.media_size_mb({ n: digits });
	return m.media_size_gb({ n: digits });
}
