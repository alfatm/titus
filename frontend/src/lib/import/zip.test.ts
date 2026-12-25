/**
 * The zip an import reads: archives written here by `zipStored` (the export's writer) and, for what it never writes — a
 * deflated entry, a name in code page 437, ZIP64 sizes, an encrypted entry, sizes that lie — by `forge`, which lays the
 * APPNOTE records out by hand. Each test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { crc32, zipStored } from '#lib/export/zip';
import {
	unzip,
	ZipEntryBroken,
	ZipEntryEncrypted,
	ZipEntryOverrun,
	ZipNotReadable,
	ZipTooManyEntries,
	ZipUnpackedTooLarge
} from './zip';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const AT = new Date(2026, 0, 1);

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One entry `forge` writes: its name's bytes, what it holds as written, and what its records claim. */
interface Forged {
	name: Uint8Array;
	body: Uint8Array;
	method?: number;
	flags?: number;
	crc?: number;
	/** The unpacked size the directory states; absent, the body's. */
	usize?: number;
	/** Write the sizes as ZIP64 fields in the directory, the 32-bit ones `0xffffffff`. */
	zip64?: boolean;
}

/** A zip laid out by hand: local headers, the central directory, the end record. */
function forge(entries: readonly Forged[]): Blob {
	const parts: BlobPart[] = [];
	const central: BlobPart[] = [];
	let offset = 0;
	for (const e of entries) {
		const usize = e.usize ?? e.body.length;
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(6, e.flags ?? 0, true);
		local.setUint16(8, e.method ?? 0, true);
		local.setUint16(26, e.name.length, true);
		const extra = e.zip64 === true ? new DataView(new ArrayBuffer(4 + 24)) : null;
		if (extra !== null) {
			extra.setUint16(0, 1, true);
			extra.setUint16(2, 24, true);
			extra.setBigUint64(4, BigInt(usize), true);
			extra.setBigUint64(12, BigInt(e.body.length), true);
			extra.setBigUint64(20, BigInt(offset), true);
		}
		const head = new DataView(new ArrayBuffer(46));
		head.setUint32(0, 0x02014b50, true);
		head.setUint16(8, e.flags ?? 0, true);
		head.setUint16(10, e.method ?? 0, true);
		head.setUint32(16, e.crc ?? 0, true);
		head.setUint32(20, extra !== null ? 0xffffffff : e.body.length, true);
		head.setUint32(24, extra !== null ? 0xffffffff : usize, true);
		head.setUint16(28, e.name.length, true);
		head.setUint16(30, extra === null ? 0 : extra.byteLength, true);
		head.setUint32(42, extra !== null ? 0xffffffff : offset, true);
		parts.push(local.buffer, e.name as Uint8Array<ArrayBuffer>, e.body as Uint8Array<ArrayBuffer>);
		central.push(head.buffer, e.name as Uint8Array<ArrayBuffer>, ...(extra === null ? [] : [extra.buffer]));
		offset += 30 + e.name.length + e.body.length;
	}
	const size = central.reduce<number>((n, p) => n + (p instanceof ArrayBuffer ? p.byteLength : (p as Uint8Array).length), 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, entries.length, true);
	end.setUint16(10, entries.length, true);
	end.setUint32(12, size, true);
	end.setUint32(16, offset, true);
	return new Blob([...parts, ...central, end.buffer]);
}

/** A Blob whose whole bytes refuse to be read: only its slices are. */
function sliceOnly(blob: Blob): Blob {
	const refuse = (): never => {
		throw new Error('the whole archive was read');
	};
	Object.defineProperty(blob, 'arrayBuffer', { value: refuse });
	Object.defineProperty(blob, 'stream', { value: refuse });
	Object.defineProperty(blob, 'bytes', { value: refuse });
	return blob;
}

