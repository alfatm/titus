// A date inside text (D-044): stored as `<span data-date="…">2026-12-26 15:00</span>` (`model/date.ts`), its text the
// date itself, so every offset of the editor, search, comments and merging count what is stored. It is drawn as an
// equation is (`math-chip.ts`): one unit, `contenteditable="false"` in an editable, its words in an open shadow root
// on the span, so the light text stays the stored one and `innerHTML` gives back the stored form. The words are the
// reader's: Today, Tomorrow, Yesterday, else the day and month (and year when it is not this one), the time as their
// language writes it, `@` before; the whole date with its weekday is its title. A date with a reminder wears the
// accent colour and a bell while its moment is still to come, and its title says when and whom; one gone by takes the colour `--date-past` holds where its text sets one (an open to-do:
// the danger colour). While dates are drawn the words are read again every minute, so a day that changes under an
// open page moves them, writing nothing.
//
// The editor of one date is `DatePopover.svelte`, mounted once by a page that can change; a click or Enter on a chip
// asks it to open (`openDateChip`).

import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { AssistCtx } from './assist';
import { nameOf } from './comment-mentions';
import { dateLabel, dateTitle } from './date-words';
import { chipShadow, storedOf, texEditable } from './math-chip';
import { dateHtml, readDate, storedDates } from './model/date';
import type { InlineDate } from './model/date';
import type { MentionPerson } from './page-ops';

/** Where a date stands in a text. */
export const DATE_SEL = 'span[data-date]';

/** The bell a date with a reminder wears (Lucide's `bell`), drawn for the eye alone. */
const BELL =
	'<svg class="bell" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
	'stroke-linecap="round" stroke-linejoin="round"><path d="M10.268 21a2 2 0 0 0 3.464 0"/>' +
	'<path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 ' +
	'4.499-1.411 5.956-2.738 7.326"/></svg>';

/** The look inside a date's shadow root: offidia's muted chip with its faint `@`, never broken across lines. */
const LOOK =
	':host{border-radius:3px;white-space:nowrap}' +
	'.d{color:var(--muted);padding:0 2px}' +
	'.d::before{content:"@";opacity:.55}' +
	'.remind{color:var(--accent)}' +
	'.past{color:var(--date-past,var(--muted))}' +
	'.remind.past{color:var(--date-past,var(--accent))}' +
	'.bell{width:.8em;height:.8em;margin-left:2px;vertical-align:-.05em}' +
	'.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}' +
	'@media print{.d::before{content:none}.bell{display:none}}';

