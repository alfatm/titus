// Files from the desktop dropped onto a page (offidia's `onWindowDrop`, drop-files.js:23-49): every file drag is
// prevented, inside the editor or not, so the browser never navigates away to the file. Over the page's `.blocks`
// box, and over the page's own empty area below it (`overDropArea`), the block drag's line shows where they land —
// `dropOn` over the rendered rows, the drag's start taken as the pointer, so the depth follows the row above, and
// beside a block or at a row's edge or gap a new column (D-049) — and the drop writes one block per file there through
// `insertFiles` (images as image blocks, the rest as file blocks). Near the scroller's top or bottom edge the page runs
// on under the drag, and the line follows the rows under the pointer (`drag-scroll.ts`). A drag without files — text, a
// link, the block drag — is left entirely alone. A locked page (D-039) takes no file: the drop says so in a toast and writes nothing.

import { dropAt } from '../block-actions';
import { autoScrollAt, stopAutoScroll } from '../drag-scroll';
import { dropOn } from '../gutter';
import type { Drop } from '../gutter';
import type { PageModel } from '../model/page';
import type { PageUndo } from '../model/undo';
import { findScroller } from '../rubber';
import { drawLine, dropParts } from '../rows';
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
	/** Where the file drag's pointer last stood over the rows, read again as the page runs on under it. */
	let last: { x: number; y: number } | null = null;

	const blocksBox = (): HTMLElement | null => node.querySelector<HTMLElement>(':scope > .blocks');

	/** True when the pointer stands over the rows or the page's empty area below them. */
	function inside(box: HTMLElement, event: DragEvent): boolean {
		return overDropArea(node, box, event.clientX, event.clientY);
	}

	/** Where files dropped at (`x`, `y`) land, as `Gutter.svelte`'s `dragTo` reads the rows; a file drag drags no
	 * rows, so none is excluded, and it comes from outside the page, so it has no start of its own. */
	function targetAt(box: HTMLElement, x: number, y: number): Drop {
		const edge = node.getBoundingClientRect().left;
		return dropOn(dropParts(box, new Set()), box.getBoundingClientRect(), x, y, x, 0, { fromSide: true, edge, whole: false });
	}

	function showLine(target: Drop): void {
		if (line === null) {
			line = document.createElement('div');
			line.className = 'drop-line';
			document.body.append(line);
		}
		drawLine(line, target.line);
	}

	function hideLine(): void {
		if (line !== null) line.hidden = true;
	}

	function removeLine(): void {
		stopAutoScroll(again);
		last = null;
		if (line !== null) line.remove();
		line = null;
	}

	/** The page ran on under the still pointer: the line is drawn again over the rows now under it. */
	function again(): void {
		const box = blocksBox();
		if (box !== null && last !== null) showLine(targetAt(box, last.x, last.y));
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
			showLine(targetAt(box, event.clientX, event.clientY));
			last = { x: event.clientX, y: event.clientY };
			autoScrollAt(event.clientY, again, findScroller(box));
			return;
		}
		event.preventDefault();
		dt.dropEffect = 'none';
		stopAutoScroll(again);
		last = null;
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
		const target = targetAt(box, event.clientX, event.clientY);
		const { model, undo } = opts;
		const at = 'beside' in target.place ? target.place : dropAt(model, target.place);
		const place = { at, indent: target.indent };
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
