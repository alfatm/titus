/**
 * Showing a block inside a rendered page: offidia's `jumpToBlock` (`ui-block-menu.js:52-72`). The
 * collapsed toggles that hid the block open first — through `model.set`, exactly as a click on each
 * arrow would, so the opening is the page's own shared, undoable edit, as in offidia — then the row
 * scrolls to the middle and flashes. The flash is offidia's `blk-flash` keyframe (`comments.css:2-3`)
 * played with `Element.animate`, so no stylesheet carries it.
 */
import { flushSync } from 'svelte';

import type { PageModel } from './model/page';

/** The flash offidia plays on a block it jumps to (comments.css `blk-flash`). */
export const FLASH_KEYFRAMES: Keyframe[] = [
	{ background: 'rgba(255, 212, 0, 0.38)', offset: 0 },
	{ background: 'rgba(255, 212, 0, 0.38)', offset: 0.3 },
	{ background: 'rgba(255, 212, 0, 0)', offset: 1 }
];
export const FLASH_MS = 1600;

/** Whether the block folds its subtree: a `toggle`, or a heading carrying `toggle` (as `rowsOf` reads it). */
function folds(type: string, toggle: boolean | undefined): boolean {
	return type === 'toggle' || (toggle === true && (type === 'h1' || type === 'h2' || type === 'h3'));
}

/**
 * Show block `blockId` of the page under `root`: open the collapsed toggles that hide it, scroll its
 * row to the middle, flash it (offidia's `jumpToBlock`). False when the page holds no such block or
 * no row shows it.
 */
export function revealBlock(root: ParentNode, model: PageModel, blockId: string): boolean {
	const blocks = model.blocks();
	const at = model.index(blockId);
	if (at < 0) return false;
	// offidia's walk back (ui-block-menu.js:56-62): skip blocks at or deeper than the current indent;
	// a shallower one becomes the current, and a closed fold among them opens.
	let ind = blocks[at].indent;
	for (let j = at - 1; j >= 0 && ind > 0; j--) {
		const it = blocks[j];
		if (it.indent >= ind) continue;
		ind = it.indent;
		if (folds(it.type, it.toggle) && it.open !== true) model.set(it.id, { open: true });
	}
	flushSync();
	const row = root.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(blockId)}"]`);
	if (row === null) return false;
	row.scrollIntoView({ block: 'center' });
	row.animate(FLASH_KEYFRAMES, { duration: FLASH_MS, easing: 'ease-out' });
	return true;
}
