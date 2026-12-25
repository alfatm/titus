<!--
	@component
	The Tasks page (D-046): the to-dos of every page, as the search index last read them. *Mine* or *All* (this browser
	remembers it) and *Open* or *Done*; open ones under Overdue, Today, Next 7 days, Later and No date, cut by this
	browser's day, the ticked ones as one list. A row is its tick box, its text with its day taken out and said apart in
	words (in the danger colour once gone by), the people it names and its page; the row opens the page at its block,
	with a modifier or the middle button in a new tab.

	A tick shows at once and the row stays where it stands, struck, until the list is asked again, so a wrong click is
	taken back in place; a refusal puts it back and says why. The list is asked again when the tab is looked at, every
	30 s while it is visible, and *Show more* asks for more of it, by steps up to the 5 000 a list answers; past them
	the page says that only the first are shown. The arrows, Home and End walk the rows, Space ticks the
	one with the focus and Enter opens it.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { FileText } from '@lucide/svelte';
	import { onDestroy, onMount } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';

	import { api } from '#lib/api';
	import { RpcError } from '#lib/api/generated';
	import type { Task, TaskList, TasksListInput } from '#lib/api/generated';
	import { requestBlockJump } from '#lib/editor/block-jump.svelte';
	import { datePast } from '#lib/editor/date-chip';
	import { dateLabel, dateTitle } from '#lib/editor/date-words';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { toast } from '#lib/ui/toast.svelte';
	import { dueOf, LIMIT_STEPS, nextLimit, rowText, sectioned, taskKey } from './tasks';
	import type { Section } from './tasks';
	import { tasksView } from './tasks.svelte';

	/** How many a list asks for at first. */
	const PAGE: number = LIMIT_STEPS[0];
	/** How often the list is asked again while the tab is looked at, and the clock read again. */
	const FRESH_MS = 30_000;

	const locale = getLocale();
	const queryClient = useQueryClient();

	/** The ticked ones; false: the open ones. */
	let done = $state(false);
	let limit = $state(PAGE);
	/** The moment sections and days are read against: this browser's clock, read again as the list is. */
	let now = $state(new Date());

	const input = $derived<TasksListInput>({ done, mine: tasksView.mine, limit });

	/** Whether `key` asks the same list as `input`, whatever its limit: what it showed may stand while more come. */
	function sameList(key: readonly unknown[] | undefined): boolean {
		const asked = key?.[2];
		if (typeof asked !== 'object' || asked === null) return false;
		const was = asked as Partial<TasksListInput>;
		return was.done === input.done && was.mine === input.mine;
	}

	const list = createQuery(() => ({
		...api.tasksservice.list.queryOptions(input),
		staleTime: 0,
		refetchOnWindowFocus: true,
		refetchInterval: FRESH_MS,
		placeholderData: (previous: TaskList | undefined, query: { queryKey: readonly unknown[] } | undefined) =>
			sameList(query?.queryKey) ? previous : undefined
	}));

	const tasks = $derived(list.data?.tasks ?? []);
	const total = $derived(list.data?.total ?? 0);
	const groups = $derived<Array<{ section: Section | null; tasks: Task[] }>>(
		done ? [{ section: null, tasks }] : sectioned(tasks, now)
	);
	/** The rows in the order they stand, for the keys to walk. */
	const flat = $derived(groups.flatMap((group) => group.tasks));

	/** The ticks given here, shown over what the list says until the list is asked again. */
	const ticks = new SvelteMap<string, boolean>();
	/** The writes on their way for each row, sent one after the other so the last click is the one that stands. */
	const writes = new Map<string, { count: number; chain: Promise<void> }>();

	/** The rows whose write went through while a list was on its way: that answer may be older than the tick. */
	const outran = new Set<string>();

	// A list asked again shows what the index now says: a tick whose write was through when it was asked gives way to it.
	let seen = 0;
	$effect(() => {
		const at = list.dataUpdatedAt;
		// 0: the rows of the shorter list stand while the longer one is on its way, which is no new answer.
		if (at === 0 || at === seen) return;
		seen = at;
		now = new Date();
		for (const key of [...ticks.keys()]) if (!writes.has(key) && !outran.has(key)) ticks.delete(key);
		outran.clear();
	});

	/** Whether `task` reads ticked here. */
	function ticked(task: Task): boolean {
		return ticks.get(taskKey(task)) ?? task.done;
	}

	/** Why a tick was refused, in the member's words. */
	function refusal(error: unknown): string {
		if (error instanceof RpcError) {
			if (error.is('page_locked')) return m.toast_page_locked();
			if (error.is('page_trashed')) return m.page_in_trash();
			if (error.is('not_found')) return m.tasks_gone();
		}
		return m.tasks_tick_failed();
	}

	/** Tick `task` or take its tick back, shown at once; refused, the row reads as the list says and the member is told. */
	function tick(task: Task): void {
		const key = taskKey(task);
		const want = !ticked(task);
		ticks.set(key, want);
		const was = writes.get(key);
		const send = async (): Promise<void> => {
			try {
				await api.tasksservice.setDone.call({ page_id: task.page_id, block_id: task.block_id, done: want });
			} catch (error) {
				// A later click on the same row stands over this one; only this one's own tick is put back.
				if (ticks.get(key) === want) ticks.delete(key);
				toast(refusal(error));
			} finally {
				const left = writes.get(key);
				if (left !== undefined) {
					left.count -= 1;
					if (left.count === 0) writes.delete(key);
					if (queryClient.isFetching({ queryKey: api.tasksservice.list.queryOptions(input).queryKey }) > 0) outran.add(key);
				}
			}
		};
		const chain = (was?.chain ?? Promise.resolve()).then(send);
		writes.set(key, { count: (was?.count ?? 0) + 1, chain });
	}

	function hrefOf(task: Task): string {
		return `/p/${task.page_id}#${task.block_id}`;
	}

	/** A plain press or Enter opens the page at the block in this tab; a modifier or another button is the browser's. */
	function follow(event: MouseEvent, task: Task): void {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		requestBlockJump(task.page_id, task.block_id);
		void goto(hrefOf(task));
	}

	/** The row the keys stand on: Tab reaches it, the others are reached by the arrows. */
	let focusKey = $state<string | null>(null);
	const focusAt = $derived(Math.max(0, flat.findIndex((task) => taskKey(task) === focusKey)));

	let pageEl = $state<HTMLElement | null>(null);

	function rowLinks(): HTMLAnchorElement[] {
		return [...(pageEl?.querySelectorAll<HTMLAnchorElement>('a.tk-open') ?? [])];
	}

	/** The arrows, Home and End walk the rows; Space ticks the row. Enter is the link's own. */
	function onRowKey(event: KeyboardEvent, task: Task): void {
		if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			tick(task);
			return;
		}
		const links = rowLinks();
		const at = flat.findIndex((one) => taskKey(one) === taskKey(task));
		let next: number;
		if (event.key === 'ArrowDown') next = Math.min(at + 1, links.length - 1);
		else if (event.key === 'ArrowUp') next = Math.max(at - 1, 0);
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = links.length - 1;
		else return;
		event.preventDefault();
		const target = flat[next];
		if (target === undefined) return;
		focusKey = taskKey(target);
		links[next]?.focus();
	}

	function showView(ticked: boolean): void {
		if (done === ticked) return;
		done = ticked;
		limit = PAGE;
		focusKey = null;
	}

	function showMine(mine: boolean): void {
		if (tasksView.mine === mine) return;
		tasksView.setMine(mine);
		limit = PAGE;
		focusKey = null;
	}

	function sectionTitle(section: Section): string {
		if (section === 'overdue') return m.tasks_overdue();
		if (section === 'today') return m.tasks_today();
		if (section === 'week') return m.tasks_week();
		if (section === 'later') return m.tasks_later();
		return m.tasks_no_date();
	}

	// The clock is read again as often as the list is, so a day that changes moves the sections with it.
	let clock: ReturnType<typeof setInterval> | undefined;
	onMount(() => {
		tasksView.shown = true;
		clock = setInterval(() => {
			now = new Date();
		}, FRESH_MS);
	});
	onDestroy(() => {
		tasksView.shown = false;
		clearInterval(clock);
	});
