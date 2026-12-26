<!--
	@component
	A database as a calendar (D-053's second wave, offidia's `calendarView`, db-view-calendar.js): the month's name with
	*Previous*, *Today* and *Next*, the days of the week, and the weeks the month touches, each row an event on its days by
	the view's date property. A range is one bar a week, cut at the week's edges, above the single days; a day draws at
	most five lines, then *+N more*, which opens its week whole. An event is the row's icon and title, its time first
	when it has one, and says its title and its date in words. Rows without a date are counted under the grid.

	An event dragged (`dragItem`) onto another day shifts its whole value by that many days, its times and its length
	kept; a press opens the row. From the keyboard the calendar is one Tab stop: the arrows walk the days, Home and End go
	to the week's ends, PageUp and PageDown a month; Enter goes into the day's events (then *+N more*, then *New*), the
	arrows walk them, Escape comes back to the day; on an event Enter opens it, Alt+arrows move it a day or a week, said
	in a live region, the focus going with it; the menu key or Shift+F10 opens its menu. The month shown is the owner's
	to keep. On paper every week is drawn whole. Nothing is stored here: the owner is handed what to write.
-->
<script lang="ts">
	import { ChevronLeft, ChevronRight, Plus } from '@lucide/svelte';
	import { flushSync, onDestroy, onMount, tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import {
		addDays,
		addMonths,
		barsOn,
		dayForNew as newDay,
		daysBetween,
		drawnOrder,
		firstWeekday,
		hiddenOn,
		layMonth,
		monthOf,
		monthTitle,
		monthWeeks,
		moved,
		todayOf,
		utcOf,
		weekdayNames,
		weekdayOf
	} from '../calendar';
	import type { Bar, Week } from '../calendar';
	import type { DatabaseEdit } from '../edit';
	import { TITLE, fieldOf, isComputed } from '../types';
	import type { Database, Field, Row, Value, View, Words } from '../types';
	import { formatDate, rowValue } from '../values';
	import CellValue from './CellValue.svelte';
	import { dragItem, onDragEnd } from './drag-items';
	import { kindLabel, typeLabel } from './labels';
	import RowFault from './RowFault.svelte';
	import { faultsOf } from './view-rows';

	interface Props {
		database: Database;
		view: View;
		/** The rows searched, filtered and sorted: this order stands within a day among rows without a time, or of one time. */
		rows: readonly Row[];
		/** Rows of the database: *No rows match* apart from an empty month. */
		total: number;
		words: Words;
		/** null: locked; events still move and rows are made (D-052), no property is added. */
		edit: DatabaseEdit | null;
		/** In the trash: events open, nothing else. */
		readonly?: boolean;
		/** By row, then property; the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		/** The first day of the month shown; kept by the owner for the view while the page stands, never stored. */
		month: string;
		onset(cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>): void;
		/** `+` on a day: the owner makes a row on it and opens it. */
		onadd(day: string): void;
		/** A press on an event, Enter. */
		onopen(row: string): void;
		/** The event's right click, the menu key. */
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
	}

	let {
		database,
		view,
		rows,
		total,
		words,
		edit,
		readonly = false,
		unstored,
		month = $bindable(),
		onset,
		onadd,
		onopen,
		rowEntries,
		onretry,
		ongiveup
	}: Props = $props();

	/** The lines a day draws before *+N more*. */
	const LIMIT = 5;

	const field = $derived(view.date === undefined ? undefined : fieldOf(database, view.date));
	const titleField = $derived(fieldOf(database, TITLE) as Field);
	const first = $derived(firstWeekday(words.locale));
	const today = $derived(todayOf(words.now));
	const title = $derived(monthTitle(month, words.locale));
	const weekdays = $derived(weekdayNames(words.locale, first));
	const laid = $derived(field === undefined ? { weeks: [] as Week[], undated: 0 } : layMonth(monthWeeks(month, first), rows, field));
	const shownDays = $derived(new Set(laid.weeks.flatMap((w) => w.days)));
	const dayWords = $derived(new Intl.DateTimeFormat(words.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }));
	const timeWords = $derived(new Intl.DateTimeFormat(words.locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }));
	const canAdd = $derived(!readonly && field !== undefined);

	/** Weeks opened whole by *+N more*, by their first day. */
	const opened = new SvelteSet<string>();
	/** Printing: every week drawn whole. */
	let printing = $state(false);

	/** The day the keyboard stands on, within the month shown. */
	// svelte-ignore state_referenced_locally
	let focusDay = $state(newDay(month, todayOf(words.now)));
	/** The keyboard inside a day's list: the day, and the stop it stands on (`e:<row>`, `more`, `new`). */
	let inside = $state<{ day: string; key: string } | null>(null);
	/** A stop to focus once it is drawn. */
	let pending = $state(false);
	/** What the live region says. */
	let said = $state('');
	let root = $state<HTMLElement | undefined>(undefined);
	/** What ends the drag under way. */
	let endDrag: (() => void) | null = null;

	$effect.pre(() => {
		if (monthOf(focusDay) !== monthOf(month)) focusDay = newDay(month, today);
	});

	/** Whether week `week` draws every line. */
	const whole = (week: Week): boolean => printing || opened.has(week.days[0]);
	/** The lines week `week` draws. */
	const linesOf = (week: Week): number => (whole(week) ? week.lines : Math.min(week.lines, LIMIT));

	/** What each week draws: its lines, and for each day the bars that begin there on a line drawn, how many bars
	 * stand over it, how many past the lines a day draws. One pass over the bars a week. */
	const drawn = $derived(
		laid.weeks.map((week) => {
			const lines = linesOf(week);
			const days = week.days.map((day) => ({ day, starts: [] as Bar[], here: 0, hidden: 0 }));
			for (const bar of week.bars) {
				if (bar.line < lines) days[bar.from].starts.push(bar);
				for (let d = bar.from; d <= bar.to; d++) {
					days[d].here++;
					if (bar.line >= LIMIT) days[d].hidden++;
				}
			}
			return { week, lines, days, more: days.some((one) => one.hidden > 0) };
		})
	);

	/** The week shown that holds `day`. */
	function weekOf(day: string): Week | undefined {
		return laid.weeks.find((w) => w.days.includes(day));
	}

	/** The day the keyboard stands on within `bar` of `week`: the one it came to the bar by, else the bar's first. */
	function dayOfBar(bar: Bar, week: Week): string {
		const at = inside;
		if (at !== null && at.key === `e:${bar.row.id}` && week.days.indexOf(at.day) >= bar.from && week.days.indexOf(at.day) <= bar.to) return at.day;
		return week.days[bar.from];
	}

	/** The stops of day `day`'s list: its events drawn, by their line, then *+N more*, then *New*. */
	function stopsOf(day: string): string[] {
		const week = weekOf(day);
		if (week === undefined) return [];
		const d = week.days.indexOf(day);
		const lines = linesOf(week);
		const out = barsOn(week, d)
			.filter((bar) => bar.line < lines)
			.map((bar) => `e:${bar.row.id}`);
		if (hiddenOn(week, d, LIMIT) > 0) out.push('more');
		if (canAdd) out.push('new');
		return out;
	}

	/** The stop that takes Tab: the one inside a day while it stands, else the day. */
	const stop = $derived.by(() => {
		if (inside !== null && stopsOf(inside.day).includes(inside.key)) return inside;
		return null;
	});

	/** The element of the stop the keyboard stands on. */
	function stopElement(): HTMLElement | null {
		if (root === undefined) return null;
		const at = stop;
		if (at === null) return root.querySelector<HTMLElement>(`[data-day="${focusDay}"]`);
		if (at.key === 'more') return root.querySelector<HTMLElement>(`[data-day="${at.day}"] [data-more]`);
		if (at.key === 'new') return root.querySelector<HTMLElement>(`[data-day="${at.day}"] [data-add]`);
		const week = weekOf(at.day);
		if (week === undefined) return null;
		return root.querySelector<HTMLElement>(`[data-event][data-week="${week.days[0]}"][data-row="${CSS.escape(at.key.slice(2))}"]`);
	}

	// A stop the keyboard moved to takes the focus once it is drawn; an event moved past the lines a day draws opens its
	// week, so it can be.
	$effect(() => {
		if (!pending) return;
		void laid;
		void opened.size;
		const at = inside;
		if (at !== null && at.key.startsWith('e:') && !stopsOf(at.day).includes(at.key)) {
			const week = weekOf(at.day);
			const hidden = week?.bars.some((bar) => bar.row.id === at.key.slice(2) && bar.line >= LIMIT);
			if (week !== undefined && hidden === true && !opened.has(week.days[0])) {
				opened.add(week.days[0]);
				return;
			}
		}
		const el = stopElement();
		if (el === null) return;
		pending = false;
		el.focus();
	});

	function say(text: string): void {
		// The same words twice are said twice: the region is emptied first.
		said = '';
		void tick().then(() => (said = text));
	}

	/** Show the month `n` months from the one shown, the keyboard's day moved with it. */
	function turn(n: number): void {
		focusDay = addMonths(focusDay, n);
		month = monthOf(focusDay);
		inside = null;
	}

	function toToday(): void {
		focusDay = today;
		month = monthOf(today);
		inside = null;
	}

	/** The keyboard to day `day`, the month following it. */
	function walk(day: string): void {
		focusDay = day;
		if (monthOf(day) !== monthOf(month)) month = monthOf(day);
		inside = null;
		pending = true;
	}

	/** Whether `day` is in the month shown. */
	const inMonth = (day: string): boolean => monthOf(day) === monthOf(month);

	// ---- What the page asks ----------------------------------------------------------------------------------------

	/** The rows drawn, in the order drawn: what the side panel's previous and next walk. */
	export function order(): string[] {
		return drawnOrder(laid.weeks);
	}

	/** The day a row made from the bar takes: today in its month, else the first day of the month shown. */
	export function dayForNew(): string {
		return newDay(month, today);
	}

	/** Focus the event of `row` where it is first drawn; false when the month shown does not draw it. */
	export function focusRow(row: string): boolean {
		for (const week of laid.weeks) {
			for (let d = 0; d < 7; d++) {
				const bar = barsOn(week, d).find((b) => b.row.id === row);
				if (bar === undefined) continue;
				if (bar.line >= linesOf(week)) opened.add(week.days[0]);
				focusDay = week.days[d];
				inside = { day: week.days[d], key: `e:${row}` };
				pending = true;
				return true;
			}
		}
		return false;
	}

	/** Focus the day the keyboard stands on; false with no date property. */
	export function focusFirst(): boolean {
		if (field === undefined) return false;
		inside = null;
		pending = true;
		return true;
	}

	// ---- Events ------------------------------------------------------------------------------------------------------

	/** The day under the point, among the days drawn. */
	function dayAt(x: number, y: number): { day: string; cell: HTMLElement } | null {
		for (const cell of root?.querySelectorAll<HTMLElement>('[data-day]') ?? []) {
			const box = cell.getBoundingClientRect();
			if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) return { day: cell.dataset.day ?? '', cell };
		}
		return null;
	}

	/** The date value of `row`, as the calendar reads it. */
	function dateOf(row: Row): { date: string; end?: string } | undefined {
		const value = field === undefined ? undefined : rowValue(field, row);
		return value !== undefined && 'date' in value ? value : undefined;
	}

	/** `row`'s whole value shifted by `days`: one `onset`; nothing for no shift, or for a date worked out (a formula's),
	 * which nobody writes. */
	function shift(row: Row, days: number): boolean {
		const f = field;
		const value = dateOf(row);
		if (f === undefined || isComputed(f) || value === undefined || days === 0) return false;
		onset([{ row: row.id, field: f, value: moved(value, days) }]);
		return true;
	}

	function eventDown(event: PointerEvent, bar: Bar, week: Week): void {
		if (readonly) return;
		endDrag?.();
		const grabbed = dayAt(event.clientX, event.clientY)?.day ?? week.days[bar.from];
		const row = bar.row;
		endDrag = dragItem<string>(event, {
			ghost: row.title === '' ? words.untitled : row.title,
			locate: (x, y) => {
				const at = dayAt(x, y);
				return at === null ? null : { target: at.day, mark: at.cell };
			},
			drop: (day) => {
				if (!shift(row, daysBetween(grabbed, day))) return;
				focusDay = day;
				inside = { day, key: `e:${row.id}` };
				pending = true;
			},
			click: () => {
				inside = { day: grabbed, key: `e:${row.id}` };
				onopen(row.id);
			}
		});
		onDragEnd(() => (endDrag = null));
		focusDay = grabbed;
		inside = { day: grabbed, key: `e:${row.id}` };
		const own = event.target instanceof Element ? event.target.closest('a, button') : null;
		if (own === null) (event.currentTarget as HTMLElement).focus({ preventScroll: true });
	}

	function eventClick(event: MouseEvent, row: Row): void {
		// Without a drag (in the trash), or by a screen reader's own click, which no pointer made (`detail` 0), it opens
		// the event; a value's link answers its own.
		if ((!readonly && event.detail !== 0) || (event.target instanceof Element && event.target.closest('a, button') !== null)) return;
		onopen(row.id);
	}

	function openRowMenu(row: Row, anchor: HTMLElement | { x: number; y: number }): void {
		if (readonly) return;
		const entries = rowEntries(row.id);
		if (entries.length > 0) openMenu(anchor, entries);
	}

	/** Alt+arrow on an event: a day or a week on, the focus going with it. */
	function keyMove(row: Row, from: string, days: number): void {
		if (!shift(row, days)) return;
		const to = addDays(from, days);
		focusDay = to;
		if (!shownDays.has(to)) month = monthOf(to);
		inside = { day: to, key: `e:${row.id}` };
		pending = true;
		say(m.db_cal_moved({ day: dayWords.format(utcOf(to)) }));
	}

	const ARROWS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

	/** The keys of a stop inside day `day`'s list; `row` on an event. */
	function stopKey(event: KeyboardEvent, day: string, key: string, row: Row | null): void {
		if (event.isComposing || event.keyCode === 229 || event.target !== event.currentTarget) return;
		const arrow = ARROWS[event.key];
		if (row !== null && event.altKey && arrow !== undefined) {
			event.preventDefault();
			if (!readonly) keyMove(row, day, arrow);
			return;
		}
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (row !== null && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
			event.preventDefault();
			openRowMenu(row, event.currentTarget as HTMLElement);
			return;
		}
		if (event.shiftKey) return;
		const stops = stopsOf(day);
		const at = stops.indexOf(key);
		let to: string | undefined;
		switch (event.key) {
			case 'ArrowUp':
				to = stops[at - 1];
				break;
			case 'ArrowDown':
				to = stops[at + 1];
				break;
			case 'Home':
				to = stops[0];
				break;
			case 'End':
				to = stops[stops.length - 1];
				break;
			case 'Escape':
				event.preventDefault();
				event.stopPropagation();
				focusDay = day;
				inside = null;
				pending = true;
				return;
			case 'Enter':
				if (row === null) return; // a button answers its own
				event.preventDefault();
				onopen(row.id);
				return;
			default:
				return;
		}
		event.preventDefault();
		if (to === undefined) return;
		inside = { day, key: to };
		pending = true;
	}

	/** The keys of a day: the arrows, Home, End, PageUp, PageDown walk; Enter goes into its list. */
	function dayKey(event: KeyboardEvent, day: string): void {
		if (event.isComposing || event.keyCode === 229 || event.target !== event.currentTarget) return;
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		const arrow = ARROWS[event.key];
		const weekday = weekdayOf(day, first);
		let to: string | undefined;
		if (arrow !== undefined && !event.shiftKey) to = addDays(day, arrow);
		else if (event.key === 'Home') to = addDays(day, -weekday);
		else if (event.key === 'End') to = addDays(day, 6 - weekday);
		else if (event.key === 'PageUp' || event.key === 'PageDown') to = addMonths(day, event.key === 'PageUp' ? -1 : 1);
		else if (event.key === 'Enter') {
			event.preventDefault();
			const stops = stopsOf(day);
			if (stops.length === 0) return;
			inside = { day, key: stops[0] };
			pending = true;
			return;
		}
		if (to === undefined) return;
		event.preventDefault();
		walk(to);
	}

	/** A focus that came by a press takes the keyboard's place with it. */
	function onFocusin(event: FocusEvent): void {
		const target = event.target instanceof HTMLElement ? event.target : null;
		const day = target?.dataset.day;
		if (day !== undefined && target?.matches('[role="gridcell"]')) {
			focusDay = day;
			inside = null;
		}
	}

	/** *+N more* on day `day`: its week opened whole, or folded again. */
	function toggleWeek(week: Week, day: string): void {
		const key = week.days[0];
		if (opened.has(key)) opened.delete(key);
		else opened.add(key);
		inside = { day, key: 'more' };
	}

	async function addDateProperty(): Promise<void> {
		if (edit === null) return;
		const made = edit.addProperty({ type: 'date', name: typeLabel('date') });
		if (made === null) return;
		await tick();
		focusFirst();
	}

	onMount(() => {
		const before = (): void => {
			printing = true;
			flushSync();
		};
		const after = (): void => {
			printing = false;
		};
		window.addEventListener('beforeprint', before);
		window.addEventListener('afterprint', after);
		return () => {
			window.removeEventListener('beforeprint', before);
			window.removeEventListener('afterprint', after);
		};
	});

	onDestroy(() => endDrag?.());

	/** The words an event says: its title and its date. */
	function labelOf(row: Row): string {
		const value = dateOf(row);
		const name = row.title === '' ? words.untitled : row.title;
		return value === undefined ? name : `${name}, ${formatDate(value, words)}`;
	}

	/** `HH:MM` as the language writes a time. */
	function timeOf(time: string): string {
		const [h, min] = time.split(':').map(Number);
		return timeWords.format(new Date(Date.UTC(2000, 0, 1, h, min)));
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions: the keyboard's place follows a press; each stop keeps its own keys. -->
<div class="cal" bind:this={root} data-database-calendar onfocusin={onFocusin}>
	<div class="head">
		<span class="ym" aria-live="polite" data-month={month}>{title}</span>
		<span class="sp"></span>
		<button type="button" class="nav" aria-label={m.calendar_prev()} title={m.calendar_prev()} onclick={() => turn(-1)}><ChevronLeft size={16} aria-hidden="true" /></button>
		<button type="button" class="nav today-b" onclick={toToday}>{m.db_cal_today()}</button>
		<button type="button" class="nav" aria-label={m.calendar_next()} title={m.calendar_next()} onclick={() => turn(1)}><ChevronRight size={16} aria-hidden="true" /></button>
	</div>
	{#if field === undefined}
		<div class="no-date" data-calendar-no-date>
			<p>{m.db_cal_no_date()}</p>
			{#if edit !== null && !readonly}
				<button type="button" class="choose" onclick={() => void addDateProperty()}>{m.db_cal_add_date()}</button>
			{/if}
		</div>
	{:else}
		<div class="grid" role="grid" aria-label={view.name === '' ? `${kindLabel(view.kind)}, ${title}` : `${view.name}, ${title}`} data-calendar-grid>
			<div class="wk dows" role="row">
				{#each weekdays as wd (wd.long)}
					<span class="dow" role="columnheader" title={wd.long} aria-label={wd.long}>{wd.short}</span>
				{/each}
			</div>
			{#each drawn as { week, lines, days, more } (week.days[0])}
				<div class="wk" role="row" data-week-row={week.days[0]} style:--lines={Math.max(3, lines + (more ? 1 : 0))}>
					{#each days as { day, starts, here, hidden } (day)}
						<div
							class="day"
							class:out={!inMonth(day)}
							class:today={day === today}
							role="gridcell"
							tabindex={stop === null && day === focusDay ? 0 : -1}
							aria-label={m.db_cal_day({ day: dayWords.format(utcOf(day)), n: here })}
							aria-current={day === today ? 'date' : undefined}
							data-day={day}
							onkeydown={(event) => dayKey(event, day)}
						>
							<div class="dh">
								{#if canAdd}
									<button
										type="button"
										class="dadd"
										tabindex={stop?.day === day && stop.key === 'new' ? 0 : -1}
										aria-label={m.db_cal_new_on({ day: dayWords.format(utcOf(day)) })}
										title={m.db_cal_new_on({ day: dayWords.format(utcOf(day)) })}
										data-add
										onclick={() => {
											inside = { day, key: 'new' };
											onadd(day);
										}}
										onkeydown={(event) => stopKey(event, day, 'new', null)}><Plus size={14} aria-hidden="true" /></button
									>
								{/if}
								<span class="dn" aria-hidden="true">{Number(day.slice(8))}</span>
							</div>
							{#each starts as bar (bar.row.id)}
								{@const label = labelOf(bar.row)}
								{@const faults = faultsOf(unstored, database, bar.row.id)}
								{@const span = bar.to - bar.from + 1}
								<div
									class="ev"
									class:range={bar.range}
									class:s0={bar.begins}
									class:s1={bar.ends}
									role="button"
									tabindex={stop !== null && stop.key === `e:${bar.row.id}` && weekOf(stop.day) === week ? 0 : -1}
									aria-label={label}
									title={label}
									data-event
									data-row={bar.row.id}
									data-week={week.days[0]}
									style:top={`calc(var(--head) + ${bar.line} * var(--line))`}
									style:width={`calc(${span} * 100% + ${span - 1}px - 8px)`}
									onpointerdown={(event) => eventDown(event, bar, week)}
									onclick={(event) => eventClick(event, bar.row)}
									onkeydown={(event) => stopKey(event, dayOfBar(bar, week), `e:${bar.row.id}`, bar.row)}
									oncontextmenu={(event) => {
										if (readonly) return;
										event.preventDefault();
										openRowMenu(bar.row, { x: event.clientX, y: event.clientY });
									}}
								>
									{#if bar.time !== undefined && bar.begins}
										<span class="tm">{timeOf(bar.time)}</span>
									{/if}
									<span class="et"><CellValue field={titleField} row={bar.row} {words} /></span>
									{#if !readonly && faults.length > 0}
										<span class="mark"><RowFault {faults} tabbable={false} onretry={(prop) => onretry(bar.row.id, prop)} ongiveup={(prop) => ongiveup(bar.row.id, prop)} /></span>
									{/if}
								</div>
							{/each}
							{#if hidden > 0 && !printing}
								{@const open = whole(week)}
								<button
									type="button"
									class="more"
									tabindex={stop?.day === day && stop.key === 'more' ? 0 : -1}
									aria-expanded={open}
									aria-label={open ? m.db_cal_less() : m.db_cal_more({ n: hidden })}
									title={open ? m.db_cal_less() : m.db_cal_more({ n: hidden })}
									style:top={`calc(var(--head) + ${lines} * var(--line))`}
									data-more
									onclick={() => toggleWeek(week, day)}
									onkeydown={(event) => stopKey(event, day, 'more', null)}
								>
									{#if open}
										{m.db_cal_less()}
									{:else}
										<span class="long">{m.db_cal_more({ n: hidden })}</span><span class="short">+{hidden}</span>
									{/if}
								</button>
							{/if}
						</div>
					{/each}
				</div>
			{/each}
		</div>
		{#if laid.undated > 0}
			<p class="count" data-undated>{m.db_cal_undated({ n: laid.undated })}</p>
		{/if}
		{#if rows.length === 0 && total > 0}
			<p class="count">{m.db_rows_no_match()}</p>
		{/if}
	{/if}
</div>
<div class="sr" aria-live="polite" data-calendar-said>{said}</div>

<style>
	/* offidia's calendar (db-view-calendar.css, db-prop-types.css `.ev.span`). */
	.cal {
		container-type: inline-size;
		font-size: 14px;
		--head: 28px;
		--line: 23px;
	}

	.head {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 8px 0;
	}

	.ym {
		font-size: 15px;
		font-weight: 600;
	}

	.sp {
		flex: 1;
	}

	.nav {
		display: grid;
		place-items: center;
		min-width: 28px;
		height: 28px;
		padding: 0 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		cursor: pointer;
	}

	.nav:hover {
		background: var(--hover);
	}

	.grid {
		border-top: 1px solid var(--line);
		border-left: 1px solid var(--line);
	}

	.wk {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
	}

	.dow {
		font-size: 12px;
		color: var(--faint);
		padding: 4px 6px;
		border-right: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
		text-align: center;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.day {
		position: relative;
		min-width: 0;
		min-height: max(100px, calc(var(--head) + var(--lines) * var(--line) + 4px));
		border-right: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
		outline: none;
	}

	.day.out {
		background: var(--side);
	}

	.day:global([data-drop-on]) {
		background: var(--sel);
	}

	.day:focus-visible {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.dh {
		display: flex;
		align-items: center;
		gap: 4px;
		height: var(--head);
		padding: 2px 4px;
	}

	.dn {
		margin-left: auto;
		min-width: 22px;
		height: 22px;
		padding: 0 4px;
		display: grid;
		place-items: center;
		border-radius: 11px;
		font-size: 12px;
		color: var(--muted);
	}

	.out .dn {
		color: var(--faint);
	}

	/* Today: filled, and named `aria-current` to a screen reader, not told by colour alone. */
	.today .dn {
		background: var(--danger);
		color: #fff;
		font-weight: 600;
	}

	.dadd {
		display: grid;
		place-items: center;
		flex: none;
		width: 22px;
		height: 22px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		opacity: 0;
		cursor: pointer;
	}

	.day:hover .dadd,
	.day:focus-within .dadd,
	.dadd:focus-visible {
		opacity: 1;
	}

	.dadd:hover {
		background: var(--hover);
	}

	@media (hover: none) {
		.dadd {
			opacity: 1;
		}
	}

	.ev {
		position: absolute;
		left: 4px;
		z-index: 1;
		display: flex;
		align-items: center;
		gap: 4px;
		height: calc(var(--line) - 3px);
		box-sizing: border-box;
		padding: 0 6px;
		font-size: 12px;
		background: var(--bg);
		box-shadow:
			0 0 0 1px var(--line),
			0 1px 2px rgba(15, 15, 15, 0.08);
		border-radius: 4px;
		cursor: pointer;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
		overflow: hidden;
	}

	.ev:hover {
		background: var(--side);
	}

	.ev:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	/* A range: a tinted bar joined across its days, rounded where it begins and ends. */
	.ev.range {
		background: color-mix(in srgb, var(--accent) 16%, var(--bg));
		box-shadow: none;
		border-radius: 0;
	}

	.ev.range.s0 {
		border-top-left-radius: 4px;
		border-bottom-left-radius: 4px;
	}

	.ev.range.s1 {
		border-top-right-radius: 4px;
		border-bottom-right-radius: 4px;
	}

	.ev.range:hover {
		background: color-mix(in srgb, var(--accent) 26%, var(--bg));
	}

	.tm {
		flex: none;
		color: var(--muted);
	}

	.et {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* The mark of a cell not stored is never cut: the title gives way first. */
	.mark {
		flex: none;
		display: flex;
		margin-right: -4px;
	}

	.mark :global([data-row-fault]) {
		width: 18px;
		height: 18px;
		background: none;
	}

	.more {
		position: absolute;
		left: 4px;
		right: 4px;
		height: calc(var(--line) - 3px);
		padding: 0 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 12px;
		text-align: left;
		white-space: nowrap;
		cursor: pointer;
	}

	.more:hover {
		background: var(--hover);
	}

	.more:focus-visible,
	.nav:focus-visible,
	.dadd:focus-visible,
	.choose:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.short {
		display: none;
	}

	/* Narrow (a phone, the side panel): seven days still; an event may be cut, its count and mark never. */
	@container (max-width: 560px) {
		.long {
			display: none;
		}

		.short {
			display: inline;
		}

		.ev {
			padding: 0 3px;
		}

		.tm {
			display: none;
		}

		.dh {
			padding: 2px 1px;
		}

		.more {
			left: 1px;
			right: 1px;
			padding: 0 2px;
		}
	}

	.count,
	.no-date {
		margin: 0;
		padding: 10px 2px;
		color: var(--faint);
		font-size: 13px;
	}

	.no-date p {
		margin: 0 0 8px;
	}

	.choose {
		border: 1px solid var(--line);
		border-radius: 5px;
		background: none;
		color: var(--fg);
		padding: 4px 10px;
		font: inherit;
		cursor: pointer;
	}

	.choose:hover {
		background: var(--hover);
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* On paper: the month shown, every week whole, without the buttons. */
	@media print {
		.nav,
		.dadd,
		.more {
			display: none;
		}

		.day {
			break-inside: avoid;
		}
	}
</style>
