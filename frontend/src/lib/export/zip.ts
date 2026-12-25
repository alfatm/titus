/**
 * A zip written in the browser, stored without compression (D-037): what an export holds is mostly text and
 * pictures already compressed, and a stored archive is written in one pass without a stream the browser may lack.
 * The format is APPNOTE's: a local header before each entry, the central directory after them, then the end record.
 */

/** One file of an archive: its path inside, `/`-separated, and its bytes (a string as UTF-8). */
export interface ZipEntry {
	path: string;
	data: Blob | Uint8Array | string;
}

/** An archive past what a zip without ZIP64 holds: more than 65,535 entries, a path of more than 65,535 bytes, or
 * 4 GiB or more in all. */
export class ZipTooLarge extends Error {
	override name = 'ZipTooLarge';
}

const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;
/** The entry counts and a name's length are 16-bit fields, and the sizes and offsets 32-bit ones. */
const MAX_ENTRIES = 0xffff;
const MAX_NAME = 0xffff;
const MAX_BYTES = 2 ** 32;
/** Version 2.0: what a stored entry needs to be extracted. */
const VERSION = 20;
/** Made on Unix (host 3), a plain file its owner writes and all read: from a DOS archive, host 0, Info-ZIP's `unzip`
 * reads the names in a DOS code page, bit 11 or not, and every name past ASCII comes out broken. */
const MADE_BY = (3 << 8) | VERSION;
const PLAIN_FILE = (0o100644 << 16) >>> 0;
/** General purpose bit 11: the name is UTF-8. */
const UTF8_NAME = 0x0800;

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crcUpdate(crc: number, bytes: Uint8Array): number {
	let c = crc;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return c;
}

/** CRC-32 as zip uses it (IEEE 802.3, reflected, initial and final `0xffffffff`). */
export function crc32(bytes: Uint8Array): number {
	return (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

/** A Blob's CRC-32, read in chunks so a large file is never whole in memory. */
async function blobCrc32(blob: Blob): Promise<number> {
	const reader = blob.stream().getReader();
	let crc = 0xffffffff;
	let chunk = await reader.read();
	while (!chunk.done) {
		crc = crcUpdate(crc, chunk.value);
		chunk = await reader.read();
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Refuses a path an unzip could write outside its folder or read as another entry: empty, absolute, with a
 * backslash (a separator on Windows), an empty, `.` or `..` segment, or one already in the archive.
 */
function checkPath(path: string, seen: Set<string>): void {
	const unsafe = path.includes('\\') || path.split('/').some((s) => s === '' || s === '.' || s === '..');
	if (unsafe) throw new Error(`zip: an unsafe path ${JSON.stringify(path)}`);
	if (seen.has(path)) throw new Error(`zip: the path ${JSON.stringify(path)} twice`);
	seen.add(path);
}

/** The DOS time and date fields, in local time; before 1980, which the form cannot hold, 1980-01-01 00:00; after
 * 2107, its last year, 2107-12-31 23:59:58. */
function dosDateTime(at: Date): { time: number; date: number } {
	const year = at.getFullYear();
	if (Number.isNaN(year) || year < 1980) return { time: 0, date: (1 << 5) | 1 };
	if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
	return {
		time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1),
		date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
	};
}

/**
 * The entries as one zip, stored without compression (D-037): the names UTF-8 with flag bit 11 set, version 2.0,
 * each entry's CRC-32 and sizes in its local header, the time `at` in its local time in the DOS form (1980 at the
 * earliest, the last moment of 2107 at the latest), the central directory after the entries, then the end record. Entries in the order given; no folder
 * entries. Refuses, before reading any bytes: a path empty, starting with `/`, holding `\`, an empty segment, or a
 * `.` or `..` segment, or seen twice (`Error` naming it); the limits, a path past 65,535 bytes of UTF-8 among them
 * (`ZipTooLarge`). A `Blob` is read once for its
 * CRC and goes into the result as itself.
 */
export async function zipStored(entries: readonly ZipEntry[], at: Date): Promise<Blob> {
	if (entries.length > MAX_ENTRIES) {
		throw new ZipTooLarge(`zip: ${entries.length} entries, more than ${MAX_ENTRIES}`);
	}
	const encoder = new TextEncoder();
	const seen = new Set<string>();
	const planned = entries.map((entry) => {
		checkPath(entry.path, seen);
		const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
		const size = data instanceof Blob ? data.size : data.length;
		const name = encoder.encode(entry.path);
		if (name.length > MAX_NAME) throw new ZipTooLarge(`zip: a path of ${name.length} bytes, more than ${MAX_NAME}`);
		return { name, data, size };
	});
	const total = planned.reduce(
		(sum, entry) => sum + LOCAL_HEADER + CENTRAL_HEADER + 2 * entry.name.length + entry.size,
		END_RECORD
	);
	if (total >= MAX_BYTES) throw new ZipTooLarge(`zip: ${total} bytes, 4 GiB or more`);

	const { time, date } = dosDateTime(at);
	const parts: BlobPart[] = [];
	const central: BlobPart[] = [];
	let offset = 0;
	for (const entry of planned) {
		const crc = entry.data instanceof Blob ? await blobCrc32(entry.data) : crc32(entry.data);
		const local = new DataView(new ArrayBuffer(LOCAL_HEADER));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, VERSION, true);
		local.setUint16(6, UTF8_NAME, true);
		local.setUint16(8, 0, true);
		local.setUint16(10, time, true);
		local.setUint16(12, date, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, entry.size, true);
		local.setUint32(22, entry.size, true);
		local.setUint16(26, entry.name.length, true);
		local.setUint16(28, 0, true);
		const head = new DataView(new ArrayBuffer(CENTRAL_HEADER));
		head.setUint32(0, 0x02014b50, true);
		head.setUint16(4, MADE_BY, true);
		head.setUint16(6, VERSION, true);
		head.setUint16(8, UTF8_NAME, true);
		head.setUint16(10, 0, true);
		head.setUint16(12, time, true);
		head.setUint16(14, date, true);
		head.setUint32(16, crc, true);
		head.setUint32(20, entry.size, true);
		head.setUint32(24, entry.size, true);
		head.setUint16(28, entry.name.length, true);
		head.setUint32(38, PLAIN_FILE, true);
		head.setUint32(42, offset, true);
		// A caller's `Uint8Array` is typed over any buffer; an export's bytes are never shared memory.
		parts.push(local.buffer, entry.name, entry.data as Blob | Uint8Array<ArrayBuffer>);
		central.push(head.buffer, entry.name);
		offset += LOCAL_HEADER + entry.name.length + entry.size;
	}
	const centralSize = planned.reduce((sum, entry) => sum + CENTRAL_HEADER + entry.name.length, 0);
	const end = new DataView(new ArrayBuffer(END_RECORD));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, planned.length, true);
	end.setUint16(10, planned.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
