/**
 * The appearance of this page: light or dark, kept in this browser and stamped on `<html>` as `data-theme`, which is
 * what `styles/theme.css` picks its tokens by.
 *
 * The first value is the stored choice, or the system's when this browser was never asked. The two stores'
 * difference from offidia's is mechanism, not behaviour: offidia keeps a third `system` setting and rewrites the
 * stylesheet's `prefers-color-scheme` conditions to force it, while here the system preference answers only the
 * question 'has anyone chosen yet?', and the choice is an attribute the CSS reads directly.
 *
 * A `localStorage` that throws — private mode, a blocked origin, a full quota — is treated as an empty one that
 * refuses to write: the theme still opens, still flips, and lasts for this page.
 */

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'titus:theme';
const DARK_SCHEME = '(prefers-color-scheme: dark)';

/** What this browser was last told, or `null` when nothing usable is stored or storage cannot be read. */
function readStoredTheme(): Theme | null {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return stored === 'light' || stored === 'dark' ? stored : null;
	} catch {
		return null;
	}
}

function storeTheme(next: Theme): void {
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		/* A storage that will not take it leaves the choice to this page alone. */
	}
}

/** What the operating system asks for, for a browser that has never been asked itself. */
function systemTheme(): Theme {
	const readsMedia = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
	const darkScheme = readsMedia ? window.matchMedia(DARK_SCHEME) : null;
	return darkScheme?.matches ? 'dark' : 'light';
}

function applyTheme(next: Theme): void {
	if (typeof document === 'undefined') return;
	document.documentElement.dataset.theme = next;
}

class ThemeStore {
	#current: Theme = $state('light');

	constructor() {
		const stored = readStoredTheme();
		this.#current = stored ?? systemTheme();
		applyTheme(this.#current);
	}

	get current(): Theme {
		return this.#current;
	}

	/** Makes `next` the appearance, applies it to the document and keeps it for the next visit. */
	set(next: Theme): void {
		this.#current = next;
		storeTheme(next);
		applyTheme(next);
	}

	/** Flips to the other appearance, from whatever is on screen. */
	toggle(): void {
		this.set(this.#current === 'dark' ? 'light' : 'dark');
	}
}

export const theme: ThemeStore = new ThemeStore();
