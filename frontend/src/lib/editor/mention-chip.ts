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
// A chip whose page or block is not known now — missing, pending, or no answer at all — shows the label stored in the
// text, never the last live one it showed: the stored label is read off the chip the first time it is painted.
//
// A person's chip (`<span data-person="ID">@Name</span>`, offidia's `people.js`) shows `@` and the member's current
// name and their e-mail as its `title` while the member list holds them, its stored text otherwise; it opens
// nothing, and is one unit in an editable as a page's chip is.
//
// An equation (`<span data-tex="">TeX</span>`, D-040) is drawn here too, by `decorateMath`: one unit in an editable,
// its MathML in a shadow root, so its light text and the stored form stay the TeX. So is a date (D-044), by
// `decorateDates`: its words in a shadow root, its light text and the stored form the date itself.

import * as m from '#lib/paraglide/messages.js';
import { drawableIcon, iconSvg, parseIcon } from '#lib/ui/page-icon';
import { labelOf } from './block-mention';
import { nameOf } from './comment-mentions';
import { decorateDates } from './date-chip';
import { decorateMath } from './math-chip';
import { pageNamed } from './page-ops';
import type { BlockLanding, MentionPage, MentionPerson, PageLookup } from './page-ops';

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

/** Each chip's label as the text stores it, read off the chip the first time it is painted: once a live title or text
 * has been written over it, the DOM no longer knows it. */
const storedLabels = new WeakMap<Element, string>();

/** The label `chip` carries in the stored text. */
function storedLabel(chip: Element): string {
	const known = storedLabels.get(chip);
	if (known !== undefined) return known;
	const label = chip.textContent ?? '';
	storedLabels.set(chip, label);
	return label;
}

/** `chip` showing `label`, written only when it differs. */
function showLabel(chip: Element, label: string): void {
	if (chip.textContent !== label) chip.textContent = label;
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
 * `pages` is known and neither it nor `page` holds the chip's page as standing, or `blocks` answers `missing`, its `title`
 * `m.block_mention_missing()`, else `m.block_mention_open({ title })` with the page's title while the tree is known,
 * and no `title` while it is not; `live` shows `labelOf` the block's current text (written only when
 * it differs), a date in it as stored, since an edit of this text stores the label; missing, `pending` or no answer
 * shows the stored label. `contenteditable="false"` when `edit`. `data-icon` is never set: the CSS draws offidia's `↗`. */
function decorateBlockMention(
	a: HTMLAnchorElement,
	pages: MentionPage[] | undefined,
	edit: boolean,
	blocks: BlockLookup | undefined,
	lookup: PageLookup | undefined
): void {
	a.classList.add('mention', 'blockref');
	const stored = storedLabel(a);
	const pageId = a.getAttribute('data-page') ?? '';
	const landing = blocks?.(pageId, a.getAttribute('data-block') ?? '');
	const page = pageNamed(pages, pageId, lookup);
	const missing = page === null || landing?.state === 'missing';
	a.classList.toggle('missing', missing);
	if (missing) a.setAttribute('title', m.block_mention_missing());
	else if (page !== undefined && page !== null) {
		a.setAttribute('title', m.block_mention_open({ title: page.title === '' ? m.editor_ph_title() : page.title }));
	} else a.removeAttribute('title');
	showLabel(a, !missing && landing?.state === 'live' ? labelOf(landing.text) : stored);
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
 * known and neither it nor `page` holds the id as standing (trashed or deleted; it shows its stored label and its
 * `title` attribute says `m.mention_missing()`), and `contenteditable="false"` when `edit`. `pages` undefined, or a
 * page `pages` lacks that `page` does not know yet (a row of a database, D-052): only the class and
 * contenteditable, the stored label shown and anything an earlier answer painted taken off. A block mention (`data-block` set) gets `decorateBlockMention` instead, read through
 * `blocks` (`PageOps.block`; absent: the stored label), and nothing of the page chip's look. Every
 * `span[data-person]` gets `decoratePerson` over `people`, every equation `decorateMath` and every date
 * `decorateDates`. */
export function decorateMentions(
	root: HTMLElement,
	pages: MentionPage[] | undefined,
	edit: boolean,
	blocks?: BlockLookup,
	people?: MentionPerson[],
	page?: PageLookup
): void {
	decorateMath(root, edit);
	decorateDates(root, edit, people);
	const members = new Map((people ?? []).map((person) => [person.id, person] as const));
	for (const span of root.querySelectorAll<HTMLElement>('span[data-person]')) {
		decoratePerson(span, members.get(span.getAttribute('data-person') ?? ''), edit);
	}
	const byId = pages === undefined ? null : new Map(pages.map((one) => [one.id, one] as const));
	for (const a of root.querySelectorAll<HTMLAnchorElement>('a[data-page]')) {
		if (a.hasAttribute('data-block')) {
			decorateBlockMention(a, pages, edit, blocks, page);
			continue;
		}
		a.classList.add('mention');
		const stored = storedLabel(a);
		const pageId = a.getAttribute('data-page') ?? '';
		const found = byId === null ? undefined : (byId.get(pageId) ?? (page === undefined ? null : page(pageId)));
		if (found === undefined) {
			a.classList.remove('missing', 'drawing');
			a.removeAttribute('title');
			a.removeAttribute('data-icon');
			undrawIcon(a);
			showLabel(a, stored);
		} else {
			a.classList.toggle('missing', found === null);
			if (found === null) {
				a.setAttribute('title', m.mention_missing());
				showLabel(a, stored);
			} else {
				a.removeAttribute('title');
				showLabel(a, found.title === '' ? m.editor_ph_title() : found.title);
			}
			// a missing page, or an icon a peer stored that is no emoji and no icon value (a plain word), rides
			// the empty `data-icon`: the plain mark, as a page with no icon
			const icon = drawableIcon(found?.icon) ?? '';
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
	people?: MentionPerson[],
	page?: PageLookup
): string {
	if (!/data-(page|person|tex|date)/.test(html)) return html;
	if (inert === undefined) inert = document.implementation.createHTMLDocument('');
	const box = inert.createElement('div');
	box.innerHTML = html;
	decorateMentions(box, pages, edit, blocks, people, page);
	// The same normalisation `verifyShown` runs over the DOM's own markup, so the two strings can be
	// compared whole.
	return box.innerHTML.replace(/\r\n?|\n/g, '<br>').replace(/\u200b/g, '');
}
