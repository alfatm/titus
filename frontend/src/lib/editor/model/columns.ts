// Columns (D-049): a block says itself which column it stands in, `col` = `<row>/<column>`, and its column's share of
// the width, `colw`. No marker block holds a row together, so nothing needs repair: `columnsOf` reads any set of
// blocks, in page order, into full-width blocks and rows of columns, and it is the only reader of `col`. Reading never
// changes page order: what is drawn, walked, copied and exported is page order, grouped.

import type { BlockView } from './schema';

/** The most columns a row shows: a block naming a sixth and later column is read in the fifth. */
export const MAX_COLUMNS = 5;

/** A column's smallest and largest share of the width. */
export const SHARE_MIN = 0.1;
export const SHARE_MAX = 10;

const COL = /^([a-z0-9]{1,16})\/([a-z0-9]{1,16})$/;

/** What reading needs of a block. */
export type ColumnBlock = Pick<BlockView, 'indent' | 'col' | 'colw'>;

/** One column of a row: its key, its share of the width, and its blocks in page order. */
export interface Column<B extends ColumnBlock = BlockView> {
	key: string;
	share: number;
	blocks: B[];
}

/** A row of two to five columns, under its name. */
export interface ColumnRow<B extends ColumnBlock = BlockView> {
	row: string;
	cols: Column<B>[];
}

/** One full-width block. */
export interface FullBlock<B extends ColumnBlock = BlockView> {
	block: B;
}

/** A part of a page as read: one full-width block, or a row of columns. */
export type PagePart<B extends ColumnBlock = BlockView> = FullBlock<B> | ColumnRow<B>;

/** Where a block is read: its row and column and the column's share, or null at full width. */
export interface Placed {
	row: string;
	key: string;
	share: number;
}

/** A peer's `col` as it may stand: `<row>/<column>`, each 1 to 16 characters of `a-z0-9`; anything else is absent. */
export function validCol(value: unknown): string | undefined {
	return typeof value === 'string' && COL.test(value) ? value : undefined;
}

/** A peer's `colw` as it may stand: a finite number from 0.1 to 10, rounded to a thousandth; anything else is absent. */
export function validShare(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < SHARE_MIN || value > SHARE_MAX) return undefined;
	return Math.round(value * 1000) / 1000;
}

/** A fresh name for a row or a column: 8 characters of `a-z0-9` from the CSPRNG. */
export function newName(): string {
	const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
	const bytes = new Uint8Array(8);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => alphabet.charAt(b % alphabet.length)).join('');
}

/** The row and column a valid `col` names. */
export function splitCol(col: string | undefined): { row: string; key: string } | undefined {
	const hit = col === undefined ? null : COL.exec(col);
	return hit === null ? undefined : { row: hit[1], key: hit[2] };
}

/** Whether a part is a row of columns. */
export function isRow<B extends ColumnBlock>(part: PagePart<B>): part is ColumnRow<B> {
	return 'cols' in part;
}

interface OpenColumn<B extends ColumnBlock> {
	key: string;
	share: number | undefined;
	blocks: B[];
}

/**
 * The blocks, in page order, read into parts:
 * 1. only a block at depth 0 has a column of its own; a deeper one stands where the nearest depth-0 block before it
 *    stands, and one with no depth-0 block before it is full width;
 * 2. a row is a run of neighbouring depth-0 blocks whose `col` names one row; its name after a break is another row;
 * 3. columns stand in the order they first appear in the run; a block naming a column already left is read in the
 *    column it stands after;
 * 4. a sixth and later column is read in the fifth; a run of one column is no row, its blocks full width;
 * 5. a column's share is the first valid `colw` among its depth-0 blocks, else 1.
 * Every block comes back exactly once, in its place: the parts, flattened, are `blocks`.
 */
export function columnsOf<B extends ColumnBlock = BlockView>(blocks: readonly B[]): PagePart<B>[] {
	const parts: PagePart<B>[] = [];
	let run: { row: string; cols: OpenColumn<B>[] } | null = null;
	const close = (): void => {
		if (run === null) return;
		const cols = run.cols;
		if (cols.length === 1) {
			for (const block of cols[0].blocks) parts.push({ block });
		} else {
			parts.push({ row: run.row, cols: cols.map((c) => ({ key: c.key, share: c.share ?? 1, blocks: c.blocks })) });
		}
		run = null;
	};
	for (const block of blocks) {
		if (block.indent > 0) {
			const open = run?.cols.at(-1);
			if (open !== undefined) open.blocks.push(block);
			else parts.push({ block });
			continue;
		}
		const named = splitCol(validCol(block.col));
		if (named === undefined) {
			close();
			parts.push({ block });
			continue;
		}
		if (run === null || run.row !== named.row) {
			close();
			run = { row: named.row, cols: [] };
		}
		const known = run.cols.some((c) => c.key === named.key);
		if (!known && run.cols.length < MAX_COLUMNS) run.cols.push({ key: named.key, share: undefined, blocks: [] });
		// the newest column: the one named when it is new, else the one this block stands after
		const into = run.cols[run.cols.length - 1];
		into.blocks.push(block);
		into.share ??= validShare(block.colw);
	}
	close();
	return parts;
}

/** The parts flattened back into page order. */
export function flatten<B extends ColumnBlock>(parts: readonly PagePart<B>[]): B[] {
	return parts.flatMap((part) => (isRow(part) ? part.cols.flatMap((c) => c.blocks) : [part.block]));
}

/** Where each block is read, by id: its row, column and share, or null at full width. */
export function placesOf<B extends ColumnBlock & { id: string }>(blocks: readonly B[]): Map<string, Placed | null> {
	const out = new Map<string, Placed | null>();
	for (const part of columnsOf(blocks)) {
		if (!isRow(part)) {
			out.set(part.block.id, null);
			continue;
		}
		for (const c of part.cols) for (const b of c.blocks) out.set(b.id, { row: part.row, key: c.key, share: c.share });
	}
	return out;
}

/** Whether the blocks `ids` stand in two or more columns of one drawn row of `blocks` (in page order): such a set is a
 * row carried whole, which lands at full width only. Two rows under one name are two rows here too. */
export function holdsRow<B extends ColumnBlock & { id: string }>(blocks: readonly B[], ids: Iterable<string>): boolean {
	const chosen = new Set(ids);
	for (const part of columnsOf(blocks)) {
		if (!isRow(part)) continue;
		const touched = part.cols.filter((c) => c.blocks.some((b) => chosen.has(b.id)));
		if (touched.length > 1) return true;
	}
	return false;
}
