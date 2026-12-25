// A zip read in the browser for an import (D-051), offidia's `zipRead`/`zipReadDeep` (zip.js) reading the archive
// lazily from its `Blob`: the end record and the central directory first, each entry's bytes only when asked for, so
// no archive is ever whole in memory. Stored and deflated entries (`DecompressionStream('deflate-raw')`), ZIP64 sizes
// and offsets, a zip within the zip (Notion splits a large export into parts so). The bounds stop a zip bomb by name.

import { crc32 } from '#lib/export/zip';
import { cleanPath, extOf } from './links';
import type { ImportFile } from './types';

/** The most entries an import reads, nested archives counted with the outer one. */
export const ZIP_MAX_ENTRIES = 20_000;
/** The most bytes the entries may unpack to, by the sizes the central directories state, nested ones counted too. */
export const ZIP_MAX_BYTES = 4 * 2 ** 30;
/** How deep a zip within a zip is opened. */
const NEST_DEPTH = 3;

/** The file is no zip: no end record, or a directory that does not read. */
export class ZipNotReadable extends Error {
	override name = 'ZipNotReadable';
}
/** More than `ZIP_MAX_ENTRIES` entries. */
export class ZipTooManyEntries extends Error {
	override name = 'ZipTooManyEntries';
}
/** Entries stated to unpack past `ZIP_MAX_BYTES`. */
export class ZipUnpackedTooLarge extends Error {
	override name = 'ZipUnpackedTooLarge';
}
/** An entry that unpacked past the size its directory states: reading it stops there. */
export class ZipEntryOverrun extends Error {
	override name = 'ZipEntryOverrun';
}
/** An entry under a password. */
export class ZipEntryEncrypted extends Error {
	override name = 'ZipEntryEncrypted';
}
/** An entry packed by a method other than stored or deflate, or whose bytes do not match their checksum. */
export class ZipEntryBroken extends Error {
	override name = 'ZipEntryBroken';
}

const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;

/** IBM PC code page 437, bytes 0x80 to 0xff: what a name without the UTF-8 flag that is no UTF-8 is written in. */
const CP437_HIGH =
	'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
	'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/** A name as its bytes say: UTF-8 when flagged so, or when the bytes are valid UTF-8; else code page 437. */
function decodeName(bytes: Uint8Array, utf8Flag: boolean): string {
	if (utf8Flag) return new TextDecoder().decode(bytes);
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		let out = '';
		for (const byte of bytes) out += byte < 0x80 ? String.fromCharCode(byte) : (CP437_HIGH[byte - 0x80] ?? '?');
		return out;
	}
}

async function read(blob: Blob, from: number, length: number): Promise<Uint8Array> {
	return new Uint8Array(await blob.slice(from, from + length).arrayBuffer());
}

/** The counts the bounds read, shared by an archive and the archives inside it. */
interface Budget {
	entries: number;
	bytes: number;
}

/** One entry of a central directory. */
interface Entry {
	name: string;
	flags: number;
	method: number;
	crc: number;
	csize: number;
	usize: number;
	offset: number;
}

/** Where the central directory stands and how many entries it holds: the end record, or its ZIP64 record. */
async function directoryOf(blob: Blob): Promise<{ count: number; offset: number; size: number }> {
	const tailLength = Math.min(blob.size, END_SIZE + MAX_COMMENT + 20);
	const tail = await read(blob, blob.size - tailLength, tailLength);
	const view = new DataView(tail.buffer);
	let e = -1;
	for (let i = tail.length - END_SIZE; i >= 0; i--) {
		if (view.getUint32(i, true) === END) {
			e = i;
			break;
		}
	}
	if (e < 0) throw new ZipNotReadable('zip: no end record');
	let count = view.getUint16(e + 10, true);
	let size = view.getUint32(e + 12, true);
	let offset = view.getUint32(e + 16, true);
	if ((count === 0xffff || size === 0xffffffff || offset === 0xffffffff) && e >= 20) {
		if (view.getUint32(e - 20, true) === LOCATOR64) {
			const at = Number(view.getBigUint64(e - 12, true));
			const rec = await read(blob, at, 56);
			const rv = new DataView(rec.buffer);
			if (rec.length < 56 || rv.getUint32(0, true) !== END64) throw new ZipNotReadable('zip: a broken ZIP64 record');
			count = Number(rv.getBigUint64(32, true));
			size = Number(rv.getBigUint64(40, true));
			offset = Number(rv.getBigUint64(48, true));
		}
	}
	if (offset + size > blob.size) throw new ZipNotReadable('zip: the directory stands past the end');
	return { count, offset, size };
}

/** The entries of the central directory, folders included; the sizes and the offset a ZIP64 field holds read from it. */
async function entriesOf(blob: Blob, budget: Budget): Promise<Entry[]> {
	const dir = await directoryOf(blob);
	if (budget.entries + dir.count > ZIP_MAX_ENTRIES) {
		throw new ZipTooManyEntries(`zip: more than ${ZIP_MAX_ENTRIES} entries`);
	}
	const bytes = await read(blob, dir.offset, dir.size);
	const view = new DataView(bytes.buffer);
	const out: Entry[] = [];
	let p = 0;
	for (let n = 0; n < dir.count; n++) {
		if (p + 46 > bytes.length || view.getUint32(p, true) !== CENTRAL) throw new ZipNotReadable('zip: a broken directory');
		const flags = view.getUint16(p + 8, true);
		const nameLength = view.getUint16(p + 28, true);
		const extraLength = view.getUint16(p + 30, true);
		const commentLength = view.getUint16(p + 32, true);
		let csize = view.getUint32(p + 20, true);
		let usize = view.getUint32(p + 24, true);
		let offset = view.getUint32(p + 42, true);
		for (let x = p + 46 + nameLength, stop = x + extraLength; x + 4 <= stop; ) {
			const id = view.getUint16(x, true);
			const size = view.getUint16(x + 2, true);
			if (id === 1) {
				let q = x + 4;
				const big = (): number => {
					const v = q + 8 <= x + 4 + size ? Number(view.getBigUint64(q, true)) : 0;
					q += 8;
					return v;
				};
				if (usize === 0xffffffff) usize = big();
				if (csize === 0xffffffff) csize = big();
				if (offset === 0xffffffff) offset = big();
			}
			x += 4 + size;
		}
		out.push({
			name: decodeName(bytes.subarray(p + 46, p + 46 + nameLength), (flags & 0x0800) !== 0),
			flags,
			method: view.getUint16(p + 10, true),
			crc: view.getUint32(p + 16, true),
			csize,
			usize,
			offset
		});
		p += 46 + nameLength + extraLength + commentLength;
	}
	budget.entries += dir.count;
	return out;
}

