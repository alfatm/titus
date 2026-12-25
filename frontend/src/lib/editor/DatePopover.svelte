<!--
	The editor of one date in a text (D-044, offidia's `.datepop`), mounted once by a page that can change, outside the
	page so its fields' input never reaches the page's own. A click or Enter on a date opens it (`date-chip.ts`): the
	date in words, a month's calendar, *Include time* with a time field, *Today* and *Remove*. Each change is one undo
	step, and the popover stays; Escape or a press outside closes it, the caret after the date.

	A change of a date keeps its reminder: its moment is computed again, and a remind value the new form does not have
	(a time added or taken away) becomes `0`. The date is followed through other people's edits of its text: a peer's
	change shows here, and the date gone, or its text, closes the popover.

	*Remind* (D-045): None, or how long before, offidia's two lists by whether the date has a time. Set, it names the
	member signed in at first, and shows when it will come in this browser's time, or that the moment has passed and
	nobody will be reminded (said, not refused). *Whom* opens a list of the members to tick, found by typing as in `@`;
	the last tick cannot go, and no more than twenty stand. Each of these changes is one undo step as well. With no
	member signed in known and no reminder on the date, *Remind* is not offered.
-->
<script lang="ts">
	import { Bell } from '@lucide/svelte';
	import { onDestroy, tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import Calendar from '#lib/ui/Calendar.svelte';

	import { editKey, textLive, textStep } from './assist';
	import { nameOf, peopleFor } from './comment-mentions';
	import { DATE_SEL, momentLabel, setDateOpener, whomOf } from './date-chip';
	import type { DateRequest } from './date-chip';
	import { dateLabel, dateTitle, localDay, timeLabel } from './date-words';
	import { caretAfterNth, storedOf, texEditable } from './math-chip';
	import { textOffsetOfHtmlIndex } from './model/caret-map';
	import type { TextDelta } from './model/caret-map';
	import { DATE_OPEN, REMIND_MAX, dateHtml, remindAt, remindValues, storedDates, validDate, withDate } from './model/date';
	import type { InlineDate } from './model/date';
	import { sanitizeInline } from './model/sanitize';
	import type { MentionPerson } from './page-ops';

	/** How long before a date with a time, in words. */
	const TIMED_WORDS: Record<string, () => string> = {
		'0': m.remind_time_0,
		'5m': m.remind_time_5m,
		'10m': m.remind_time_10m,
		'15m': m.remind_time_15m,
		'30m': m.remind_time_30m,
		'1h': m.remind_time_1h,
		'2h': m.remind_time_2h,
		'1d': m.remind_time_1d,
		'2d': m.remind_time_2d
	};
	/** How long before a day with no time, in words, the hour (09:00) as the language writes it. */
	const DAY_WORDS: Record<string, (args: { time: string }) => string> = {
		'0': m.remind_day_0,
		'1d': m.remind_day_1d,
		'2d': m.remind_day_2d,
		'1w': m.remind_day_1w
	};

	/** The date being edited; null while the popover hides. */
	let req = $state<DateRequest | null>(null);
	/** Where its span opens in its stored text, followed through every change of that text. */
	let at = $state(0);
	/** Bumped on every change of the text, so what is shown is read again. */
	let seen = $state(0);
	let stopWatch: (() => void) | null = null;

	let boxEl = $state<HTMLElement | null>(null);
	let left = $state(0);
	let top = $state(0);

	const locale = getLocale();

	/** The date as its text holds it now; undefined once it is gone. */
	const current = $derived.by(() => {
		void seen;
		const r = req;
		if (r === null) return undefined;
		return storedDates(storedOf(r.ctx) ?? '').find((one) => one.start === at);
	});
	const day = $derived(current?.date.date.slice(0, 10) ?? '');
	const time = $derived(current?.date.date.slice(11) ?? '');
	const remind = $derived(current?.date.remind);

	/** The member signed in, and the members to tick, as the page knew them when the popover opened. */
	let me = $state<string | null>(null);
	let people = $state.raw<MentionPerson[]>([]);
	/** *Whom*'s list stands open; what is typed to find a member in it. */
	let whomOpen = $state(false);
	let whomQuery = $state('');

	/** The rows of *Whom*: the members ticked, in their order, then those the query finds (as `@` finds them). */
	const whomRows = $derived.by((): Array<{ id: string; name: string; on: boolean }> => {
		const ticked = remind?.for ?? [];
		const found = peopleFor(whomQuery.trim().toLowerCase(), people, 8).filter((one) => !ticked.includes(one.id));
		return [
			...ticked.map((id) => ({ id, name: whomOf([id], people), on: true })),
			...found.map((one) => ({ id: one.id, name: nameOf(one), on: false }))
		];
	});

	/** `value` of *Remind* in words, for a date with a time or not. */
	function remindWords(value: string, timed: boolean): string {
		if (timed) return TIMED_WORDS[value]?.() ?? value;
		return DAY_WORDS[value]?.({ time: timeLabel('2000-01-01T09:00', locale) }) ?? value;
	}

	function open(next: DateRequest): void {
		if (req !== null) close(false);
		req = next;
		at = next.at;
		me = next.ctx.nav.ops?.me?.() ?? null;
		people = next.ctx.nav.ops?.people?.() ?? [];
		whomOpen = false;
		whomQuery = '';
		seen++;
		stopWatch = next.ctx.model.observe((ids) => follow(ids));
		void tick().then(() => {
			place(next.anchor);
			boxEl?.querySelector<HTMLElement>('.day.on')?.focus();
		});
	}

	setDateOpener(open);
	onDestroy(() => {
		setDateOpener(null);
		stopWatch?.();
	});

	/** Under the date, 6 px down and clamped into the window; above it when there is no room below. */
	function place(anchor: DOMRect): void {
		const box = boxEl;
		if (box === null) return;
		left = Math.max(8, Math.min(anchor.left, window.innerWidth - box.offsetWidth - 8));
		const below = anchor.bottom + 6;
		top = below + box.offsetHeight > window.innerHeight - 8 ? Math.max(8, anchor.top - 6 - box.offsetHeight) : below;
	}

	/** Where the date whose span opened at `from` stands after `delta`, `html` being the text after it: moved along when
	 * its span was left alone, else the first date put in where it stood (its span is rewritten whole by every change of
	 * it, this popover's own and a peer's); undefined when it is gone. */
	function relocate(delta: TextDelta, from: number, html: string): number | undefined {
		let old = 0;
		let now = 0;
		let i = 0;
		while (i < delta.length) {
			const kept = delta[i].retain;
			if (kept !== undefined) {
				if (from < old + kept) break;
				old += kept;
				now += kept;
				i++;
				continue;
			}
			const [oldStart, newStart] = [old, now];
			for (; i < delta.length && delta[i].retain === undefined; i++) {
				const put = delta[i].insert;
				old += delta[i].delete ?? 0;
				now += typeof put === 'string' ? put.length : put === undefined ? 0 : 1;
			}
			if (from >= oldStart && from < old) {
				const found = html.indexOf(DATE_OPEN, newStart);
				return found >= 0 && found < now ? found : undefined;
			}
		}
		const to = now + (from - old);
		return html.startsWith(DATE_OPEN, to) ? to : undefined;
	}

	/** A change of the page: where the date went; gone, or its text gone, the popover closes. */
	function follow(ids: Set<string>): void {
		const r = req;
		if (r === null || !ids.has(r.ctx.id)) return;
		const { ctx } = r;
		const html = storedOf(ctx);
		if (!textLive(ctx) || !texEditable(ctx) || html === undefined) {
			close(false);
			return;
		}
		const delta = ctx.model.textDelta(ctx.id, ctx.cell === undefined ? undefined : [ctx.cell[0], ctx.cell[1]]);
		if (delta === undefined) return;
		const moved = relocate(delta, at, html);
		if (moved === undefined) {
			close(false);
			return;
		}
		at = moved;
		seen++;
	}

	/** The date's span moved to the day `next` (`withDate`, its reminder kept), or taken out when null. */
	function write(next: string | null): void {
		const span = current;
		if (span !== undefined) put(next === null ? null : withDate(span.date, next));
	}

	/** The date's span replaced by `next` (taken out when null), one undo step. */
	function put(next: InlineDate | null): void {
		const r = req;
		const span = current;
		if (r === null || span === undefined) return;
		const html = storedOf(r.ctx);
		if (html === undefined) return;
		const stored = next === null ? '' : dateHtml(next);
		if (stored === html.slice(span.start, span.end)) return;
		const text = html.slice(0, span.start) + stored + html.slice(span.end);
		textStep(r.ctx, textOffsetOfHtmlIndex(html, span.start), () => {
			r.ctx.el.innerHTML = sanitizeInline(text); // the stored text may be a peer's own, past the sanitiser
		});
	}

	/** The date moved to `next`, its reminder kept. */
	function change(next: string): void {
		if (validDate(next) !== undefined) write(next);
	}

	/** *Remind* set to `before` (`''`: None): its moment counted in this browser's time zone; whom it names kept, or the
	 * member signed in for a new one. */
	function setRemind(before: string): void {
		const span = current;
		if (span === undefined) return;
		const date = span.date.date;
		if (before === '') {
			whomOpen = false;
			put({ date });
			return;
		}
		const who = span.date.remind?.for ?? (me === null ? null : [me]);
		if (who === null || !remindValues(date).includes(before)) return;
		put({ date, remind: { before, at: remindAt(date, before), for: who } });
	}

	/** *Whom*: member `id` ticked or not; the last tick stays, and no more than `REMIND_MAX` stand. */
	function tickWhom(id: string, on: boolean): void {
		const span = current;
		const r = span?.date.remind;
		if (span === undefined || r === undefined) return;
		const who = on ? (r.for.includes(id) ? r.for : [...r.for, id]) : r.for.filter((one) => one !== id);
		if (who.length < 1 || who.length > REMIND_MAX) return;
		put({ date: span.date.date, remind: { ...r, for: who } });
	}

	/** *Whom*'s list opened or closed, the popover placed again for its new height. */
	function toggleWhom(): void {
		whomOpen = !whomOpen;
		whomQuery = '';
		const r = req;
		if (r !== null) void tick().then(() => place(r.anchor));
	}

	/** *Remove*: the date taken out, the popover closed, the caret where it stood. */
	function remove(): void {
		const r = req;
		const span = current;
		if (r === null || span === undefined) return;
		const offset = textOffsetOfHtmlIndex(storedOf(r.ctx) ?? '', span.start);
		write(null);
		close(false);
		r.ctx.nav.focus(editKey(r.ctx), offset);
	}

	/** Close; `caret`: the caret after the date. */
	function close(caret: boolean): void {
		const r = req;
		const span = current;
		req = null;
		stopWatch?.();
		stopWatch = null;
		if (!caret || r === null || span === undefined) return;
		const html = storedOf(r.ctx) ?? '';
		const n = storedDates(html).filter((one) => one.start < span.start).length;
		caretAfterNth(r.ctx, n, textOffsetOfHtmlIndex(html, span.end), DATE_SEL);
	}

	/** Close, as a press outside does: the page is about to stop changing (a lock, D-039). Every change is written already. */
	export function settle(): void {
		close(false);
	}

	function onKeydown(event: KeyboardEvent): void {
		// the page's own keys (its undo among them) never take a keystroke meant for the popover
		event.stopPropagation();
		if (event.key === 'Escape') {
			event.preventDefault();
			close(true);
		}
	}

	/** A press outside the popover closes it, the caret after the date, and leaves the press its own work. */
	function onOutside(event: PointerEvent): void {
		if (req === null || boxEl === null) return;
		const target = event.target;
		if (target instanceof Node && boxEl.contains(target)) return;
		close(true);
	}

	function onTime(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value;
		if (/^\d{2}:\d{2}/.test(value)) change(`${day}T${value.slice(0, 5)}`);
	}
</script>

<svelte:window onpointerdown={onOutside} />

{#if req !== null && current !== undefined}
	<div
		bind:this={boxEl}
		class="datepop"
		role="dialog"
		tabindex="-1"
		aria-label={m.date_editor()}
		data-datepop
		style="left:{left}px; top:{top}px"
		onkeydown={onKeydown}
	>
		<div class="cur">
			{dateTitle(current.date.date, locale)}
			<small>· {dateLabel(current.date.date, new Date(), locale)}</small>
		</div>
		<Calendar {day} {locale} onpick={(one) => change(time === '' ? one : `${one}T${time}`)} />
		<label class="row">
			<input type="checkbox" checked={time !== ''} onchange={(event) => change(event.currentTarget.checked ? `${day}T09:00` : day)} />
			{m.date_include_time()}
			{#if time !== ''}
				<input type="time" class="time" value={time} aria-label={m.date_time()} onchange={onTime} />
			{/if}
		</label>
		{#if me !== null || remind !== undefined}
			{@const now = new Date()}
			<label class="row">
				<Bell size={14} aria-hidden="true" />
				{m.date_remind()}
				<select class="sel" value={remind?.before ?? ''} onchange={(event) => setRemind(event.currentTarget.value)}>
					<option value="">{m.remind_none()}</option>
					{#each remindValues(current.date.date) as value (value)}
						<option {value}>{remindWords(value, time !== '')}</option>
					{/each}
				</select>
			</label>
			{#if remind !== undefined}
				<p class="when" class:gone={Date.parse(remind.at) <= now.getTime()} data-remind-when>
					{Date.parse(remind.at) <= now.getTime() ? m.remind_passed() : m.date_remind_when({ when: momentLabel(remind.at, now, locale) })}
				</p>
				<button type="button" class="row whom" aria-expanded={whomOpen} onclick={toggleWhom}>
					<span class="lb">{m.remind_whom()}</span>
					<span class="names">{whomOf(remind.for, people)}</span>
				</button>
				{#if whomOpen}
					<div class="pick" role="group" aria-label={m.remind_whom()}>
						<input class="find" type="search" bind:value={whomQuery} aria-label={m.remind_whom_find()} placeholder={m.remind_whom_find()} />
						{#each whomRows as row (row.id)}
							<label class="member">
								<input
									type="checkbox"
									checked={row.on}
									disabled={row.on ? remind.for.length <= 1 : remind.for.length >= REMIND_MAX}
									onchange={(event) => tickWhom(row.id, event.currentTarget.checked)}
								/>
								{row.name}
							</label>
						{/each}
					</div>
				{/if}
			{/if}
		{/if}
		<div class="acts">
			<button type="button" class="act" onclick={() => change(time === '' ? localDay(new Date()) : `${localDay(new Date())}T${time}`)}>
				{m.date_today()}
			</button>
			<button type="button" class="act danger" onclick={remove}>{m.date_remove()}</button>
		</div>
	</div>
{/if}

<style>
	/* offidia's `.datepop`, on the format bar's layer: over the page, under the menu and the dialogs. */
	.datepop {
		position: fixed;
		z-index: 5;
		display: flex;
		flex-direction: column;
		gap: 4px;
		width: min(272px, calc(100vw - 16px));
		padding: 8px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--glass-shadow);
		font-size: 13px;
		color: var(--fg);
	}

	.cur {
		padding: 4px 4px 6px;
		font-weight: 600;
	}

	.cur small {
		font-weight: 400;
		color: var(--muted);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 28px;
		padding: 0 4px;
	}

	.time {
		margin-left: auto;
		padding: 2px 6px;
		font: inherit;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
	}

	.sel {
		margin-left: auto;
		max-width: 150px;
		padding: 2px 4px;
		font: inherit;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
	}

	.when {
		margin: 0;
		padding: 0 4px 0 24px;
		color: var(--muted);
		font-size: 12px;
	}

	.when.gone {
		color: var(--danger);
	}

	.whom {
		width: 100%;
		border: 0;
		border-radius: 5px;
		background: none;
		font: inherit;
		color: var(--fg);
		text-align: left;
		cursor: pointer;
	}

	.whom:hover {
		background: var(--hover);
	}

	.whom .names {
		margin-left: auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--muted);
	}

	.pick {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-height: 180px;
		overflow-y: auto;
		padding: 0 4px 4px;
	}

	.find {
		padding: 3px 6px;
		font: inherit;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
	}

	.member {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
	}

	.acts {
		display: flex;
		justify-content: space-between;
		gap: 6px;
		padding-top: 4px;
		border-top: 1px solid var(--line);
	}

	.act {
		padding: 4px 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		font: inherit;
		color: var(--fg);
		cursor: pointer;
	}

	.act:hover {
		background: var(--hover);
	}

	.act.danger {
		color: var(--danger);
	}
</style>
