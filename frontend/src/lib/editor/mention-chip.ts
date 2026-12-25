// The page mention chip's live look, offidia's `decorateMentions` (mention-page.js:4-15): a stored
// `<a href="#p/ID" data-page="ID">` shows the page's *current* title and, when the tree no longer holds
// that page, reads as missing. Display only: the sanitiser strips every attribute the decoration adds
// (`class`, `title`, `data-icon`, `style`, `contenteditable`) on store, so what stands in the document
// is the text the member typed until they next edit the block — and then it is the current title. An
// emoji icon rides a `data-icon` attribute for the CSS to show (offidia's
// `.txt a.mention::before { content: attr(data-icon) }`); a named icon is drawn by `iconSvg` and rides
// an inline `--mention-icon` mask with its colour as `--mention-icon-color` (offidia's
// `mentionPageIcon`, page-icons.js:122) — the document holds no drawn copy of either. The caret cannot
// stand inside the chip: in an editable it is `contenteditable="false"`, one unit.
//
// A block mention (`<a href="#p/P/b/B" data-page="P" data-block="B">`, D-034) is a chip of its own: it wears
// offidia's `↗`, shows its block's current text once the server's index has answered for it (its stored label until
// then), and reads as missing when the block is gone or in the trash, or the tree no longer holds its page.
//
// A person's chip (`<span data-person="ID">@Name</span>`, offidia's `people.js`) shows `@` and the member's current
// name and their e-mail as its `title` while the member list holds them, its stored text otherwise; it opens
// nothing, and is one unit in an editable as a page's chip is.

import * as m from '#lib/paraglide/messages.js';
import { drawableIcon, iconSvg, parseIcon } from '#lib/ui/page-icon';
import { labelOf } from './block-mention';
import { nameOf } from './comment-mentions';
import type { BlockLanding, MentionPage, MentionPerson } from './page-ops';

/** Where a block chip's block lands, as `PageOps.block` answers; undefined before an answer. */
export type BlockLookup = (pageId: string, blockId: string) => BlockLanding | undefined;

/** The icons already drawn, name → the `url(…)` the inline `--mention-icon` carries (stroke `#000`:
 * the mask takes the shape, CSS paints the colour). The cache keeps the decoration honest: once an
 * icon is drawn, `decoratedMentionsHtml` — which compares against what the live chips have grown —
 * writes the same inline properties synchronously, so a chip never reads as a difference to
 * `verifyShown` and re-renders its block under the caret. */
const drawn = new Map<string, string>();

/** The chip carrying the drawn icon (offidia's `mentionPageIcon`): the SVG as a mask, the colour as
 * the same `--t-*` variable `IconMark` paints with — `currentColor` where the CSS finds no colour.
 * `mask` is the whole `url("…")` value, as the cache holds it. */
function paintIcon(chip: HTMLElement, mask: string, color: string): void {
	chip.style.setProperty('--mention-icon', mask);
	if (color === '') chip.style.removeProperty('--mention-icon-color');
	else chip.style.setProperty('--mention-icon-color', `var(--t-${color})`);
}

/** The icon names `iconSvg` answered null for: their chips keep the plain mark, as a page with no icon does. */
const undrawable = new Set<string>();

/** An icon value on the chip: from the cache at once, or once `iconSvg` answers — meanwhile the chip wears the
 * class `drawing`, for which the CSS holds an empty box the size of the mark (offidia's `pgi-pending`), so the
 * chip neither shows the plain `↗` nor changes width when the icon arrives. A name with no drawing lets the class
 * go and keeps the plain mark. */
function chipIcon(chip: HTMLElement, name: string, color: string): void {
	const mask = drawn.get(name);
	if (mask !== undefined) {
		paintIcon(chip, mask, color);
		return;
	}
	void iconSvg(name, '#000').then((svg) => {
		if (svg === null) {
			undrawable.add(name);
			chip.classList.remove('drawing');
			return;
		}
		const made = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
		drawn.set(name, made);
		chip.classList.remove('drawing');
		paintIcon(chip, made, color);
	});
}

/** The drawn icon off the chip (a stale one of another value must not stand, and the property's very
 * absence is what `decoratedMentionsHtml` compares against before the icon has drawn). */
function undrawIcon(chip: HTMLElement): void {
	if (chip.style.getPropertyValue('--mention-icon') === '') return;
	chip.style.removeProperty('--mention-icon');
	chip.style.removeProperty('--mention-icon-color');
}

/** offidia's `decorateBlockMention` (ui-block-menu.js:89-97): the classes `mention` and `blockref`; `missing` when
 * `pages` is known and lacks the chip's page, or `blocks` answers `missing` (its text stays), its `title`
 * `m.block_mention_missing()`, else `m.block_mention_open({ title })` with the page's title while the tree is known;
 * `live` shows `labelOf` the block's current text (written only when it differs); `pending` or no answer keeps the
 * text shown. `contenteditable="false"` when `edit`. `data-icon` is never set: the CSS draws offidia's `↗`. */
