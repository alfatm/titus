// offidia's *Turn into page* (`blocksToPage`, ui-block-menu.js:180-202) over D-022: a text or code block
// gives its text as the new sub-page's title (a code block's first line, offidia's `blockTitleText`) and
// what was nested under it becomes that page's content. The new page's room is its only writer (D-008), so
// this browser first makes the page, has its room write the nested blocks and the title, and only then
// turns its own block into the page block, as one local undo step. The block's text stays in its shared
// text, out of sight (D-011: the editor's `convert` keeps it). A failed call changes nothing here; the
// empty page a made-but-unwritten page leaves stays in the tree (D-022's table).

import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';
import { runPlan } from './block-actions';
import type { ActionCtx } from './block-actions';
import { sameBlocks } from './model/block-data';
import { claimBlocks } from './move-to';
import { PLAIN_TYPES, TEXT_TYPES } from './model/schema';
import type { BlockView } from './model/schema';
import { htmlToText } from './model/sanitize';
import type { Restore } from './model/undo';

/** The title a block gives the page it becomes (offidia's `blockTitleText`, ui-block-menu.js:202): a code
 * block's or an equation block's first line, else the block's plain text; whitespace runs folded to one space,
 * trimmed. */
export function pageTitleOf(view: BlockView): string {
	const raw =
		PLAIN_TYPES.has(view.type) ? ((view.text ?? '').split('\n')[0] ?? '') : htmlToText(view.html ?? '');
	return raw.replace(/\s+/g, ' ').trim();
}

/** Turn block `id` into a sub-page holding its nested blocks: create, write, then one local step (D-022).
 * Nothing happens without `nav.ops` or on a block that shows no text. The answer does nothing at all when
 * the editor was destroyed before it came back, and the source is touched only while the block still
 * stands exactly as it was read — a block or a child edited, grown or gone while the calls ran is kept
 * here too, the sub-page holding the copy (as in *Move to*, D-022). One turn or move per block at a time. */
export async function turnIntoPage(ctx: ActionCtx, id: string, before: Restore): Promise<void> {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const view = ctx.model.block(id);
	if (view === undefined) return;
	const canTurn = TEXT_TYPES.has(view.type) || PLAIN_TYPES.has(view.type);
	if (!canTurn) {
		toast(m.toast_turn_page_text_only());
		return;
	}
	const release = claimBlocks(ctx.model, [id]);
	if (release === null) return; // a move or a turn of this block runs: nothing, not even a toast
	try {
		const data = ctx.model.blockData([id]);
		const kids = data.slice(1).map((b) => ({ ...b, indent: b.indent - 1 }));
		const order = ctx.model.blocks();
		const kidIds = order.slice(ctx.model.index(id) + 1, ctx.model.subtreeEnd(id)).map((b) => b.id);
		const pageId = await ops.createChild();
		const alive = ctx.nav.alive();
		if (!alive) return; // the editor is gone: no turn, no step, no toast
		if (pageId === null) {
			toast(m.toast_turn_page_failed());
			return;
		}
		const written = await ops.append(pageId, kids, pageTitleOf(view), kidIds);
		const stillAlive = ctx.nav.alive();
		if (!stillAlive) return;
		if (!written.ok) {
			// the empty page stays in the tree (D-022's table); the block stands where it stood
			toast(m.toast_turn_page_failed());
			return;
		}
		const now = ctx.model.blockData([id]);
		const unchanged = sameBlocks(data, now);
		if (!unchanged) {
			// the block or a child changed meanwhile, or a peer removed the block: the sub-page holds
			// the copy as it was sent, and this page keeps the blocks too (D-022)
			const title = pageTitleOf(view) || m.editor_ph_title();
			toast(m.turn_page_copied_changed({ title }));
			return;
		}
		const hasText = (blockId: string): boolean => {
			const shown = ctx.model.block(blockId);
			return shown !== undefined && (TEXT_TYPES.has(shown.type) || shown.type === 'code');
		};
		runPlan(ctx, before, {
			run: () => {
				ctx.model.remove(kidIds);
				ctx.model.convert(id, 'page');
				ctx.model.set(id, { page: pageId });
			},
			then: () => {
				const above = ctx.nav.neighbor(id, -1);
				if (above !== undefined && hasText(above)) return { key: above, at: 'end' };
				const below = ctx.nav.neighbor(id, 1);
				if (below !== undefined && hasText(below)) return { key: below, at: 0 };
				return { key: 'title', at: 'end' };
			}
		});
		toast(m.toast_turned_into_page());
	} finally {
		release();
	}
}
