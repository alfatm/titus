// The copy, cut and paste of a block selection (offidia's `bindSink`, `writeClipboard` and
// `pasteIntoSelection`, select-blocks.js:56-63,184-212, and `pasteBlocks`, import-html-blocks.js:374):
// a copy writes Titus's own JSON beside the HTML and Markdown other apps read, and a paste of that
// JSON back lands as blocks — after the last covered row of a standing selection, or into the block
// the caret sits in. Turning another app's HTML or Markdown into blocks is a later lane; until it
// lands, a foreign clipboard does nothing here that it does not do today. The JSON carries a table's grid
// (D-031); a table whose grid is malformed or past the limits refuses the whole clipboard, as any bad block does.

import * as m from '#lib/paraglide/messages.js';
import { afterSubtree, members } from './block-actions';
import { filterBlock } from './model/comment-marks';
import type { MarkFilter } from './model/comment-marks';
import { blocksToHtml } from './model/html';
import { blocksToMarkdown } from './model/markdown';
import type { PageTitleOf } from './model/markdown';
import type { BlockData, PageModel } from './model/page';
import { htmlToText, sanitizeInline } from './model/sanitize';
import { validCol, validShare } from './model/columns';
import { BLOCK_TYPES, mviewOf, PLAIN_TYPES, viewSetOf } from './model/schema';
import type { BlockType, BlockView, NewBlock, TableData } from './model/schema';
import { tableFits } from './model/table';
import type { MentionPage } from './page-ops';

/** Titus's own clipboard type: `{ "titus": 1, "blocks": BlockData[] }`. */
export const BLOCKS_MIME = 'application/x-titus-blocks+json';

/** Write the blocks `heads` stand for (each with its subtree) to `dt`: Titus's own JSON first, then
 * Markdown for other apps, then HTML; a page mention is named by `titleOf` in both, a breadcrumb writes `trail`. */
export function writeBlocks(
	dt: DataTransfer,
	model: PageModel,
	heads: readonly string[],
	titleOf: PageTitleOf,
	trail: readonly MentionPage[]
): void {
	dt.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks: model.blockData(heads) }));
	const views = members(model, heads)
		.map((id) => model.block(id))
		.filter((v): v is BlockView => v !== undefined);
	dt.setData('text/plain', blocksToMarkdown(views, m.editor_ph_title(), titleOf, undefined, trail));
	dt.setData('text/html', blocksToHtml(views, m.editor_ph_title(), titleOf, undefined, trail));
}

/** Whether `v` is a plain object (not null, not an array). */
function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A pasted `table` field as a grid, or null when it is not one: an object whose `cols` is an array of objects and
 * whose `rows` is an array of objects each with a `cells` array of objects each with a string `html`. Kept beside
 * that: `hrow` / `hcol` when `true`; a column's `width` when a finite number > 0; a `color` (column, row, cell) when a
 * string — the model clamps the widths and checks the colours as it writes (`writeTable`). Null too when the grid
 * fails `tableFits`. */
function tableDataOf(raw: unknown): TableData | null {
	if (!isRecord(raw) || !Array.isArray(raw.cols) || !Array.isArray(raw.rows)) return null;
	const data: TableData = { cols: [], rows: [] };
	if (raw.hrow === true) data.hrow = true;
	if (raw.hcol === true) data.hcol = true;
	for (const col of raw.cols as unknown[]) {
		if (!isRecord(col)) return null;
		const out: TableData['cols'][number] = {};
		if (typeof col.width === 'number' && Number.isFinite(col.width) && col.width > 0) out.width = col.width;
		if (typeof col.color === 'string') out.color = col.color;
		data.cols.push(out);
	}
	for (const row of raw.rows as unknown[]) {
		if (!isRecord(row) || !Array.isArray(row.cells)) return null;
		const out: TableData['rows'][number] = { cells: [] };
		if (typeof row.color === 'string') out.color = row.color;
		for (const cell of row.cells as unknown[]) {
			if (!isRecord(cell) || typeof cell.html !== 'string') return null;
			const next: { html: string; color?: string } = { html: cell.html };
			if (typeof cell.color === 'string') next.color = cell.color;
			out.cells.push(next);
		}
		data.rows.push(out);
	}
	return tableFits(data) ? data : null;
}

/** One pasted entry as `BlockData`, or null when it is not one: it needs a known `type`, a finite
 * `indent` ≥ 0 and a string `html`, and a table its grid (`tableDataOf`); of the optional fields only
 * the known ones of their own kind stay. */
