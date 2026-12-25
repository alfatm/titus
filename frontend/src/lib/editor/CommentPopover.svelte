<!--
	@component
	A block's comments (D-035), at the block: every open thread, the oldest first, each with its reply field; a field
	for a new thread when none is open; the resolved ones behind *Show resolved (N)*, each with who resolved it and
	*Reopen*. Every member resolves and reopens; only a comment's author edits or deletes it, and deleting asks first,
	since nothing brings a comment back. An address in a comment is a link that opens in a new tab; the text is never
	read as HTML. A thread about a selected text shows the words it was made on above its comments.

	Opened at a thread's words (a click on them), it shows that thread alone, under the words, and leaves the focus
	in the text: a click into its reply field takes it, and Escape from there gives the caret back to the words.

	Opened on selected words, it is one field for a new thread on them, under them, focused; made, it shows the thread
	with its reply field focused. A refused send keeps the text, as every field's.

	A field's text is kept by the editor until it is sent (`drafts`), so closing the popover loses nothing; a send the
	server refuses keeps the text in its field and says why under it, or in a toast once the popover has closed.
	Without writes (a page in the trash) the threads are read only.

	The popover stands without a trigger, at an anchor, its open state the host's alone (as `RenamePopover`). Escape
	answers here, before anything else hears it: the caret is still in a block, which would take the key and select
	itself. It cancels an edit under way, else closes and the host gives the caret back.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { versionStamp } from '#lib/history/history';
	import type { SdkAnchor } from '#lib/ui/menu';
	import { toast } from '#lib/ui/toast.svelte';
	import { noteBadgePress } from './CommentBadge.svelte';
	import CommentInput from './CommentInput.svelte';
	import { linkParts } from './comments';
	import type { CommentOps, CommentResult, CommentView, TextCommentResult, ThreadView } from './comments';

	let {
		target,
		threads,
		me,
		ops,
		drafts,
		onclose
	}: {
		/** The block whose comments stand open and where; null: closed. `thread`: opened at that thread's words,
		 * shown alone, under them, the focus left in the text. `text`: a new thread on selected words, the one field
		 * sending through it, no thread listed. */
		target: {
			blockId: string;
			anchor: SdkAnchor;
			thread?: string;
			text?: (body: string) => Promise<TextCommentResult>;
		} | null;
		/** The block's threads, the oldest first, resolved ones included; at the words, that one thread. */
		threads: readonly ThreadView[];
		me: string | null;
		ops: CommentOps | null;
		/** What was typed and not sent, by field: `thread:<id>`, `block:<id>`, `edit:<comment id>`, and `text` for a new
		 * thread on selected words, one for the page. */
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
	/** The fields' text, as typed; a field not typed in yet reads its draft. */
	let texts = $state<Record<string, string>>({});
	/** The fields whose send is under way. */
	let sending = $state<Record<string, boolean>>({});
	/** The line under a field (by its key) or a thread (`act:<id>`) saying what was refused. */
	let errors = $state<Record<string, string>>({});
	/** Set by one's own first comment on a block: the new thread's reply field takes the focus once it shows. */
	let focusNewThread = $state(false);
	/** Set by one's own comment on selected words: that thread's reply field takes the focus once it shows. */
	let focusThread = $state<string | null>(null);
	/** The fields on screen, by key. */
	const inputs: Record<string, CommentInput | undefined> = {};

	/** When the stamps are read against: the moment the popover opened. */
	let now = $state(new Date());

	// Each open shows the resolved threads hidden and the stamps against the moment it opened; another block leaves
	// the edit of the one before.
	let openFor: string | null = null;
	$effect.pre(() => {
		const id = target?.blockId ?? null;
		if (id === openFor) return;
		const was = openFor;
		openFor = id;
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
		inputs[`thread:${newest.id}`]?.focus();
	});

	// One's own comment on selected words: once its thread shows here, its reply field has the focus.
	$effect(() => {
		const id = focusThread;
		if (id === null || !threads.some((thread) => thread.id === id)) return;
		const input = inputs[`thread:${id}`];
		if (input === undefined) return;
		focusThread = null;
		input.focus();
	});

	/** The popover's content, or null while it is not in the document. */
	function content(): HTMLElement | null {
		return document.querySelector<HTMLElement>(`[data-cm="${CSS.escape(uid)}"]`);
	}

	/** The first field of the popover: where the focus goes as it opens. */
	function firstField(): HTMLElement | null {
		return content()?.querySelector<HTMLElement>('textarea.cm-input') ?? null;
	}

	function textOf(key: string): string {
		return texts[key] ?? drafts.get(key) ?? '';
	}

	/** A keystroke in a field: its text kept as the draft, its refusal line taken down. */
	function typed(key: string, value: string): void {
		texts[key] = value;
		if (value === '') drafts.delete(key);
		else drafts.set(key, value);
		delete errors[key];
	}

	/** The words for a refused send. */
	function refusedWords(reason: 'gone' | 'invalid' | 'failed' | 'changed'): string {
		if (reason === 'gone') return m.comments_failed_gone();
		if (reason === 'invalid') return m.comments_failed_invalid();
		if (reason === 'changed') return m.comments_failed_changed();
		return m.comments_failed_send();
	}

	/** A write, or a refusal when this popover has none (it never offers one then). */
	function withOps(run: (writes: CommentOps) => Promise<CommentResult>): Promise<CommentResult> {
		const writes = ops;
		if (writes === null) return Promise.resolve({ ok: false, reason: 'gone' });
		return run(writes);
	}

	/** Send field `key`'s text through `run`: nothing for an empty text or while a send is under way; sent, the field
	 * empties and its draft goes; refused, the text stays and the refusal is said under the field, or in a toast once
	 * the popover has closed. Answers whether it was sent. */
	async function submit(key: string, run: (body: string) => Promise<CommentResult | TextCommentResult>): Promise<boolean> {
		if (sending[key] === true) return false;
		const body = textOf(key).trim();
		if (body === '') return false;
		delete errors[key];
		const heldBlock = target?.blockId ?? null;
		sending[key] = true;
		const result = await run(body);
		sending[key] = false;
		if (result.ok) {
			drafts.delete(key);
			texts[key] = '';
			return true;
		}
		const words = refusedWords(result.reason);
		if (target === null || target.blockId !== heldBlock) toast(words);
		else errors[key] = words;
		return false;
	}

	async function sendNew(blockId: string): Promise<void> {
		const sent = await submit(`block:${blockId}`, (body) => withOps((writes) => writes.create(blockId, body)));
		if (sent) focusNewThread = true;
	}

	/** The new thread on selected words, through the host's `send`; made, its reply field takes the focus once the
	 * host shows it. */
	async function sendText(send: (body: string) => Promise<TextCommentResult>): Promise<void> {
		let made: string | null = null;
		await submit('text', async (body) => {
			const result = await send(body);
			if (result.ok) made = result.thread;
			return result;
		});
		if (made !== null) focusThread = made;
	}

	async function startEdit(comment: CommentView): Promise<void> {
		if (editing !== null) cancelEdit();
		const key = `edit:${comment.id}`;
		texts[key] = drafts.get(key) ?? comment.body;
		editing = comment.id;
		await tick();
		inputs[key]?.focus();
	}

	/** The edit under way given up: its draft goes. */
	function cancelEdit(): void {
		const id = editing;
		if (id === null) return;
		const key = `edit:${id}`;
		drafts.delete(key);
		delete texts[key];
		delete errors[key];
		editing = null;
	}

	/** *Save*: an empty or unchanged text cancels; else the new text is written and the edit ends once it is. */
	async function saveEdit(comment: CommentView): Promise<void> {
		const key = `edit:${comment.id}`;
		const body = textOf(key).trim();
		if (body === '' || body === comment.body) {
			cancelEdit();
			return;
		}
		const sent = await submit(key, (text) => withOps((writes) => writes.setBody(comment.id, text)));
		if (sent && editing === comment.id) {
			editing = null;
			delete texts[key];
		}
	}

	/** A resolve, reopen or delete on `thread`: refused, the thread says so; done, the popover closes with the key
	 * when it took the block's last open thread away. */
	async function act(thread: ThreadView, run: () => Promise<CommentResult>, closes: boolean): Promise<void> {
		const key = `act:${thread.id}`;
		delete errors[key];
		const heldBlock = target?.blockId ?? null;
		const result = await run();
		const here = target !== null && target.blockId === heldBlock;
		if (!result.ok) {
			if (here) errors[key] = m.comments_failed_action();
			else toast(m.comments_failed_action());
			return;
		}
		if (closes && here) onclose('key');
	}

	function resolve(thread: ThreadView): void {
		const othersOpen = openThreads.some((one) => one.id !== thread.id);
		void act(thread, () => withOps((writes) => writes.setResolved(thread.id, true)), !othersOpen);
	}

	function reopen(thread: ThreadView): void {
		void act(thread, () => withOps((writes) => writes.setResolved(thread.id, false)), false);
	}

	function remove(thread: ThreadView, comment: CommentView): void {
		if (!confirm(m.comments_delete_confirm())) return;
		const takesThread = thread.resolved === null && thread.comments.length === 1;
		const othersOpen = openThreads.some((one) => one.id !== thread.id);
		void act(thread, () => withOps((writes) => writes.remove(comment.id)), takesThread && !othersOpen);
	}

	/** Escape, before the page and the block hear it: an edit under way is cancelled, else the popover closes. A
	 * composition's Escape is the IME's. */
	function onEscape(event: KeyboardEvent): void {
		if (target === null || event.key !== 'Escape') return;
		if (event.isComposing || event.keyCode === 229) return;
		event.preventDefault();
		event.stopPropagation();
		if (editing === null) {
			onclose('key');
			return;
		}
		const thread = threads.find((one) => one.comments.some((comment) => comment.id === editing));
		cancelEdit();
		void tick().then(() => {
			const reply = thread === undefined ? undefined : inputs[`thread:${thread.id}`];
			if (reply !== undefined) reply.focus();
			else firstField()?.focus();
		});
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

{#snippet body(text: string)}{#each linkParts(text) as part, i (i)}{#if part.href !== undefined}<a href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a>{:else}{part.text}{/if}{/each}{/snippet}

{#snippet field(key: string, placeholder: string, send: () => void, reply: boolean)}
	<div class="cm-compose" class:cm-reply={reply}>
		<CommentInput
			bind:this={inputs[key]}
			value={textOf(key)}
			{placeholder}
			label={placeholder}
			readonly={sending[key] === true}
			oninput={(value) => typed(key, value)}
			onsubmit={send}
		/>
		{#if errors[key] !== undefined}<p role="alert" class="cm-error">{errors[key]}</p>{/if}
		<div class="cm-row">
			<button type="button" class="cm-b cm-primary" disabled={sending[key] === true} onclick={send}>{m.comments_send()}</button>
		</div>
	</div>
{/snippet}

{#snippet comment(thread: ThreadView, one: CommentView, first: boolean)}
	<div class="cm-c" data-comment={one.id}>
		<div class="cm-meta">
			<span class="cm-author">{one.author}</span>
			<span>{versionStamp(one.createdAt, now, getLocale())}{#if one.editedAt !== null} · {m.comments_edited()}{/if}</span>
			<span class="cm-acts">
				{#if ops !== null && me !== null && one.authorId === me && editing !== one.id}
					<button type="button" class="cm-b cm-own" onclick={() => void startEdit(one)}>{m.comments_edit()}</button>
					<button type="button" class="cm-b cm-own cm-del" onclick={() => remove(thread, one)}>{m.comments_delete()}</button>
				{/if}
				{#if first && ops !== null}
					{#if thread.resolved === null}
						<button type="button" class="cm-b" onclick={() => resolve(thread)}>{m.comments_resolve()}</button>
					{:else}
						<button type="button" class="cm-b" onclick={() => reopen(thread)}>{m.comments_reopen()}</button>
					{/if}
				{/if}
			</span>
		</div>
		{#if editing === one.id}
			{@const key = `edit:${one.id}`}
			<CommentInput
				bind:this={inputs[key]}
				value={textOf(key)}
				placeholder={m.comments_edit()}
				label={m.comments_edit()}
				readonly={sending[key] === true}
				oninput={(value) => typed(key, value)}
				onsubmit={() => void saveEdit(one)}
			/>
			{#if errors[key] !== undefined}<p role="alert" class="cm-error">{errors[key]}</p>{/if}
			<div class="cm-row">
				<button type="button" class="cm-b" onclick={cancelEdit}>{m.comments_cancel()}</button>
				<button type="button" class="cm-b cm-primary" disabled={sending[key] === true} onclick={() => void saveEdit(one)}>{m.comments_save()}</button>
			</div>
		{:else}
			<div class="cm-text">{@render body(one.body)}</div>
		{/if}
	</div>
{/snippet}

{#snippet threadBox(thread: ThreadView)}
	<div class="cm-thread" data-thread={thread.id}>
		{#if thread.quote !== null && shown?.thread === undefined}<p class="cm-quote">{thread.quote}</p>{/if}
		{#each thread.comments as one, i (one.id)}
			{@render comment(thread, one, i === 0)}
		{/each}
		{#if thread.resolved !== null}
			<p class="cm-resolved">
				{m.comments_resolved_by({ name: thread.resolved.by, time: versionStamp(thread.resolved.at, now, getLocale()) })}
			</p>
		{/if}
		{#if errors[`act:${thread.id}`] !== undefined}<p role="alert" class="cm-error">{errors[`act:${thread.id}`]}</p>{/if}
		{#if thread.resolved === null && ops !== null}
			{@const key = `thread:${thread.id}`}
			{@render field(key, m.comments_reply(), () => void submit(key, (text) => withOps((writes) => writes.reply(thread.id, text))), true)}
		{/if}
	</div>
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
			{#if shown.text !== undefined}
				{@const send = shown.text}
				{#if ops !== null}
					{@render field('text', m.comments_add(), () => void sendText(send), false)}
				{/if}
			{:else if atWords}
				{#each threads as thread (thread.id)}
					{@render threadBox(thread)}
				{/each}
			{:else}
				{#each openThreads as thread (thread.id)}
					{@render threadBox(thread)}
				{:else}
					{#if ops !== null}
						{@render field(`block:${blockId}`, m.comments_add(), () => void sendNew(blockId), false)}
					{/if}
				{/each}
				{#if resolvedThreads.length > 0}
					{#if openThreads.length === 0 && ops === null}
						{#each resolvedThreads as thread (thread.id)}
							{@render threadBox(thread)}
						{/each}
					{:else}
						<button type="button" class="cm-b cm-toggle" onclick={() => (showResolved = !showResolved)}>
							{showResolved ? m.comments_hide_resolved() : m.comments_show_resolved({ count: resolvedThreads.length })}
						</button>
						{#if showResolved}
							{#each resolvedThreads as thread (thread.id)}
								{@render threadBox(thread)}
							{/each}
						{/if}
					{/if}
				{/if}
			{/if}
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

	.cm-thread {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.cm-thread ~ .cm-thread {
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}

	.cm-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 22px;
		font-size: 12px;
		color: var(--faint);
	}

	.cm-author {
		color: var(--fg);
		font-weight: 500;
	}

	.cm-acts {
		display: flex;
		gap: 2px;
		margin-left: auto;
	}

	/* *Edit* and *Delete* show on the comment's hover and while the focus is in it; they stay in the layout, so
	   nothing moves as they show. */
	.cm-own {
		opacity: 0;
	}

	.cm-c:hover .cm-own,
	.cm-c:focus-within .cm-own {
		opacity: 1;
	}

	.cm-text {
		margin: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 14px;
		line-height: 1.5;
	}

	.cm-text a {
		color: var(--accent);
	}

	.cm-row {
		display: flex;
		justify-content: flex-end;
		gap: 6px;
		margin-top: 6px;
	}

	/* A reply's buttons show only while its field is being written in. */
	.cm-reply .cm-row {
		display: none;
	}

	.cm-reply:focus-within .cm-row {
		display: flex;
	}

	.cm-b {
		font: inherit;
		font-size: 12px;
		padding: 3px 8px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.cm-b:hover {
		background: var(--hover);
	}

	.cm-primary {
		background: var(--accent);
		color: #fff;
	}

	.cm-primary:hover {
		background: var(--accent);
	}

	.cm-primary:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.cm-del {
		color: var(--danger);
	}

	.cm-toggle {
		align-self: flex-start;
	}

	/* offidia's comments.css: the words a thread is about, one line, in the yellow of their light. */
	.cm-quote {
		margin: 0;
		padding-left: 8px;
		border-left: 3px solid rgba(255, 196, 0, 0.85);
		color: var(--muted);
		font-size: 13px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.cm-resolved {
		margin: 0;
		font-size: 12px;
		color: var(--ok);
	}

	.cm-error {
		margin: 4px 0 0;
		font-size: 12px;
		color: var(--danger);
	}
</style>
