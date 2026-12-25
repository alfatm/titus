// The files an import is handed (D-051), as `readImport` takes them: chosen in the picker, a folder chosen, or files
// and folders dropped on the dialog. A zip handed over itself is opened (`unzip`), its files at the top as they stand
// in it; a zip inside a folder is a file like any other. Bytes are read only when asked for: a `File` is a `Blob` the
// browser holds on disk.

import { extOf } from './links';
import type { ImportFile } from './types';
import { unzip } from './zip';

/** A `File` as an import file at `path`. */
export function fileOf(file: File, path: string): ImportFile {
	return { path, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()) };
}

/**
 * The import files of files chosen or dropped: each at the path it came with (a folder's `webkitRelativePath`, or the
 * one a drop's walk gave), else its name; a zip handed over itself, with no folder around it, replaced by its files.
 * Throws what `unzip` throws for an archive it refuses.
 */
export async function importFiles(handed: readonly { file: File; path?: string }[]): Promise<ImportFile[]> {
	const out: ImportFile[] = [];
	for (const { file, path } of handed) {
		const at = path ?? (file.webkitRelativePath || file.name);
		const loose = !at.includes('/');
		if (loose && extOf(at) === 'zip') out.push(...(await unzip(file)));
		else out.push(fileOf(file, at));
	}
	return out;
}

/** The entries of a dropped folder, all of them: `readEntries` gives them a hundred at a time. */
function entriesOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
	return new Promise((resolve, reject) => {
		const reader = dir.createReader();
		const all: FileSystemEntry[] = [];
		const step = (): void => {
			reader.readEntries((list) => {
				if (list.length === 0) resolve(all);
				else {
					all.push(...list);
					step();
				}
			}, reject);
		};
		step();
	});
}

function fileOfEntry(entry: FileSystemFileEntry): Promise<File> {
	return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/** Where a vault's `.obsidian/` folder was, told without reading it: a name the tree drops, which marks a vault. */
const VAULT_MARK = '.obsidian/vault';

/**
 * The files of what was dropped (offidia's `importDirFiles`): a file at its name, a folder walked, each file at its path
 * under the folder's name. A dot folder is not opened; a `.obsidian/` one leaves an empty mark that tells the tree a
 * vault was dropped. Throws when a folder cannot be read.
 */
export async function droppedFiles(entries: readonly FileSystemEntry[]): Promise<{ file: File; path: string }[]> {
	const out: { file: File; path: string }[] = [];
	const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
		if (entry.isFile) {
			out.push({ file: await fileOfEntry(entry as FileSystemFileEntry), path });
			return;
		}
		if (entry.name.startsWith('.')) {
			if (entry.name === '.obsidian') out.push({ file: new File([], 'vault'), path: `${path.slice(0, -entry.name.length)}${VAULT_MARK}` });
			return;
		}
		for (const child of await entriesOf(entry as FileSystemDirectoryEntry)) await walk(child, `${path}/${child.name}`);
	};
	for (const entry of entries) await walk(entry, entry.name);
	return out;
}
