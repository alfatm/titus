// A database's row opened beside it (D-053): which row stands in the side panel is in the address,
// `/p/<database>?row=<row>`, so Back closes it, a reload keeps it and a copied address leads to it. A row of a database
// shown in another page (D-056) opens beside that page, `/p/<page>?row=<row>`, the page standing where it was. This is the one place
// that knows that form; the shell reads it, the database's view and the panel open and close through it.

import { goto } from '$app/navigation';
import { page } from '$app/state';

import { openWithTitleSelect } from '#lib/collab/title-select';

/** A window narrower than this has no room beside a database: a row opens as its page there. */
export const PANEL_ROOM = 760;
export const PANEL_DEFAULT = 560;
export const PANEL_MIN = 360;
/** What the panel leaves of the room it stands in, for the database behind it. */
const PANEL_LEAVES = 200;
const WIDTH_KEY = 'titus:row-panel-width';
/** An id's shape: nothing else is taken from the address. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The row the address names for the side panel: only on a page's address, only an id's shape, never the page itself. */
export function panelRow(url: { pathname: string; searchParams: { get(name: string): string | null } }): string | null {
	const at = /^\/p\/([^/]+)$/.exec(url.pathname);
	if (at === null) return null;
	const row = url.searchParams.get('row');
	if (row === null || !ID.test(row) || row === decodeURIComponent(at[1])) return null;
	return row;
}

/** Whether this window has room for the panel beside a database. */
export function panelRoom(): boolean {
	return window.innerWidth >= PANEL_ROOM;
}

/** The address of `database` with `row` in its panel; a view chosen there (`?v=`) stays while the database does. Read from
 * the browser, not the router: a tab chosen is written into the address without a navigation, which `page.url` never
 * hears of. */
function panelHref(database: string, row: string): URL {
	const url = new URL(location.href);
	const path = `/p/${encodeURIComponent(database)}`;
	if (url.pathname !== path) url.search = '';
	url.pathname = path;
	url.hash = '';
	url.searchParams.set('row', row);
	return url;
}

/**
 * Open `row` of `database` in the side panel; `title`: with its title focused and selected, as a card just made. Opened
 * from a closed panel it is a new step of the history; from one row to another it replaces the step, so Back closes the
 * panel instead of walking the rows. With no room for the panel the row opens as its page.
 */
export async function openInPanel(database: string, row: string, options: { title?: boolean } = {}): Promise<void> {
	if (!panelRoom()) {
		if (options.title === true) await openWithTitleSelect(row);
		else await goto(`/p/${encodeURIComponent(row)}`);
		return;
	}
	const url = panelHref(database, row);
	const replace = page.url.pathname === url.pathname && panelRow(page.url) !== null;
	// The page behind keeps its scroll and the focus: the panel moves the focus itself.
	const how = { replace, reset: false };
	if (options.title === true) await openWithTitleSelect(row, url.href, how);
	else await goto(url, how);
}

/** Close the panel: the address without its row, in place of the step that opened it. */
export async function closePanel(): Promise<void> {
	const url = new URL(location.href);
	url.searchParams.delete('row');
	await goto(url, { replace: true, reset: false });
}

/** The panel's row as the shell read it from the address, and the database it stands beside; nulls while closed. */
export const panelShown = $state<{ database: string | null; row: string | null }>({ database: null, row: null });

/**
 * The rows the database's view shows now, in the order drawn, a folded group's left out: what the panel's previous and
 * next walk. Kept by the live view beside which the panel stands, under the page shown (`database`: the database's own,
 * or the page holding it in a block), cleared when it goes. Where a page shows several views, the one a row was opened
 * from claims the rows (`owner`), and the others keep nothing meanwhile. `focus` puts the focus back on a row's cell or
 * card as the panel closes, on the view when it does not show the row; false when there is nowhere.
 */
class PanelRows {
	database = $state<string | null>(null);
	ids = $state.raw<string[]>([]);
	focus: ((row: string) => boolean) | null = null;
	/** The view that opened the row shown, while it stands; null: whichever view keeps them. */
	#owner: object | null = null;

	/** The view `owner` opens a row beside page `database`: from now on its rows, `ids`, alone are walked. */
	claim(database: string, ids: string[], focus: (row: string) => boolean, owner: object): void {
		this.database = database;
		this.ids = ids;
		this.focus = focus;
		this.#owner = owner;
	}

	/** The view of page `database` shows `ids` now; another view's claim stands against it. */
	keep(database: string, ids: string[], focus: (row: string) => boolean, owner: object | null = null): void {
		if (this.database === database && this.#owner !== null && this.#owner !== owner) return;
		if (this.database !== database) this.#owner = null;
		this.database = database;
		this.ids = ids;
		this.focus = focus;
	}

	/** The view of page `database` is gone; another one that claimed the rows since keeps them. */
	drop(database: string, owner: object | null = null): void {
		if (this.database !== database) return;
		if (this.#owner !== null && this.#owner !== owner) return;
		this.database = null;
		this.ids = [];
		this.focus = null;
		this.#owner = null;
	}
}

export const panelRows = new PanelRows();

/** The width a panel may take in a room `room` wide: at least the least, leaving the database its share. */
export function panelMax(room: number): number {
	return Math.max(PANEL_MIN, room - PANEL_LEAVES);
}

/** `want` held between the least width and `panelMax(room)`, rounded. */
export function clampPanelWidth(want: number, room: number): number {
	return Math.round(Math.max(PANEL_MIN, Math.min(panelMax(room), want)));
}

/** The width this browser last left the panel at; nothing readable, or a storage that refuses, is the default. */
export function readPanelWidth(): number {
	try {
		const stored = localStorage.getItem(WIDTH_KEY);
		const width = stored === null ? Number.NaN : Number(stored);
		return Number.isFinite(width) && width >= PANEL_MIN ? width : PANEL_DEFAULT;
	} catch {
		return PANEL_DEFAULT;
	}
}

/** Keep `width` for the next panel; a storage that refuses leaves it to this one. */
export function storePanelWidth(width: number): void {
	try {
		localStorage.setItem(WIDTH_KEY, String(width));
	} catch {
		/* the width stands for this page alone */
	}
}

/**
 * Which view a key belongs to while two editors stand in the window: the one it was pressed in, and one pressed on
 * nothing in particular (the page's body, the bars around) the panel's while it is open.
 */
export function keyOwner(target: EventTarget | null): 'panel' | 'page' {
	const el = target instanceof Element ? target : null;
	if (el?.closest('[data-row-panel]') != null) return 'panel';
	if (el?.closest('[data-page-scroller]') != null) return 'page';
	return document.querySelector('[data-row-panel]') !== null ? 'panel' : 'page';
}
