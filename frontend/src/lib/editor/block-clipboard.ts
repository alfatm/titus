// The copy, cut and paste of a block selection (offidia's `bindSink`, `writeClipboard` and
// `pasteIntoSelection`, select-blocks.js:56-63,184-212, and `pasteBlocks`, import-html-blocks.js:374):
// a copy writes Titus's own JSON beside the HTML and Markdown other apps read, and a paste of that
// JSON back lands as blocks — after the last covered row of a standing selection, or into the block
// the caret sits in. Turning another app's HTML or Markdown into blocks is a later lane; until it
// lands, a foreign clipboard does nothing here that it does not do today.

import * as m from '#lib/paraglide/messages.js';
import { afterSubtree, members } from './block-actions';
import { blocksToMarkdown } from './model/markdown';
import type { PageTitleOf } from './model/markdown';
import type { BlockData, PageModel } from './model/page';
import { htmlToText } from './model/sanitize';
import { BLOCK_TYPES } from './model/schema';
import type { BlockType, BlockView, NewBlock } from './model/schema';

/** Titus's own clipboard type: `{ "titus": 1, "blocks": BlockData[] }`. */
export const BLOCKS_MIME = 'application/x-titus-blocks+json';

/** What `& < > "` become inside the written HTML. */
function esc(s: string): string {
	return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

/** The blocks as HTML for other apps: each block one element — the list kinds as `<li>` with one
 * `<ul>`/`<ol>` per run — the inline HTML as stored, only the code's text and the attributes escaped. */
function blocksToHtml(blocks: readonly BlockView[]): string {
	let out = '';
	let list: 'ul' | 'ol' | null = null;
	const close = (): void => {
		if (list !== null) out += `</${list}>`;
		list = null;
	};
	for (const b of blocks) {
		const html = b.html ?? '';
		const item: 'ul' | 'ol' | null =
			b.type === 'number' ? 'ol' : b.type === 'bullet' || b.type === 'todo' ? 'ul' : null;
		if (item !== null) {
			// a run of items shares one list; the kind changing between them starts the other one
			if (list !== item) {
				close();
				out += `<${item}>`;
				list = item;
			}
			out += `<li>${html}</li>`;
			continue;
		}
		close();
		switch (b.type) {
			case 'h1':
			case 'h2':
			case 'h3':
				out += `<${b.type}>${html}</${b.type}>`;
				break;
			case 'quote':
				out += `<blockquote>${html}</blockquote>`;
				break;
			case 'callout':
				out += `<aside>${html}</aside>`;
				break;
			case 'code':
				out += `<pre><code>${esc(b.text ?? '')}</code></pre>`;
				break;
			case 'divider':
				out += '<hr>';
				break;
			case 'image':
				out += `<img src="${esc(b.src ?? '')}" alt="${esc(b.name ?? '')}">`;
				break;
			case 'file':
				out += `<a href="${esc(b.src ?? '')}">${esc(b.name ?? '')}</a>`;
				break;
			default:
				out += `<p>${html}</p>`;
		}
	}
	close();
	return out;
}

/** Write the blocks `heads` stand for (each with its subtree) to `dt`: Titus's own JSON first, then
 * Markdown for other apps, then HTML; a page mention is named by `titleOf` in the Markdown. */
export function writeBlocks(
	dt: DataTransfer,
	model: PageModel,
	heads: readonly string[],
	titleOf: PageTitleOf
): void {
	dt.setData(BLOCKS_MIME, JSON.stringify({ titus: 1, blocks: model.blockData(heads) }));
	const views = members(model, heads)
		.map((id) => model.block(id))
		.filter((v): v is BlockView => v !== undefined);
	dt.setData('text/plain', blocksToMarkdown(views, m.editor_ph_title(), titleOf));
	dt.setData('text/html', blocksToHtml(views));
}

/** One pasted entry as `BlockData`, or null when it is not one: it needs a known `type`, a finite
 * `indent` ≥ 0 and a string `html`; of the optional fields only the known ones of their own kind stay. */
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
	for (const key of ['lang', 'icon', 'color', 'src', 'name', 'page'] as const) {
		const v = b[key];
		if (typeof v === 'string' && v !== '') out[key] = v;
	}
	if (b.align === 'left' || b.align === 'right') out.align = b.align;
	for (const key of ['size', 'width'] as const) {
		const v = b[key];
		if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[key] = v;
	}
	return out;
}

/** Read `BLOCKS_MIME` from `dt`: the blocks it holds, or null when the type is absent, the payload is
 * not JSON, is not `{ titus: 1, blocks: [...] }`, or holds an entry `dataBlock` refuses — one bad
 * block refuses the whole paste, so a foreign or broken clipboard answers the same null. */
export function readBlocks(dt: DataTransfer | null): BlockData[] | null {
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
		out.push(b);
	}
	return out;
}

/** One `BlockData` at indent `ind` as a block to insert: a code block's stored text goes in as `text`
 * (the model rewrites its `html` from it); every other text arrives as `html` and runs through the
 * model's own sanitising. */
function newBlockOf(b: BlockData, ind: number): NewBlock {
	const nb: NewBlock = { type: b.type, indent: ind };
	if (b.type === 'code') nb.text = htmlToText(b.html);
	else nb.html = b.html;
	for (const key of ['checked', 'open', 'toggle', 'wrap', 'lang', 'icon', 'color', 'src', 'name', 'page', 'size', 'width'] as const) {
		const v = b[key];
		if (v !== undefined) (nb as Record<string, unknown>)[key] = v;
	}
	if (b.align === 'left' || b.align === 'right') nb.align = b.align;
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