/** The reader's wall clock at `now` as a stored date's fields read: `YYYY-MM-DDTHH:MM`. */
function wallOf(now: Date): string {
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Whether `date` is gone by at `now`: a day before today, or a time before this minute. */
export function datePast(date: string, now: Date): boolean {
	const wall = wallOf(now);
	return date.includes('T') ? date < wall : date < wall.slice(0, 10);
}

/** The stored span of `date` as an element, to put into an editable: its attributes in their order (`dateHtml`). */
export function dateSpan(date: InlineDate): HTMLElement {
	const box = document.createElement('template');
	box.innerHTML = dateHtml(date);
	const span = box.content.firstElementChild;
	return span instanceof HTMLElement ? span : document.createElement('span');
}

/** The moment `at` (`YYYY-MM-DDTHH:MMZ`) said for a reader whose day is `now`'s, in this browser's time and `locale`:
 * Tomorrow 2:00 PM, Завтра 14:00. */
export function momentLabel(at: string, now: Date, locale: string): string {
	const local = new Date(Date.parse(at));
	const pad = (n: number): string => String(n).padStart(2, '0');
	const day = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`;
	return dateLabel(`${day}T${pad(local.getHours())}:${pad(local.getMinutes())}`, now, locale);
}

/** Whether the reminder of `date` is still to come at `now`. */
export function remindAhead(date: InlineDate, now: Date): boolean {
	return date.remind !== undefined && Date.parse(date.remind.at) > now.getTime();
}

/** The names of the members `ids`, as `people` holds them; one it lacks is said as a member no longer there. */
export function whomOf(ids: readonly string[], people: readonly MentionPerson[] | undefined): string {
	return ids
		.map((id) => {
			const person = people?.find((one) => one.id === id);
			return person === undefined ? m.date_remind_unknown() : nameOf(person);
		})
		.join(', ');
}

/** The member list the dates were last drawn with, for the minute's tick to draw them again with. */
let lastPeople: readonly MentionPerson[] | undefined;

/** The date `span` drawn in its shadow root, read at `now`: its words, its title, its bell; a span that holds no date
 * draws nothing. A reminder wears the accent colour and the bell while its moment is still to come; its title, to come
 * or gone, says when and whom, by the names `people` holds. Only in the live document. */
export function drawDate(span: HTMLElement, now = new Date(), people = lastPeople): void {
	const read = readDate(span);
	if (read === undefined) return;
	const locale = getLocale();
	const label = dateLabel(read.date, now, locale);
	const remind = remindAhead(read, now);
	const past = datePast(read.date, now);
	const lines = [dateTitle(read.date, locale)];
	if (read.remind !== undefined) {
		lines.push(m.date_remind_when({ when: momentLabel(read.remind.at, now, locale) }));
		lines.push(m.date_remind_who({ who: whomOf(read.remind.for, people) }));
	}
	const title = lines.join('\n');
	const root = chipShadow(span, `${locale}\u0000${label}\u0000${remind}\u0000${past}\u0000${title}`);
	if (root === null) return;
	const box = document.createElement('span');
	box.className = 'd' + (remind ? ' remind' : '') + (past ? ' past' : '');
	box.title = title;
	box.textContent = label;
	if (remind) {
		box.insertAdjacentHTML('beforeend', BELL);
		const said = document.createElement('span');
		said.className = 'sr';
		said.textContent = m.date_reminder_set();
		box.append(said);
	}
	const style = document.createElement('style');
	style.textContent = LOOK;
	root.replaceChildren(style, box);
	watchDay();
}

/** Every date inside `root` drawn (`drawDate`), and `contenteditable="false"` on it when `edit`: one unit, as an
 * equation is. `people`: the member list a reminder's title names from; absent, the one they were last drawn with. */
export function decorateDates(root: HTMLElement, edit: boolean, people?: readonly MentionPerson[]): void {
	if (people !== undefined) lastPeople = people;
	for (const span of root.querySelectorAll<HTMLElement>(DATE_SEL)) {
		if (edit) span.setAttribute('contenteditable', 'false');
		drawDate(span);
	}
}

/** The minute's tick that reads the drawn dates' words again; 0 while none runs. */
let ticker: ReturnType<typeof setInterval> | 0 = 0;
/** A tick came while the tab was hidden: the dates are drawn again once it shows. */
let missed = false;

/** Every date of the live document drawn again at this moment: a day that changed moves its words, a reminder whose
 * moment came puts its bell away. The tick stops when none is left. */
export function redrawDates(): void {
	const spans = document.querySelectorAll<HTMLElement>(DATE_SEL);
	if (spans.length === 0 && ticker !== 0) {
		clearInterval(ticker);
		ticker = 0;
		missed = false;
		document.removeEventListener('visibilitychange', onVisible);
	}
	const now = new Date();
	for (const span of spans) drawDate(span, now);
}

/** The minute's tick: the dates drawn again, but not in a hidden tab, which draws them once when it shows again. */
export function minuteTick(): void {
	if (document.visibilityState === 'hidden') {
		missed = true;
		return;
	}
	redrawDates();
}

/** The tab shows again: the dates drawn once, if a tick came while it was hidden. */
function onVisible(): void {
	if (document.visibilityState === 'hidden' || !missed) return;
	missed = false;
	redrawDates();
}

/** The minute's tick, started with the first date drawn. */
function watchDay(): void {
	if (ticker !== 0) return;
	ticker = setInterval(minuteTick, 60_000);
	document.addEventListener('visibilitychange', onVisible);
}

/** What the editor of a date is asked to open on. */
export interface DateRequest {
	ctx: AssistCtx;
	/** The index its span opens at in the stored text. */
	at: number;
	/** Where it stands on screen, for the popover to stand under. */
	anchor: DOMRect;
}

/** The page's editor of a date (`DatePopover.svelte`), while one is mounted. */
let opener: ((req: DateRequest) => void) | null = null;

/** The editor that answers `openDateChip`; null when it goes. */
export function setDateOpener(fn: ((req: DateRequest) => void) | null): void {
	opener = fn;
}

/** Open the editor of the date `chip` in the editable of `ctx`: found in the stored text as the date of the same place
 * in the order. False when the editable takes none or cannot change (read-only, locked, the trash, the history), no
 * editor is mounted, or the screen does not hold what is stored. */
export function openDateChip(ctx: AssistCtx, chip: HTMLElement): boolean {
	if (opener === null || !texEditable(ctx) || !ctx.el.isContentEditable) return false;
	const html = storedOf(ctx);
	if (html === undefined) return false;
	const n = [...ctx.el.querySelectorAll(DATE_SEL)].indexOf(chip);
	const span = storedDates(html)[n];
	if (n < 0 || span === undefined) return false;
	opener({ ctx, at: span.start, anchor: chip.getBoundingClientRect() });
	return true;
}
