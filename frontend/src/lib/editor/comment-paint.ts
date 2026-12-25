// The light on commented words (D-035): a mark of an open thread wears the class `commented`, which the CSS paints
// yellow. Whether a thread is open lives beside the page, not in its text, so the light is decoration only: the
// sanitiser drops the class on store, and `TextSync.verify` compares the editable with the stored text lit the same
// way, so a lit mark never reads as a difference under the caret.

import { serverId } from './model/comment-marks';

/** The class a lit mark wears. */
const LIT = 'commented';

/** Lights the marks of the threads in `open` under `root` (class `commented`) and puts the others out. A span left
 * with no class has no `class` attribute. Display only: the sanitiser drops the class on store. */
export function paintMarks(root: HTMLElement, open: ReadonlySet<string> | undefined): void {
	for (const span of root.querySelectorAll<HTMLElement>('span[data-comment]')) {
		const thread = serverId(span.getAttribute('data-comment'));
		const lit = thread !== undefined && open !== undefined && open.has(thread);
		if (lit === span.classList.contains(LIT)) continue;
		if (lit) {
			span.classList.add(LIT);
			continue;
		}
		span.classList.remove(LIT);
		if (span.classList.length === 0) span.removeAttribute('class');
	}
}

/** A mark's start tag as the sanitiser writes it and the browser serialises it: `data-comment` alone. */
const MARK_TAG = /<span data-comment="([^"]*)">/g;

/** What `paintMarks` would make of `html`, for the comparison `TextSync.verify` runs; the same string when it holds
 * no mark or `open` is empty. `html` is the stored text as the browser serialises it (the sanitiser's output). */
export function paintedMarksHtml(html: string, open: ReadonlySet<string> | undefined): string {
	if (open === undefined || open.size === 0 || !html.includes('data-comment')) return html;
	return html.replace(MARK_TAG, (tag: string, value: string) => {
		const thread = serverId(value);
		return thread !== undefined && open.has(thread) ? `<span data-comment="${thread}" class="${LIT}">` : tag;
	});
}
