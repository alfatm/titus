// The jsdom project (see `vitest.config.ts`): the store reads and writes `localStorage` as it loads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A `localStorage` that refuses every read and every write, the way a blocked or full one does. */
function storageThatThrows(): void {
	const throwing = () => {
		throw new Error('Storage is denied');
	};
	vi.stubGlobal('localStorage', { getItem: throwing, setItem: throwing, removeItem: throwing });
}

async function loadSidebar() {
	vi.resetModules();
	return (await import('./sidebar.svelte')).sidebar;
}

describe('sidebar', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('toggle flips the state and keeps it', async () => {
		const sidebar = await loadSidebar();
		expect(sidebar.open).toBe(true);

		sidebar.toggle();
		expect(sidebar.open).toBe(false);
		expect(localStorage.getItem('titus:sidebar')).toBe('false');

		sidebar.toggle();
		expect(sidebar.open).toBe(true);
		expect(localStorage.getItem('titus:sidebar')).toBe('true');
	});

	it('opens the way the last visit left it', async () => {
		localStorage.setItem('titus:sidebar', 'false');
		const sidebar = await loadSidebar();
		expect(sidebar.open).toBe(false);
	});

	it('opens and closes with a localStorage that throws', async () => {
		storageThatThrows();
		const sidebar = await loadSidebar();
		expect(sidebar.open).toBe(true);

		sidebar.toggle();
		expect(sidebar.open).toBe(false);
	});
});
