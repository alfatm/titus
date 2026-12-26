// What a cell of a row's files reaches beside its value (D-059): the uploads into it running or refused in this tab,
// and the owner's way to start one. The owner (a database's view, a row's page) sets it for everything it draws, so a
// cell, its editor and a drop all upload alike, wherever the cell stands.

import { getContext, setContext } from 'svelte';

import type { FileUploads } from '../file-uploads.svelte';
import { filesIn } from '../files';

export interface RowFiles {
	uploads: FileUploads;
	/** Whether files may be uploaded into `row`'s `prop` now: a row's files, written here. */
	takes(row: string, prop: string): boolean;
	/** Upload `files` into `row`'s `prop`, each added once it is up. */
	add(row: string, prop: string, files: readonly File[]): void;
}

const KEY = Symbol('row-files');

/** Give what the owner draws its uploads of files. Call it while the owner is made. */
export function setRowFiles(files: RowFiles): void {
	setContext(KEY, files);
}

/** The owner's uploads of files; undefined where none was given (nothing is uploaded there). */
export function rowFiles(): RowFiles | undefined {
	return getContext<RowFiles | undefined>(KEY);
}

/** The row and the property of the cell `target` stands in, for a drop on it; undefined outside any cell. */
export function cellUnder(target: EventTarget | null): { row: string; prop: string } | undefined {
	if (!(target instanceof Element)) return undefined;
	const cell = target.closest<HTMLElement>('[data-prop], [data-list-prop]');
	const prop = cell?.dataset.prop ?? cell?.dataset.listProp;
	const row = cell?.closest<HTMLElement>('[data-row]')?.dataset.row;
	return prop === undefined || row === undefined ? undefined : { row, prop };
}

/** What an owner's box does with a drag of files: taken wherever it is over the box, so the browser never opens the file
 * and a page around the box never takes it as its own; a drop on a cell that `files` takes (`under` finds it) uploads
 * into it, anywhere else it does nothing. A drag without files (text, a row, a column) is left alone. */
export function fileDrops(
	files: RowFiles,
	under: (target: EventTarget | null) => { row: string; prop: string } | undefined
): { over: (event: DragEvent) => void; drop: (event: DragEvent) => void } {
	const cellOf = (event: DragEvent): { row: string; prop: string } | undefined => {
		const cell = under(event.target);
		return cell !== undefined && files.takes(cell.row, cell.prop) ? cell : undefined;
	};
	return {
		over(event) {
			const dt = event.dataTransfer;
			if (dt === null || !dt.types.includes('Files')) return;
			event.preventDefault();
			event.stopPropagation();
			dt.dropEffect = cellOf(event) === undefined ? 'none' : 'copy';
		},
		drop(event) {
			const dropped = filesIn(event.dataTransfer);
			if (dropped.length === 0) return;
			event.preventDefault();
			event.stopPropagation();
			const cell = cellOf(event);
			if (cell !== undefined) files.add(cell.row, cell.prop, dropped);
		}
	};
}
