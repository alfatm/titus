// What a `breadcrumb` block shows, as a plain function: the page's path from the tree, its last crumb named by the
// page's own document. The block stores only its type; the path is read when it is drawn and when it is copied.

import type { MentionPage } from './page-ops';

/** What a breadcrumb shows for page `pageId`: `trail` with its last crumb, the page itself, named by `title` and `icon`
 * (the page's own document, so a title being typed shows at once); the page alone when `trail` is undefined or does not
 * end at `pageId` (no tree answer yet, the page in the trash, no `ops`). */
export function crumbsOf(trail: MentionPage[] | undefined, pageId: string, title: string, icon: string | null): MentionPage[] {
	const last = trail === undefined ? undefined : trail[trail.length - 1];
	const ancestors = trail !== undefined && last !== undefined && last.id === pageId ? trail.slice(0, -1) : [];
	const path = ancestors.map((one) => one.title).join(' / ');
	return [...ancestors, { id: pageId, title, icon, path }];
}