function dataBlock(one: unknown): BlockData | null {
	if (typeof one !== 'object' || one === null || Array.isArray(one)) return null;
	const b = one as Record<string, unknown>;
	if (typeof b.type !== 'string' || !BLOCK_TYPES.has(b.type)) return null;
	if (typeof b.indent !== 'number' || !Number.isFinite(b.indent) || b.indent < 0) return null;
	if (typeof b.html !== 'string') return null;
	const out: BlockData = { type: b.type as BlockType, indent: b.indent, html: b.html };
	for (const key of ['checked', 'open', 'toggle', 'wrap'] as const) {
		if (b[key] === true) out[key] = true;
	}
	for (const key of ['lang', 'icon', 'color', 'src', 'name', 'page', 'desc', 'thumb'] as const) {
		const v = b[key];
		if (typeof v === 'string' && v !== '') out[key] = v;
	}
	const mview = mviewOf(b.mview);
	if (mview !== undefined) out.mview = mview;
	const set = viewSetOf(b.set);
	if (set !== undefined) out.set = set;
	const col = validCol(b.col);
	if (col !== undefined) out.col = col;
	const colw = validShare(b.colw);
	if (colw !== undefined) out.colw = colw;
	if (b.align === 'left' || b.align === 'right') out.align = b.align;
	for (const key of ['size', 'width', 'height'] as const) {
		const v = b[key];
		if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[key] = v;
	}
	if (out.type === 'table') {
		const table = tableDataOf(b.table);
		if (table === null) return null;
		out.table = table;
	}
	return out;
}

/** `html` in the form the sanitiser keeps when it holds a comment's mark, else as it is: the clipboard is anyone's,
 * and a mark is read past only in that form (one span holding a colour too becomes two). */
function canonMarks(html: string): string {
	return html.includes('data-comment') ? sanitizeInline(html) : html;
}

/** `b` with its text and cells read through `canonMarks`, then without the marks `keep` refuses. */
function ownMarks(b: BlockData, keep: MarkFilter | undefined): BlockData {
	const canon: BlockData = { ...b, html: canonMarks(b.html) };
	if (b.table !== undefined) {
		const rows = b.table.rows.map((row) => ({
			...row,
			cells: row.cells.map((cell) => ({ ...cell, html: canonMarks(cell.html) }))
		}));
		canon.table = { ...b.table, rows };
	}
	return filterBlock(canon, keep);
}

/** Read `BLOCKS_MIME` from `dt`: the blocks it holds, or null when the type is absent, the payload is
 * not JSON, is not `{ titus: 1, blocks: [...] }`, or holds an entry `dataBlock` refuses — one bad
 * block refuses the whole paste, so a foreign or broken clipboard answers the same null. Each block comes without
 * the comment marks `keep` refuses (all of them by default: a mark stands for a thread of the page it was copied
 * from, D-035). */
export function readBlocks(dt: DataTransfer | null, keep?: MarkFilter): BlockData[] | null {
	if (dt === null) return null;
	const raw = dt.getData(BLOCKS_MIME);
	if (raw === '') return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	const clip = parsed as { titus?: unknown; blocks?: unknown };
	if (clip.titus !== 1 || !Array.isArray(clip.blocks)) return null;
	const out: BlockData[] = [];
	for (const one of clip.blocks) {
		const b = dataBlock(one);
		if (b === null) return null;
		out.push(ownMarks(b, keep));
	}
	return out;
}

/** One `BlockData` at indent `ind` as a block to insert: a plain block's stored text goes in as `text`
 * (the model rewrites its `html` from it); every other text arrives as `html` and runs through the
 * model's own sanitising. */
function newBlockOf(b: BlockData, ind: number): NewBlock {
	const nb: NewBlock = { type: b.type, indent: ind };
	if (PLAIN_TYPES.has(b.type)) nb.text = htmlToText(b.html);
	else nb.html = b.html;
	for (const key of ['checked', 'open', 'toggle', 'wrap', 'mview', 'lang', 'icon', 'color', 'src', 'name', 'page', 'set', 'size', 'width', 'height', 'desc', 'thumb', 'col', 'colw'] as const) {
		const v = b[key];
		if (v !== undefined) (nb as Record<string, unknown>)[key] = v;
	}
	if (b.align === 'left' || b.align === 'right') nb.align = b.align;
	if (b.table !== undefined) nb.table = b.table;
	return nb;
}

/** `blocks` as blocks to insert with their indents rebased so the first sits at `indent` (offidia's
 * re-indent, select-blocks.js:206-207) and none goes deeper than the one before it plus one. Exported
 * for `Block.svelte`, whose empty-paragraph paste anchors right after the replaced block — where
 * `insertBlocks`, which anchors after its whole subtree, does not fit. */
export function rebaseIndents(blocks: readonly BlockData[], indent: number): NewBlock[] {
	const delta = indent - (blocks.length > 0 ? (blocks[0] as BlockData).indent : 0);
	let prev = indent;
	return blocks.map((b) => {
		const ind = Math.max(0, Math.min(prev + 1, b.indent + delta));
		prev = ind;
		return newBlockOf(b, ind);
	});
}

/** Insert `blocks` after the block `after` — after its whole subtree — with their indents rebased so
 * the first sits at `indent`, in the caller's transaction; the model sanitises the text (offidia's
 * `pasteIntoSelection` splices at the covered run's end, select-blocks.js:204-209). Answers the new
 * ids of the pasted heads: the blocks that sit at the first block's depth. */
export function insertBlocks(
	model: PageModel,
	after: string,
	indent: number,
	blocks: readonly BlockData[]
): string[] {
	if (blocks.length === 0 || model.block(after) === undefined) return [];
	const fresh = rebaseIndents(blocks, indent);
	const ids = model.insert(afterSubtree(model, after), fresh);
	const heads: string[] = [];
	fresh.forEach((nb, i) => {
		if (nb.indent === indent) heads.push(ids[i] as string);
	});
	return heads;
}
