/**
 * The hand-off between where a page is made and the view that opens it (offidia's `go(id, { focusTitle: 'select' })`
 * from `addPage`): the maker asks as it navigates, and the page's view, once its document shows, focuses the
 * title and selects all of it. One request at a time — the last ask wins; a request for another page stays.
 */
import { goto } from '$app/navigation';
import { JUMP_TTL_MS } from '#lib/editor/block-jump.svelte';

/** The request waiting for its page's view; no `$state`: the view reads it when its document shows. */
let pending: { pageId: string; at: number } | null = null;

/** Ask the view of `pageId` to open with its title selected. */
export function requestTitleSelect(pageId: string): void {
	pending = { pageId, at: Date.now() };
}

/** Open the page just made with its title selected. The request stands while the navigation runs and goes as soon
 * as it ends anywhere but on the page — the leave confirm declined, a load that failed, another navigation that
 * overtook it — so the page opened by hand later selects nothing. */
export async function openWithTitleSelect(pageId: string): Promise<void> {
	const path = `/p/${pageId}`;
	requestTitleSelect(pageId);
	const asked = pending;
	try {
		await goto(path);
	} catch {
		// a navigation that failed has not landed: the check below drops the request
	}
	if (pending === asked && location.pathname !== path) pending = null;
}

/** Whether `pageId`'s view was asked, taken: a second call answers false. A request for another page stays
 * untouched; one older than `JUMP_TTL_MS` (its page landed, but its document never showed) answers false. */
export function takeTitleSelect(pageId: string): boolean {
	const asked = pending;
	if (asked === null || asked.pageId !== pageId) return false;
	pending = null;
	return Date.now() - asked.at <= JUMP_TTL_MS;
}
