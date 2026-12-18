import { cleanup, render } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QueryClientWrapper from '#lib/test-support/QueryClientWrapper.svelte';
import { closeSearch, searchDialog } from '#lib/search/search-dialog.svelte';
import { menuState } from '#lib/ui/menu-state.svelte';
import Shell from './Shell.svelte';
import { offerPageMenu } from './page-menu.svelte';
import { sidebar } from './sidebar.svelte';
import { theme } from '#lib/theme/theme.svelte';

/** The shell with nothing in its main area: the routes that fill it are not the point here. */
const noContent = createRawSnippet(() => ({ render: () => '<div class="no-content"></div>' }));

/** offidia's global keys: `Ctrl` is the modifier a test presses; the letter or symbol rides with it. */
function pressCombo(combo: KeyboardEventInit): void {
	const event = new KeyboardEvent('keydown', { ...combo, ctrlKey: true, cancelable: true });
	window.dispatchEvent(event);
}

describe('Shell shortcuts', () => {
	beforeEach(() => {
		localStorage.clear();
		delete document.documentElement.dataset.theme;
		if (!sidebar.open) sidebar.toggle();
		theme.set('light');
		localStorage.clear();
	});

	afterEach(() => {
		cleanup();
	});

	it('Ctrl+\\ hides the sidebar, and shows it again', async () => {
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(sidebar.open).toBe(true);
		expect(container.querySelector('.sidebar')?.classList.contains('hidden')).toBe(false);

		pressCombo({ key: '\\', code: 'Backslash' });
		await tick();

		expect(sidebar.open).toBe(false);
		expect(container.querySelector('.sidebar')?.classList.contains('hidden')).toBe(true);
		expect(localStorage.getItem('titus:sidebar')).toBe('false');

		pressCombo({ key: '\\', code: 'Backslash' });
		await tick();

		expect(sidebar.open).toBe(true);
		expect(container.querySelector('.sidebar')?.classList.contains('hidden')).toBe(false);
	});

	it('Ctrl+Alt+L switches the theme too, but not when the key types a letter of its own', async () => {
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		pressCombo({ key: 'ł', code: 'KeyL', altKey: true });
		await tick();
		expect(theme.current).toBe('light');

		pressCombo({ key: 'l', code: 'KeyL', altKey: true });
		await tick();
		expect(theme.current).toBe('dark');
	});

	it('Ctrl+L alone is the browser\'s, not a shortcut here', async () => {
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		pressCombo({ key: 'l', code: 'KeyL' });
		await tick();
		expect(theme.current).toBe('light');
	});

	it('Ctrl+Shift+L switches the theme', async () => {
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(theme.current).toBe('light');

		pressCombo({ key: 'L', code: 'KeyL', shiftKey: true });
		await tick();

		expect(theme.current).toBe('dark');
		expect(document.documentElement.dataset.theme).toBe('dark');
		expect(localStorage.getItem('titus:theme')).toBe('dark');
	});

	it('Ctrl+P opens the search dialog, and the browser\'s print stays closed', () => {
		// Mutation caught: the shortcut not wired into the shell's keydown (Ctrl+P prints instead of
		// searching); the dialog opening without preventing the print it would otherwise open.
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		const event = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, cancelable: true });
		window.dispatchEvent(event);

		expect(searchDialog.open).toBe(true);
		expect(event.defaultPrevented).toBe(true);
		closeSearch();
	});
});

describe('Shell hosts', () => {
	afterEach(() => {
		cleanup();
	});

	it('holds the app\'s toast region', () => {
		// Mutation caught: the toast host imported but not rendered — every toast (Copy link, the
		// trash's Undo) would be queued and never seen. (jsdom cannot run the SDK's toast motion, so
		// the region standing is what is pinned here; the toast itself is ToastHost's browser test.)
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(document.querySelector('.toast-region')).not.toBeNull();
	});

	it('shows ⋯ only while a page offers entries, and builds them at the click', async () => {
		// Mutation caught: the entries built at offer time (they would read the page as it stood then,
		// not as it is at the click); the button shown without an offer.
		// jsdom has no `scrollIntoView`, which the SDK's popup calls when it focuses the first row of the
		// menu the shell's own MenuHost opens here.
		Element.prototype.scrollIntoView = () => {};
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(container.querySelector('[data-page-more]')).toBeNull();

		const builder = vi.fn(() => [{ label: 'Version history' }]);
		const release = offerPageMenu(builder);
		try {
			await tick();
			const more = container.querySelector<HTMLElement>('[data-page-more]');
			expect(more).not.toBeNull();
			expect(more?.getAttribute('aria-label')).toBe('More');
			expect(builder).not.toHaveBeenCalled();

			more?.click();
			await tick();
			expect(builder).toHaveBeenCalledTimes(1);
			expect(menuState.entries).toEqual([{ label: 'Version history' }]);
			expect(menuState.anchor).toBe(more);
		} finally {
			// The test's own cleanup: no other test may see the offer.
			release();
			await tick();
		}
		expect(container.querySelector('[data-page-more]')).toBeNull();
	});
});
