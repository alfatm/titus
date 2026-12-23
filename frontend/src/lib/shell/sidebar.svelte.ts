/**
 * Whether the sidebar of this page stands open, and how wide the last drag left it, kept in this browser so the
 * next visit opens the way the last one closed. offidia keeps the same switch as `offidia:side-hidden` on
 * `<body>`; the flag here is the positive one, the one the shell and its shortcut read. The width rides beside it
 * as `titus:sidebar-w`, offidia's `offidia:side-w`.
 *
 * A `localStorage` that throws is an empty one that will not write: the sidebar still opens, closes and takes a
 * width, for this page.
 */

const STORAGE_KEY = 'titus:sidebar';
const WIDTH_KEY = 'titus:sidebar-w';

export const SIDE_DEFAULT = 250;
export const SIDE_MIN = 200;
export const SIDE_MAX = 480;
/** Dragged left of this, the sidebar closes. */
export const SIDE_SHUT = 120;
export const PEEK_EDGE = 8;
export const PEEK_IN_MS = 120;
export const PEEK_OUT_MS = 320;

/** A window this wide or narrower carries the sidebar over the page; offidia's `sideNarrow()` line. */
const NARROW = 760;
/** What the page keeps of a window's width: offidia's 48 under the line, 320 above it. */
const LEAVE_NARROW = 48;
const LEAVE_WIDE = 320;

/**
 * The widest the sidebar may be in a window `windowWidth` wide: 480, but leaving the page 320px (48px on a
 * window up to 760px wide), and never under 200.
 */
export function sideMax(windowWidth: number): number {
	const leave = windowWidth <= NARROW ? LEAVE_NARROW : LEAVE_WIDE;
	return Math.max(SIDE_MIN, Math.min(SIDE_MAX, windowWidth - leave));
}

/** `want` held between SIDE_MIN and `sideMax(windowWidth)`, rounded. */
export function clampWidth(want: number, windowWidth: number): number {
	return Math.round(Math.max(SIDE_MIN, Math.min(sideMax(windowWidth), want)));
}

/** What this browser was last told; a missing or unreadable value leaves the sidebar open, as offidia's does. */
function readStoredOpen(): boolean {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return stored === null ? true : stored === 'true';
	} catch {
		return true;
	}
}

function storeOpen(open: boolean): void {
	try {
		localStorage.setItem(STORAGE_KEY, String(open));
	} catch {
		/* A storage that will not take it leaves the choice to this page alone. */
	}
}

/** The width this browser was last told, a stored number held to SIDE_MIN..SIDE_MAX; nothing readable is the default. */
function readStoredWidth(): number {
	try {
		const stored = localStorage.getItem(WIDTH_KEY);
		if (stored === null) return SIDE_DEFAULT;
		const w = Number(stored);
		// offidia reads `0` as "nothing stored"; anything else a number is clamped as it stands.
		if (!Number.isFinite(w) || w === 0) return SIDE_DEFAULT;
		return Math.max(SIDE_MIN, Math.min(SIDE_MAX, w));
	} catch {
		return SIDE_DEFAULT;
	}
}

function storeWidth(width: number): void {
	try {
		// The default is what an unmarked browser shows anyway, so it leaves no key behind.
		if (width === SIDE_DEFAULT) localStorage.removeItem(WIDTH_KEY);
		else localStorage.setItem(WIDTH_KEY, String(width));
	} catch {
		/* A storage that will not take it leaves the width to this page alone. */
	}
}

class SidebarStore {
	#narrow = $state(typeof window !== 'undefined' && window.innerWidth <= NARROW);
	#open = $state(this.#narrow ? false : readStoredOpen());
	#peeking = $state(false);
	#width = $state(readStoredWidth());

	constructor() {
		if (typeof window !== 'undefined') window.addEventListener('resize', () => {
			const narrow = window.innerWidth <= NARROW;
			if (narrow === this.#narrow) return;
			this.#narrow = narrow;
			this.#open = narrow ? false : readStoredOpen();
			this.#peeking = false;
		});
	}

	get open(): boolean {
		return this.#open;
	}

	get narrow(): boolean {
		return this.#narrow;
	}

	get peeking(): boolean {
		return this.#peeking;
	}

	setPeeking(peeking: boolean): void {
		this.#peeking = peeking && !this.#open && !this.#narrow;
	}

	/** The width the sidebar stands at now, in CSS pixels. */
	get width(): number {
		return this.#width;
	}

	/** Shows the sidebar when it was hidden and hides it when it was shown, keeping the new state. */
	toggle(): void {
		this.setOpen(!this.#open);
	}

	/** Shows the sidebar or puts it away, keeping the new state. */
	setOpen(open: boolean): void {
		this.#open = open;
		this.#peeking = false;
		if (!this.#narrow) storeOpen(open);
	}

	/** Stands the sidebar at `width` pixels and keeps it; the default width stores nothing. */
	setWidth(width: number): void {
		this.#width = width;
		storeWidth(width);
	}
}

export const sidebar: SidebarStore = new SidebarStore();
