/**
 * The editor's motion, offidia's `motion.js` in miniature: the two easings everything shares and
 * the FLIP the block list plays when it re-renders (motion.js:34, 248-317). The caller measures
 * the rows with `snapshotRows` while the DOM still stands as before, re-renders, and calls
 * `playRows`: a kept row whose top moved slides from where it stood, a row that is new fades in
 * and rises, and a row that kept its place does nothing. Under `prefers-reduced-motion` nothing
 * slides or rises — offidia keeps only opacity fades there (motion.css:124-129).
 */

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

/** Where each `.blk[data-id]` row inside `root` stands now, by id; null when `root` holds more than 600 rows. */
export function snapshotRows(root: HTMLElement): Map<string, DOMRectReadOnly> | null {
	const rows = root.querySelectorAll<HTMLElement>('.blk[data-id]');
	if (rows.length > ROWS_MAX) return null;
	const at = new Map<string, DOMRectReadOnly>();
	for (const row of rows) {
		const id = row.dataset.id ?? '';
		if (!at.has(id)) at.set(id, row.getBoundingClientRect());
	}
	return at;
}

/**
 * offidia's FLIP after the list re-rendered (motion.js:286-317): each row in `before` whose top
 * moved slides from its old place (300 ms `EASE_OUT`); each row not in `before` fades in and
 * rises 6px (260 ms, 22 ms stagger, at most 10 stepped), and more than 40 new rows enter with no
 * motion at all. Under reduced motion nothing slides or rises: new rows only fade. `before` null
 * or empty does nothing — the first render and a page switch never animate. Returns the number
 * of animations started.
 */
export function playRows(root: HTMLElement, before: Map<string, DOMRectReadOnly> | null): number {
	if (before === null || before.size === 0) return 0;
	const rows = root.querySelectorAll<HTMLElement>('.blk[data-id]');
	if (rows.length > ROWS_MAX) return 0;
	const reduced = reducedMotion();
	const moved: Array<[HTMLElement, number]> = [];
	const fresh: HTMLElement[] = [];
	for (const row of rows) {
		const was = before.get(row.dataset.id ?? '');
		const now = row.getBoundingClientRect();
		if (was === undefined) {
			fresh.push(row);
			continue;
		}
		const dy = was.top - now.top;
		if (Math.abs(dy) >= MIN_MOVE_PX) moved.push([row, dy]);
	}
	if (fresh.length > NEW_ROWS_MAX) fresh.length = 0;
	let started = 0;
	if (!reduced) {
		for (const [row, dy] of moved) {
			startRow(row, [{ transform: `translateY(${Math.round(dy)}px)` }, { transform: 'none' }], FLIP_MS, 0);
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
