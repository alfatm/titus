// The mention menu: offidia's `openLinkMenu`/`updateLinkMenu`/`linkItems`/`pickLink` (mention-page.js:25-104), its
// people rows (people.js) and its dates (`mentionDateItems`, mention-date.js:116-127) over Titus's menu kit, for
// the inline chips only — the *New page* row and the page link block come with their lanes. A `[[` (the second
// `[` right after a first one) or an `@` at the line's start or after whitespace opens it at once. `[[` lists
// pages; `@` lists people first — at most 5 members, found as a comment's field finds them (`peopleFor`) — then
// the dates Today, Tomorrow and Yesterday, then pages. A query that names a date (`date-words.ts`, read whatever
// the app's language) lists that date, before the people once it can only be one (`plainlyDate`); one that may
// still become a date lists a row saying to keep typing, which does nothing, so the menu does not give up on it.
// The empty query lists the first members, the three days and the first pages of the tree, and every input refills
// it on the text from after the trigger to the caret. Both come through `nav.ops` (`page-ops.ts`): an editor with
// no `ops` offers no mentions, one whose `ops` has no `people` lists none, and while a query holds no answer the
// menu lacks its rows until `watchPages` notices one. A page's pick cuts the trigger and query and puts `<a
// href="#p/ID" data-page="ID">title</a>` with one space in their place — one `structural` step, the caret after
// the space; the chip then shows the page's current title (`mention-chip.ts`) and a plain click opens it (D-027). A
// person's pick puts `<span data-person="ID">@Name</span>` the same way; it shows the member's current name and
// opens nothing; once the chip is written the member is told (`ops.tellNamed`, D-036), and nothing else in the
// editor tells anyone. A date's pick puts its stored span (`model/date.ts`, D-044) the same way, with no reminder.
// An `@` that finds neither three inputs in a row gives up: an e-mail address is no mention. Escape closes the menu
// and keeps the typed text.
//
// A change from elsewhere to the block or table cell closes the menu (Titus only, `closeMentionIn`), as with the
// emoji menu: the trigger offset it holds may no longer point at the trigger, and a pick must never delete text
// that is not the query.

import { CalendarDays } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import { closeMenu, fillMenu, openMenu } from '#lib/ui/menu-state.svelte';
import { drawableIcon } from '#lib/ui/page-icon';
import { caretRect } from './arrows';
import { editKey, insideTag, rangeOf, textLive, textStep } from './assist';
import type { AssistCtx } from './assist';
import { caretOffset } from './caret';
import { dateLabel, dateWhole, localDay, mayBeDate, parseDate, plainlyDate } from './date-words';
import { dateText } from './model/date';
import { unnestLink } from './link';
import { nameOf, peopleFor } from './comment-mentions';
import type { MentionPage } from './page-ops';

interface MentionMenuState {
	assist: AssistCtx;
	/** The plain-text offset of the trigger's first character. */
	start: number;
	/** The trigger's length: 2 for `[[`, 1 for `@`. */
	len: number;
	/** Whether the trigger is `@`, which lists people, counts misses and stops on whitespace. */
	at: boolean;
	/** Inputs in a row that found neither a member nor a page. */
	miss: number;
	/** The menu stands open. */
	open: boolean;
	/** The `watchPages` unsubscribe; a fresh tree or member list answer refills the open menu. */
	unwatch: () => void;
}

/** What the menu is listening for, or null (offidia's `linkCtx`); one at a time — a new trigger
 * replaces the old. */
let mentionCtx: MentionMenuState | null = null;

/** Forget the listening (the menu, if any, is already gone or is closed by the caller). */
function forget(state: MentionMenuState): void {
	if (mentionCtx === state) mentionCtx = null;
	state.unwatch();
}

/** Stop listening: close the menu when it shows, and forget the state. */
function stopListening(): void {
	const state = mentionCtx;
	if (state === null) return;
	mentionCtx = null;
	state.unwatch();
	if (state.open) closeMenu();
}

/** The query as the menu lists it: `q` trimmed and lower-cased. */
function score(query: string, page: MentionPage): number {
	const title = (page.title === '' ? m.editor_ph_title() : page.title).toLowerCase();
	if (query === '') return 0;
	if (title === query) return 3;
	if (title.startsWith(query)) return 2;
	return title.includes(query) ? 1 : -1;
}

/** The date rows for `query` after an `@`: Today, Tomorrow and Yesterday for the empty one; the date a query names;
 * else, while it may still become a date, one row saying to keep typing that does nothing. Each date's whole words
 * are its hint. */
