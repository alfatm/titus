// The jsdom project (see `vitest.config.ts`): the store reads and writes `localStorage` as it loads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clampWidth, sideMax } from './sidebar.svelte';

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
		// The unreadable width reads as the default, and a width taken under a throwing storage stands
		// for this page: nothing is stored, and nothing throws.
		expect(sidebar.width).toBe(250);
		sidebar.setWidth(300);
		expect(sidebar.width).toBe(300);

		sidebar.toggle();
		expect(sidebar.open).toBe(false);
	});

	it('reads the stored width, clamped to the bounds; anything unreadable is the default', async () => {
		localStorage.setItem('titus:sidebar-w', '333');
		const kept = await loadSidebar();
		expect(kept.width).toBe(333);

		localStorage.setItem('titus:sidebar-w', '9999');
		const clamped = await loadSidebar();
		expect(clamped.width).toBe(480);

		localStorage.setItem('titus:sidebar-w', 'x');
		const unreadable = await loadSidebar();
		expect(unreadable.width).toBe(250);
	});

	it('setWidth keeps the width, and the default width leaves no key behind', async () => {
		const sidebar = await loadSidebar();

		sidebar.setWidth(300);
		expect(sidebar.width).toBe(300);
		expect(localStorage.getItem('titus:sidebar-w')).toBe('300');

		sidebar.setWidth(250);
		expect(sidebar.width).toBe(250);
		expect(localStorage.getItem('titus:sidebar-w')).toBeNull();
	});
});

describe('the width bounds', () => {
	it('sideMax caps at 480, leaves the page its room, and never goes under 200', () => {
		// 1600 − 320 is still wider than the cap.
		expect(sideMax(1600)).toBe(480);
		// A narrow window (≤760) leaves only 48: 652, still past the cap.
		expect(sideMax(700)).toBe(480);
		// 500 − 48: the window itself is the bound.
		expect(sideMax(500)).toBe(452);
		// 240 − 48 = 192, under the minimum: the minimum answers.
		expect(sideMax(240)).toBe(200);
	});

	it('clampWidth holds the wanted width inside the bounds, as a whole pixel', () => {
		expect(clampWidth(150, 1600)).toBe(200);
		expect(clampWidth(900, 1600)).toBe(480);
		expect(clampWidth(301.6, 1600)).toBe(302);
	});
});

describe('the narrow sidebar', () => {
	it('ignores storage while narrow and restores it on widening', async () => {
		// Mutation caught: reading or writing the open flag while narrow, or not restoring it on widening.
		localStorage.clear();
		localStorage.setItem('titus:sidebar', 'true');
		vi.stubGlobal('innerWidth', 760);
		const get = vi.spyOn(Storage.prototype, 'getItem');
		const set = vi.spyOn(Storage.prototype, 'setItem');
		const sidebar = await loadSidebar();
		expect(sidebar.narrow).toBe(true);
		expect(sidebar.open).toBe(false);
		expect(get.mock.calls.some(([key]) => key === 'titus:sidebar')).toBe(false);
		sidebar.toggle();
		expect(sidebar.open).toBe(true);
		sidebar.toggle();
		expect(sidebar.open).toBe(false);
		expect(set.mock.calls.some(([key]) => key === 'titus:sidebar')).toBe(false);
		vi.stubGlobal('innerWidth', 761);
		window.dispatchEvent(new Event('resize'));
		expect(sidebar.narrow).toBe(false);
		expect(sidebar.open).toBe(true);
		expect(localStorage.getItem('titus:sidebar')).toBe('true');
		get.mockRestore();
		set.mockRestore();
		vi.unstubAllGlobals();
	});
});