</script>

{#snippet row(task: Task, index: number)}
	{@const key = taskKey(task)}
	{@const isDone = ticked(task)}
	{@const due = dueOf(task)}
	{@const text = rowText(task, now, locale)}
	{@const day = due === undefined ? '' : dateLabel(due, now, locale)}
	<li class="tk-row" class:done={isDone}>
		<input
			type="checkbox"
			class="tk-box"
			checked={isDone}
			tabindex="-1"
			aria-label={m.tasks_tick({ text: text === '' ? day : text })}
			onchange={() => tick(task)}
		/>
		<a
			class="tk-open"
			href={hrefOf(task)}
			tabindex={index === focusAt ? 0 : -1}
			onclick={(event) => follow(event, task)}
			onkeydown={(event) => onRowKey(event, task)}
			onfocus={() => (focusKey = key)}
		>
			{#if text !== ''}<span class="tk-text">{text}</span>{/if}
			{#if due !== undefined}
				<span class="tk-day" class:past={!isDone && datePast(due, now)} title={dateTitle(due, locale)}>{day}</span>
			{/if}
			{#if task.people.length > 0}
				<span class="tk-people">{task.people.map((person) => person.name).join(', ')}</span>
			{/if}
			<span class="tk-page">
				<span class="tk-icon" aria-hidden="true">{#if drawableIcon(task.page_icon) !== null}<IconMark value={task.page_icon} />{:else}<FileText size={14} />{/if}</span>
				<span class="tk-title">{task.page_title === '' ? m.editor_ph_title() : task.page_title}</span>
			</span>
		</a>
	</li>
{/snippet}

<svelte:head>
	<title>{m.tasks_title()}</title>
</svelte:head>

<article class="page" bind:this={pageEl}>
	<h1 class="tk-head">{m.tasks_title()}</h1>
	<div class="tk-bar">
		<div class="tk-seg" role="group" aria-label={m.tasks_whose()}>
			<button type="button" aria-pressed={tasksView.mine} onclick={() => showMine(true)}>{m.tasks_mine()}</button>
			<button type="button" aria-pressed={!tasksView.mine} onclick={() => showMine(false)}>{m.tasks_all()}</button>
		</div>
		<div class="tk-seg" role="group" aria-label={m.tasks_which()}>
			<button type="button" aria-pressed={!done} onclick={() => showView(false)}>{m.tasks_open()}</button>
			<button type="button" aria-pressed={done} onclick={() => showView(true)}>{m.tasks_done()}</button>
		</div>
	</div>
	{#if list.data === undefined && list.isError}
		<p class="empty">{m.tasks_failed()}</p>
		<button class="retry" type="button" onclick={() => void list.refetch()}>{m.session_try_again()}</button>
	{:else if list.data !== undefined && tasks.length === 0}
		<p class="empty">{m.tasks_empty()}</p>
	{:else if list.data !== undefined}
		{@const starts = groups.map((_, at) => groups.slice(0, at).reduce((n, one) => n + one.tasks.length, 0))}
		{#each groups as group, g (group.section ?? 'done')}
			<section class="tk-section" aria-label={group.section === null ? m.tasks_done() : sectionTitle(group.section)}>
				{#if group.section !== null}<h2 class="tk-sh">{sectionTitle(group.section)}</h2>{/if}
				<ul class="tk-list">
					{#each group.tasks as task, i (taskKey(task))}{@render row(task, (starts[g] ?? 0) + i)}{/each}
				</ul>
			</section>
		{/each}
		{#if total > tasks.length}
			{@const more = nextLimit(limit)}
			<div class="tk-more">
				<span class="tk-count">{m.tasks_shown({ shown: tasks.length, total })}</span>
				{#if more !== null}
					<button type="button" class="retry" onclick={() => (limit = more)}>{m.tasks_more()}</button>
				{:else}
					<span class="tk-count" data-tasks-capped>{m.tasks_capped({ max: limit.toLocaleString(locale) })}</span>
				{/if}
			</div>
		{/if}
	{/if}
</article>

<style>
	.page {
		max-width: 780px;
		margin: 0 auto;
		padding: 64px 72px;
	}

	@media (max-width: 760px) {
		.page {
			padding: 32px 16px;
		}
	}

	.tk-head {
		margin: 0 0 16px;
		font-size: 32px;
		font-weight: 700;
		line-height: 1.2;
	}

	.tk-bar {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		margin-bottom: 20px;
	}

	/* Two choices side by side; the one taken wears the hover tone. */
	.tk-seg {
		display: flex;
		gap: 2px;
	}

	.tk-seg button {
		padding: 3px 10px;
		font: inherit;
		font-size: 13.5px;
		color: var(--muted);
		background: none;
		border: 0;
		border-radius: 5px;
		cursor: pointer;
	}

	.tk-seg button:hover {
		background: var(--hover);
	}

	.tk-seg button[aria-pressed='true'] {
		color: var(--fg);
		background: var(--press);
	}

	.tk-section + .tk-section {
		margin-top: 20px;
	}

	.tk-sh {
		margin: 0 0 4px;
		padding: 0 6px;
		font-size: 12px;
		font-weight: 600;
		color: var(--faint);
	}

	.tk-list {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* A row: the tick box, then the link that is the rest of it. */
	.tk-row {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding: 0 6px;
		border-radius: 5px;
	}

	.tk-row:hover {
		background: var(--hover);
	}

	.tk-box {
		width: 16px;
		height: 16px;
		margin: 7px 0 0;
		flex: none;
		cursor: pointer;
		accent-color: var(--accent);
	}

	.tk-open {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 10px;
		padding: 4px 0;
		color: var(--fg);
		text-decoration: none;
		border-radius: 4px;
	}

	.tk-open:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.tk-text {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.done .tk-text {
		text-decoration: line-through;
		color: var(--faint);
	}

	.tk-day,
	.tk-people,
	.tk-page {
		font-size: 13px;
		color: var(--muted);
	}

	.tk-day.past {
		color: var(--danger);
	}

	.tk-page {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		max-width: 220px;
		margin-left: auto;
	}

	.tk-icon {
		display: inline-grid;
		place-items: center;
		flex: none;
	}

	.tk-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tk-more {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: 16px;
		padding: 0 6px;
	}

	.tk-count {
		font-size: 13px;
		color: var(--faint);
	}

	/* offidia's empty state, as the home column says it. */
	.empty {
		padding: 16px 8px;
		color: var(--faint);
		font-size: 13.5px;
		text-align: center;
		line-height: 1.6;
	}

	.retry {
		display: block;
		margin: 0 auto;
		padding: 2px 10px;
		font: inherit;
		font-size: 13.5px;
		color: var(--fg);
		background: var(--hover);
		border: 0;
		border-radius: 5px;
		cursor: pointer;
	}

	.tk-more .retry {
		margin: 0;
	}

	.retry:hover {
		background: var(--press);
	}
</style>
