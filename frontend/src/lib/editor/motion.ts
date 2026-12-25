/**
 * The editor's motion, offidia's `motion.js` in miniature: the two easings everything shares, the
 * FLIP the block list plays when it re-renders (motion.js:34, 248-317), and the pop and the shrink
 * a single element plays (the to-do's box, the page's icon). The caller measures the rows with
 * `snapshotRows` while the DOM still stands as before, re-renders, and calls `playRows`: a kept row
 * that moved, down or across into another column, slides from where it stood, a row that is new fades in and rises, and a row that
 * kept its place does nothing. Under `prefers-reduced-motion` nothing slides, rises, pops or
 * shrinks — offidia keeps only opacity fades there (motion.css:124-129).
 */

import { rowEls } from './rows';

/** offidia's `MO_EASE_OUT` (motion.js:34): the slide and every entry ease with it. */
export const EASE_OUT = 'cubic-bezier(.23,1,.32,1)';
/** offidia's `MO_DRAWER` (motion.js:34): what the sidebar's slide runs on. */
export const DRAWER = 'cubic-bezier(.32,.72,0,1)';

/** The id every row animation wears, so a row moved again mid-flight has its running one cancelled. */
export const ROW_ANIMATION_ID = 'titus-row';
/** offidia's `MO_FLIP_MAX` (motion.js:257): more rows than this are not measured at all. */
const ROWS_MAX = 600;
/** offidia's `fresh.size > 40` gate (motion.js:313): more new rows than this enter with no motion. */
const NEW_ROWS_MAX = 40;
/** The slide and the entry: offidia's 300 ms and 260 ms (motion.js:314-315). */
const FLIP_MS = 300;
const ENTER_MS = 260;
/** The entry stagger: 22 ms apart, at most 10 of them stepped (offidia's `Math.min(k++, 10) * 22`). */
const STAGGER_MS = 22;
const STAGGER_MAX = 10;
/** Under a pixel and a half of movement there is nothing to slide (offidia's threshold, motion.js:303). */
const MIN_MOVE_PX = 1.5;

/** True under `prefers-reduced-motion: reduce`, read each call as `reveal.ts` does. */
export function reducedMotion(): boolean {
	return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** offidia's `MO_TICK` spring as Titus draws it (motion.js:32): the pop's length and its overshooting curve. */
export const POP_MS = 300;
export const POP_EASE = 'cubic-bezier(.34,1.56,.64,1)';
/** offidia's `mo-icon-out` (motion.css:114): how long a removed element's copy takes to shrink away. */
const SHRINK_MS = 200;

/** offidia's `moPop` (motion.js:237) and the icon's pop (view-page.js:39): `el` grows from `from` to its full size
 * over `POP_MS` on `POP_EASE`. Nothing under reduced motion (null). */
export function popIn(el: Element, from: number): Animation | null {
	if (reducedMotion()) return null;
	return el.animate([{ scale: from }, { scale: 1 }], { duration: POP_MS, easing: POP_EASE });
}

/**
 * offidia's `moGhost(el, rect)` with `mo-icon-out` (motion.js:86-115, motion.css:68,114): a copy of `el` drawn fixed
 * where it stands — `aria-hidden`, `inert`, no `id`, `pointer-events: none`, margin 0, z-index 45, appended to
 * `document.body` — shrinks to .5 and fades out over 200 ms `EASE_OUT` (`fill: 'forwards'`), then goes; the caller
 * removes the real element at once. Nothing under reduced motion or for an element with no width (null).
 */
export function shrinkOut(el: HTMLElement): HTMLElement | null {
	if (reducedMotion()) return null;
	const rect = el.getBoundingClientRect();
	if (rect.width === 0) return null;
	const ghost = el.cloneNode(true) as HTMLElement;
	ghost.removeAttribute('id');
	ghost.setAttribute('aria-hidden', 'true');
	ghost.inert = true;
	Object.assign(ghost.style, {
		position: 'fixed',
		left: `${rect.left}px`,
		top: `${rect.top}px`,
		width: `${rect.width}px`,
		height: `${rect.height}px`,
		margin: '0',
		zIndex: '45',
		maxWidth: 'none',
		pointerEvents: 'none'
	});
	document.body.append(ghost);
	const shrink = ghost.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.5 }], {
		duration: SHRINK_MS,
		easing: EASE_OUT,
		fill: 'forwards'
	});
	void shrink.finished.catch(() => {}).finally(() => ghost.remove());
	return ghost;
}

/** Where each drawn row under the rows' box `root` (`rowEls`: full width and in the columns) stands now, by id; null when `root` holds more than 600 rows. */
export function snapshotRows(root: HTMLElement): Map<string, DOMRectReadOnly> | null {
	const rows = rowEls(root);
	if (rows.length > ROWS_MAX) return null;
	const at = new Map<string, DOMRectReadOnly>();
	for (const row of rows) {
		const id = row.dataset.id ?? '';
		if (!at.has(id)) at.set(id, row.getBoundingClientRect());
	}
	return at;
}

/**
 * offidia's FLIP after the list re-rendered (motion.js:286-317): each row in `before` that moved
 * slides from its old place on both axes (300 ms `EASE_OUT`), so a row moved into another column of a row
 * comes from beside it; each row not in `before` fades in and
 * rises 6px (260 ms, 22 ms stagger, at most 10 stepped), and more than 40 new rows enter with no
 * motion at all. Under reduced motion nothing slides or rises: new rows only fade. `before` null
 * or empty does nothing — the first render and a page switch never animate. Returns the number
 * of animations started.
 */
export function playRows(root: HTMLElement, before: Map<string, DOMRectReadOnly> | null): number {
	if (before === null || before.size === 0) return 0;
	const rows = rowEls(root);
	if (rows.length > ROWS_MAX) return 0;
	const reduced = reducedMotion();
	const moved: Array<[HTMLElement, number, number]> = [];
	const fresh: HTMLElement[] = [];
	for (const row of rows) {
		const was = before.get(row.dataset.id ?? '');
		const now = row.getBoundingClientRect();
		if (was === undefined) {
			fresh.push(row);
			continue;
		}
		const dx = was.left - now.left;
		const dy = was.top - now.top;
		if (Math.abs(dx) >= MIN_MOVE_PX || Math.abs(dy) >= MIN_MOVE_PX) moved.push([row, dx, dy]);
	}
	if (fresh.length > NEW_ROWS_MAX) fresh.length = 0;
	let started = 0;
	if (!reduced) {
		for (const [row, dx, dy] of moved) {
			const from = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
			startRow(row, [{ transform: from }, { transform: 'none' }], FLIP_MS, 0);
			started += 1;
		}
	}
	let k = 0;
	for (const row of fresh) {
		const frames: Keyframe[] = reduced
			? [{ opacity: 0 }, { opacity: 1 }]
			: [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }];
		startRow(row, frames, ENTER_MS, Math.min(k++, STAGGER_MAX) * STAGGER_MS);
		started += 1;
	}
	return started;
}

/** One row's animation, its running one cancelled first: a row moved again mid-flight starts the new slide clean. */
function startRow(row: HTMLElement, frames: Keyframe[], ms: number, delay: number): void {
	for (const animation of row.getAnimations()) {
		if (animation.id === ROW_ANIMATION_ID) animation.cancel();
	}
	const animation = row.animate(frames, { duration: ms, delay, easing: EASE_OUT, fill: 'backwards' });
	animation.id = ROW_ANIMATION_ID;
}