function dateRows(query: string, state: MentionMenuState): MenuEntry[] {
	const now = new Date();
	const locale = getLocale();
	const row = (date: string): MenuEntry => ({
		label: dateLabel(date, now, locale),
		hint: dateWhole(date, locale),
		icon: CalendarDays,
		action: () => pickDate(state, date)
	});
	if (query.trim() === '') return [0, 1, -1].map((days) => row(localDay(now, days)));
	const named = parseDate(query, now, locale);
	if (named !== undefined) return [row(named)];
	if (!mayBeDate(query, now, locale)) return [];
	return [{ label: m.date_typing(), hint: m.date_typing_hint(), icon: CalendarDays, disabled: true }];
}

/** The entries for `query` (offidia's `linkItems`): after an `@`, the people section and at most 5 members (found as a
 * comment's field finds them, `peopleFor`), and the dates section (`dateRows`), first when the query can only be
 * a date (`plainlyDate`), after the people otherwise; then the page section and at most 8 pages — exact title,
 * then prefix, then contains, ties keeping the tree's order; an empty query lists the first ones. A section without
 * rows is left out, unless none has any: then the page section alone, and the kit's *No results* line under it. */
function mentionEntries(query: string, state: MentionMenuState): MenuEntry[] {
	const ops = state.assist.nav.ops;
	const pages = ops?.pages() ?? [];
	const people = state.at ? (ops?.people?.() ?? []) : [];
	const q = query.trim().toLowerCase();
	const members = peopleFor(q, people, 5);
	const found = pages
		.map((page, at) => ({ page, at, rank: score(q, page) }))
		.filter((hit) => hit.rank >= 0)
		.sort((a, b) => b.rank - a.rank || a.at - b.at)
		.slice(0, 8);
	const entries: MenuEntry[] = [];
	const days = state.at ? dateRows(query, state) : [];
	const dates: MenuEntry[] = days.length === 0 ? [] : [{ section: m.mention_dates() }, ...days];
	const datesFirst = plainlyDate(q);
	if (datesFirst) entries.push(...dates);
	if (members.length > 0) {
		entries.push({ section: m.mention_people() });
		for (const person of members) {
			entries.push({
				label: nameOf(person),
				hint: person.email ?? undefined,
				action: () => pickPerson(state, person.id)
			});
		}
	}
	if (!datesFirst) entries.push(...dates);
	if (found.length > 0 || (members.length === 0 && dates.length === 0)) {
		entries.push({ section: m.mention_section() });
		for (const { page } of found) {
			entries.push({
				label: page.title === '' ? m.editor_ph_title() : page.title,
				icon: drawableIcon(page.icon) ?? undefined,
				hint: page.path === '' ? undefined : page.path,
				action: () => pickMention(state, page)
			});
		}
	}
	return entries;
}

/** After a `[` or `@` typed into a rich block, a table cell or a caption (offidia's `openLinkMenu` half,
 * edit-input.js:68-72): when the character closes a `[[`, or `@` stands at the line's start or after a
 * space, the menu opens at once — no mention where the editor has no `ops`, and none inside `<code>`. */
export function mentionTrigger(ctx: AssistCtx, data: string): void {
	stopListening();
	if (ctx.nav.ops === null) return;
	if (insideTag(ctx.el, 'code') !== null) return;
	const at = caretOffset(ctx.el);
	const text = ctx.el.textContent ?? '';
	const at2 = text.charAt(at - 2); // the character before this one
	const dbl = data === '[' && at >= 2 && at2 === '[';
	const solo = data === '@' && (at === 1 || /\s/.test(at2));
	if (!dbl && !solo) return;
	const state: MentionMenuState = {
		assist: ctx,
		start: at - (dbl ? 2 : 1),
		len: dbl ? 2 : 1,
		at: data === '@',
		miss: 0,
		open: false,
		unwatch: () => {}
	};
	const anchor = caretRect() ?? ctx.el.getBoundingClientRect();
	openMenu(anchor, mentionEntries('', state), {
		keyboard: true,
		onClose: () => {
			state.open = false;
			forget(state);
		}
	});
	state.open = true;
	mentionCtx = state;
	// A tree or member list answer arriving late (the cache was empty at open) refills the menu.
	state.unwatch = ctx.nav.ops.watchPages(() => {
		if (mentionCtx === state) fillMenu(mentionEntries(queryOf(state) ?? '', state));
	});
}

/** The text from after the trigger to the caret, or null when the listening has gone (offidia's
 * `updateLinkMenu`'s `gone`). */
