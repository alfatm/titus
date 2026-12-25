<!--
	@component
	Every comment of the page in one panel (D-035), offidia's *View comments* (comments.js:340-403): a popover under the
	topbar's ⋯, with the open threads and the resolved ones in two tabs, each counted. Each thread stands where it is now,
	in the page's order: the page's own first, then by block, and those whose block or text was deleted last, under *The
	text was deleted*, where they can still be read and answered. Above each thread a button says where it stands and
	leads there; a thread whose place is gone shows its quote instead. A thread on selected words is named by the words
	its mark covers now, resolved or not (offidia reads them off the marks), and by its quote while no mark is left;
	when the two differ, the quote stands under it, faint, after *was*. A thread shows as it does everywhere
	(`CommentThread.svelte`), without its own quote; a resolve or a reopen moves it to the other tab and leaves the panel
	open. Without writes (a page in the trash) the threads are read only. Opened at a thread (the Inbox leads to a
	resolved one, or one whose text was deleted, here), it shows that thread's tab, the thread in view and flashed.
	When the threads could not be read and none are on hand, it says so and offers *Retry*.

	The places follow the page while the panel stands open. The popover has no trigger, its open state the host's alone
	(as `CommentPopover`): the ⋯ menu that opened it is closing, so it takes the focus itself, on its current tab, and
	gives none back. Escape answers here, before the editor hears it: it closes a field's list of members, else cancels
	an edit under way, else closes.
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { FileText, Highlighter, MessageSquare } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import { blockLabel } from '#lib/editor/block-mention';
	import { closeMentionList } from '#lib/editor/comment-mentions';
	import CommentThread from '#lib/editor/CommentThread.svelte';
	import { placeThreads } from '#lib/editor/comments';
	import type { CommentOps, PlacedThread, ThreadView } from '#lib/editor/comments';
	import type { PageModel } from '#lib/editor/model/page';
	import type { BlockView } from '#lib/editor/model/schema';
	import type { MentionPage } from '#lib/editor/page-ops';
	import { htmlToText } from '#lib/editor/model/sanitize';
	import { FLASH_KEYFRAMES, FLASH_MS } from '#lib/editor/reveal';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';

	let {
		open,
		model,
		threads,
		me,
		ops,
		drafts,
		pages,
		onclose,
		ongo,
		at = null,
		failed = null
	}: {
		open: boolean;
		/** The page shown: where the threads stand is read from it. */
		model: PageModel | null;
		/** Every thread of the page, in the answer's order, resolved ones included. */
		threads: ThreadView[];
		me: string | null;
		ops: CommentOps | null;
		/** What was typed and not sent, by field; the page's. */
		drafts: Map<string, string>;
		/** The tree's pages, for the title a page block reads. */
		pages: MentionPage[] | undefined;
		onclose: () => void;
		/** A thread's place asked for; the panel has closed first. */
		ongo: (at: PlacedThread['at'], thread: ThreadView) => void;
		/** The thread to show as the panel opens: its tab, its entry scrolled into view and flashed. */
		at?: string | null;
		/** The page's threads could not be read and none are on hand: the panel says so, with *Retry*, which asks them
		 * again (`retry`) and stands disabled while that runs (`retrying`). Null: they were read, or are being. */
		failed?: { retry: () => void; retrying: boolean } | null;
	} = $props();

	type Tab = 'open' | 'resolved';

	/** The tab shown; *Open* at every opening. */
	let tab = $state<Tab>('open');
	/** The comment being edited, one at a time; null: none. */
	let editing = $state<string | null>(null);
	/** When the stamps are read against: the moment the panel opened. */
	let now = $state(new Date());
	/** The page's blocks, read at the opening and again at each change while the panel is open. */
	let blocks = $state.raw<BlockView[]>([]);
	/** The tabs' buttons: the current one takes the focus as the panel opens. */
	const tabButtons: Partial<Record<Tab, HTMLButtonElement>> = {};
	/** *Retry*, which takes the focus in place of the tabs when the threads could not be read. */
	let retryButton = $state<HTMLButtonElement | undefined>();
	/** The threads on screen, by id. */
	const boxes: Record<string, CommentThread | undefined> = {};

	/** The thread to show once the panel stands open; null: none. */
	let showAt: string | null = null;

	// Each opening shows *Open*, or the tab of the thread it opens at, the stamps against that moment, and no edit under
	// way (its draft is kept).
	let wasOpen = false;
	$effect.pre(() => {
		const opened = open;
		if (opened === wasOpen) return;
		wasOpen = opened;
		if (!opened) return;
		const asked = untrack(() => at);
		const thread = asked === null ? undefined : untrack(() => threads.find((one) => one.id === asked));
		tab = thread !== undefined && thread.resolved !== null ? 'resolved' : 'open';
		showAt = thread === undefined ? null : thread.id;
		editing = null;
		now = new Date();
	});

	/** The panel stands open: the thread it opened at scrolls into view and flashes, past the focus its tab took. */
	function onOpened(opened: boolean): void {
		const id = showAt;
		showAt = null;
		if (!opened || id === null) return;
		const box = document.querySelector(`.comments-panel [data-thread="${CSS.escape(id)}"]`)?.closest<HTMLElement>('.cm-entry');
		if (box === null || box === undefined) return;
		box.scrollIntoView({ block: 'center' });
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (!reduced) box.animate(FLASH_KEYFRAMES, { duration: FLASH_MS, easing: 'ease-out' });
	}

	// The places follow the page while the panel stands open; the watch is taken back on close.
	$effect(() => {
		const page = model;
		if (!open || page === null) return;
		blocks = page.blocks();
		return page.observe(() => {
			blocks = page.blocks();
		});
	});

	/** `text` as a thread keeps its quote (`folded_quote` on the server): every run of whitespace and control characters
	 * one space, the first 120 characters. Two texts that read alike here are the same words: a long selection, or one
	 * with a line break in it, has not changed because its quote is shorter. */
	function asQuote(text: string): string {
		const folded = text.replace(/\u200b/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
		return [...folded].slice(0, 120).join('').trimEnd();
	}

	/** The words each thread's marks cover now, by thread, in page order: the pieces of a mark in one text (a block's,
	 * or a cell's of its table) joined as they stand, the texts (a mark a split carried into the next block) joined by
	 * a space. */
	function markedWords(views: readonly BlockView[]): Map<string, string> {
		const out = new Map<string, string>();
		const read = (html: string): void => {
			if (!html.includes('data-comment')) return;
			const box = document.createElement('template');
			box.innerHTML = html;
			const here = new Map<string, string>();
			for (const mark of box.content.querySelectorAll<HTMLElement>('span[data-comment]')) {
				const thread = mark.dataset.comment ?? '';
				// a piece inside another piece of the same mark is read with it
				const outer = mark.parentElement?.closest(`span[data-comment="${CSS.escape(thread)}"]`) ?? null;
				if (outer !== null) continue;
				here.set(thread, (here.get(thread) ?? '') + htmlToText(mark.innerHTML));
			}
			for (const [thread, words] of here) {
				const before = out.get(thread);
				out.set(thread, before === undefined ? words : `${before} ${words}`);
			}
		};
		for (const view of views) {
			read(view.html ?? '');
			for (const row of view.table?.rows ?? []) for (const cell of row.cells) read(cell.html);
		}
		return out;
	}

	const placed = $derived(placeThreads(blocks, threads));
	const marked = $derived(markedWords(blocks));
	const byBlock = $derived(new Map(blocks.map((block) => [block.id, block])));
	const openPlaced = $derived(placed.filter((one) => one.thread.resolved === null));
	const resolvedPlaced = $derived(placed.filter((one) => one.thread.resolved !== null));
	const listed = $derived(tab === 'open' ? openPlaced : resolvedPlaced);
	const standing = $derived(listed.filter((one) => one.at.kind !== 'gone'));
	const gone = $derived(listed.filter((one) => one.at.kind === 'gone'));

	const commentKey = shortcutLabel('Ctrl+Shift+M', isApplePlatform());

	/** The anchor: the ⋯ button, looked up at each call. */
	const anchor = {
		getBoundingClientRect: (): DOMRectReadOnly =>
			document.querySelector('[data-page-more]')?.getBoundingClientRect() ?? new DOMRect()
	};

	function show(next: Tab): void {
		if (next === tab) return;
		tab = next;
		editing = null;
	}

	/** *Go to*: the panel closes, then the host shows the place. */
	function go(entry: PlacedThread): void {
		onclose();
		ongo(entry.at, entry.thread);
	}

	/** Escape, before the page and the block hear it: a field's list of members closes, else an edit under way is
	 * cancelled, else the panel closes. A composition's Escape is the IME's. */
	function onEscape(event: KeyboardEvent): void {
		if (!open || event.key !== 'Escape') return;
		if (event.isComposing || event.keyCode === 229) return;
		const closed = closeMentionList();
		event.preventDefault();
		event.stopPropagation();
		if (closed) return;
		const id = editing;
		if (id === null) {
			onclose();
			return;
		}
		const thread = threads.find((one) => one.comments.some((comment) => comment.id === id));
		const box = thread === undefined ? undefined : boxes[thread.id];
		if (box !== undefined) {
			box.cancelEdit();
			return;
		}
		drafts.delete(`edit:${id}`);
		editing = null;
		void tick().then(() => tabButtons[tab]?.focus());
	}
</script>

<svelte:window onkeydowncapture={onEscape} />

{#snippet where(entry: PlacedThread)}
	{@const at = entry.at}
	{@const quote = entry.thread.quote}
	{#if at.kind === 'gone'}
		{#if quote !== null}<p class="cm-quote">{quote}</p>{/if}
	{:else}
		<button type="button" class="cm-where" title={m.comments_go_to()} onclick={() => go(entry)}>
			{#if at.kind === 'page'}
				<FileText size={14} /><span>{m.comments_where_page()}</span>
			{:else if quote === null}
				{@const view = byBlock.get(at.blockId)}
				<MessageSquare size={14} /><span>{view === undefined ? '' : blockLabel(view, pages)}</span>
			{:else}
				{@const words = (marked.get(entry.thread.id) ?? '').trim()}
				<Highlighter size={14} /><span>“{words === '' ? quote : words}”</span>
			{/if}
		</button>
		{#if at.kind === 'block' && quote !== null}
			{@const words = (marked.get(entry.thread.id) ?? '').trim()}
			{#if words !== '' && asQuote(words) !== asQuote(quote)}<p class="cm-was">{m.comments_quote_was({ quote })}</p>{/if}
		{/if}
	{/if}
{/snippet}

{#snippet entryOf(entry: PlacedThread)}
	<div class="cm-entry">
		{@render where(entry)}
		<CommentThread
			bind:this={boxes[entry.thread.id]}
			bind:editing
			thread={entry.thread}
			{me}
			{ops}
			{drafts}
			{now}
			live={open}
		/>
	</div>
{/snippet}

<!-- The open state is the host's alone: a getter binding, so the kit's own close never leaves the prop overridden
     here and the next opening opens it again. -->
<Popover bind:open={() => open, () => {}} onOpenChange={(next) => !next && onclose()} onOpenChangeComplete={onOpened}>
	{#if open}
		<PopoverContent
			class="comments-panel"
			{anchor}
			side="bottom"
			align="end"
			sideOffset={4}
			finalFocus="none"
			initialFocus={() => (failed === null ? tabButtons[tab] : retryButton) ?? null}
			aria-label={m.comments_title()}
		>
			{#if failed !== null}
				<p role="alert" class="cm-empty">{m.comments_load_failed()}</p>
				<button
					bind:this={retryButton}
					type="button"
					class="cm-b cm-primary cm-retry"
					disabled={failed.retrying}
					onclick={failed.retry}
				>
					{m.comments_retry()}
				</button>
			{:else}
				<div class="cm-tabs">
					<button
						bind:this={tabButtons.open}
						type="button"
						class="cm-tab"
						aria-pressed={tab === 'open'}
						onclick={() => show('open')}
					>
						{m.comments_tab_open({ count: openPlaced.length })}
					</button>
					<button
						bind:this={tabButtons.resolved}
						type="button"
						class="cm-tab"
						aria-pressed={tab === 'resolved'}
						onclick={() => show('resolved')}
					>
						{m.comments_tab_resolved({ count: resolvedPlaced.length })}
					</button>
				</div>
				{#each standing as entry (entry.thread.id)}
					{@render entryOf(entry)}
				{/each}
				{#if gone.length > 0}
					<p class="cm-gone">{m.comments_gone()}</p>
					{#each gone as entry (entry.thread.id)}
						{@render entryOf(entry)}
					{/each}
				{/if}
				{#if listed.length === 0}
					<p class="cm-empty">
						{tab === 'open' ? m.comments_none_open({ key: commentKey }) : m.comments_none_resolved()}
					</p>
				{/if}
			{/if}
		</PopoverContent>
	{/if}
</Popover>

<style>
	/* offidia's comments.css: `.comments-pop`'s box, wider and taller. It scrolls as a whole, so no row of it may
	   shrink. The content is the kit's element, reached globally under its own class. */
	:global(.comments-panel[data-slot='popover-content']) {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 390px;
		max-width: calc(100vw - 16px);
		max-height: min(560px, 75vh);
		overflow-y: auto;
		box-sizing: border-box;
		padding: 10px;
		background: var(--bg);
		color: var(--fg);
		box-shadow: var(--shadow);
		border-radius: 8px;
		font-family: var(--font);
		font-size: 14px;
	}

	:global(.comments-panel[data-slot='popover-content'] > *) {
		flex: none;
	}

	/* offidia's `.cm-tabs`, `.cm-tab`, `.cm-entry`, `.cm-where`, `.cm-empty`. */
	.cm-tabs {
		display: flex;
		gap: 4px;
		padding-bottom: 6px;
		border-bottom: 1px solid var(--line);
	}

	.cm-tab {
		padding: 4px 10px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.cm-tab:hover {
		background: var(--hover);
	}

	.cm-tab[aria-pressed='true'] {
		background: var(--hover);
		color: var(--fg);
		font-weight: 600;
	}

	.cm-entry {
		padding: 0 2px 10px;
		border-bottom: 1px solid var(--line);
	}

	.cm-entry:last-child {
		border-bottom: 0;
	}

	.cm-where {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		margin: 0 0 4px -6px;
		padding: 3px 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 12px;
		text-align: left;
		cursor: pointer;
	}

	.cm-where span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.cm-where :global(svg) {
		flex: none;
	}

	.cm-where:hover {
		background: var(--hover);
		color: var(--fg);
	}

	/* The quote of a thread whose text was deleted, as the thread's own quote reads. */
	.cm-quote {
		margin: 0 0 8px;
		padding-left: 8px;
		border-left: 3px solid rgba(255, 196, 0, 0.85);
		color: var(--muted);
		font-size: 13px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* The words a thread was made on, under the words its mark covers now. */
	.cm-was {
		margin: -2px 0 6px;
		color: var(--faint);
		font-size: 12px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.cm-gone {
		margin: 4px 0 0;
		color: var(--faint);
		font-size: 12px;
		font-weight: 600;
	}

	.cm-empty {
		margin: 0;
		padding: 14px 6px;
		color: var(--faint);
		line-height: 1.5;
	}

	.cm-retry {
		align-self: flex-start;
	}
</style>
