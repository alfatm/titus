/**
 * offidia's theme turn (`moTurn`, motion.js:136-149; motion.css:130-133): the new appearance spreads as a circle from
 * where the pointer last went down, over 0.6s, through the View Transitions API. A press older than 1.5s — or none,
 * a keyboard switch — turns from the top middle. Without the API, under reduced motion, or when the transition
 * cannot start, the appearance simply switches.
 */
import { reducedMotion } from '#lib/editor/motion';

/** Where and when the pointer last went down (offidia's `MO.x`, `MO.y`, `MO.at`). */
export interface Press {
	x: number;
	y: number;
	at: number;
}

/** The class `app.css`'s turn rules hang on, on `<html>` while a turn runs. */
export const TURN_CLASS = 'theme-turn';
/** How long a press still places the circle (offidia's 1500 ms). */
const PRESS_FRESH_MS = 1500;

/** The last press, or null before the first one. */
let lastPress: Press | null = null;
/** The turn running now: only its own end takes the class off. */
let running: ViewTransition | null = null;

/** Note a press (a capture listener on the document, `theme.svelte.ts`). */
export function notePress(event: PointerEvent): void {
	lastPress = { x: event.clientX, y: event.clientY, at: Date.now() };
}

/** The circle: centred on `press` when it is younger than 1.5 s at `now`, else on (`width` / 2, 0); its radius, rounded
 * up, reaches the farthest corner of a `width` × `height` window. */
export function turnCircle(
	press: Press | null,
	now: number,
	width: number,
	height: number
): { x: number; y: number; r: number } {
	const fresh = press !== null && now - press.at < PRESS_FRESH_MS;
	const x = fresh ? press.x : width / 2;
	const y = fresh ? press.y : 0;
	const r = Math.ceil(Math.hypot(Math.max(x, width - x), Math.max(y, height - y)));
	return { x, y, r };
}

/**
 * Run `apply` — the stamp of the new appearance — inside a view transition whose new picture grows from
 * `turnCircle(…)`: `--turn-x`, `--turn-y`, `--turn-r` (px) and `TURN_CLASS` set on `<html>` first. Plain `apply()`,
 * synchronously, when `document.startViewTransition` is not a function (checked first, so jsdom never reads
 * `matchMedia`), under reduced motion, or when starting it throws (the class taken off again). The class comes off
 * when the transition finishes, unless a newer turn has started meanwhile.
 */
export function turnTheme(apply: () => void): void {
	if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function' || reducedMotion()) {
		apply();
		return;
	}
	const { x, y, r } = turnCircle(lastPress, Date.now(), window.innerWidth, window.innerHeight);
	const root = document.documentElement;
	root.style.setProperty('--turn-x', `${x}px`);
	root.style.setProperty('--turn-y', `${y}px`);
	root.style.setProperty('--turn-r', `${r}px`);
	root.classList.add(TURN_CLASS);
	let turn: ViewTransition;
	try {
		turn = document.startViewTransition(apply);
	} catch {
		root.classList.remove(TURN_CLASS);
		apply();
		return;
	}
	running = turn;
	// A skipped turn — a hidden tab, a newer turn — rejects `ready`; the update callback still runs.
	void turn.ready.catch(() => {});
	void turn.finished
		.catch(() => {})
		.finally(() => {
			if (running !== turn) return;
			running = null;
			root.classList.remove(TURN_CLASS);
		});
}
