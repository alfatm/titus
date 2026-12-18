// offidia's *Move to* (ui-block-menu.js:138-178, drag-blocks.js:218-237) over D-022: the picker is a filter
// menu (G3C) under the block's row listing the standing pages; picking one sends the block with its whole
// subtree, as the editor shows it, to the target page's room. Only once that answer says the blocks are
// stored does the source delete them — as one undo step, restoring the caret as it was when the menu opened.
// Nothing is removed when the write fails; while the call runs the editor is not blocked.

import { FileText } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';
import type { MenuEntry } from '#lib/ui/menu';
import { openFilterMenu } from '#lib/ui/menu-filter';
import { planDelete, runPlan } from './block-actions';
import type { ActionCtx } from './block-actions';
import type { Restore } from './model/undo';
import type { PageTarget } from './page-ops';

/** The picker's entries for `query` over `targets` (pure, for tests and the picker): the targets whose title
 * (or *Untitled*) holds the typed text, case ignored, at most 30, each the page's mark or the `FileText`
 * icon and its title, the parent's title as its hint; none → one disabled row. */
export function moveToEntries(
	targets: readonly PageTarget[],
	query: string,
	pick: (target: PageTarget) => void
): MenuEntry[] {
	const q = query.trim().toLowerCase();
	const found = targets
		.filter((target) => (target.title || m.editor_ph_title()).toLowerCase().includes(q))
		.slice(0, 30);
	const section: MenuEntry = { section: m.move_to_section() };
	if (found.length === 0) return [section, { label: m.move_to_none(), disabled: true }];
	return [
		section,
		...found.map((target) => ({
			label: target.title || m.editor_ph_title(),
			icon: target.icon ?? FileText,
			hint: target.parentTitle || undefined,
			action: () => pick(target)
		}))
	];
}

/** Open the picker under block `ids[0]`'s row and move `ids` to the page picked. Nothing when `ctx.nav.ops` is null. */
export function openMoveTo(ctx: ActionCtx, ids: readonly string[], before: Restore): void {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const row = document.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(ids[0])}"]`);
	if (row === null) return;
	void ops.targets().then(
		(targets) => {
			openFilterMenu({
				under: row.getBoundingClientRect(),
				placeholder: m.move_to_placeholder(),
				label: m.move_to_label(),
				entries: (query) =>
					moveToEntries(targets, query, (target) => {
						void moveBlocks(ctx, ids, target, before);
					})
			});
		},
		() => toast(m.toast_move_failed())
	);
}

/** Move `ids` to `target` (exported for tests): the write, then the removal as one step, then the toast. */
export async function moveBlocks(
	ctx: ActionCtx,
	ids: readonly string[],
	target: PageTarget,
	before: Restore
): Promise<void> {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const blocks = ctx.model.blockData(ids);
	if (blocks.length === 0) return;
	const result = await ops.append(target.id, blocks);
	if (!result.ok) {
		// nothing of the source is touched: the blocks stand where they stood
		switch (result.reason) {
			case 'gone':
				toast(m.toast_move_gone());
				break;
			case 'too-large':
				toast(m.toast_move_too_large());
				break;
			case 'failed':
				toast(m.toast_move_failed());
		}
		return;
	}
	const plan = planDelete(ctx, ids);
	if (plan !== null) runPlan(ctx, before, plan);
	toast(m.toast_moved_to({ title: target.title || m.editor_ph_title() }));
}
