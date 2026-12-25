/**
 * The stored zip an export downloads, read back field by field as APPNOTE lays it out (4.3.7 the local header,
 * 4.3.12 the central header, 4.3.16 the end record). Each test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { crc32, ZipTooLarge, zipStored } from './zip';

const utf8 = (s: string) => new TextEncoder().encode(s);

/** What this file takes of Node's own modules. The project carries no Node types, so they come in untyped and are
 * given just the shapes used here. */
interface Ran {
	status: number | null;
	stdout: Uint8Array;
	stderr: Uint8Array;
}
const { spawnSync } = (await import('node:child_process' as string)) as {
	spawnSync: (command: string, args: string[]) => Ran;
};
const { mkdtempSync, rmSync, writeFileSync } = (await import('node:fs' as string)) as {
	mkdtempSync: (prefix: string) => string;
	rmSync: (path: string, options: { recursive: boolean; force: boolean }) => void;
	writeFileSync: (path: string, data: Uint8Array) => void;
};
const { tmpdir } = (await import('node:os' as string)) as { tmpdir: () => string };
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

async function bytesOf(blob: Blob): Promise<{ bytes: Uint8Array; view: DataView }> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	return { bytes, view: new DataView(bytes.buffer) };
}

/** A Blob whose bytes cannot be read: an archive that refuses must not have touched it. */
function unreadable(): Blob {
	const blob = new Blob(['x']);
	const refuse = () => {
		throw new Error('the bytes were read');
	};
	Object.assign(blob, { stream: refuse, arrayBuffer: refuse, text: refuse, bytes: refuse });
	return blob;
}

describe('crc32', () => {
	it('gives the known answers', () => {
		// Catches: the table built unreflected (0x04c11db7 shifted left); the final xor left off.
		expect(crc32(new Uint8Array())).toBe(0);
		expect(crc32(utf8('123456789'))).toBe(0xcbf43926);
	});
});

