/**
 * The page's folds and the plan Ctrl+Alt+T acts on — offidia's `toggleAllToggles`
 * (`ui-block-command.js:65-77`) reduced to a pure answer: which blocks to flip, and to what `open`.
 * `reveal.ts` reads `folds` too (the collapsed folds that hide a block it jumps to), so it lives here.
 */

import type { BlockView } from './model/schema';

/** Whether the block folds its subtree: a `toggle`, or a heading carrying `toggle` (as `layoutOf` reads it). */
export function folds(type: string, toggle: boolean | undefined): boolean {
	return type === 'toggle' || (toggle === true && (type === 'h1' || type === 'h2' || type === 'h3'));
}

/** The folds to flip and their new `open`: every closed fold opens when any is closed, else every open one
 * closes; `null` when the page has no fold. */
export function toggleAllPlan(blocks: readonly BlockView[]): { open: boolean; ids: string[] } | null {
	const foldBlocks = blocks.filter((one) => folds(one.type, one.toggle));
	if (foldBlocks.length === 0) return null;
	const open = foldBlocks.some((one) => one.open !== true);
	// Expanding: the folds that are not open. Collapsing (nothing closed): every fold, all open.
	const ids = foldBlocks.filter((one) => one.open !== open).map((one) => one.id);
	return { open, ids };
}
