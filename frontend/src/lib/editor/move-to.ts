// offidia's *Move to* (ui-block-menu.js:138-178, drag-blocks.js:218-237) over D-022: the picker is a filter
// menu (G3C) under the block's row listing the standing pages; picking one sends the block with its whole
// subtree, as the editor shows it, to the target page's room. Only once that answer says the blocks are
// stored does the source delete them — as one undo step, restoring the caret as it was when the menu opened.
// Nothing is removed when the write fails; while the call runs the editor is not blocked.

import { FileText } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import { drawableIcon } from '#lib/ui/page-icon';
import { toast } from '#lib/ui/toast.svelte';
import type { MenuEntry } from '#lib/ui/menu';
import { openFilterMenu } from '#lib/ui/menu-filter';
import { planDelete, runPlan } from './block-actions';
import type { ActionCtx } from './block-actions';
import { sameBlocks } from './model/block-data';
import type { PageModel } from './model/page';
import type { Restore } from './model/undo';
import type { PageTarget } from './page-ops';

/** The ids whose *Move to* or *Turn into page* is in flight — whole subtrees, as `blockData` sends them:
 * either action on a block, or on any member of a claimed block's subtree, does nothing until the answer
 * comes back (a second write of the same blocks would land twice on the target). Released in a `finally`. */
const inFlight = new Set<string>();

/** The ids `blockData(ids)` would send: every named block with its whole subtree, one id once even
 * when two named blocks share a subtree. */
function sentIds(model: PageModel, ids: readonly string[]): string[] {
	const order = model.blocks();
	const out = new Set<string>();
	for (const id of ids) {
		const i = order.findIndex((b) => b.id === id);
		if (i < 0) continue;
		const end = model.subtreeEnd(id);
		for (const entry of order.slice(i, end)) out.add(entry.id);
	}
	return [...out];
}

/** Whether a move or a turn of any of `ids` — or of any block whose subtree holds one of them — runs now. */
export function anyInFlight(model: PageModel, ids: readonly string[]): boolean {
	const covered = sentIds(model, ids);
	return covered.some((id) => inFlight.has(id));
}

/** Claim `ids` and their subtrees for one flow — *Move to* or *Turn into page*, one per block at a time
 * (D-022): null when any of them is claimed already, else a release function to call once the flow ends. */
export function claimBlocks(model: PageModel, ids: readonly string[]): (() => void) | null {
	const busy = anyInFlight(model, ids);
	if (busy) return null;
	const held = sentIds(model, ids);
	for (const id of held) inFlight.add(id);
	return () => {
		for (const id of held) inFlight.delete(id);
	};
}

/** The *Move to* picker's entries for `query` over `targets` (pure, for tests and the picker). */
export function moveToEntries(
	targets: readonly PageTarget[],
	query: string,
	pick: (target: PageTarget) => void
): MenuEntry[] {
	return pageEntries(targets, query, pick, m.move_to_section(), m.move_to_none());
}

/** A page picker's entries for `query` over `targets`, under the title `section`: the targets whose title
 * (or *Untitled*) holds the typed text, case ignored, at most 30, each the page's mark or the `FileText`
 * icon and its title, the parent's title as its hint; none → one disabled `none` row. Shared by *Move to*
 * and the slash menu's *Link to page*. */
export function pageEntries(
	targets: readonly PageTarget[],
	query: string,
	pick: (target: PageTarget) => void,
	section: string,
	none: string
): MenuEntry[] {
	const q = query.trim().toLowerCase();
	const found = targets
		.filter((target) => (target.title || m.editor_ph_title()).toLowerCase().includes(q))
		.slice(0, 30);
	const head: MenuEntry = { section };
	if (found.length === 0) return [head, { label: none, disabled: true }];
	return [
		head,
		...found.map((target) => ({
			label: target.title || m.editor_ph_title(),
			icon: drawableIcon(target.icon) ?? FileText,
			hint: target.parentTitle || undefined,
			action: () => pick(target)
		}))
	];
}

/** Open the picker under block `ids[0]`'s row and move `ids` to the page picked. Nothing when `ctx.nav.ops` is null. */
export function openMoveTo(ctx: ActionCtx, ids: readonly string[], before: Restore): void {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const moving = anyInFlight(ctx.model, ids);
	if (moving) return;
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

/** Move `ids` to `target` (exported for tests): the write, then the removal as one step, then the toast.
 * The answer does nothing at all when the editor was destroyed before it came back, and the source is
 * removed only while it still holds exactly the blocks that were sent — a block edited, or grown a child,
 * while the call ran is copied and kept (D-022). Each block names its own id here, so links to it follow it
 * (D-022). One move per block at a time. */
export async function moveBlocks(
	ctx: ActionCtx,
	ids: readonly string[],
	target: PageTarget,
	before: Restore
): Promise<void> {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const blocks = ctx.model.blockData(ids);
	// each block's own id, from the very walk that took the blocks: one for one, so each forward names its block
	const from = ctx.model.blockIds(ids);
	if (blocks.length === 0) return;
	// the whole subtrees are claimed, not just the named ids: a move of a block covers its children, so
	// a move or a turn of one of them started while this one runs does nothing instead of landing twice
	const release = claimBlocks(ctx.model, ids);
	if (release === null) return;
	try {
		const result = await ops.append(target.id, blocks, undefined, from);
		const alive = ctx.nav.alive();
		if (!alive) return; // the editor is gone: no removal, no undo step, no toast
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
		const now = ctx.model.blockData(ids);
		const unchanged = sameBlocks(blocks, now);
		if (!unchanged) {
			// the page moved under the call: the target holds the copy as it was sent, the source stays
			toast(m.move_to_copied_changed({ title: target.title || m.editor_ph_title() }));
			return;
		}
		const plan = planDelete(ctx, ids);
		if (plan !== null) runPlan(ctx, before, plan);
		toast(m.toast_moved_to({ title: target.title || m.editor_ph_title() }));
	} finally {
		release();
	}
}
