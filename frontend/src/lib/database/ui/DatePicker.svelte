<!--
	The editor of a date (offidia's `openDatePop`): the date in words, a field to type one (`25.12.2026`, `tomorrow`, a
	range joined by `→`), the month's `Calendar`, *End date*, *Include time* with a time for each end, *Today* and
	*Clear*. Each change is one `set` and the popover stays: an end before the start swaps with it, a time added to a
	range is added to both ends. With an end, the calendar sets the start or the end, as chosen above it. What is typed
	and is no date is neither written nor lost: it stays in the field, the words saying what is wrong tied to it. Escape
	closes it and drops what is typed; a press outside writes that first, and stays when it is no date.
-->
<script lang="ts">
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import { localDay } from '#lib/editor/date-words';
	import * as m from '#lib/paraglide/messages.js';
	import Calendar from '#lib/ui/Calendar.svelte';
	import { parseValue, sameValue, formatDate } from '../values';
	import type { Property, Value } from '../types';
	import { dateOf, dayPicked, endSet, timePicked, timeSet, todayPicked } from './cell-ask';
	import type { CellAsk } from './cell-ask';
	import { fieldName } from './labels';

	let { ask, anchor }: { ask: CellAsk; anchor: HTMLElement } = $props();

	const id = $props.id();
	let field = $state<HTMLInputElement | undefined>(undefined);
	let typed = $state('');
	let wrong = $state(false);
	/** Which end the calendar sets. */
	let which = $state<'start' | 'end'>('start');
	let closed = false;
	/** Whether the field took the focus it opens with: the kit's initial focus finds no field while it is still being drawn. */
	let focused = false;

	$effect(() => {
		const el = field;
		if (el === undefined || focused) return;
		focused = true;
		el.focus();
	});

	const date = $derived(dateOf(ask.value));
	const hasEnd = $derived(date?.end !== undefined);
	const hasTime = $derived(date !== undefined && date.date.length > 10);
	const day = $derived.by(() => {
		const on = which === 'end' && date?.end !== undefined ? date.end : date?.date;
		return on === undefined ? localDay(ask.words.now) : on.slice(0, 10);
	});

	// No end, no end to set.
	$effect(() => {
		if (!hasEnd) which = 'start';
	});

	/** Write `next` when it is a change. */
	function put(next: Value | null | undefined): void {
		if (next === undefined) return;
		if (!sameValue(next ?? undefined, ask.value)) ask.set(next);
	}

	/** The typed date, when it is one; else the field stays, said wrong. */
	function apply(): void {
		const parsed = parseValue(ask.field as Property, typed, ask.words);
		if (parsed === 'unreadable') {
			wrong = true;
			return;
		}
		put(parsed.value);
		typed = '';
	}

	function onFieldKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			if (typed.trim() !== '') apply();
		}
	}

	function onTime(end: boolean, event: Event): void {
		put(timePicked(date, end ? 'end' : 'start', (event.currentTarget as HTMLInputElement).value.slice(0, 5)));
	}

	function shut(): void {
		if (closed) return;
		closed = true;
		ask.close('stay');
	}
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next, details) => {
		if (next) return;
		if (details.reason !== 'escape-key' && typed.trim() !== '') {
			apply();
			if (wrong) {
				details.cancel();
				return;
			}
		}
		shut();
	}}
