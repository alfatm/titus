<!--
	@component
	The member's Inbox (D-036), at the sidebar's head: a button with the number of unread entries, offidia's
	`.remind-count`, and under it the list, *New* then *Earlier*. A row leads to its thread: the list closes, the page
	opens, and the page's view opens the thread where it stands now and reads the entry once it shows — not here, so a
	page that fails to open loses nothing. A press with a modifier, or the middle button, is the browser's: the page opens
	at the block in a new tab, and the entry stays unread. An entry with no thread (the text of its block names the
	member) opens its page at its block, as a link to the block does, and the page reads it once the block shows.

	The list is asked again at each opening, showing what it has meanwhile; a failed refresh keeps the rows. The arrows,
	Home and End walk the rows, Tab from a row reaches *Mark all as read*, and Escape gives the focus back to the button.
	A row pressed hands the focus to the thread instead; *Mark all as read* done goes with the unread, and hands the
	focus it held to the first row.

	A reminder (D-045) reads as one: a bell, *Reminder* and its date in the reader's words, and its block's text, each
	stored date in it in words too. Under *New* and *Earlier* stands *Upcoming*, the caller's reminders still to come,
	asked each time the list opens; such a row opens its block and reads nothing. While the tab is looked at, a
	reminder's entry that arrives says so in a toast with *Open*, several at once in one with their number and *Show*;
	never one that stood when the app opened, never one twice, nor one another tab of this browser said. One that
	arrives while the tab is hidden waits for it to be looked at.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { Bell, FileText, Inbox } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';
	import { onMount, tick, untrack } from 'svelte';

	import type { InboxEntry, InboxReminder } from '#lib/api/generated';
	import { requestThreadJump } from '#lib/collab/thread-jump.svelte';
	import { requestBlockJump } from '#lib/editor/block-jump.svelte';
	import { bodyParts } from '#lib/editor/comment-mentions';
	import { momentLabel } from '#lib/editor/date-chip';
	import { datesInWords } from '#lib/editor/date-text';
	import { dateLabel } from '#lib/editor/date-words';
	import { versionStamp } from '#lib/history/history';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { toast } from '#lib/ui/toast.svelte';
	import { ReminderNews, claimSaying, inboxOptions, inboxPanel, readAll, upcomingOptions } from './inbox.svelte';
	import { sidebar } from './sidebar.svelte';

	const client = useQueryClient();
	const inbox = createQuery(() => inboxOptions());
	const upcoming = createQuery(() => upcomingOptions());
	const soon = $derived(upcoming.data ?? []);

	/** The reminders' entries that arrived, waiting for the tab to be looked at to be said. */
	const news = new ReminderNews();
	let held: InboxEntry[] = [];

	$effect(() => {
		const data = inbox.data;
		if (data === undefined) return;
		untrack(() => {
			held = [...held, ...news.arrived(data.entries)];
			sayHeld();
		});
	});

	onMount(() => {
		const onVisible = (): void => sayHeld();
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	});

	/** The reminders that arrived, said while the tab is looked at: one in a toast with *Open*, several in one with their
	 * number and *Show*. One read meanwhile is not said, nor one another tab of this browser said already. */
	function sayHeld(): void {
		if (held.length === 0 || document.visibilityState !== 'visible') return;
		const unreadNow = new Set((inbox.data?.entries ?? []).filter((entry) => !entry.read).map((entry) => entry.id));
		const say = claimSaying(held.filter((entry) => unreadNow.has(entry.id)));
		held = [];
		const [one] = say;
		if (one === undefined) return;
		if (say.length === 1) {
			toast(m.inbox_reminder({ date: dateLabel(one.remind_date ?? '', new Date(), getLocale()) }), {
				action: { label: m.inbox_toast_open(), run: () => lead(one) }
			});
			return;
		}
		toast(m.inbox_toast_reminders({ count: say.length }), {
			action: {
				label: m.inbox_toast_show(),
				run: () => {
					if (!sidebar.open) sidebar.setOpen(true);
					inboxPanel.open = true;
				}
			}
		});
	}

	const unread = $derived(inbox.data?.unread ?? 0);
	const entries = $derived(inbox.data?.entries ?? []);
	const fresh = $derived(entries.filter((entry) => !entry.read));
	const earlier = $derived(entries.filter((entry) => entry.read));
	const label = $derived(unread > 0 ? m.inbox_unread({ count: unread }) : m.inbox_title());

	/** When the stamps are read against: the moment the list opened. */
	let now = $state(new Date());
	/** Set as a row leads away: the thread takes the focus, so the close gives none back. */
	let leaving = $state(false);
	/** *Mark all as read*, while it stands. */
	let markAll = $state<HTMLButtonElement | null>(null);

	// Each opening asks again, showing what it has meanwhile, and reads the stamps against that moment.
	let wasOpen = false;
	$effect(() => {
		const opened = inboxPanel.open;
		if (opened === wasOpen) return;
		wasOpen = opened;
		if (!opened) return;
		leaving = false;
		now = new Date();
		void inbox.refetch();
		void upcoming.refetch();
	});

	// The sidebar put away takes the list with it.
	$effect(() => {
		if (!sidebar.open && !sidebar.peeking) inboxPanel.open = false;
	});

	/** The list's content, or null while it is not in the document. */
	function content(): HTMLElement | null {
		return document.querySelector<HTMLElement>('.inbox-list[data-slot="popover-content"]');
	}

	/** The rows, in order. */
	function rows(): HTMLAnchorElement[] {
		return [...(content()?.querySelectorAll<HTMLAnchorElement>('a.ib-row') ?? [])];
	}

	/** Where the focus goes as the list opens: the first row, else the list itself. */
	function firstFocus(): HTMLElement | null {
		return rows()[0] ?? content();
	}

	function hrefOf(entry: InboxEntry): string {
		const block = entry.block_id ?? null;
		return block === null ? `/p/${entry.page_id}` : `/p/${entry.page_id}#${block}`;
	}

	/** A plain press or Enter leads to the thread in this tab; a modifier or another button is the browser's. The entry
	 * is read by the page once the thread shows, never here. */
	function follow(event: MouseEvent, entry: InboxEntry): void {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		lead(entry);
	}

	/** Lead to `entry`'s thread, or its block, in this tab; the page reads it once it shows. */
	function lead(entry: InboxEntry): void {
		leaving = true;
		inboxPanel.open = false;
		if (sidebar.narrow) sidebar.setOpen(false);
		const thread = entry.thread_id ?? null;
		const block = entry.block_id ?? null;
		if (thread === null && block !== null) {
			requestBlockJump(entry.page_id, block, true);
			void goto(`/p/${entry.page_id}#${block}`);
			return;
		}
		if (thread !== null) requestThreadJump(entry.page_id, thread);
		void goto(`/p/${entry.page_id}`);
	}

	async function readEverything(): Promise<void> {
		const held = markAll !== null && document.activeElement === markAll;
		const done = await readAll(client, entries);
		if (!done) {
			toast(m.inbox_read_failed());
			return;
		}
		if (!held) return;
		await tick();
		// The button stands while an entry is still unread; gone, the focus it held drops to the page under the list.
		if (markAll !== null) return;
		const active = document.activeElement;
		if (active === null || active === document.body) firstFocus()?.focus();
	}

	/** A plain press or Enter on a reminder still to come opens its block in this tab; there is nothing to read. */
	function followSoon(event: MouseEvent, one: InboxReminder): void {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		leaving = true;
		inboxPanel.open = false;
		if (sidebar.narrow) sidebar.setOpen(false);
		requestBlockJump(one.page_id, one.block_id);
		void goto(`/p/${one.page_id}#${one.block_id}`);
	}

	/** What a row says happened: a reminder, its date in the reader's words; a name in a page's text, a name in a
	 * comment, or a reply. */
	function wordsOf(entry: InboxEntry): string {
		const date = entry.remind_date ?? null;
		if (date !== null) return m.inbox_reminder({ date: dateLabel(date, now, getLocale()) });
		const name = entry.author?.name ?? '';
		if ((entry.thread_id ?? null) === null) return m.inbox_mentioned_page({ name });
		return entry.mention ? m.inbox_mentioned({ name }) : m.inbox_replied({ name });
	}

	/** The arrows, Home and End walk the rows; Tab from a row reaches *Mark all as read*. */
	function onKeydown(event: KeyboardEvent): void {
		const list = rows();
		const at = list.findIndex((row) => row === document.activeElement);
		if (event.key === 'Tab' && !event.shiftKey && at >= 0 && markAll !== null) {
			event.preventDefault();
			markAll.focus();
			return;
		}
		let next: number;
		if (event.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(at + 1, list.length - 1);
		else if (event.key === 'ArrowUp') next = at < 0 ? 0 : Math.max(at - 1, 0);
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = list.length - 1;
		else return;
		const row = list[next];
		if (row === undefined) return;
		event.preventDefault();
		row.focus();
	}
</script>

{#snippet row(entry: InboxEntry)}
	<a class="ib-row" class:unread={!entry.read} href={hrefOf(entry)} tabindex="-1" onclick={(event) => follow(event, entry)}>
		<span class="ib-dot" aria-hidden="true"></span>
		<span class="ib-head">
			<span class="ib-icon">{#if drawableIcon(entry.page_icon) !== null}<IconMark value={entry.page_icon} />{:else}<FileText size={16} />{/if}</span>
			<span class="ib-page">{entry.page_title === '' ? m.editor_ph_title() : entry.page_title}</span>
			<time class="ib-when" datetime={entry.told_at}>{versionStamp(entry.told_at, now, getLocale())}</time>
		</span>
		<span class="ib-words">{#if (entry.remind_date ?? null) !== null}<Bell size={13} aria-hidden="true" />{/if}{wordsOf(entry)}</span>
		{#if entry.quote}<span class="ib-quote">“{entry.quote}”</span>{/if}
		<span class="ib-excerpt">{#each bodyParts(entry.excerpt, entry.mentions) as part, i (i)}{#if part.person !== undefined}<span class="ib-person">{part.text}</span>{:else}{datesInWords(part.text, now, getLocale())}{/if}{/each}</span>
	</a>
{/snippet}

{#snippet soonRow(one: InboxReminder)}
	<a class="ib-row ib-soon" href="/p/{one.page_id}#{one.block_id}" tabindex="-1" onclick={(event) => followSoon(event, one)}>
		<span class="ib-head">
			<span class="ib-icon">{#if drawableIcon(one.page_icon) !== null}<IconMark value={one.page_icon} />{:else}<FileText size={16} />{/if}</span>
			<span class="ib-page">{one.page_title === '' ? m.editor_ph_title() : one.page_title}</span>
			<time class="ib-when" datetime={one.remind_at}>{momentLabel(one.remind_at, now, getLocale())}</time>
		</span>
		<span class="ib-words"><Bell size={13} aria-hidden="true" />{m.inbox_reminder({ date: dateLabel(one.date, now, getLocale()) })}</span>
		{#if one.excerpt !== ''}<span class="ib-excerpt">{datesInWords(one.excerpt, now, getLocale())}</span>{/if}
	</a>
{/snippet}

<Popover bind:open={inboxPanel.open}>
	<PopoverTrigger>
		{#snippet render({ props })}
			<button {...props} type="button" class="ib-btn" title={m.inbox_title()} aria-label={label}>
				<Inbox size={17} />
				{#if unread > 0}<span class="ib-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>{/if}
			</button>
		{/snippet}
	</PopoverTrigger>
	<PopoverContent
		class="inbox-list"
		side="bottom"
		align="start"
		sideOffset={4}
		initialFocus={firstFocus}
		finalFocus={leaving ? 'none' : 'trigger'}
		aria-label={m.inbox_title()}
		onkeydown={onKeydown}
	>
		<div class="ib-top">
			<span class="ib-title">{m.inbox_title()}</span>
			{#if unread > 0}
				<button bind:this={markAll} type="button" class="ib-mark" onclick={() => void readEverything()}>{m.inbox_mark_all()}</button>
			{/if}
		</div>
		{#if inbox.data === undefined && inbox.isError}
			<p class="ib-note">{m.inbox_failed()}</p>
			<button type="button" class="ib-mark ib-retry" onclick={() => void inbox.refetch()}>{m.session_try_again()}</button>
		{:else if inbox.data !== undefined && entries.length === 0}
			<p class="ib-note">{m.inbox_empty()}</p>
		{:else}
			{#if fresh.length > 0}
				<p class="ib-section">{m.inbox_new()}</p>
				{#each fresh as entry (entry.id)}{@render row(entry)}{/each}
			{/if}
			{#if earlier.length > 0}
				<p class="ib-section">{m.inbox_earlier()}</p>
				{#each earlier as entry (entry.id)}{@render row(entry)}{/each}
			{/if}
		{/if}
		{#if soon.length > 0}
			<p class="ib-section">{m.inbox_upcoming()}</p>
			{#each soon as one (`${one.page_id}#${one.block_id}#${one.remind_at}#${one.date}`)}{@render soonRow(one)}{/each}
		{/if}
	</PopoverContent>
</Popover>

<style>
	/* The sidebar toggle's look: 28 × 30, the icon centred, the hover tone under the pointer. */
	.ib-btn {
		position: relative;
		display: grid;
		place-items: center;
		width: 30px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--fg);
		cursor: pointer;
	}

	.ib-btn:hover,
	.ib-btn[aria-expanded='true'] {
		background: var(--hover);
	}

	/* offidia's `.remind-btn .remind-count` (mentions.css:29): a red pill over the icon's corner. */
	.ib-count {
		position: absolute;
		top: -3px;
		right: -4px;
		min-width: 15px;
		height: 15px;
		box-sizing: border-box;
		padding: 0 3px;
		border-radius: 8px;
		background: var(--danger);
		color: #fff;
		font-size: 10px;
		line-height: 1;
		display: grid;
		place-items: center;
	}

	/* The comments panel's box (`CommentsPanel.svelte`), scrolling as a whole: no row of it may shrink. The content is
	   the kit's element, reached globally under its own class. */
	:global(.inbox-list[data-slot='popover-content']) {
		display: flex;
		flex-direction: column;
		gap: 2px;
		width: 390px;
		max-width: calc(100vw - 16px);
		max-height: min(560px, 75vh);
		overflow-y: auto;
		box-sizing: border-box;
		padding: 8px;
		background: var(--bg);
		color: var(--fg);
		box-shadow: var(--shadow);
		border-radius: 8px;
		font-family: var(--font);
		font-size: 14px;
		user-select: none;
	}

	:global(.inbox-list[data-slot='popover-content'] > *) {
		flex: none;
	}

	.ib-top {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 2px 6px 6px;
		border-bottom: 1px solid var(--line);
		margin-bottom: 4px;
	}

	.ib-title {
		font-weight: 600;
	}

	.ib-mark {
		margin-left: auto;
		padding: 3px 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}

	.ib-mark:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.ib-retry {
		align-self: flex-start;
		margin-left: 6px;
	}

	.ib-section {
		margin: 6px 6px 2px;
		color: var(--faint);
		font-size: 12px;
		font-weight: 600;
	}

	.ib-note {
		margin: 0;
		padding: 14px 6px;
		color: var(--faint);
		line-height: 1.5;
	}

	.ib-row {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 6px 8px 6px 18px;
		border-radius: 5px;
		color: inherit;
		text-decoration: none;
	}

	.ib-row:hover,
	.ib-row:focus-visible {
		background: var(--hover);
		outline: none;
	}

	.ib-dot {
		position: absolute;
		top: 13px;
		left: 6px;
		width: 6px;
		height: 6px;
		border-radius: 50%;
	}

	.ib-row.unread .ib-dot {
		background: var(--accent);
	}

	.ib-head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.ib-icon {
		width: 18px;
		height: 18px;
		display: grid;
		place-items: center;
		flex: none;
		color: var(--muted);
	}

	.ib-page {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.ib-row.unread .ib-page {
		font-weight: 600;
	}

	.ib-when {
		margin-left: auto;
		flex: none;
		color: var(--faint);
		font-size: 12px;
	}

	.ib-words {
		display: flex;
		align-items: center;
		gap: 4px;
		color: var(--muted);
		font-size: 13px;
	}

	/* The words a thread is about, one line, as the comment's own quote reads. */
	.ib-quote {
		padding-left: 8px;
		border-left: 3px solid rgba(255, 196, 0, 0.85);
		color: var(--muted);
		font-size: 13px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.ib-excerpt {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		font-size: 13px;
		line-height: 1.45;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	/* A member the text names, as a comment shows them. */
	.ib-person {
		color: var(--accent);
		font-weight: 500;
	}
</style>
