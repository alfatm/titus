/**
 * The side panel's address and width (D-053): which row an address names, where opening and closing go, and the width
 * this browser keeps. The router is a stand-in: `goto` is recorded, and the address is what the test sets.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const gotoStub = vi.hoisted(() => vi.fn(async () => {}));
const route = vi.hoisted(() => ({ url: new URL('https://test.example/') }));
vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: route }));

import { clampPanelWidth, closePanel, openInPanel, PANEL_DEFAULT, panelRow, readPanelWidth, storePanelWidth } from './row-panel.svelte';

const at = (path: string): URL => new URL(path, location.origin);

/** The browser stands at `path`; the router heard of `routed`, the same unless the address was written past it. */
function standAt(path: string, routed = path): void {
	history.replaceState(null, '', path);
	route.url = at(routed);
}

/** The window `width` px wide, for the rest of the test. */
function windowWide(width: number): void {
	Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
}

afterEach(() => {
	gotoStub.mockClear();
	windowWide(1280);
	localStorage.clear();
	vi.restoreAllMocks();
});

describe('the row an address names', () => {
	it("is the `row` of a page's address, of an id's shape, never the page itself", () => {
		// Mutation caught: the row read on any path (the Tasks page, the sign-in), anything taken for an id (a path, a
		// space, a long string), or the page opened beside itself.
		expect(panelRow(at('/p/db-1?row=r-1'))).toBe('r-1');
		expect(panelRow(at('/p/db-1?v=v1&row=r_2'))).toBe('r_2');
		expect(panelRow(at('/p/db-1'))).toBeNull();
		expect(panelRow(at('/tasks?row=r-1'))).toBeNull();
		expect(panelRow(at('/p/db-1/x?row=r-1'))).toBeNull();
		expect(panelRow(at('/p/db-1?row=a%20b'))).toBeNull();
		expect(panelRow(at('/p/db-1?row=..%2Fx'))).toBeNull();
		expect(panelRow(at(`/p/db-1?row=${'a'.repeat(65)}`))).toBeNull();
		expect(panelRow(at('/p/db-1?row=db-1'))).toBeNull();
	});
});

describe('opening and closing', () => {
	it('opened from a closed panel is a new step; from one row to another it replaces the step', async () => {
		// Mutation caught: every opening a new step (Back walks the rows instead of closing the panel), or the first one
		// replacing the database's step (Back leaves the database); the page behind scrolled or its focus reset.
		standAt('/p/db-1?v=v1');
		await openInPanel('db-1', 'r-1');
		expect(gotoStub).toHaveBeenLastCalledWith(at('/p/db-1?v=v1&row=r-1'), { replace: false, reset: false });
		standAt('/p/db-1?v=v1&row=r-1');
		await openInPanel('db-1', 'r-2');
		expect(gotoStub).toHaveBeenLastCalledWith(at('/p/db-1?v=v1&row=r-2'), { replace: true, reset: false });
	});

	it("a row of a database shown in the panel opens beside that database, the page's view left behind", async () => {
		// Mutation caught: the step replaced though the page behind changes, or the old database's view (`?v=`) carried
		// onto another database.
		standAt('/p/db-1?v=v1&row=sub-db');
		await openInPanel('sub-db', 'r-9');
		expect(gotoStub).toHaveBeenLastCalledWith(at('/p/sub-db?row=r-9'), { replace: false, reset: false });
	});

	it('keeps the view a tab wrote into the address without a navigation', async () => {
		// Mutation caught: the address taken from the router, which never hears of a tab chosen: opening or closing the
		// panel would bring the earlier view back into it.
		standAt('/p/db-1?v=v2', '/p/db-1?v=v1');
		await openInPanel('db-1', 'r-1');
		expect(gotoStub).toHaveBeenLastCalledWith(at('/p/db-1?v=v2&row=r-1'), { replace: false, reset: false });
		standAt('/p/db-1?v=v2&row=r-1', '/p/db-1?v=v1&row=r-1');
		await closePanel();
		expect(gotoStub).toHaveBeenLastCalledWith(at('/p/db-1?v=v2'), { replace: true, reset: false });
	});

	it('with no room for the panel the row opens as its page', async () => {
		// Mutation caught: the panel opened in a window too narrow for it, or the width read the wrong way round.
		windowWide(759);
		standAt('/p/db-1');
		await openInPanel('db-1', 'r-1');
		expect(gotoStub).toHaveBeenLastCalledWith('/p/r-1');
	});

	it('closed, the address loses its row in place of the step that opened it', async () => {
		// Mutation caught: the row left in the address, the view chosen lost with it, or closing pushing a step (Back
		// would open the panel again).
		standAt('/p/db-1?v=v1&row=r-1');
		await closePanel();
		expect(gotoStub).toHaveBeenLastCalledWith(at('/p/db-1?v=v1'), { replace: true, reset: false });
	});
});

describe("the panel's width", () => {
	it('is 560 at first, what was kept after, and the default for anything unreadable', () => {
		// Mutation caught: a width read from nothing, a stored width ignored, or a stored width under the least taken.
		expect(readPanelWidth()).toBe(PANEL_DEFAULT);
		storePanelWidth(700);
		expect(readPanelWidth()).toBe(700);
		localStorage.setItem('titus:row-panel-width', 'wide');
		expect(readPanelWidth()).toBe(PANEL_DEFAULT);
		localStorage.setItem('titus:row-panel-width', '100');
		expect(readPanelWidth()).toBe(PANEL_DEFAULT);
	});

	it('a storage that refuses is harmless', () => {
		// Mutation caught: a throwing storage left to break the panel's opening or its drag.
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('denied');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('denied');
		});
		expect(readPanelWidth()).toBe(PANEL_DEFAULT);
		expect(() => storePanelWidth(600)).not.toThrow();
	});

	it('stands between 360 and the room less 200', () => {
		// Mutation caught: no floor, no ceiling, or the database behind left less than its 200px.
		expect(clampPanelWidth(1000, 1000)).toBe(800);
		expect(clampPanelWidth(100, 1000)).toBe(360);
		expect(clampPanelWidth(500.4, 1000)).toBe(500);
		expect(clampPanelWidth(500, 400)).toBe(360);
	});
});
