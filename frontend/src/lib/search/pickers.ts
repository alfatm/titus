/**
 * The two pickers of the filter bar as plain functions: the place list offidia opens under its
 * *Under* button (`js/search.js:113-153` — here without its index sort, since Titus lists the tree
 * depth-first) and the author list Notion and Outline add (D-018: *created by* any of several
 * members). The buttons and lists themselves are `PlacePicker.svelte` and `AuthorPicker.svelte`.
 */
import type { Page } from '#lib/api/generated';
import { treeRows } from '#lib/shell/page-tree';
import type { TreePage } from '#lib/shell/page-tree';
import { pathOf } from './search';

/** One row of the location list; `id` null is *All locations*. */
export interface PlaceOption {
	id: string | null;
	title: string;
	icon: string | null;
	path: string;
}
/** The most pages the location list shows (offidia's 50). */
export const PLACE_LIMIT = 50;

/** One member of the author list. */
export interface AuthorOption {
	id: string;
	name: string;
	pages: number;
}

/** Lower case, `ё` as `е`: how both lists read words, as the server's search does (D-018). */
function fold(text: string): string {
	return text.toLowerCase().replaceAll('ё', 'е');
}

/** The words of a picker's field: lower-cased, `ё` as `е`, split at whitespace, empties dropped. */
export function pickWords(filter: string): string[] {
	return fold(filter).split(/\s+/).filter((one) => one !== '');
}

/** The tree's pages in the order the sidebar would draw them with everything expanded. */
function depthFirst(tree: readonly Page[]): Page[] {
	const pages: TreePage[] = tree.map((one) => ({
		id: one.id,
		parentId: one.parent_id ?? null,
		title: one.title,
		icon: one.icon ?? null
	}));
	const byId = new Map(tree.map((one) => [one.id, one]));
	const rows: Page[] = [];
	for (const row of treeRows(pages, new Set(tree.map((one) => one.id)))) {
		const page = byId.get(row.page.id);
		if (page !== undefined) rows.push(page);
	}
	return rows;
}

/**
 * The location list (see "Decided"). With no words: *All locations*, the chosen page, the member's
 * Recent pages in their order, then every other page depth-first. With words: only the pages whose
 * title holds every one, depth-first, and no *All locations* row. At most `PLACE_LIMIT` pages.
 * `untitled` names an untitled page, `everywhere` the *All locations* row.
 */
export function placeOptions(
	tree: readonly Page[],
	recentIds: readonly string[],
	chosen: string | null,
	filter: string,
	untitled: string,
	everywhere: string
): PlaceOption[] {
	const words = pickWords(filter);
	const rowOf = (page: Page): PlaceOption => ({
		id: page.id,
		title: page.title === '' ? untitled : page.title,
		icon: page.icon ?? null,
		path: pathOf(tree, page.id, untitled)
	});
	if (words.length > 0) {
		return depthFirst(tree)
			.filter((page) => words.every((word) => fold(page.title).includes(word)))
			.slice(0, PLACE_LIMIT)
			.map(rowOf);
	}
	// The no-word order (offidia's rank, search.js:122-124, over the tree's own order): the chosen
	// place, the Recent pages in the server's order, then the rest — no page twice.
	const byId = new Map(tree.map((one) => [one.id, one]));
	const taken = new Set<string>();
	const pages: Page[] = [];
	const take = (page: Page | undefined): void => {
		if (page === undefined || taken.has(page.id)) return;
		taken.add(page.id);
		pages.push(page);
	};
	const chosenPage = chosen === null ? undefined : byId.get(chosen);
	take(chosenPage);
	for (const id of recentIds) take(byId.get(id));
	for (const page of depthFirst(tree)) take(page);
	return [
		{ id: null, title: everywhere, icon: null, path: '' },
		...pages.slice(0, PLACE_LIMIT).map(rowOf)
	];
}

/**
 * The authors of the tree's pages, by name; with words, those whose name holds every word. Each
 * carries how many pages they created; only members who created one stand in the list (there is
 * no member list to read names from yet — the members lane).
 */
export function authorOptions(
	tree: readonly Page[],
	filter: string,
	locale: string
): AuthorOption[] {
	const words = pickWords(filter);
	const counted = new Map<string, AuthorOption>();
	for (const page of tree) {
		const one = counted.get(page.created_by.id);
		if (one === undefined) {
			counted.set(page.created_by.id, {
				id: page.created_by.id,
				name: page.created_by.name,
				pages: 1
			});
		} else {
			one.pages += 1;
		}
	}
	return [...counted.values()]
		.filter((one) => words.every((word) => fold(one.name).includes(word)))
		.sort((a, b) => a.name.localeCompare(b.name, locale));
}
