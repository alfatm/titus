// Which page is a database (D-052): the flag `database` of its page, set when it is made and never changed, read where
// the tab already holds the page — the tree, the templates — else from `places`, which answers a row, a page under one
// and a page in the trash.

import type { Page } from '#lib/api/generated';
import { places, whereIs } from '#lib/shell/places.svelte';
import type { Places } from '#lib/shell/places.svelte';

/** Whether page `id` is a database: true or false once known, undefined while nothing tells it. A page the server says
 * is none is no database. */
export function databaseKind(
	id: string,
	tree: readonly Page[] | undefined,
	templates: readonly Page[] | undefined,
	book: Places = places
): boolean | undefined {
	const held = tree?.find((one) => one.id === id) ?? templates?.find((one) => one.id === id);
	if (held !== undefined) return held.database;
	const place = whereIs(id, tree, templates, book);
	if (place === undefined) return undefined;
	return place !== null && place.page.database;
}
