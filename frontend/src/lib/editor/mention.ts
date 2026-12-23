// The page mention menu: offidia's `openLinkMenu`/`updateLinkMenu`/`linkItems`/`pickLink`
// (mention-page.js:25-104) over Titus's menu kit, for the inline chip only — the *New page* row, the
// people and dates in `@` and the page link block come with their lanes. A `[[` (the second `[` right
// after a first one) or an `@` at the line's start or after whitespace opens it at once; the empty query
// lists the first pages of the tree, and every input refills it on the text from after the trigger to
// the caret. The pages come through `nav.ops` (`page-ops.ts`): an editor with no `ops` offers no
// mentions, and while the tree query holds no answer the menu says *No results* until `watchPages`
// notices one. A pick cuts the trigger and query and puts `<a href="#p/ID" data-page="ID">title</a>`
// with one space in their place — one `structural` step, the caret after the space; the chip then shows
// the page's current title (`mention-chip.ts`) and a plain click opens it (D-027). An `@` that finds no
// page three inputs in a row gives up: an e-mail address is no mention. Escape closes the menu and
// keeps the typed text.
//
// A change from elsewhere to the block or table cell closes the menu (Titus only, `closeMentionIn`), as with the
// emoji menu: the trigger offset it holds may no longer point at the trigger, and a pick must never
// delete text that is not the query.

import * as m from '#lib/paraglide/messages.js';
import { isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';
import { closeMenu, fillMenu, openMenu } from '#lib/ui/menu-state.svelte';
import { caretRect } from './arrows';
import { editKey, insideTag, rangeOf, textLive, textStep } from './assist';
import type { AssistCtx } from './assist';
import { caretOffset } from './caret';
import type { MentionPage } from './page-ops';

interface MentionMenuState {
	assist: AssistCtx;
	/** The plain-text offset of the trigger's first character. */
	start: number;
	/** The trigger's length: 2 for `[[`, 1 for `@`. */
	len: number;
	/** Whether the trigger is `@`, which counts misses and stops on whitespace. */
	at: boolean;
	/** Inputs in a row that found no page. */
	miss: number;
	/** The menu stands open. */
	open: boolean;
	/** The `watchPages` unsubscribe; a fresh tree answer refills the open menu. */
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

/** The entries for `query` (offidia's `linkItems`, the page rows): the section, then at most 8 pages —
 * exact title, then prefix, then contains, ties keeping the tree's order; an empty query lists the
 * first 8 pages. No rows: the kit's *No results* line stands on its own. */
function mentionEntries(query: string, state: MentionMenuState): MenuEntry[] {
	const pages = state.assist.nav.ops?.pages() ?? [];
	const q = query.trim().toLowerCase();
	const found = pages
		.map((page, at) => ({ page, at, rank: score(q, page) }))
		.filter((hit) => hit.rank >= 0)
		.sort((a, b) => b.rank - a.rank || a.at - b.at)
		.slice(0, 8);
	return [
		{ section: m.mention_section() },
		...found.map(({ page }) => ({
			label: page.title === '' ? m.editor_ph_title() : page.title,
			icon: page.icon ?? undefined,
			hint: page.path === '' ? undefined : page.path,
			action: () => pickMention(state, page.id)
		}))
	];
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
	// A tree answer arriving late (the cache was empty at open) refills the menu with the pages.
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

/** A row's pick (offidia's `pickLink`): one `structural` step anchored at the trigger's start as a caret
 * cuts the trigger and query and puts the chip and one space — the place the caret stands — in their
 * place. On a block no longer there, or a page the tree gave up since the row was drawn, nothing. */
function pickMention(state: MentionMenuState, pageId: string): void {
	const { nav, el } = state.assist;
	if (!textLive(state.assist) || !el.isConnected) return;
	const page = nav.ops?.pages()?.find((one) => one.id === pageId);
	if (page === undefined) return;
	const title = page.title === '' ? m.editor_ph_title() : page.title;
	const end = Math.max(caretOffset(el), state.start + state.len);
	textStep(state.assist, state.start, () => {
		const cut = rangeOf(el, state.start, end);
		cut.deleteContents();
		const a = document.createElement('a');
		a.setAttribute('href', '#p/' + pageId);
		a.setAttribute('data-page', pageId);
		a.textContent = title;
		const sp = document.createTextNode(' '); // the space the caret stands after (offidia)
		cut.insertNode(sp);
		cut.insertNode(a);
	});
	nav.focus(editKey(state.assist), state.start + title.length + 1);
}
