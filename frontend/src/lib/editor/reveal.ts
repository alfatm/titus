/**
 * Showing a block inside a rendered page: offidia's `jumpToBlock` (`ui-block-menu.js:52-72`). The
 * collapsed toggles that hid the block open first — one `structural` step for the whole opening (the
 * owner's decision: one Ctrl+Z closes every fold the reveal opened), as one shared undoable edit —
 * then the row scrolls to the middle and flashes; with reduced motion it only scrolls.
 * The flash is offidia's `blk-flash` keyframe (`comments.css:2-3`) played with `Element.animate`, so
 * no stylesheet carries it.
 */
import { flushSync } from 'svelte';

import type { PageModel } from './model/page';
import type { PageUndo } from './model/undo';
import { folds } from './toggle-all';

/** The flash offidia plays on a block it jumps to (comments.css `blk-flash`). */
export const FLASH_KEYFRAMES: Keyframe[] = [
	{ background: 'rgba(255, 212, 0, 0.38)', offset: 0 },
	{ background: 'rgba(255, 212, 0, 0.38)', offset: 0.3 },
	{ background: 'rgba(255, 212, 0, 0)', offset: 1 }
];
export const FLASH_MS = 1600;

/**
 * Show block `blockId` of the page under `root`: open the collapsed toggles that hide it as one undo
 * step, scroll its row to the middle, flash it (offidia's `jumpToBlock`; reduced motion skips the
 * flash). False when the page holds no such block or no row shows it.
 */
export function revealBlock(root: ParentNode, model: PageModel, undo: PageUndo, blockId: string): boolean {
	const blocks = model.blocks();
	const at = model.index(blockId);
	if (at < 0) return false;
	// offidia's walk back (ui-block-menu.js:56-62): skip blocks at or deeper than the current indent;
	// a shallower one becomes the current, and a closed fold among them opens.
	const opened: string[] = [];
	let ind = blocks[at].indent;
	for (let j = at - 1; j >= 0 && ind > 0; j--) {
		const it = blocks[j];
		if (it.indent >= ind) continue;
		ind = it.indent;
		if (folds(it.type, it.toggle) && it.open !== true) opened.push(it.id);
	}
	// One step for the whole opening: no empty step when nothing hid the block.
	if (opened.length > 0) undo.structural(null, () => opened.forEach((id) => model.set(id, { open: true })));
	flushSync();
	return showRow(root, blockId);
}

/** Scroll block `blockId`'s row under `root` to the middle and flash it (reduced motion: only the scroll). Opens
 * nothing and writes nothing. False when no row under `root` shows it. */
export function showRow(root: ParentNode, blockId: string): boolean {
	const row = root.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(blockId)}"]`);
	if (row === null) return false;
	row.scrollIntoView({ block: 'center' });
	const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	if (!reduced) row.animate(FLASH_KEYFRAMES, { duration: FLASH_MS, easing: 'ease-out' });
	return true;
}