/** The stream's bytes, stopping with `ZipEntryOverrun` at the first chunk past `limit`. */
async function bounded(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let chunk = await reader.read();
	while (!chunk.done) {
		total += chunk.value.length;
		if (total > limit) {
			await reader.cancel();
			throw new ZipEntryOverrun(`zip: an entry unpacks past its ${limit} bytes`);
		}
		chunks.push(chunk.value);
		chunk = await reader.read();
	}
	const out = new Uint8Array(total);
	let at = 0;
	for (const one of chunks) {
		out.set(one, at);
		at += one.length;
	}
	return out;
}

/** An entry's bytes, read from the archive when asked: refused when encrypted, packed otherwise than stored or
 * deflate, past its stated size, or failing its checksum. */
async function entryBytes(blob: Blob, entry: Entry): Promise<Uint8Array> {
	if ((entry.flags & 1) !== 0) throw new ZipEntryEncrypted(`zip: ${entry.name} is encrypted`);
	if (entry.method !== 0 && entry.method !== 8) throw new ZipEntryBroken(`zip: ${entry.name} is packed by method ${entry.method}`);
	const head = await read(blob, entry.offset, 30);
	const hv = new DataView(head.buffer);
	if (head.length < 30 || hv.getUint32(0, true) !== LOCAL) throw new ZipEntryBroken(`zip: ${entry.name} has no local header`);
	const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
	const data = blob.slice(start, start + entry.csize);
	const out =
		entry.method === 0
			? await bounded(data.stream(), entry.usize)
			: await bounded(data.stream().pipeThrough(new DecompressionStream('deflate-raw')), entry.usize);
	if (crc32(out) !== entry.crc) throw new ZipEntryBroken(`zip: ${entry.name} fails its checksum`);
	return out;
}

/** Whether an entry is left out: a folder, Apple's `__MACOSX` copies, a dot file or a file in a dot folder — but the
 * files of `.obsidian/`, which tell a vault. */
function dropped(path: string, rawName: string): boolean {
	if (rawName.endsWith('/') || rawName.endsWith('\\') || path === '') return true;
	const segs = path.split('/');
	if (segs.includes('__MACOSX')) return true;
	return segs.some((s, i) => s.startsWith('.') && !(s === '.obsidian' && i < segs.length - 1));
}

async function unzipInto(file: Blob, prefix: string, depth: number, budget: Budget, out: ImportFile[]): Promise<void> {
	const entries = await entriesOf(file, budget);
	for (const entry of entries) {
		budget.bytes += entry.usize;
		if (budget.bytes > ZIP_MAX_BYTES) throw new ZipUnpackedTooLarge(`zip: more than ${ZIP_MAX_BYTES} bytes unpacked`);
	}
	for (const entry of entries) {
		const path = cleanPath(prefix + entry.name);
		if (dropped(path, entry.name)) continue;
		const bytes = (): Promise<Uint8Array> => entryBytes(file, entry);
		if (extOf(path) === 'zip' && depth < NEST_DEPTH && (entry.flags & 1) === 0) {
			const at = path.lastIndexOf('/');
			const inner = await bytes().catch(() => null);
			if (inner !== null) {
				const before = out.length;
				try {
					await unzipInto(new Blob([inner as Uint8Array<ArrayBuffer>]), at < 0 ? '' : path.slice(0, at + 1), depth + 1, budget, out);
					continue;
				} catch (error) {
					if (!(error instanceof ZipNotReadable)) throw error;
					out.length = before; // not a zip after all: the file itself
				}
			}
		}
		out.push({ path, size: entry.usize, bytes });
	}
}

/**
 * The files of a zip, folders left out and each file's bytes read only when asked for. Names are UTF-8 (flagged, or
 * valid as such), else code page 437; a zip inside is opened in its place, three deep, its files under its folder;
 * `__MACOSX` and dot files and folders are dropped, but `.obsidian/`'s files, which tell a vault. Refuses by name: no
 * zip (`ZipNotReadable`), more than `ZIP_MAX_ENTRIES` entries (`ZipTooManyEntries`), more than `ZIP_MAX_BYTES` stated
 * unpacked (`ZipUnpackedTooLarge`), nested archives counted in both. A file's `bytes()` refuses an encrypted entry
 * (`ZipEntryEncrypted`), one that unpacks past its stated size (`ZipEntryOverrun`, read no further), and one packed
 * otherwise or failing its checksum (`ZipEntryBroken`).
 */
export async function unzip(file: Blob): Promise<ImportFile[]> {
	const out: ImportFile[] = [];
	await unzipInto(file, '', 0, { entries: 0, bytes: 0 }, out);
	return out;
}
