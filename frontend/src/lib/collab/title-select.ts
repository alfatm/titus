/**
 * The hand-off between where a page is made and the view that opens it (offidia's `go(id, { focusTitle: 'select' })`
 * from `addPage`): the maker asks before it navigates, and the page's view, once its document shows, focuses the
 * title and selects all of it. One request at a time — the last ask wins; a request for another page stays.
 */
import { JUMP_TTL_MS } from '#lib/editor/block-jump.svelte';

/** The request waiting for its page's view; no `$state`: the view reads it when its document shows. */
let pending: { pageId: string; at: number } | null = null;

/** Ask the view of `pageId` to open with its title selected. */
export function requestTitleSelect(pageId: string): void {
	pending = { pageId, at: Date.now() };
}

/** Whether `pageId`'s view was asked, taken: a second call answers false. A request for another page stays
 * untouched; one older than `JUMP_TTL_MS` has missed its page and answers false. */
export function takeTitleSelect(pageId: string): boolean {
	const asked = pending;
	if (asked === null || asked.pageId !== pageId) return false;
	pending = null;
	return Date.now() - asked.at <= JUMP_TTL_MS;
}
