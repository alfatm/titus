// The page mention chip's live look, offidia's `decorateMentions` (mention-page.js:4-15): a stored
// `<a href="#p/ID" data-page="ID">` shows the page's *current* title and, when the tree no longer holds
// that page, reads as missing. Display only: the sanitiser strips every attribute the decoration adds
// (`class`, `title`, `data-icon`, `contenteditable`) on store, so what stands in the document is the text
// the member typed until they next edit the block — and then it is the current title. The icon rides a
// `data-icon` attribute for the CSS to show (offidia's `.txt a.mention::before { content: attr(data-icon) }`),
// and the caret cannot stand inside the chip: in an editable it is `contenteditable="false"`, one unit.

import * as m from '#lib/paraglide/messages.js';
import { parseIcon } from '#lib/ui/page-icon';
import type { MentionPage } from './page-ops';

/** offidia's `decorateMentions`: every `a[data-page]` inside `root` shows the page's current title
 * (`m.editor_ph_title()` while untitled), gets the class `mention`, the class `missing` when `pages` is
 * known and lacks the id (trashed or deleted; its stored text stays and its `title` attribute says
 * `m.mention_missing()`), and `contenteditable="false"` when `edit`. `pages` undefined: only the class
 * and contenteditable. */
export function decorateMentions(
	root: HTMLElement,
	pages: MentionPage[] | undefined,
	edit: boolean
): void {
	const byId = pages === undefined ? null : new Map(pages.map((page) => [page.id, page] as const));
	for (const a of root.querySelectorAll<HTMLAnchorElement>('a[data-page]')) {
		a.classList.add('mention');
		if (byId !== null) {
			const page = byId.get(a.getAttribute('data-page') ?? '') ?? null;
			a.classList.toggle('missing', page === null);
			if (page === null) {
				a.setAttribute('title', m.mention_missing());
			} else {
				a.removeAttribute('title');
				const title = page.title === '' ? m.editor_ph_title() : page.title;
				if (a.textContent !== title) a.textContent = title;
			}
			const icon = page?.icon ?? '';
			a.setAttribute('data-icon', parseIcon(icon) === null ? icon : '');
		}
		if (edit) a.setAttribute('contenteditable', 'false');
	}
}

/** The inert document `decoratedMentionsHtml` parses into, made on first use (never the live page's, as
 * in `sanitizeInline`). */
let inert: Document | undefined;

/** What `decorateMentions` would make of the stored `html`: the exact form the DOM shows once
 * `decorateMentions` has run over it. `Block.svelte` compares against this, so a block holding a chip
 * does not look different from the model every keystroke and re-render under the caret (the decoration
 * adds attributes and, when the page was renamed, the current title in place of the stored one — all of
 * it display-only). `html` must already be the stored (sanitised) string. */
export function decoratedMentionsHtml(
	html: string,
	pages: MentionPage[] | undefined,
	edit: boolean
): string {
	if (!html.includes('data-page')) return html;
	if (inert === undefined) inert = document.implementation.createHTMLDocument('');
	const box = inert.createElement('div');
	box.innerHTML = html;
	decorateMentions(box, pages, edit);
	// The same normalisation `verifyShown` runs over the DOM's own markup, so the two strings can be
	// compared whole.
	return box.innerHTML.replace(/\r\n?|\n/g, '<br>').replace(/\u200b/g, '');
}
