<!--
	The editor of one date in a text (D-044, offidia's `.datepop`), mounted once by a page that can change, outside the
	page so its fields' input never reaches the page's own. A click or Enter on a date opens it (`date-chip.ts`): the
	date in words, a month's calendar, *Include time* with a time field, *Today* and *Remove*. Each change is one undo
	step, and the popover stays; Escape or a press outside closes it, the caret after the date.

	A change of a date keeps its reminder: its moment is computed again, and a remind value the new form does not have
	(a time added or taken away) becomes `0`. The date is followed through other people's edits of its text: a peer's
	change shows here, and the date gone, or its text, closes the popover.
-->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import Calendar from '#lib/ui/Calendar.svelte';

	import { editKey, textLive, textStep } from './assist';
	import { DATE_SEL, setDateOpener } from './date-chip';
	import type { DateRequest } from './date-chip';
	import { dateLabel, dateTitle, localDay } from './date-words';
	import { caretAfterNth, storedOf, texEditable } from './math-chip';
	import { textOffsetOfHtmlIndex } from './model/caret-map';
	import type { TextDelta } from './model/caret-map';
	import { DATE_OPEN, dateHtml, storedDates, validDate, withDate } from './model/date';
	import { sanitizeInline } from './model/sanitize';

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

	function open(next: DateRequest): void {
		if (req !== null) close(false);
		req = next;
		at = next.at;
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

	/** The date's span replaced by `next` (taken out when null), one undo step. */
	function write(next: string | null): void {
		const r = req;
		const span = current;
		if (r === null || span === undefined) return;
		const html = storedOf(r.ctx);
		if (html === undefined) return;
		const put = next === null ? '' : dateHtml(withDate(span.date, next));
		if (put === html.slice(span.start, span.end)) return;
		const text = html.slice(0, span.start) + put + html.slice(span.end);
		textStep(r.ctx, textOffsetOfHtmlIndex(html, span.start), () => {
			r.ctx.el.innerHTML = sanitizeInline(text); // the stored text may be a peer's own, past the sanitiser
		});
	}

	/** The date moved to `next`, its reminder kept. */
	function change(next: string): void {
		if (validDate(next) !== undefined) write(next);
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
