// Named `*.svelte.test.ts`, the marker `vitest.config.ts` sends to the jsdom project, though it renders nothing: the
// store reads `document` and `localStorage`, which exist only under that project. Each test loads the module afresh,
// because its first value is what the store finds on the way in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DARK_SCHEME = '(prefers-color-scheme: dark)';
const originalMatchMedia = window.matchMedia;

/** A system that asks for `dark` (or not), for a store that has nothing stored to answer with. */
function systemPrefers(dark: boolean): void {
	window.matchMedia = ((query: string) => ({
		matches: query === DARK_SCHEME && dark,
		media: query,
		onchange: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false
	})) as unknown as typeof window.matchMedia;
}

/** A `localStorage` that refuses every read and every write, the way a blocked or full one does. */
function storageThatThrows(): void {
	const throwing = () => {
		throw new Error('Storage is denied');
	};
	vi.stubGlobal('localStorage', { getItem: throwing, setItem: throwing, removeItem: throwing });
}

async function loadTheme() {
	vi.resetModules();
	return (await import('./theme.svelte')).theme;
}

describe('theme', () => {
	beforeEach(() => {
		localStorage.clear();
		delete document.documentElement.dataset.theme;
		systemPrefers(false);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		window.matchMedia = originalMatchMedia;
		delete document.documentElement.dataset.theme;
	});

	it('follows a dark system preference when this browser was never asked', async () => {
		systemPrefers(true);
		const theme = await loadTheme();
		expect(theme.current).toBe('dark');
		expect(document.documentElement.dataset.theme).toBe('dark');
	});

	it('keeps the stored choice over what the system asks for', async () => {
		localStorage.setItem('titus:theme', 'light');
		systemPrefers(true);
		const theme = await loadTheme();
		expect(theme.current).toBe('light');
		expect(document.documentElement.dataset.theme).toBe('light');
	});

	it('toggle flips the value, applies it to the document and keeps it', async () => {
		const theme = await loadTheme();
		expect(theme.current).toBe('light');

		theme.toggle();
		expect(theme.current).toBe('dark');
		expect(document.documentElement.dataset.theme).toBe('dark');
		expect(localStorage.getItem('titus:theme')).toBe('dark');

		theme.toggle();
		expect(theme.current).toBe('light');
		expect(document.documentElement.dataset.theme).toBe('light');
		expect(localStorage.getItem('titus:theme')).toBe('light');
	});

	it('opens and flips with a localStorage that throws', async () => {
		storageThatThrows();
		const theme = await loadTheme();
		expect(theme.current).toBe('light');

		theme.toggle();
		expect(theme.current).toBe('dark');
		expect(document.documentElement.dataset.theme).toBe('dark');

		theme.set('light');
		expect(theme.current).toBe('light');
		expect(document.documentElement.dataset.theme).toBe('light');
	});
});
