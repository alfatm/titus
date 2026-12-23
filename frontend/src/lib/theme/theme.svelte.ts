/**
 * The appearance of this page: light or dark, kept in this browser and stamped on `<html>` as `data-theme`, which is
 * what `styles/theme.css` picks its tokens by.
 *
 * Like offidia, this keeps a system / light / dark choice. System follows changes to the operating system;
 * explicit choices override it. The actual appearance is an attribute the CSS reads directly.
 *
 * A `localStorage` that throws — private mode, a blocked origin, a full quota — is treated as an empty one that
 * refuses to write: the theme still opens, still flips, and lasts for this page.
 */

export type Theme = 'light' | 'dark';
export type ThemeChoice = 'system' | Theme;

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

function storeTheme(next: ThemeChoice): void {
	try {
		if (next === 'system') localStorage.removeItem(STORAGE_KEY);
		else localStorage.setItem(STORAGE_KEY, next);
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
	#choice: ThemeChoice = $state('system');
	#media: MediaQueryList | null = null;

	constructor() {
		const stored = readStoredTheme();
		this.#media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
			? window.matchMedia(DARK_SCHEME)
			: null;
		this.#choice = stored ?? 'system';
		this.#current = stored ?? (this.#media?.matches ? 'dark' : 'light');
		applyTheme(this.#current);
		this.#media?.addEventListener('change', (event) => {
			if (this.#choice !== 'system') return;
			this.#current = event.matches ? 'dark' : 'light';
			applyTheme(this.#current);
		});
	}

	get current(): Theme {
		return this.#current;
	}

	get choice(): ThemeChoice {
		return this.#choice;
	}

	choose(next: ThemeChoice): void {
		if (next !== 'system') {
			this.set(next);
			return;
		}
		this.#choice = next;
		storeTheme(next);
		this.#current = this.#media === null ? systemTheme() : this.#media.matches ? 'dark' : 'light';
		applyTheme(this.#current);
	}

	/** Makes `next` the appearance, applies it to the document and keeps it for the next visit. */
	set(next: Theme): void {
		this.#choice = next;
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
