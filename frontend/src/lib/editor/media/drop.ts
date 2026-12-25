// Files from the desktop dropped onto a page (offidia's `onWindowDrop`, drop-files.js:23-49): every file drag is
// prevented, inside the editor or not, so the browser never navigates away to the file. Over the page's `.blocks`
// box, and over the page's own empty area below it (`overDropArea`), the block drag's line shows where they land —
// `dropTarget` over the rendered rows, the drag's start taken as the pointer, so the depth follows the row above — and
// the drop writes one block per file there through `insertFiles` (images as image blocks, the rest as file
// blocks). A drag without files — text, a link, the block drag — is left entirely alone. A locked page (D-039) takes
// no file: the drop says so in a toast and writes nothing.

import { dropTarget } from '../gutter';
import type { DropRow } from '../gutter';
import type { PageModel } from '../model/page';
import type { PageUndo } from '../model/undo';
import { insertFiles } from './insert';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

/** Whether the point (x, y) stands where a drop lands in page `page`: over the rows' box `box`, or in the page's own
 * empty area below the last row — its padding, between the page's left and right edges (offidia takes a file
 * dropped there at the page's end, drop-files.js:43-48). The title above and the sidebar beside are not it. */
export function overDropArea(page: HTMLElement, box: HTMLElement, x: number, y: number): boolean {
	const rows = box.getBoundingClientRect();
	if (x >= rows.left && x <= rows.right && y >= rows.top && y <= rows.bottom) return true;
	const area = page.getBoundingClientRect();
	return y > rows.bottom && y <= area.bottom && x >= area.left && x <= area.right;
}

/** True when the drag carries files from outside the page (the desktop, another program). */
export function hasFiles(dt: DataTransfer | null): boolean {
	return dt !== null && dt.types.includes('Files');
}

export interface FileDropOptions {
	model: PageModel;
	undo: PageUndo;
	readonly: boolean;
	/** The page is locked (D-039): read-only, and a drop onto it says so. */
	locked?: boolean;
}

/** Svelte action on the editor's `.page` root. */
export function fileDrop(
	node: HTMLElement,
	options: FileDropOptions
): { update(o: FileDropOptions): void; destroy(): void } {
	let opts = options;
	let line: HTMLElement | null = null;

	const blocksBox = (): HTMLElement | null => node.querySelector<HTMLElement>(':scope > .blocks');

	/** True when the pointer stands over the rows or the page's empty area below them. */
	function inside(box: HTMLElement, event: DragEvent): boolean {
		return overDropArea(node, box, event.clientX, event.clientY);
	}

	/** The rows as `Gutter.svelte`'s `dragTo` reads them; a file drag drags no rows, so none is excluded. */
	function rowsOf(box: HTMLElement): DropRow[] {
		const rows: DropRow[] = [];
		for (const row of box.querySelectorAll<HTMLElement>(':scope > .blk[data-id]')) {
			const rect = row.getBoundingClientRect();
			rows.push({
				id: row.dataset.id ?? '',
				top: rect.top,
				bottom: rect.bottom,
				left: rect.left,
				right: rect.right,
				indent: parseFloat(row.style.getPropertyValue('--indent')) || 0
			});
		}
		return rows;
	}

	function showLine(target: ReturnType<typeof dropTarget>): void {
		if (line === null) {
			line = document.createElement('div');
			line.className = 'drop-line';
			document.body.append(line);
		}
		line.style.top = `${target.line.top}px`;
		line.style.left = `${target.line.left}px`;
		line.style.width = `${target.line.width}px`;
		line.hidden = false;
	}

	function hideLine(): void {
		if (line !== null) line.hidden = true;
	}

	function removeLine(): void {
		if (line !== null) line.remove();
		line = null;
	}

	function onDragOver(event: DragEvent): void {
		const dt = event.dataTransfer;
		const files = hasFiles(dt);
		if (!files || dt === null) return;
		// A read-only editor (the history panel's preview) only keeps the browser from opening the file: it
		// writes no `dropEffect`, which would overrule the live editor's `copy` while both are mounted.
		if (opts.readonly) {
			event.preventDefault();
			return;
		}
		const box = blocksBox();
		if (box !== null && inside(box, event)) {
			event.preventDefault();
			dt.dropEffect = 'copy';
			showLine(dropTarget(rowsOf(box), box.getBoundingClientRect(), event.clientX, event.clientY, event.clientX));
			return;
		}
		event.preventDefault();
		dt.dropEffect = 'none';
		hideLine();
	}

	function onDragLeave(event: DragEvent): void {
		const files = hasFiles(event.dataTransfer);
		if (!files) return;
		if (event.relatedTarget === null) removeLine();
	}

	function onDrop(event: DragEvent): void {
		const dt = event.dataTransfer;
		const files = hasFiles(dt);
		if (!files || dt === null) return;
		event.preventDefault();
		removeLine();
		const box = blocksBox();
		if (box === null || !inside(box, event)) return;
		if (opts.locked === true) {
			toast(m.toast_page_locked());
			return;
		}
		if (opts.readonly) return;
		const target = dropTarget(rowsOf(box), box.getBoundingClientRect(), event.clientX, event.clientY, event.clientX);
		const { model, undo } = opts;
		const place = { at: target.before === null ? {} : { before: target.before }, indent: target.indent };
		void insertFiles({ model, undo }, [...dt.files], place, null);
	}

	window.addEventListener('dragover', onDragOver);
	window.addEventListener('dragleave', onDragLeave);
	window.addEventListener('drop', onDrop);

	return {
		update(o: FileDropOptions): void {
			opts = o;
		},
		destroy(): void {
			window.removeEventListener('dragover', onDragOver);
			window.removeEventListener('dragleave', onDragLeave);
			window.removeEventListener('drop', onDrop);
			removeLine();
		}
	};
}
