import { cleanup, render } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Shell from './Shell.svelte';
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
		const { container } = render(Shell, { props: { children: noContent } });
		expect(sidebar.open).toBe(true);
		expect(container.querySelector('.sidebar')).not.toBeNull();

		pressCombo({ key: '\\', code: 'Backslash' });
		await tick();

		expect(sidebar.open).toBe(false);
		expect(container.querySelector('.sidebar')).toBeNull();
		expect(localStorage.getItem('titus:sidebar')).toBe('false');

		pressCombo({ key: '\\', code: 'Backslash' });
		await tick();

		expect(sidebar.open).toBe(true);
		expect(container.querySelector('.sidebar')).not.toBeNull();
	});

	it('Ctrl+Shift+L switches the theme', async () => {
		render(Shell, { props: { children: noContent } });
		expect(theme.current).toBe('light');

		pressCombo({ key: 'L', code: 'KeyL', shiftKey: true });
		await tick();

		expect(theme.current).toBe('dark');
		expect(document.documentElement.dataset.theme).toBe('dark');
		expect(localStorage.getItem('titus:theme')).toBe('dark');
	});
});
