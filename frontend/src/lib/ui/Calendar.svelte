<!--
	A month's calendar to pick a day from (offidia's `.dc-grid`, D-044): a heading with the month and year between `‹`
	and `›`, the weekdays, and six weeks of days, the week starting on Monday unless the language is English, where it
	starts on Sunday. Today wears a ring, the chosen day is filled. From the keyboard the days are one stop: the arrows
	walk days and weeks, Home and End go to the week's ends, PageUp and PageDown a month back and on, with Shift a year,
	Enter or Space picks.
	A day is a stored date's `YYYY-MM-DD`; today is this browser's.
-->
<script lang="ts">
	import { ChevronLeft, ChevronRight } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	let {
		day,
		locale,
		onpick
	}: {
		/** The chosen day, `YYYY-MM-DD`. */
		day: string;
		/** The language the month and the weekdays are written in. */
		locale: string;
		onpick: (day: string) => void;
	} = $props();

	/** `YYYY-MM-DD` of a UTC moment's fields. */
	const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

	/** A day as a UTC moment at its midnight. */
	function utcOf(value: string): Date {
		const [y, mo, d] = value.split('-').map(Number);
		return new Date(Date.UTC(y, mo - 1, d));
	}

	/** `value` moved by `n` days, or by `n` months (the day kept within the month). */
	function plus(value: string, n: number, months = false): string {
		const at = utcOf(value);
		if (!months) return dayOf(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + n)));
		const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + n + 1, 0)).getUTCDate();
		return dayOf(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + n, Math.min(at.getUTCDate(), last))));
	}

	/** This browser's today. */
	function todayOf(): string {
		const now = new Date();
		return dayOf(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
	}

	const firstWeekday = $derived(locale.startsWith('en') ? 0 : 1);
	const fmt = (opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
		new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' });

	/** The day the keyboard stands on; it follows the chosen day when that changes. */
	let focus = $state('');
	/** The first day of the month shown. */
	let month = $state('');
	let gridEl = $state<HTMLElement | null>(null);

	$effect.pre(() => {
		focus = day;
		month = day.slice(0, 8) + '01';
	});

	const today = $derived(todayOf());
	const title = $derived.by(() => {
		const words = fmt({ month: 'long', year: 'numeric' }).format(utcOf(month));
		return words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
	});
	const whole = $derived(fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
	const weekdays = $derived(
		Array.from({ length: 7 }, (_, i) => {
			const at = new Date(Date.UTC(2023, 0, 1 + ((firstWeekday + i) % 7))); // 2023-01-01 was a Sunday
			return { short: fmt({ weekday: 'short' }).format(at), long: fmt({ weekday: 'long' }).format(at) };
		})
	);
	/** Six weeks from the week that holds the month's first day. */
	const weeks = $derived.by(() => {
		const first = utcOf(month);
		const back = (first.getUTCDay() - firstWeekday + 7) % 7;
		const start = plus(month, -back);
		return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => plus(start, w * 7 + d)));
	});

	/** Show the month `n` months from the shown one, the keyboard's day moved with it. */
	function turn(n: number): void {
		month = plus(month, n, true);
		focus = plus(focus, n, true);
	}

	/** The keyboard on its day `next`, the month following it, the focus on its button. */
	async function walk(next: string): Promise<void> {
		focus = next;
		if (next.slice(0, 7) !== month.slice(0, 7)) month = next.slice(0, 8) + '01';
		await tick();
		gridEl?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
	}

	function onKeydown(event: KeyboardEvent): void {
		const weekday = (utcOf(focus).getUTCDay() - firstWeekday + 7) % 7;
		const moves: Record<string, () => string> = {
			ArrowLeft: () => plus(focus, -1),
			ArrowRight: () => plus(focus, 1),
			ArrowUp: () => plus(focus, -7),
			ArrowDown: () => plus(focus, 7),
			Home: () => plus(focus, -weekday),
			End: () => plus(focus, 6 - weekday),
			// with Shift a year (the grid pattern's and offidia's), the day kept within the month as a month's step keeps it
			PageUp: () => plus(focus, event.shiftKey ? -12 : -1, true),
			PageDown: () => plus(focus, event.shiftKey ? 12 : 1, true)
		};
		const move = moves[event.key];
		if (move !== undefined) {
			event.preventDefault();
			void walk(move());
			return;
		}
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			onpick(focus);
		}
	}
</script>

<div class="cal">
	<div class="head">
		<button type="button" class="nav" aria-label={m.calendar_prev()} onclick={() => turn(-1)}><ChevronLeft size={16} /></button>
		<span class="title" aria-live="polite">{title}</span>
		<button type="button" class="nav" aria-label={m.calendar_next()} onclick={() => turn(1)}><ChevronRight size={16} /></button>
	</div>
	<div bind:this={gridEl} class="grid" role="grid" aria-label={title} tabindex="-1" onkeydown={onKeydown}>
		<div class="row" role="row">
			{#each weekdays as wd (wd.long)}
				<span class="wd" role="columnheader" title={wd.long} aria-label={wd.long}>{wd.short}</span>
			{/each}
		</div>
		{#each weeks as week (week[0])}
			<div class="row" role="row">
				{#each week as one (one)}
					<span role="gridcell" aria-selected={one === day}>
						<button
							type="button"
							class="day"
							class:out={one.slice(0, 7) !== month.slice(0, 7)}
							class:today={one === today}
							class:on={one === day}
							data-day={one}
							tabindex={one === focus ? 0 : -1}
							aria-label={whole.format(utcOf(one))}
							aria-current={one === today ? 'date' : undefined}
							onclick={() => onpick(one)}
						>
							{Number(one.slice(8))}
						</button>
					</span>
				{/each}
			</div>
		{/each}
	</div>
</div>

<style>
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 0 2px;
	}

	.title {
		font-weight: 500;
		font-size: 13px;
	}

	.nav {
		display: grid;
		place-items: center;
		width: 26px;
		height: 26px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.nav:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.grid {
		display: flex;
		flex-direction: column;
		gap: 1px;
		margin: 2px 0 6px;
		outline: none;
	}

	.row {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		gap: 1px;
	}

	.wd {
		padding: 3px 0;
		font-size: 11px;
		color: var(--faint);
		text-align: center;
	}

	.day {
		width: 100%;
		height: 30px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		font: inherit;
		font-size: 13px;
		color: var(--fg);
		cursor: pointer;
	}

	.day:hover {
		background: var(--hover);
	}

	.day.out {
		color: var(--faint);
	}

	.day.today {
		box-shadow: inset 0 0 0 1px var(--accent);
	}

	.day.on {
		background: var(--accent);
		color: var(--bg);
	}

	.day:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
</style>