describe('unzip', () => {
	it('reads stored entries lazily from slices of the archive', async () => {
		// catches: reading the whole Blob (`file.arrayBuffer()`) instead of its slices, or an entry's bytes read at another offset
		const zip = await zipStored(
			[
				{ path: 'a.md', data: '# A' },
				{ path: 'dir/b.txt', data: 'bee' }
			],
			AT
		);
		const files = await unzip(sliceOnly(zip));
		expect(files.map((f) => [f.path, f.size])).toEqual([
			['a.md', 3],
			['dir/b.txt', 3]
		]);
		expect(text(await files[1]!.bytes())).toBe('bee');
		expect(text(await files[0]!.bytes())).toBe('# A');
	});

	it('inflates a deflated entry', async () => {
		// catches: a deflated entry returned as its packed bytes (method 8 read as stored)
		const body = utf8('word '.repeat(200));
		const zip = forge([{ name: utf8('long.txt'), body: await deflate(body), method: 8, crc: crc32(body), usize: body.length }]);
		const [file] = await unzip(zip);
		expect(text(await file!.bytes())).toBe('word '.repeat(200));
	});

	it('reads a name without the UTF-8 flag that is no UTF-8 in code page 437, and one that is as UTF-8', async () => {
		// catches: the CP437 fallback dropped (a broken name) or used for valid UTF-8 written without the flag
		const zip = forge([
			{ name: new Uint8Array([0x80, 0x61, 0x2e, 0x6d, 0x64]), body: utf8('x'), crc: crc32(utf8('x')) },
			{ name: utf8('Заметка.md'), body: utf8('y'), crc: crc32(utf8('y')) }
		]);
		expect((await unzip(zip)).map((f) => f.path)).toEqual(['Ça.md', 'Заметка.md']);
	});

	it('takes the sizes and the offset from a ZIP64 field', async () => {
		// catches: the 32-bit `0xffffffff` sizes and offset taken as they stand
		const body = utf8('sixty-four');
		const zip = forge([
			{ name: utf8('first.md'), body: utf8('1'), crc: crc32(utf8('1')) },
			{ name: utf8('big.md'), body, crc: crc32(body), zip64: true }
		]);
		const files = await unzip(zip);
		expect(files[1]?.size).toBe(body.length);
		expect(text(await files[1]!.bytes())).toBe('sixty-four');
	});

	it('opens a zip inside the zip in its place, under its folder', async () => {
		// catches: a nested part kept as a file, or its files put at the top instead of under its folder
		const inner = await zipStored([{ path: 'Page.md', data: 'inner' }], AT);
		const outer = await zipStored(
			[
				{ path: 'parts/Part-1.zip', data: new Uint8Array(await inner.arrayBuffer()) },
				{ path: 'top.md', data: 'top' }
			],
			AT
		);
		const files = await unzip(outer);
		expect(files.map((f) => f.path)).toEqual(['parts/Page.md', 'top.md']);
		expect(text(await files[0]!.bytes())).toBe('inner');
	});

	it('keeps a .zip that is no zip as a file', async () => {
		// catches: a broken inner archive failing the whole import instead of standing as a file
		const files = await unzip(await zipStored([{ path: 'fake.zip', data: 'not a zip' }], AT));
		expect(files.map((f) => f.path)).toEqual(['fake.zip']);
	});

	it('drops __MACOSX, dot files and dot folders, but keeps .obsidian', async () => {
		// catches: Apple's copies or hidden files read as pages, or the vault's marker dropped with them
		const zip = await zipStored(
			[
				{ path: '__MACOSX/._a.md', data: 'x' },
				{ path: '.DS_Store', data: 'x' },
				{ path: '.git/config', data: 'x' },
				{ path: 'v/.obsidian/app.json', data: '{}' },
				{ path: 'v/a.md', data: 'a' }
			],
			AT
		);
		expect((await unzip(zip)).map((f) => f.path)).toEqual(['v/.obsidian/app.json', 'v/a.md']);
	});

	it('refuses a file that is no zip by name', async () => {
		// catches: garbage read as an archive of nothing instead of refused
		await expect(unzip(new Blob(['hello, this is text']))).rejects.toBeInstanceOf(ZipNotReadable);
	});

	it('refuses more than 20 000 entries, before reading any', async () => {
		// catches: the entry bound gone or set past 20 000
		const entries = Array.from({ length: 20_001 }, (_, i) => ({ path: `f${i}.txt`, data: '' }));
		await expect(unzip(await zipStored(entries, AT))).rejects.toBeInstanceOf(ZipTooManyEntries);
	});

	it('refuses entries stated to unpack past 4 GiB', async () => {
		// catches: the unpacked bound read from what was unpacked so far instead of the directory's sizes
		const zip = forge([
			{ name: utf8('a.bin'), body: utf8('a'), usize: 0xf000_0000 },
			{ name: utf8('b.bin'), body: utf8('b'), usize: 0xf000_0000 }
		]);
		await expect(unzip(zip)).rejects.toBeInstanceOf(ZipUnpackedTooLarge);
	});

	it('stops an entry that unpacks past its stated size', async () => {
		// catches: an entry read to its end whatever its directory states (a zip bomb)
		const body = utf8('z'.repeat(100_000));
		const zip = forge([{ name: utf8('bomb.txt'), body: await deflate(body), method: 8, crc: crc32(body), usize: 10 }]);
		const [file] = await unzip(zip);
		await expect(file!.bytes()).rejects.toBeInstanceOf(ZipEntryOverrun);
	});

	it('refuses the bytes of an encrypted entry and of one failing its checksum', async () => {
		// catches: an encrypted entry's ciphertext read as its content; a broken entry passing without its CRC checked
		const zip = forge([
			{ name: utf8('secret.md'), body: utf8('xx'), flags: 1 },
			{ name: utf8('broken.md'), body: utf8('yy'), crc: 12345 }
		]);
		const [secret, broken] = await unzip(zip);
		await expect(secret!.bytes()).rejects.toBeInstanceOf(ZipEntryEncrypted);
		await expect(broken!.bytes()).rejects.toBeInstanceOf(ZipEntryBroken);
	});
});
