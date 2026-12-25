// The code block's copy and wrap tools (offidia's `copyCode`, `toggleCodeWrap` and `codeMenuItems`,
// block-code.js): the corner buttons of `Block.svelte` and the block menu's *Code* section run these
// same functions, as do the three buttons that show a Mermaid diagram's code, both or the diagram alone (D-048). The
// caption and the highlighting of offidia's file are not here: a code block's text is its code, so a caption needs a
// field of its own, and highlighting is another lane.

import { Code, Copy, Network, Rows2, WrapText } from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';
import { copyText } from '#lib/ui/clipboard';
import type { ActionCtx } from './block-actions';
import type { ActionRow } from './block-menu';
import { isMermaid, shownView } from './mermaid';
import type { DiagramView } from './model/schema';
import type { PageModel } from './model/page';
import type { Restore } from './model/undo';

/**
 * Copy the code block `id`'s text (offidia's `copyCode`): the model's `text`, `\n` as stored, with
 * `copyText(text, m.code_copied_toast())`. A block gone or not `code` copies nothing. Whether it was copied.
 */
export function copyCode(model: PageModel, id: string): Promise<boolean> {
	const block = model.block(id);
	if (block === undefined || block.type !== 'code') return Promise.resolve(false);
	return copyText(block.text ?? '', m.code_copied_toast());
}

/**
 * Flip the code block's `wrap` (offidia's `toggleCodeWrap`) as one `structural` step whose restore
 * puts the caret back where it is (`before`); the caret stays in the block. Off is the field's
 * absence, so turning it off deletes it (`model.set`). A block gone or not `code` changes nothing.
 */
export function toggleWrap(ctx: ActionCtx, id: string, before: Restore): void {
	const block = ctx.model.block(id);
	if (block === undefined || block.type !== 'code') return;
	const wrap = block.wrap === true;
	ctx.undo.structural(before, () => ctx.model.set(id, { wrap: !wrap }));
}

/**
 * Show the Mermaid diagram's block `id` as `shown` (D-048): its code, both, or the diagram alone, for everybody, as one
 * `structural` step whose restore puts the caret or the selection back (`before`). The view already chosen records no
 * step; a block gone, or no longer a diagram, changes nothing. Whether it changed.
 */
export function setDiagramView(ctx: ActionCtx, id: string, shown: DiagramView, before: Restore): boolean {
	const block = ctx.model.block(id);
	if (block === undefined || !isMermaid(block) || block.mview === shown) return false;
	ctx.undo.structural(before, () => ctx.model.set(id, { mview: shown }));
	return true;
}

/** The block menu's rows over one code block (offidia's `codeMenuItems`): *Copy code* and *Wrap lines*,
 * the wrap row checked while `wrap` is on, and over a Mermaid diagram its three views first, the one shown checked
 * (D-048). Empty for any other type. */
export function codeRows(ctx: ActionCtx, id: string, before: Restore): ActionRow[] {
	const view = ctx.model.block(id);
	if (view === undefined || view.type !== 'code') return [];
	const shown = shownView(view, false);
	const views: ActionRow[] = !isMermaid(view)
		? []
		: [
				{
					item: {
						label: m.mermaid_row_code(),
						icon: Code,
						checked: shown === 'code',
						action: () => void setDiagramView(ctx, id, 'code', before)
					},
					words: ['code', 'source', 'код', 'исходник']
				},
				{
					item: {
						label: m.mermaid_row_split(),
						icon: Rows2,
						checked: shown === 'split',
						action: () => void setDiagramView(ctx, id, 'split', before)
					},
					words: ['both', 'code and diagram', 'вместе', 'код и схема']
				},
				{
					item: {
						label: m.mermaid_row_diagram(),
						icon: Network,
						checked: shown === 'preview',
						action: () => void setDiagramView(ctx, id, 'preview', before)
					},
					words: ['diagram', 'preview', 'схема', 'диаграмма']
				}
			];
	return [
		...views,
		{
			item: { label: m.code_copy_row(), icon: Copy, action: () => void copyCode(ctx.model, id) },
			words: ['copy', 'copy code', 'clipboard', 'копировать', 'код', 'буфер обмена']
		},
		{
			item: {
				label: m.code_wrap_row(),
				icon: WrapText,
				checked: view.wrap === true,
				action: () => toggleWrap(ctx, id, before)
			},
			words: ['wrap', 'wrap lines', 'long lines', 'перенос', 'переносить', 'длинные строки']
		}
	];
}
