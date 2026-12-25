// The line under a page's title (offidia's `page-meta`, view-page.js:67): when the page was last edited and by
// whom, as the tree tells it (D-032) — the search index's reading, seconds behind typing.

import type { Page } from '#lib/api/generated';
import { versionStamp } from '#lib/history/history';
import * as m from '#lib/paraglide/messages.js';

/** The page's last edit as the tree tells it: the moment (ISO) and the member's name. */
export interface LastEdit {
	at: string;
	by: string;
}

/** The last edit of `id` in the tree's answer; null while there is no answer or the answer does not hold the page
 * (a page in the trash, a page just made and not refetched yet). */
export function lastEditOf(pages: readonly Page[] | undefined, id: string): LastEdit | null {
	if (pages === undefined) return null;
	const page = pages.find((one) => one.id === id);
	return page === undefined ? null : editOf(page);
}

/** The last edit of `page` as its copy tells it: one a page outside the tree (`places`) answers too. */
export function editOf(page: Page): LastEdit {
	return { at: page.edited_at, by: page.edited_by.name };
}

/** "Last edited <moment> · <name>": the moment as the history panel writes one (`versionStamp`) in `locale`. */
export function lastEditedLine(edit: LastEdit, now: Date, locale: string): string {
	return m.page_last_edited({ time: versionStamp(edit.at, now, locale), name: edit.by });
}
