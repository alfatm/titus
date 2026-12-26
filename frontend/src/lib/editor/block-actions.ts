// The block actions of offidia's block menu, block command and keys (`deleteSelection`,
// `duplicateSelection`, `moveSelection`, `turnInto`, `setBlockColor`), each as a plan: what to write, and
// where the caret goes afterwards. A caller runs one as its own undo step (`runPlan`) or wraps it with its
// own change in the same step — the slash menu cuts its `/query` in the very same one. The actions take id
// lists: today every caller passes one id; a block selection (a later area) passes many unchanged.

import * as m from '#lib/paraglide/messages.js';
import { copyText } from '#lib/ui/clipboard';
import { caretInside, caretOffset, codeCaretOffset } from './caret';
import { convertTo, kindOf } from './kinds';
import type { SlashKind } from './kinds';
import { openTexBlock } from './math-chip';
import type { LinePlace } from './gutter';
import { placesOf } from './model/columns';
import type { PageModel, Place } from './model/page';
import { TEXT_TYPES } from './model/schema';
import type { BlockType } from './model/schema';
import type { PageUndo, Restore } from './model/undo';
import type { EditorNav } from './nav';

/** What an action needs from the editor. */
export interface ActionCtx {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
}

/** Where the caret goes once an action's step is done: an editable (`'title'` or a block id) at an offset or its
 * end, or nowhere (left where it is). */
export type CaretTo = { key: string; at: number | 'end' } | null;

/** One action: `run` writes it (inside the caller's undo step); `then`, asked after the step, says where the caret
 * goes. */
export interface Plan {
	run: () => void;
	then: () => CaretTo;
}

/** Run `plan` as one undo step that restores `before`, then put the caret where the plan says. */
export function runPlan(ctx: ActionCtx, before: Restore, plan: Plan): void {
	ctx.undo.structural(before, plan.run);
	const to = plan.then();
	if (to !== null) ctx.nav.focus(to.key, to.at);
}

/** The `Restore` for an action on block `id`: the caret where it sits when it is in that block's editable (code
 * measured as code), the block's start when it is elsewhere, nothing when the block shows no editable. */
export function restoreAt(ctx: ActionCtx, id: string): Restore {
	const el = ctx.nav.el(id);
	if (el === undefined) return null;
	if (!caretInside(el)) return { caret: { id, offset: 0 } };
	const view = ctx.model.block(id);
	const code = view !== undefined && view.type === 'code';
	const offset = code ? codeCaretOffset(el) : caretOffset(el);
	return { caret: { id, offset } };
}

/** The anchor for a block that goes after `id`'s whole subtree: after its last block, in the column it stands in
 * (offidia splices there for a closed toggle, edit-keys.js:169-171); never "before the next block", which at a column's
 * end is another column (D-049). The page's end when `id` is not in the page. */
export function afterSubtree(model: PageModel, id: string): { after?: string } {
	const order = model.blocks();
	const last = order[model.subtreeEnd(id) - 1];
	return last === undefined || model.index(id) < 0 ? {} : { after: last.id };
}

/** A drop's place between rows (`gutter.ts`'s `dropTarget`) as `PageModel.move` and `insert` take it: after a row
 * means after the last block of its subtree that is not among `moving`, so the drop stays in that row's column
 * (D-049). */
export function dropAt(model: PageModel, place: LinePlace, moving: ReadonlySet<string> = new Set()): Place {
	if (place.after === undefined) {
		if (place.before === undefined) return {};
		return place.col === null ? { before: place.before, col: null } : { before: place.before };
	}
	const order = model.blocks();
	const i = order.findIndex((b) => b.id === place.after);
	if (i < 0) return { after: place.after };
	let last = place.after;
	for (let j = i + 1; j < order.length && order[j].indent > order[i].indent; j++) {
		if (!moving.has(order[j].id)) last = order[j].id;
	}
	return { after: last };
}

/** Whether block `id` can move one row up (-1) or down (1): at the page's edge it cannot (the logic of
 * `keys.ts`'s `onMoveBy`, which asks it before recording a step). */
export function canMoveBy(model: PageModel, id: string, dir: 1 | -1): boolean {
	const order = model.blocks();
	const i = order.findIndex((b) => b.id === id);
	if (i < 0) return false;
	if (dir < 0) {
		// the row above: the nearest preceding block at the chunk's depth or shallower (as `moveBy`)
		const ind = order[i].indent;
		let j = i - 1;
		while (j >= 0 && order[j].indent > ind) j--;
		return j >= 0;
	}
	return model.subtreeEnd(id) < order.length;
}

