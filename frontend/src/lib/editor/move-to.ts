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
import type { BlockData } from './model/page';
import type { PageModel } from './model/page';
import type { Restore } from './model/undo';
import type { PageTarget } from './page-ops';

/** The ids whose move is in flight — whole subtrees, as `blockData` sends them: *Move to* on a block
 * or on any member of a set block's subtree does nothing until the answer comes back (a second write
 * of the same blocks would land twice on the target). Cleared in a `finally`. */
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

/** Whether a move of any of `ids` — or of any block whose subtree holds one of them — is running now. */
function anyInFlight(model: PageModel, ids: readonly string[]): boolean {
	const covered = sentIds(model, ids);
	return covered.some((id) => inFlight.has(id));
}

/** The fields `dataOf` copies beyond `type`, `indent` and `html`; the values are primitives, so `===`
 * over each answers whether the block changed while the call ran. */
const DATA_FIELDS = [
	'checked',
	'open',
	'toggle',
	'wrap',
	'icon',
	'src',
	'name',
	'align',
	'page',
	'size',
	'width',
	'color',
	'lang'
] as const;

function sameBlock(a: BlockData, b: BlockData): boolean {
	if (a.type !== b.type || a.indent !== b.indent || a.html !== b.html) return false;
	return DATA_FIELDS.every((key) => a[key] === b[key]);
}

/** Deep equality over two `blockData` arrays: what was sent against what the page holds now. */
function sameBlocks(a: readonly BlockData[], b: readonly BlockData[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((block, i) => sameBlock(block, b[i]));
}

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
 * while the call ran is copied and kept (D-022). One move per block at a time. */
export async function moveBlocks(
	ctx: ActionCtx,
	ids: readonly string[],
	target: PageTarget,
	before: Restore
): Promise<void> {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const moving = anyInFlight(ctx.model, ids);
	if (moving) return;
	const blocks = ctx.model.blockData(ids);
	if (blocks.length === 0) return;
	// the whole subtrees stand in, not just the named ids: a move of a block covers its children, so
	// a move of one of them started while this one runs does nothing instead of landing twice
	const held = sentIds(ctx.model, ids);
	for (const id of held) inFlight.add(id);
	try {
		const result = await ops.append(target.id, blocks);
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
		for (const id of held) inFlight.delete(id);
	}
}
