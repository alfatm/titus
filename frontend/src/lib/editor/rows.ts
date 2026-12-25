// The drawn rows of a page, the one door every reader of them walks (D-049): a row stands in the rows' box
// (`.blocks`) at full width, or in a column of a row of columns (`.blocks > .cols > .col`). In document order they are
// page order, whatever column they stand in; their boxes, part by part, are what the pointer's geometry reads
// (`gutter.ts`).

import type { BlockView } from './model/schema';
import type { ColBox, DropLine, DropRow, PartBox, RowBox } from './gutter';

/** A drawn row: its block and, for a numbered list, its number. */
export interface DrawnRow {
	view: BlockView;
	num: number;
}

/** A drawn row of columns: its name, and each column's key, share and drawn rows. `id` tells it from every other row of
 * the page: its name, and for a name met again after a break (another row, D-049) which one in page order it is. */
export interface DrawnCols {
	id: string;
	name: string;
	cols: { key: string; share: number; rows: DrawnRow[] }[];
}

/** Every drawn row, full width and in the columns, and nothing a block draws inside itself. */
const ROWS = ':scope > .blk[data-id], :scope > .cols > .col > .blk[data-id]';

/** The drawn rows under the rows' box `blocks`, in page order. */
export function rowEls(blocks: HTMLElement): HTMLElement[] {
	return [...blocks.querySelectorAll<HTMLElement>(ROWS)];
}

/** The drawn row of block `id` under the rows' box `blocks`, or null. */
export function rowEl(blocks: HTMLElement, id: string): HTMLElement | null {
	const key = CSS.escape(id);
	return blocks.querySelector<HTMLElement>(
		`:scope > .blk[data-id="${key}"], :scope > .cols > .col > .blk[data-id="${key}"]`
	);
}

/** The column key (`<row>/<column>`) row element `row` stands in, or undefined at full width. */
export function colOfRow(row: HTMLElement): string | undefined {
	const col = row.parentElement;
	return col !== null && col.classList.contains('col') ? col.dataset.col : undefined;
}

/** The drawn parts under `blocks` as boxes, top to bottom, each row read by `read` (null: left out), which is told the
 * column it stands in, or null at full width. */
export function partBoxes<R extends RowBox>(
	blocks: HTMLElement,
	read: (row: HTMLElement, col: HTMLElement | null) => R | null
): PartBox<R>[] {
	const out: PartBox<R>[] = [];
	for (const child of blocks.children) {
		if (!(child instanceof HTMLElement)) continue;
		if (child.matches('.blk[data-id]')) {
			const row = read(child, null);
			if (row !== null) out.push(row);
			continue;
		}
		if (!child.classList.contains('cols')) continue;
		const box = child.getBoundingClientRect();
		const cols: ColBox<R>[] = [];
		for (const col of child.children) {
			if (!(col instanceof HTMLElement) || !col.classList.contains('col')) continue;
			const r = col.getBoundingClientRect();
			const rows: R[] = [];
			for (const el of col.children) {
				if (!(el instanceof HTMLElement) || !el.matches('.blk[data-id]')) continue;
				const row = read(el, col);
				if (row !== null) rows.push(row);
			}
			cols.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, rows });
		}
		out.push({ top: box.top, bottom: box.bottom, cols });
	}
	return out;
}

/** A row's id and vertical extent, as the gutter and the band read it. */
export function rowBox(row: HTMLElement): RowBox {
	const r = row.getBoundingClientRect();
	return { id: row.dataset.id ?? '', top: r.top, bottom: r.bottom };
}

/** The drawn parts as a drop reads them (`dropOn`), but the rows in `skip`: in a column, each row with the column's key
 * and box. */
export function dropParts(blocks: HTMLElement, skip: ReadonlySet<string>): PartBox<DropRow>[] {
	return partBoxes<DropRow>(blocks, (row, col) => {
		const id = row.dataset.id ?? '';
		if (skip.has(id)) return null;
		const r = row.getBoundingClientRect();
		const c = col?.getBoundingClientRect();
		return {
			id,
			top: r.top,
			bottom: r.bottom,
			left: r.left,
			right: r.right,
			indent: parseFloat(row.style.getPropertyValue('--indent')) || 0,
			...(col === null || c === undefined
				? {}
				: { col: col.dataset.col ?? '', box: { left: c.left, right: c.right, top: c.top, bottom: c.bottom } })
		};
	});
}

/** Stand the drop line `el` where `line` says: lying between rows, or upright for a new column. */
export function drawLine(el: HTMLElement, line: DropLine): void {
	el.style.top = `${line.top}px`;
	el.style.left = `${line.left}px`;
	el.style.width = `${line.width}px`;
	el.style.height = line.height === undefined ? '' : `${line.height}px`;
	el.hidden = false;
}