describe('zipStored', () => {
	it('writes one entry that reads back', async () => {
		// Catches: the UTF-8 flag missing; the seconds not halved; a size taken as a string's length in UTF-16 units
		// (the name is 13 units and 22 bytes).
		const name = utf8('Папка/файл.md');
		expect(name.length).toBe(22);
		const zip = await zipStored([{ path: 'Папка/файл.md', data: 'hi' }], new Date(2026, 11, 25, 10, 30, 44));
		expect(zip.type).toBe('application/zip');
		const { bytes, view } = await bytesOf(zip);
		const crc = crc32(utf8('hi'));

		expect(view.getUint32(0, true)).toBe(0x04034b50);
		expect(view.getUint16(4, true)).toBe(20);
		expect(view.getUint16(6, true)).toBe(0x0800);
		expect(view.getUint16(8, true)).toBe(0);
		expect(view.getUint16(10, true)).toBe(21462);
		expect(view.getUint16(12, true)).toBe(23961);
		expect(view.getUint32(14, true)).toBe(crc);
		expect(view.getUint32(18, true)).toBe(2);
		expect(view.getUint32(22, true)).toBe(2);
		expect(view.getUint16(26, true)).toBe(22);
		expect(view.getUint16(28, true)).toBe(0);
		expect(bytes.subarray(30, 52)).toEqual(name);
		expect(new TextDecoder().decode(bytes.subarray(52, 54))).toBe('hi');

		const c = 54;
		expect(view.getUint32(c, true)).toBe(0x02014b50);
		// Made on Unix: unzip breaks the names of a DOS archive, whatever the flag says.
		expect(view.getUint16(c + 4, true)).toBe(0x0314);
		expect(view.getUint16(c + 6, true)).toBe(20);
		expect(view.getUint16(c + 8, true)).toBe(0x0800);
		expect(view.getUint16(c + 10, true)).toBe(0);
		expect(view.getUint16(c + 12, true)).toBe(21462);
		expect(view.getUint16(c + 14, true)).toBe(23961);
		expect(view.getUint32(c + 16, true)).toBe(crc);
		expect(view.getUint32(c + 20, true)).toBe(2);
		expect(view.getUint32(c + 24, true)).toBe(2);
		expect(view.getUint16(c + 28, true)).toBe(22);
		expect(view.getUint16(c + 30, true)).toBe(0);
		expect(view.getUint16(c + 32, true)).toBe(0);
		expect(view.getUint32(c + 38, true)).toBe(0x81a40000); // -rw-r--r--
		expect(view.getUint32(c + 42, true)).toBe(0);
		expect(bytes.subarray(c + 46, c + 68)).toEqual(name);

		const e = c + 68;
		expect(bytes.length).toBe(e + 22);
		expect(view.getUint32(e, true)).toBe(0x06054b50);
		expect(view.getUint16(e + 8, true)).toBe(1);
		expect(view.getUint16(e + 10, true)).toBe(1);
		expect(view.getUint32(e + 12, true)).toBe(68);
		expect(view.getUint32(e + 16, true)).toBe(54);
		expect(view.getUint16(e + 20, true)).toBe(0);
	});

	it('writes two entries, a Blob among them, each where the directory says', async () => {
		// Catches: offsets counted without the name; a Blob's bytes changed or its CRC taken over something else; a
		// string's size counted in UTF-16 units (`привет` is 6 units and 12 bytes).
		const blobBytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) & 0xff);
		const zip = await zipStored(
			[
				{ path: 'a.md', data: 'привет' },
				{ path: 'files/b.bin', data: new Blob([blobBytes]) }
			],
			new Date(2026, 0, 1)
		);
		const { bytes, view } = await bytesOf(zip);
		const end = bytes.length - 22;
		expect(view.getUint16(end + 10, true)).toBe(2);
		const first = view.getUint32(end + 16, true);
		expect(view.getUint32(first + 24, true)).toBe(12);
		const second = first + 46 + view.getUint16(first + 28, true);
		expect(view.getUint32(second, true)).toBe(0x02014b50);
		const at = view.getUint32(second + 42, true);
		expect(at).toBe(30 + 4 + 12);

		expect(view.getUint32(at, true)).toBe(0x04034b50);
		expect(view.getUint32(at + 14, true)).toBe(crc32(blobBytes));
		expect(view.getUint32(at + 22, true)).toBe(300);
		const nameLength = view.getUint16(at + 26, true);
		expect(new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength))).toBe('files/b.bin');
		const data = at + 30 + nameLength;
		expect(bytes.subarray(data, data + 300)).toEqual(blobBytes);
		expect(data + 300).toBe(first);
	});

	it('writes a date before 1980 as 1980-01-01', async () => {
		// Catches: a negative year field (1975 written as -5 << 9, wrapped).
		const { view } = await bytesOf(await zipStored([{ path: 'a', data: '' }], new Date(1975, 5, 1, 12, 0, 0)));
		expect(view.getUint16(10, true)).toBe(0);
		expect(view.getUint16(12, true)).toBe((1 << 5) | 1);
		const c = 30 + 1;
		expect(view.getUint16(c + 12, true)).toBe(0);
		expect(view.getUint16(c + 14, true)).toBe((1 << 5) | 1);
	});

	it('holds a time past 2107 at the last moment of 2107', async () => {
		// Catches: the year field wrapped (2110 written as 130 << 9, read back as 1982); the time kept as it was.
		const { view } = await bytesOf(await zipStored([{ path: 'a', data: '' }], new Date(2110, 2, 4, 5, 6, 8)));
		const time = (23 << 11) | (59 << 5) | 29;
		const date = (127 << 9) | (12 << 5) | 31;
		expect(view.getUint16(10, true)).toBe(time);
		expect(view.getUint16(12, true)).toBe(date);
		const c = 30 + 1;
		expect(view.getUint16(c + 12, true)).toBe(time);
		expect(view.getUint16(c + 14, true)).toBe(date);
		// The year itself still stands as it is.
		const last = await bytesOf(await zipStored([{ path: 'a', data: '' }], new Date(2107, 0, 2, 0, 0, 0)));
		expect(last.view.getUint16(12, true)).toBe((127 << 9) | (1 << 5) | 2);
	});

	it('refuses a path past 65,535 bytes of UTF-8, before reading any bytes', async () => {
		// Catches: no limit on a name (its 16-bit length wrapped, the archive unreadable); the limit counted in UTF-16
		// units (32,768 two-byte letters are 65,536 bytes); the check made after the Blobs before it were read.
		const at = new Date(2026, 0, 1);
		const long = 'я'.repeat(32_768);
		await expect(
			zipStored([{ path: 'ok.bin', data: unreadable() }, { path: long, data: 'x' }], at)
		).rejects.toBeInstanceOf(ZipTooLarge);
		const most = 'я'.repeat(32_767) + 'a';
		const { view } = await bytesOf(await zipStored([{ path: most, data: '' }], at));
		expect(view.getUint16(26, true)).toBe(65_535);
	});

	// Info-ZIP's `unzip`, where the machine has it: the archive is read by a tool that is not this code's mirror.
	const unzip = spawnSync('unzip', ['-v']).status === 0;
	it.skipIf(!unzip)('opens in a real unzip: every entry tests sound, under its UTF-8 name, with its bytes', async () => {
		// Catches: a field APPNOTE allows but a real reader rejects (a CRC, a size or an offset that the field-by-field
		// reading above agrees with itself on but `unzip -t` does not); the UTF-8 flag lost (a Cyrillic name read as
		// CP437); a folder's file stored under another path.
		const dir = mkdtempSync(`${tmpdir()}/titus-zip-`);
		try {
			const file = `${dir}/export.zip`;
			const zip = await zipStored(
				[
					{ path: 'Папка.md', data: '# Папка\n' },
					{ path: 'Папка/файл.md', data: 'hi' },
					{ path: 'Папка/files/dot.bin', data: new Uint8Array([0, 1, 2, 255]) }
				],
				new Date(2026, 11, 25, 10, 30, 44)
			);
			writeFileSync(file, new Uint8Array(await zip.arrayBuffer()));
			const tested = spawnSync('unzip', ['-t', file]);
			expect(tested.status, text(tested.stdout) + text(tested.stderr)).toBe(0);
			expect(text(tested.stdout)).toContain('No errors detected');
			const names = spawnSync('unzip', ['-Z1', file]);
			expect(text(names.stdout).trim().split('\n')).toEqual(['Папка.md', 'Папка/файл.md', 'Папка/files/dot.bin']);
			const inner = spawnSync('unzip', ['-p', file, 'Папка/файл.md']);
			expect(text(inner.stdout)).toBe('hi');
			const bytes = spawnSync('unzip', ['-p', file, 'Папка/files/dot.bin']);
			expect([...bytes.stdout]).toEqual([0, 1, 2, 255]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('refuses an unsafe path or one seen twice, naming it, before reading any bytes', async () => {
		// Catches: a zip-slip path accepted (`..`, absolute, a backslash, `.`, an empty segment); a duplicate let
		// through; the check made after the Blobs before it were read.
		const at = new Date(2026, 0, 1);
		for (const path of ['', '/a', 'a\\b', 'a//b', './a', 'a/../b', 'a/']) {
			await expect(
				zipStored([{ path: 'ok.bin', data: unreadable() }, { path, data: 'x' }], at),
				JSON.stringify(path)
			).rejects.toThrow(JSON.stringify(path));
		}
		await expect(
			zipStored(
				[
					{ path: 'same.md', data: unreadable() },
					{ path: 'same.md', data: 'x' }
				],
				at
			)
		).rejects.toThrow('"same.md"');
	});

	it('refuses more than 65,535 entries at once', async () => {
		// Catches: the limit off by one (65,536 written, the count field wrapped to 0); the Blobs read before refusing.
		const entries = Array.from({ length: 65_536 }, (_, i) => ({ path: `f${i}`, data: '' as Blob | string }));
		entries[0] = { path: 'f0', data: unreadable() };
		await expect(zipStored(entries, new Date(2026, 0, 1))).rejects.toBeInstanceOf(ZipTooLarge);
		const most = entries.slice(1, 65_536).map((entry) => ({ ...entry, data: '' }));
		const { view } = await bytesOf(await zipStored(most, new Date(2026, 0, 1)));
		expect(view.getUint16(view.byteLength - 22 + 10, true)).toBe(65_535);
	});

	it('refuses 4 GiB or more in all, before reading any bytes', async () => {
		// Catches: no size limit (the 32-bit sizes and offsets wrapped); the limit off by the headers' bytes.
		const huge = unreadable();
		const room = 2 ** 32 - 22 - 30 - 46 - 2;
		Object.defineProperty(huge, 'size', { value: room, configurable: true });
		await expect(zipStored([{ path: 'a', data: huge }], new Date(2026, 0, 1))).rejects.toBeInstanceOf(ZipTooLarge);
		Object.defineProperty(huge, 'size', { value: room - 1 });
		// Just under the limit it goes on to read the bytes, which this Blob refuses.
		await expect(zipStored([{ path: 'a', data: huge }], new Date(2026, 0, 1))).rejects.toThrow('the bytes were read');
	});
});
