<!--
	@component
	A block's comments (D-035), at the block: every open thread, the oldest first, each with its reply field; a field
	for a new thread when none is open; the resolved ones behind *Show resolved (N)*, each with who resolved it and
	*Reopen*. A thread shows as it does everywhere (`CommentThread.svelte`); a thread about a selected text shows the
	words it was made on above its comments.

	Opened at a thread's words (a click on them), it shows that thread alone, under the words, and leaves the focus
	in the text: a click into its reply field takes it, and Escape from there gives the caret back to the words. Opened
	at a thread from the Inbox, it shows it alone as well, at its words or its block, with its reply field focused.

	Opened on selected words, it is one field for a new thread on them, under them, focused; made, it shows the thread
	with its reply field focused. A refused send keeps the text, as every field's.

	A field's text is kept by the page until it is sent (`drafts`), so closing the popover loses nothing; a send the
	server refuses keeps the text in its field and says why under it, or in a toast once the popover has closed.
	Without writes (a page in the trash) the threads are read only.

	The popover stands without a trigger, at an anchor, its open state the host's alone (as `RenamePopover`). Escape
	answers here, before anything else hears it: the caret is still in a block, which would take the key and select
	itself. It closes a field's list of members, else cancels an edit under way, else closes and the host gives the
	caret back.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { SdkAnchor } from '#lib/ui/menu';
	import { noteBadgePress } from './CommentBadge.svelte';
	import { closeMentionList } from './comment-mentions';
	import CommentCompose from './CommentCompose.svelte';
	import CommentThread from './CommentThread.svelte';
	import type { CommentOps, CommentResult, TextCommentResult, ThreadView } from './comments';

	let {
		target,
		threads,
		me,
		ops,
		drafts,
		onclose
	}: {
		/** The block whose comments stand open and where; null: closed. `thread`: opened at that thread's words,
		 * shown alone, under them, the focus left in the text — unless `focus`, which puts it in the thread's reply
		 * field once it shows. `text`: a new thread on selected words, the one field sending through it, no thread
		 * listed. */
		target: {
			blockId: string;
			anchor: SdkAnchor;
			thread?: string;
			focus?: boolean;
			text?: (body: string) => Promise<TextCommentResult>;
		} | null;
		/** The block's threads, the oldest first, resolved ones included; at the words, that one thread. */
		threads: readonly ThreadView[];
		me: string | null;
		ops: CommentOps | null;
		/** What was typed and not sent, by field: `thread:<id>`, `block:<id>`, `edit:<comment id>`, and `text` for a new
		 * thread on selected words; the page's. */
		drafts: Map<string, string>;
		/** `key`: Escape, or one's own last resolve or delete; `away`: a press elsewhere or the focus leaving. */
		onclose: (how: 'key' | 'away') => void;
	} = $props();

	/** Marks this popover's content, so its fields are found under it alone. */
	const uid = $props.id();

	/** The last target opened: the content keeps its anchor while it closes, after the host let the target go. */
	let last: NonNullable<typeof target> | null = null;
	const shown = $derived.by(() => {
		if (target !== null) last = target;
		return last;
	});

	const openThreads = $derived(threads.filter((thread) => thread.resolved === null));
	const resolvedThreads = $derived(threads.filter((thread) => thread.resolved !== null));

	/** Whether the resolved threads show; hidden again at every open. */
	let showResolved = $state(false);
	/** The comment being edited, one at a time; null: none. */
	let editing = $state<string | null>(null);
	/** Set by one's own first comment on a block: the new thread's reply field takes the focus once it shows. */
	let focusNewThread = $state(false);
	/** Set by one's own comment on selected words: that thread's reply field takes the focus once it shows. */
	let focusThread = $state<string | null>(null);
	/** The threads on screen, by id. */
	const boxes: Record<string, CommentThread | undefined> = {};

	/** When the stamps are read against: the moment the popover opened. */
	let now = $state(new Date());

	// Each open shows the resolved threads hidden and the stamps against the moment it opened; another block leaves
	// the edit of the one before.
	let openFor: string | null = null;
	/** Counts the opens, closes and moves to another block: a resolve or delete that ends after one closes nothing. */
	let opening = $state(0);
	$effect.pre(() => {
		const id = target?.blockId ?? null;
		if (id === openFor) return;
		const was = openFor;
		openFor = id;
		opening += 1;
		if (id === null) return;
		showResolved = false;
		now = new Date();
		if (was !== null && was !== id) editing = null;
	});

	// One's own first comment on a block: once its thread shows, its reply field has the focus.
	$effect(() => {
		if (!focusNewThread) return;
		const newest = openThreads[openThreads.length - 1];
		if (newest === undefined) return;
		focusNewThread = false;
		void tick().then(() => boxes[newest.id]?.focusReply());
	});

	// Opened at a thread to answer it: it takes the focus as one's own comment on selected words does, below.
	$effect.pre(() => {
		const held = target;
		if (held === null || held.focus !== true || held.thread === undefined) return;
		focusThread = held.thread;
	});

	// One's own comment on selected words: once its thread shows here, its reply field has the focus.
	$effect(() => {
		const id = focusThread;
		if (id === null || !threads.some((thread) => thread.id === id)) return;
		focusThread = null;
		void tick().then(() => boxes[id]?.focusReply());
	});

	/** The popover's content, or null while it is not in the document. */
	function content(): HTMLElement | null {
		return document.querySelector<HTMLElement>(`[data-cm="${CSS.escape(uid)}"]`);
	}

	/** The first field of the popover: where the focus goes as it opens. */
	function firstField(): HTMLElement | null {
		return content()?.querySelector<HTMLElement>('textarea.cm-input') ?? null;
	}

	/** The members a field may name; none without writes. */
	const people = $derived.by(() => {
		const writes = ops;
		return writes === null ? undefined : () => writes.people();
	});

	/** A write, or a refusal when this popover has none (it never offers one then). */
	function withOps(run: (writes: CommentOps) => Promise<CommentResult>): Promise<CommentResult> {
		const writes = ops;
		if (writes === null) return Promise.resolve({ ok: false, reason: 'gone' });
		return run(writes);
	}

	/** The new thread on selected words, through the host's `send`; made, its reply field takes the focus once the
	 * host shows it. */
	function sendText(send: (body: string) => Promise<TextCommentResult>): (body: string) => Promise<TextCommentResult> {
		return async (body) => {
			const result = await send(body);
			if (result.ok) focusThread = result.thread;
			return result;
		};
	}

	/** What runs once one's own resolve or delete took `thread` away, begun while the popover stands as it does now:
	 * it closes with the key when it still stands so and no other open thread of the block is left; at the words,
	 * always. */
	function doneFor(thread: ThreadView, at: number): () => void {
		return () => {
			if (at !== opening || target === null) return;
			if (!openThreads.some((one) => one.id !== thread.id)) onclose('key');
		};
	}

	/** Escape, before the page and the block hear it: a field's list of members closes, else an edit under way is
	 * cancelled, else the popover closes. A composition's Escape is the IME's. */
	function onEscape(event: KeyboardEvent): void {
		if (target === null || event.key !== 'Escape') return;
		if (event.isComposing || event.keyCode === 229) return;
		const closed = closeMentionList();
		event.preventDefault();
		event.stopPropagation();
		if (closed) return;
		const id = editing;
		if (id === null) {
			onclose('key');
			return;
		}
		const thread = threads.find((one) => one.comments.some((comment) => comment.id === id));
		const box = thread === undefined ? undefined : boxes[thread.id];
		if (box !== undefined) {
			box.cancelEdit();
		} else {
			drafts.delete(`edit:${id}`);
			editing = null;
		}
		const hasReply = thread !== undefined && thread.resolved === null && ops !== null;
		if (!hasReply) void tick().then(() => firstField()?.focus());
	}

	/** The kit's own close: a press elsewhere or the focus leaving. A press on this block's own badge is told to the
	 * badge, whose click then opens nothing. */
	function onOpenChange(next: boolean, reason: string, event: Event | undefined): void {
		const held = target;
		if (next || held === null) return;
		if (reason === 'outside-press' && event?.target instanceof Element) {
			const row = event.target.closest('.cm-badge')?.closest('.blk[data-id]');
			if (row?.getAttribute('data-id') === held.blockId) noteBadgePress(held.blockId);
		}
		onclose(reason === 'escape-key' ? 'key' : 'away');
	}
