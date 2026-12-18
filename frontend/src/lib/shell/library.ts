/**
 * The Library dialog's pure parts: the order the tree draws every row unfolded, the title filter
 * with its sorts, the path a page stands at, and the day a row shows (offidia's `libDay`). All
 * answer from what the caller hands in — the section's pages, the query, the sort — so the dialog
 * renders without asking the server anything, and these read like plain tests.
 */

import type { Page } from '#lib/api/generated';
import { ancestorIds, treeRows } from './page-tree';
import type { TreePage } from './page-tree';

/** The order a tab draws its rows in: the server's, by last edit newest first, or by name. */
export type LibrarySort = 'default' | 'edited' | 'name';

/** The rows one open draws at most (offidia's `LIB_MAX`); the rest a note names. */
export const LIBRARY_MAX = 500;

/** The pages as the tree's own rows map them, so `treeRows` and `ancestorIds` read the answer the
 * way the sidebar's rows do. */
function asTreePages(pages: readonly Page[]): TreePage[] {
	return pages.map((one) => ({ id: one.id, parentId: one.parent_id ?? null, title: one.title }));
}

/** `pages` in the order the tree draws them, every row unfolded: parents before their children,
 * siblings in their order (`treeRows` with every id expanded). A page whose parent the list lacks
 * is left out, as the tree leaves it out. */
export function treeOrder(pages: readonly Page[]): Page[] {
	const mapped = asTreePages(pages);
	const rows = treeRows(mapped, new Set(mapped.map((one) => one.id)));
	const originals = new Map(pages.map((one) => [one.id, one] as const));
	const out: Page[] = [];
	for (const row of rows) {
		const page = originals.get(row.page.id);
		if (page !== undefined) out.push(page);
	}
	return out;
}

/** `pages` whose title (the `untitled` word for an empty one) holds every word of `query`, case
 * ignored; then sorted: `default` keeps the given order, `edited` the latest `edited_at` first
 * (stable among equals), `name` by `localeCompare(…, locale, { numeric: true })` of the shown
 * title. An empty query answers them all. */
export function libraryRows(
	pages: readonly Page[],
	query: string,
	sort: LibrarySort,
	untitled: string,
	locale: string
): Page[] {
	const shown = (page: Page): string => (page.title === '' ? untitled : page.title);
	const terms = query.trim().toLowerCase().split(/\s+/).filter((word) => word !== '');
	let rows: Page[] = [...pages];
	if (terms.length > 0) {
		rows = rows.filter((page) => terms.every((term) => shown(page).toLowerCase().includes(term)));
	}
	if (sort === 'edited') rows.sort((a, b) => Date.parse(b.edited_at) - Date.parse(a.edited_at));
	else if (sort === 'name') rows.sort((a, b) => shown(a).localeCompare(shown(b), locale, { numeric: true }));
	return rows;
}

/** Where `id` stands: its ancestors' shown titles joined by ` / `, root first, or `top` when it
 * stands at the top level. */
export function pathOf(pages: readonly Page[], id: string, untitled: string, top: string): string {
	const mapped = asTreePages(pages);
	const titles = new Map(mapped.map((one) => [one.id, one.title]));
	// `ancestorIds` answers nearest first; the path reads root first.
	const ancestors = ancestorIds(mapped, id).reverse();
	if (ancestors.length === 0) return top;
	return ancestors.map((ancestor) => titles.get(ancestor) || untitled).join(' / ');
}

/** offidia's `libDay`: the time (hours and minutes) when `iso` is today in the local zone — at or
 * after its midnight, as offidia reads it — else the date, the day and month in `locale` with the
 * year added when it is not `now`'s, the way `versionStamp` shows a moment. */
export function libraryDay(iso: string, locale: string, now: Date = new Date()): string {
	const date = new Date(iso);
	const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	if (date.getTime() >= midnight.getTime()) {
		return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
	}
	const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
	if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
	return new Intl.DateTimeFormat(locale, options).format(date);
}