function decorateBlockMention(
	a: HTMLAnchorElement,
	pages: MentionPage[] | undefined,
	edit: boolean,
	blocks: BlockLookup | undefined
): void {
	a.classList.add('mention', 'blockref');
	const pageId = a.getAttribute('data-page') ?? '';
	const landing = blocks?.(pageId, a.getAttribute('data-block') ?? '');
	const page = pages === undefined ? undefined : (pages.find((one) => one.id === pageId) ?? null);
	const missing = page === null || landing?.state === 'missing';
	if (pages !== undefined || landing !== undefined) a.classList.toggle('missing', missing);
	if (missing) a.setAttribute('title', m.block_mention_missing());
	else if (page !== undefined && page !== null) {
		a.setAttribute('title', m.block_mention_open({ title: page.title === '' ? m.editor_ph_title() : page.title }));
	}
	if (!missing && landing?.state === 'live') {
		const label = labelOf(landing.text);
		if (a.textContent !== label) a.textContent = label;
	}
	if (edit) a.setAttribute('contenteditable', 'false');
}

/** A person's chip: the classes `mention` and `person`; a member the list holds (`person`) shows `@` and their current
 * name (written only when it differs) and their e-mail as `title` when they have one; a member it lacks, or no list,
 * keeps the stored text and gets no `title`. `contenteditable="false"` when `edit`. */
function decoratePerson(span: HTMLElement, person: MentionPerson | undefined, edit: boolean): void {
	span.classList.add('mention', 'person');
	if (person !== undefined) {
		const label = '@' + nameOf(person);
		if (span.textContent !== label) span.textContent = label;
	}
	if (person?.email != null && person.email !== '') span.setAttribute('title', person.email);
	else span.removeAttribute('title');
	if (edit) span.setAttribute('contenteditable', 'false');
}

/** offidia's `decorateMentions`: every `a[data-page]` inside `root` shows the page's current title
 * (`m.editor_ph_title()` while untitled), gets the class `mention`, the class `missing` when `pages` is
 * known and lacks the id (trashed or deleted; its stored text stays and its `title` attribute says
 * `m.mention_missing()`), and `contenteditable="false"` when `edit`. `pages` undefined: only the class
 * and contenteditable. A block mention (`data-block` set) gets `decorateBlockMention` instead, read through
 * `blocks` (`PageOps.block`; absent: the stored label), and nothing of the page chip's look. Every
 * `span[data-person]` gets `decoratePerson` over `people`. */
export function decorateMentions(
	root: HTMLElement,
	pages: MentionPage[] | undefined,
	edit: boolean,
	blocks?: BlockLookup,
	people?: MentionPerson[]
): void {
	const members = new Map((people ?? []).map((person) => [person.id, person] as const));
	for (const span of root.querySelectorAll<HTMLElement>('span[data-person]')) {
		decoratePerson(span, members.get(span.getAttribute('data-person') ?? ''), edit);
	}
	const byId = pages === undefined ? null : new Map(pages.map((page) => [page.id, page] as const));
	for (const a of root.querySelectorAll<HTMLAnchorElement>('a[data-page]')) {
		if (a.hasAttribute('data-block')) {
			decorateBlockMention(a, pages, edit, blocks);
			continue;
		}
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
			// a missing page, or an icon a peer stored that is no emoji and no icon value (a plain word), rides
			// the empty `data-icon`: the plain mark, as a page with no icon
			const icon = drawableIcon(page?.icon) ?? '';
			const ref = parseIcon(icon);
			a.setAttribute('data-icon', ref === null ? icon : ''); // an icon value keeps the text mark empty
			// the same answer `decoratedMentionsHtml` gives, so the class is never read as a difference
			a.classList.toggle('drawing', ref !== null && !drawn.has(ref.name) && !undrawable.has(ref.name));
			if (ref === null) undrawIcon(a);
			else {
				if (!drawn.has(ref.name)) undrawIcon(a); // another icon's drawing goes before this one draws
				chipIcon(a, ref.name, ref.color);
			}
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
 * adds attributes and, when the page was renamed, the current title in place of the stored one, or a block
 * chip's current text read through the same `blocks`, a person's current name read through the same `people` — all of
 * it display-only). `html` must already be the stored (sanitised) string. */
export function decoratedMentionsHtml(
	html: string,
	pages: MentionPage[] | undefined,
	edit: boolean,
	blocks?: BlockLookup,
	people?: MentionPerson[]
): string {
	if (!html.includes('data-page') && !html.includes('data-person')) return html;
	if (inert === undefined) inert = document.implementation.createHTMLDocument('');
	const box = inert.createElement('div');
	box.innerHTML = html;
	decorateMentions(box, pages, edit, blocks, people);
	// The same normalisation `verifyShown` runs over the DOM's own markup, so the two strings can be
	// compared whole.
	return box.innerHTML.replace(/\r\n?|\n/g, '<br>').replace(/\u200b/g, '');
}
