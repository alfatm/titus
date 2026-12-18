// The one toast after a restore, the same from the Trash dialog and the trashed-page banner (D-028):
// the page's title (the placeholder `editor_ph_title` while untitled), and `toast_restored_top` when
// the page had a place (`before.parent_id`) and came back without one (D-012).

import type { Page } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

/** The toast after a restore, the same from the Trash dialog and the banner: the page's title (the
 * placeholder `editor_ph_title` while untitled), and `toast_restored_top` when the page had a place
 * (`before.parent_id`) and came back without one. */
export function restoredToast(before: Page, after: Page): void {
	const title = after.title === '' ? m.editor_ph_title() : after.title;
	const hadPlace = before.parent_id !== undefined && before.parent_id !== null;
	const backAtTop = after.parent_id === undefined || after.parent_id === null;
	toast(hadPlace && backAtTop ? m.toast_restored_top({ title }) : m.toast_restored({ title }));
}