>
	<PopoverContent class="db-datepop" {anchor} side="bottom" align="start" sideOffset={4} initialFocus={() => field} aria-label={fieldName(ask.field)}>
		<div class="dp" data-date-picker>
			<div class="cur" aria-live="polite">
				{#if date === undefined}<span class="faint">{m.db_date_none()}</span>{:else}{formatDate(date, ask.words)}{/if}
			</div>
			<input
				bind:this={field}
				bind:value={typed}
				class="dq"
				type="text"
				spellcheck="false"
				placeholder={m.db_date_field()}
				aria-label={m.db_date_field()}
				aria-invalid={wrong}
				aria-describedby={wrong ? `${id}-wrong` : undefined}
				oninput={() => (wrong = false)}
				onkeydown={onFieldKeydown}
			/>
			{#if wrong}<p class="wrong" id={`${id}-wrong`} role="alert">{m.db_date_bad()}</p>{/if}
			{#if hasEnd}
				<div class="ends" role="group" aria-label={m.db_date_which()}>
					<button type="button" class="end" aria-pressed={which === 'start'} onclick={() => (which = 'start')}>
						{m.db_date_start()}
					</button>
					<button type="button" class="end" aria-pressed={which === 'end'} onclick={() => (which = 'end')}>
						{m.db_date_end()}
					</button>
				</div>
			{/if}
			<Calendar {day} locale={ask.words.locale} onpick={(one) => put(dayPicked(date, which, one))} />
			<label class="row">
				<input type="checkbox" checked={hasEnd} onchange={(event) => put(endSet(date, event.currentTarget.checked, ask.words.now))} />
				{m.db_date_end()}
			</label>
			<label class="row">
				<input type="checkbox" checked={hasTime} onchange={(event) => put(timeSet(date, event.currentTarget.checked, ask.words.now))} />
				{m.db_date_time()}
			</label>
			{#if hasTime && date !== undefined}
				<div class="times">
					<input type="time" class="time" value={date.date.slice(11, 16)} aria-label={m.db_date_start_time()} onchange={(event) => onTime(false, event)} />
					{#if date.end !== undefined}
						<span class="faint" aria-hidden="true">→</span>
						<input type="time" class="time" value={date.end.slice(11, 16)} aria-label={m.db_date_end_time()} onchange={(event) => onTime(true, event)} />
					{/if}
				</div>
			{/if}
			<div class="acts">
				<button type="button" class="act" onclick={() => put(todayPicked(date, ask.words.now))}>{m.db_date_today()}</button>
				<button type="button" class="act" disabled={date === undefined} onclick={() => put(null)}>{m.db_date_clear()}</button>
			</div>
		</div>
	</PopoverContent>
</Popover>

<style>
	/* offidia's `.dpop` in its `.dbpop` box (db-popovers.css), as the text's date popover draws it. */
	:global(.db-datepop[data-slot='popover-content']) {
		z-index: 55;
	}

	.dp {
		display: flex;
		flex-direction: column;
		gap: 4px;
		width: min(272px, calc(100vw - 16px));
		padding: 8px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		font-size: 13px;
		color: var(--fg);
	}

	.cur {
		padding: 4px 4px 2px;
		font-weight: 600;
	}

	.faint {
		color: var(--faint);
		font-weight: 400;
	}

	.dq {
		width: 100%;
		font: inherit;
		font-size: 14px;
		padding: 4px 8px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--side);
		color: var(--fg);
		outline: none;
	}

	.dq:focus-visible {
		border-color: var(--accent);
	}

	.dq[aria-invalid='true'] {
		border-color: var(--danger);
	}

	.wrong {
		margin: 0;
		padding: 0 4px;
		font-size: 12px;
		color: var(--danger);
	}

	.ends {
		display: flex;
		gap: 4px;
	}

	.end {
		flex: 1;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: none;
		padding: 3px 6px;
		font: inherit;
		color: var(--muted);
		cursor: pointer;
	}

	.end[aria-pressed='true'] {
		border-color: var(--accent);
		color: var(--fg);
		background: var(--hover);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 28px;
		padding: 0 4px;
	}

	.times {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 0 4px;
	}

	.time {
		font: inherit;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
		padding: 2px 6px;
	}

	.acts {
		display: flex;
		gap: 4px;
		border-top: 1px solid var(--line);
		margin-top: 4px;
		padding-top: 4px;
	}

	.act {
		border: 0;
		background: none;
		text-align: left;
		padding: 5px 6px;
		border-radius: 5px;
		cursor: pointer;
		font: inherit;
		font-size: 14px;
		color: var(--fg);
	}

	.act:hover:not(:disabled) {
		background: var(--hover);
	}

	.act:disabled {
		color: var(--faint);
		cursor: default;
	}

	.end:focus-visible,
	.act:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