/** The listed ids whose block is live, in page order, without an id that lies inside another listed id's
 * subtree: the heads an action takes, as offidia's `selHeads`. Exported for `block-select.svelte.ts`,
 * which asks the same question of a standing selection. */
export function heads(model: PageModel, ids: readonly string[]): string[] {
	const chosen = new Set(ids);
	const out: string[] = [];
	let covered = 0;
	model.blocks().forEach((b, i) => {
		if (i < covered || !chosen.has(b.id)) return;
		out.push(b.id);
		covered = model.subtreeEnd(b.id);
	});
	return out;
}

/** Each head followed by its whole subtree, in page order: every id the action removes or copies.
 * Exported for `block-select.svelte.ts`, whose `covered()` is exactly this set. */
export function members(model: PageModel, heads: readonly string[]): string[] {
	const order = model.blocks();
	const out: string[] = [];
	for (const id of heads) {
		const i = model.index(id);
		if (i < 0) continue;
		for (const b of order.slice(i, model.subtreeEnd(id))) out.push(b.id);
	}
	return out;
}

/** Whether block `id` is live and shows text a caret can sit in. */
function hasText(model: PageModel, id: string): boolean {
	const view = model.block(id);
	return view !== undefined && (TEXT_TYPES.has(view.type) || view.type === 'code');
}

/** Delete each block with its whole subtree (offidia's `deleteSelection`, select-blocks.js:146-161); a page
 * emptied this way gets its one empty `p` in the same step. */
export function planDelete(ctx: ActionCtx, ids: readonly string[]): Plan | null {
	const firsts = heads(ctx.model, ids);
	if (firsts.length === 0) return null;
	const first = firsts[0];
	const index = ctx.model.index(first);
	const prev = ctx.nav.neighbor(first, -1);
	const all = members(ctx.model, firsts);
	let refill = '';
	return {
		run: () => {
			ctx.model.remove(all);
			if (ctx.model.blocks().length === 0) {
				const fresh = ctx.model.insert({}, [{ type: 'p', indent: 0 }]);
				refill = fresh[0] ?? '';
			}
		},
		then: () => {
			if (refill !== '') return { key: refill, at: 0 };
			if (prev !== undefined && hasText(ctx.model, prev)) return { key: prev, at: 'end' };
			const now = ctx.model.blocks()[index];
			if (now !== undefined && hasText(ctx.model, now.id)) return { key: now.id, at: 0 };
			return { key: 'title', at: 'end' };
		}
	};
}

/** Indent (`dir` 1) or outdent (-1) each of `heads` that `model.canShift` allows, in one step (offidia's
 * `indentSelection`, select-blocks.js:174-178); null when none can move. `then` leaves the caret alone (null). */
export function planIndent(ctx: ActionCtx, heads: readonly string[], dir: 1 | -1): Plan | null {
	const moved = heads.filter((id) => ctx.model.canShift(id, dir));
	if (moved.length === 0) return null;
	return {
		run: () => {
			for (const id of moved) ctx.model.shiftIndent(id, dir);
		},
		then: () => null
	};
}

/** Copy each block with its subtree right after its own subtree (offidia's `duplicateSelection`); the caret
 * goes to the end of the last copy. */
export function planDuplicate(ctx: ActionCtx, ids: readonly string[]): Plan | null {
	const firsts = heads(ctx.model, ids);
	if (firsts.length === 0) return null;
	let last = '';
	return {
		run: () => {
			for (const id of firsts) {
				const copy = ctx.model.duplicate(id);
				if (copy !== '') last = copy;
			}
		},
		then: () => {
			if (last === '') return null;
			return { key: last, at: 'end' };
		}
	};
}

/** Move the block with its subtree one row up or down (offidia's `moveSelection`, one id of it): at the
 * page's edge nothing moves and no step is recorded.
 * `caret`: the offset the caret follows the block at, or null to leave the caret alone. */
export function planMove(ctx: ActionCtx, id: string, dir: 1 | -1, caret: number | null): Plan | null {
	const live = ctx.model.block(id) !== undefined;
	const moves = live && canMoveBy(ctx.model, id, dir);
	if (!moves) return null;
	return {
		run: () => ctx.model.moveBy(id, dir),
		then: () => {
			if (caret === null) return null;
			return { key: id, at: caret };
		}
	};
}

/** Whether the rows `heads` cover (each with its subtree) stand side by side, no row of the page between them:
 * the selection `planMoveRange` moves. One live head is one run. */