function queryOf(state: MentionMenuState): string | null {
	const el = state.assist.el;
	const off = caretOffset(el);
	const text = el.textContent ?? '';
	const query = text.slice(state.start + state.len, off);
	const gone =
		!el.isConnected ||
		off < state.start + state.len ||
		text.slice(state.start, state.start + state.len) !== (state.at ? '@' : '[[') ||
		query.length > 40 ||
		/\n/.test(query) ||
		(state.at && /^\s/.test(query));
	return gone ? null : query;
}

/** On every input while listening (offidia's `updateLinkMenu`): refill, or stop. True when the menu
 * takes the input — no typing assist runs for it. `composing`: an IME composition is open, which does
 * not count a miss. */
export function updateMentionMenu(composing: boolean): boolean {
	const state = mentionCtx;
	if (state === null) return false;
	const query = queryOf(state);
	if (query === null) {
		stopListening();
		return true;
	}
	const entries = mentionEntries(query, state);
	const found = entries.some((entry) => !isSection(entry));
	state.miss = found ? 0 : composing ? state.miss : state.miss + 1;
	if (state.at && state.miss > 2) {
		stopListening();
		return true;
	}
	if (state.open) fillMenu(entries);
	return true;
}

/** A change from elsewhere rewrote the text of the editable keyed `key` (a block id, or a cell's key): stop
 * listening there and close the menu. */
export function closeMentionIn(key: string): void {
	if (mentionCtx !== null && editKey(mentionCtx.assist) === key) stopListening();
}

/** Whether a pick may still write: the editable stands and its text is live. */
function pickable(state: MentionMenuState): boolean {
	return textLive(state.assist) && state.assist.el.isConnected;
}

/** A row's pick (offidia's `pickLink`): one `structural` step anchored at the trigger's start as a caret
 * cuts the trigger and query and puts `chip` and one space — the place the caret stands — in their place, splitting a
 * link they land in (`unnestLink`). True when
 * the step ran (a cell whose row or column is gone takes none). */
function putChip(state: MentionMenuState, chip: HTMLElement): boolean {
	const { nav, el } = state.assist;
	const label = chip.textContent ?? '';
	const end = Math.max(caretOffset(el), state.start + state.len);
	const written = textStep(state.assist, state.start, () => {
		const cut = rangeOf(el, state.start, end);
		cut.deleteContents();
		const sp = document.createTextNode(' '); // the space the caret stands after (offidia)
		cut.insertNode(sp);
		cut.insertNode(chip);
		unnestLink(el, chip, sp); // a caret inside a link: the link splits around the chip
	});
	nav.focus(editKey(state.assist), state.start + label.length + 1);
	return written;
}

/** A page row's pick: its chip put in (`putChip`), the title as the tree has it now. On a block no longer there, or a
 * page the tree gave up since the row was drawn, nothing; with no tree answer in the cache any more, the chip of the
 * row that was picked, its title as the row showed it. */
function pickMention(state: MentionMenuState, row: MentionPage): void {
	if (!pickable(state)) return;
	const pageId = row.id;
	const pages = state.assist.nav.ops?.pages();
	const page = pages === undefined ? row : pages.find((one) => one.id === pageId);
	if (page === undefined) return;
	const a = document.createElement('a');
	a.setAttribute('href', '#p/' + pageId);
	a.setAttribute('data-page', pageId);
	a.textContent = page.title === '' ? m.editor_ph_title() : page.title;
	putChip(state, a);
}

/** A member row's pick: `<span data-person="ID">@Name</span>` put in (`putChip`), the name as the list has it now, and
 * the member told under the block that holds the text — for a cell, its table. On a block no longer there, a member no
 * longer in the list since the row was drawn, or a step not taken, nothing, and nobody told. */
function pickPerson(state: MentionMenuState, personId: string): void {
	if (!pickable(state)) return;
	const ops = state.assist.nav.ops;
	const person = ops?.people?.()?.find((one) => one.id === personId);
	if (person === undefined) return;
	const span = document.createElement('span');
	span.setAttribute('data-person', personId);
	span.textContent = '@' + nameOf(person);
	const written = putChip(state, span);
	if (written) ops?.tellNamed?.(state.assist.id, person);
}

/** A date row's pick: its stored span with no reminder put in (`putChip`). On a block no longer there, nothing. */
function pickDate(state: MentionMenuState, date: string): void {
	if (!pickable(state)) return;
	const span = document.createElement('span');
	span.setAttribute('data-date', date);
	span.textContent = dateText(date);
	putChip(state, span);
}
