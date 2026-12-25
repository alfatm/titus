/**
 * The Trash dialog's pure parts: which rows the filter leaves, and the one line saying where a
 * trashed page stood. Both answer from what the caller hands in — the trash list, the tree — so
 * the dialog renders without asking the server anything, and these read like plain tests.
 */

import type { TrashedPage } from '#lib/api/generated';

/** The rows whose title holds `query` (trimmed, case-folded with toLowerCase; an untitled page matches as
 * `untitled`), in the order given. An empty query answers them all. */
export function trashRows(items: readonly TrashedPage[], query: string, untitled: string): TrashedPage[] {
	const needle = query.trim().toLowerCase();
	if (needle === '') return [...items];
	return items.filter((one) => {
		const title = one.page.title.trim() === '' ? untitled : one.page.title;
		return title.toLowerCase().includes(needle);
	});
}

/** Where the page stood, for the row's second line: the parent's title when the parent stands in `tree` — the tree's
 * pages, with a row of a database where it stands (D-052) — (`untitled` when empty), `inTrash` when the parent is in
 * `items`, `topLevel` when it has no parent or the parent is in neither. */
export function trashFrom(
	item: TrashedPage,
	tree: readonly { id: string; title: string }[],
	items: readonly TrashedPage[],
	words: { untitled: string; inTrash: (title: string) => string; topLevel: string }
): string {
	const parentId = item.page.parent_id;
	if (parentId === undefined || parentId === null) return words.topLevel;
	const standing = tree.find((one) => one.id === parentId);
	if (standing !== undefined) return standing.title === '' ? words.untitled : standing.title;
	const trashed = items.find((one) => one.page.id === parentId);
	if (trashed !== undefined) {
		const title = trashed.page.title.trim() === '' ? words.untitled : trashed.page.title;
		return words.inTrash(title);
	}
	return words.topLevel;
}