export function oneRun(model: PageModel, heads: readonly string[]): boolean {
	const i = model.index(heads[0] ?? '');
	const k = model.index(heads[heads.length - 1] ?? '');
	if (i < 0 || k < 0) return false;
	return model.subtreeEnd(heads[heads.length - 1]) - i === members(model, heads).length;
}

/** Move the selection's blocks one row up or down (offidia's `moveSelection` → `moveChunk`,
 * edit-block-ops.js:76-89): only when the covered rows form ONE contiguous run of the page; the run goes
 * above the previous sibling's whole subtree or below the next one's, as `moveChunk` does, in ONE
 * `model.move` transaction inside the step; null at the page's edge or for a selection that is not one run
 * (offidia's `ranges.length === 1` check). A run whose full-width edge meets a row of columns enters it as `moveBy`
 * does: at the bottom of its last column going up, at the top of its first going down (D-049). One head alone is `planMove(ctx, head, dir, null)`. `then` leaves
 * the caret alone. */
export function planMoveRange(ctx: ActionCtx, heads: readonly string[], dir: 1 | -1): Plan | null {
	if (heads.length === 0) return null;
	if (heads.length === 1) return planMove(ctx, heads[0], dir, null);
	if (!oneRun(ctx.model, heads)) return null;
	const order = ctx.model.blocks();
	const i = ctx.model.index(heads[0]);
	const ids = members(ctx.model, heads);
	const ind = order[i].indent;
	const places = placesOf(order);
	const enters = (edge: string, next: string): boolean => ind === 0 && places.get(edge) == null && places.get(next) != null;
	let at: { before?: string; after?: string };
	if (dir < 0) {
		// the row above: the nearest preceding block at the run's depth or shallower (as `canMoveBy`)
		let j = i - 1;
		while (j >= 0 && order[j].indent > ind) j--;
		if (j < 0) return null;
		at = enters(heads[0], order[j].id) ? { after: order[i - 1].id } : { before: order[j].id };
	} else {
		// below the next block's whole subtree (as `moveBy`), in its column; at the page's end nothing moves
		const end = ctx.model.subtreeEnd(heads[heads.length - 1]);
		if (end >= order.length) return null;
		const nEnd = ctx.model.subtreeEnd(order[end].id);
		at = enters(heads[heads.length - 1], order[end].id) ? { before: order[end].id } : { after: order[nEnd - 1].id };
	}
	return {
		run: () => ctx.model.move(ids, at),
		then: () => null
	};
}

/** Blocks no turn changes, nor any turn makes: a table (D-031) and a database block (D-056). */
const TURNLESS: ReadonlySet<BlockType> = new Set(['table', 'database']);

/** Turn each block into `kind` (offidia's `turnInto` and `turnIntoToggleHeading`): one already of that kind, a table
 * and a database block are skipped, and when none is left no step is recorded. With one block turned the caret goes to its end, or, an
 * equation block having no caret, its editor opens (D-040). */
export function planTurn(ctx: ActionCtx, ids: readonly string[], kind: SlashKind): Plan | null {
	const turned = ids.filter((id) => {
		const view = ctx.model.block(id);
		return view !== undefined && !TURNLESS.has(view.type) && kindOf(view) !== kind;
	});
	if (turned.length === 0) return null;
	return {
		run: () => {
			for (const id of turned) convertTo(ctx.model, id, kind);
		},
		then: () => {
			if (turned.length !== 1) return null;
			if (kind === 'equation') {
				void openTexBlock(turned[0]);
				return null;
			}
			return { key: turned[0], at: 'end' };
		}
	};
}

/** Paint each block `color` (`''` clears — offidia's `setBlockColor`): one already wearing it is skipped,
 * and when none is left no step is recorded. The caret stays. */
export function planPaint(ctx: ActionCtx, ids: readonly string[], color: string): Plan | null {
	const painted = ids.filter((id) => {
		const view = ctx.model.block(id);
		return view !== undefined && (view.color ?? '') !== color;
	});
	if (painted.length === 0) return null;
	return {
		run: () => {
			for (const id of painted) ctx.model.set(id, { color });
		},
		then: () => null
	};
}

/** A link to block `blockId` of page `pageId`: `<origin>/p/<page>#<block>`, the form the seed writes for
 * offidia's block links (`backend/crates/seed/src/doc.rs:188-206`). */
export function blockLink(origin: string, pageId: string, blockId: string): string {
	return `${origin}/p/${pageId}#${blockId}`;
}

/** Copy the link to a block and say so (offidia's `copyBlockLink`). */
export function copyBlockLink(pageId: string, blockId: string): void {
	void copyText(blockLink(location.origin, pageId, blockId), m.toast_block_link_copied());
}
