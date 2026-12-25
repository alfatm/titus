/**
 * The files an import is handed (browser project: the zip is read from a real `Blob`): a zip handed over itself opened
 * in place, a zip inside a folder kept as a file, a dropped folder walked with its paths and a vault told without its
 * settings read. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { zipStored } from '#lib/export/zip';
import { droppedFiles, importFiles } from './collect';

/** A fake entry of a dropped folder: a file, or a folder with its children. */
function entry(name: string, children?: FileSystemEntry[]): FileSystemEntry {
	if (children === undefined) {
		const file = (ok: (f: File) => void): void => ok(new File([name], name));
		return { name, isFile: true, isDirectory: false, file } as unknown as FileSystemEntry;
	}
	let given = false;
	const reader = {
		readEntries: (ok: (list: FileSystemEntry[]) => void) => {
			const list = given ? [] : children;
			given = true;
			ok(list);
		}
	};
	return { name, isFile: false, isDirectory: true, createReader: () => reader } as unknown as FileSystemEntry;
}

describe('importFiles', () => {
	it('opens a zip handed over itself, and keeps one inside a folder as a file', async () => {
		// catches: a chosen zip imported as one attachment; an attachment zip of a folder opened into pages
		const entries = [
			{ path: 'Notes/a.md', data: '# A' },
			{ path: 'Notes/b.md', data: '# B' }
		];
		const zip = await zipStored(entries, new Date(2026, 0, 1));
		const files = await importFiles([
			{ file: new File([zip], 'Export.zip') },
			{ file: new File([zip], 'kept.zip'), path: 'Folder/kept.zip' }
		]);
		expect(files.map((f) => f.path)).toEqual(['Notes/a.md', 'Notes/b.md', 'Folder/kept.zip']);
		expect(new TextDecoder().decode(await files[0]?.bytes())).toBe('# A');
	});
});

describe('droppedFiles', () => {
	it('walks a dropped folder under its name, opens no dot folder, and marks a vault', async () => {
		// catches: paths without the folder's name; a dot folder's files read; a vault's `.obsidian/` not told
		const settings = entry('.obsidian', [entry('app.json')]);
		const dropped = await droppedFiles([entry('Vault', [entry('a.md'), entry('sub', [entry('b.md')]), settings]), entry('c.md')]);
		expect(dropped.map((d) => d.path)).toEqual(['Vault/a.md', 'Vault/sub/b.md', 'Vault/.obsidian/vault', 'c.md']);
	});
});