</script>

<svelte:window onkeydowncapture={onEscape} />

{#snippet threadBox(thread: ThreadView, atWords: boolean)}
	<CommentThread
		bind:this={boxes[thread.id]}
		bind:editing
		{thread}
		{me}
		{ops}
		{drafts}
		{now}
		quote={!atWords}
		live={target !== null}
		ondone={doneFor(thread, opening)}
	/>
{/snippet}

<!-- The open state is the host's alone: a getter binding, so the kit's own close never leaves the prop overridden
     here and the next target opens it again. -->
<Popover
	bind:open={() => target !== null, () => {}}
	onOpenChange={(next, details) => onOpenChange(next, details.reason, details.event)}
>
	{#if shown !== null}
		{@const blockId = shown.blockId}
		{@const atWords = shown.thread !== undefined}
		<PopoverContent
			class="comments-pop"
			anchor={shown.anchor}
			side="bottom"
			align={atWords || shown.text !== undefined ? 'start' : 'end'}
			sideOffset={4}
			finalFocus="none"
			initialFocus={ops === null || atWords ? 'none' : firstField}
			aria-label={m.comments_title()}
			data-cm={uid}
		>
			<!-- Another block is another set of fields: a send under way for the one before answers in a toast. -->
			{#key blockId}
				{#if shown.text !== undefined}
					{@const send = sendText(shown.text)}
					{#if ops !== null}
						<CommentCompose name="text" placeholder={m.comments_add()} {drafts} {send} {people} live={target !== null} />
					{/if}
				{:else if atWords}
					{#each threads as thread (thread.id)}
						{@render threadBox(thread, true)}
					{/each}
				{:else}
					{#each openThreads as thread (thread.id)}
						{@render threadBox(thread, false)}
					{:else}
						{#if ops !== null}
							<CommentCompose
								name={`block:${blockId}`}
								placeholder={m.comments_add()}
								{drafts}
								{people}
								live={target !== null}
								send={(body) => withOps((writes) => writes.create(blockId, body))}
								onsent={() => (focusNewThread = true)}
							/>
						{/if}
					{/each}
					{#if resolvedThreads.length > 0}
						{#if openThreads.length === 0 && ops === null}
							{#each resolvedThreads as thread (thread.id)}
								{@render threadBox(thread, false)}
							{/each}
						{:else}
							<button type="button" class="cm-b cm-toggle" onclick={() => (showResolved = !showResolved)}>
								{showResolved ? m.comments_hide_resolved() : m.comments_show_resolved({ count: resolvedThreads.length })}
							</button>
							{#if showResolved}
								{#each resolvedThreads as thread (thread.id)}
									{@render threadBox(thread, false)}
								{/each}
							{/if}
						{/if}
					{/if}
				{/if}
			{/key}
		</PopoverContent>
	{/if}
</Popover>

<style>
	/* offidia's comments.css: the box. It scrolls as a whole, so no row of it may shrink: a long discussion would
	   squeeze its rows instead. The content is the kit's element, reached globally under its own class. */
	:global(.comments-pop[data-slot='popover-content']) {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 340px;
		max-width: calc(100vw - 16px);
		max-height: min(420px, 60vh);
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

	:global(.comments-pop[data-slot='popover-content'] > *) {
		flex: none;
	}

	/* Threads one under another, a line between them. */
	:global(.comments-pop .cm-thread ~ .cm-thread) {
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}

	.cm-toggle {
		align-self: flex-start;
	}
</style>
