<!--
	@component
	One comment thread (D-035), wherever it shows: its comments, each with who wrote it and when; *Resolve* or *Reopen*
	on the first; *Edit* and *Delete* on one's own, deleting after a confirm, since nothing brings a comment back; who
	resolved it; and the reply field while it stands open. An address in a comment is a link that opens in a new tab,
	and a member it names shows by the name they have now; the text is never read as HTML. Without writes (a page in the trash) it is read only. A refused resolve, reopen or
	delete says so under the thread, or in a toast once its place has closed.
-->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { versionStamp } from '#lib/history/history';
	import { toast } from '#lib/ui/toast.svelte';
	import CommentCompose from './CommentCompose.svelte';
	import { bodyParts, toText } from './comment-mentions';
	import type { CommentOps, CommentResult, CommentView, ThreadView } from './comments';

	let {
		thread,
		me,
		ops,
		drafts,
		now,
		quote = false,
		editing = $bindable(),
		live = true,
		ondone
	}: {
		thread: ThreadView;
		me: string | null;
		ops: CommentOps | null;
		drafts: Map<string, string>;
		/** What the stamps are read against. */
		now: Date;
		/** The thread's quote above its comments. */
		quote?: boolean;
		/** The comment being edited, one at a time in one place; bindable. */
		editing: string | null;
		live?: boolean;
		/** One's own resolve, or the delete of its last comment, took this open thread away. */
		ondone?: () => void;
	} = $props();

	/** The line under the thread saying a resolve, reopen or delete was refused; null: none. */
	let error = $state<string | null>(null);
	let replyField = $state<CommentCompose | undefined>();
	let editField = $state<CommentCompose | undefined>();

	/** The members a field may name; none without writes. */
	const people = $derived.by(() => {
		const writes = ops;
		return writes === null ? undefined : () => writes.people();
	});

	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});

	/** The reply field takes the focus; false when the thread has none. */
	export function focusReply(): boolean {
		const field = replyField;
		if (field === undefined) return false;
		field.focus();
		return true;
	}

	/** The edit under way given up, its draft with it; the reply field takes the focus. */
	export function cancelEdit(): void {
		dropEdit();
		void tick().then(() => focusReply());
	}

	/** The edit under way given up, its draft with it; the focus left alone. */
	function dropEdit(): void {
		const id = editing;
		if (id === null) return;
		drafts.delete(`edit:${id}`);
		editing = null;
	}

	/** A write, or a refusal when this thread has none (it never offers one then). */
	function withOps(run: (writes: CommentOps) => Promise<CommentResult>): Promise<CommentResult> {
		const writes = ops;
		if (writes === null) return Promise.resolve({ ok: false, reason: 'gone' });
		return run(writes);
	}

	async function startEdit(comment: CommentView): Promise<void> {
		dropEdit();
		editing = comment.id;
		await tick();
		editField?.focus();
	}

	/** A resolve, reopen or delete: refused, the thread says so, or a toast once its place has closed; done, the
	 * `ondone` handed when it began, when it took this open thread away: by then the answer may have taken the thread
	 * off the screen, so whether its place still stands is the host's to tell. */
	async function act(run: () => Promise<CommentResult>, done: boolean): Promise<void> {
		error = null;
		const report = ondone;
		const result = await run();
		if (!result.ok) {
			if (!destroyed && live) error = m.comments_failed_action();
			else toast(m.comments_failed_action());
			return;
		}
		if (done) report?.();
	}

	function resolve(): void {
		void act(() => withOps((writes) => writes.setResolved(thread.id, true)), true);
	}

	function reopen(): void {
		void act(() => withOps((writes) => writes.setResolved(thread.id, false)), false);
	}

	function remove(comment: CommentView): void {
		if (!confirm(m.comments_delete_confirm())) return;
		const takesThread = thread.resolved === null && thread.comments.length === 1;
		void act(() => withOps((writes) => writes.remove(comment.id)), takesThread);
	}
</script>

{#snippet body(one: CommentView)}{#each bodyParts(one.body, one.mentions) as part, i (i)}{#if part.href !== undefined}<a href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a>{:else if part.person !== undefined}<span class="cm-person" class:cm-me={part.person === me}>{part.text}</span>{:else}{part.text}{/if}{/each}{/snippet}

{#snippet comment(one: CommentView, first: boolean)}
	<div class="cm-c" data-comment={one.id}>
		<div class="cm-meta">
			<span class="cm-author">{one.author}</span>
			<span>{versionStamp(one.createdAt, now, getLocale())}{#if one.editedAt !== null} · {m.comments_edited()}{/if}</span>
			<span class="cm-acts">
				{#if ops !== null && me !== null && one.authorId === me && editing !== one.id}
					<button type="button" class="cm-b cm-own" onclick={() => void startEdit(one)}>{m.comments_edit()}</button>
					<button type="button" class="cm-b cm-own cm-del" onclick={() => remove(one)}>{m.comments_delete()}</button>
				{/if}
				{#if first && ops !== null}
					{#if thread.resolved === null}
						<button type="button" class="cm-b" onclick={resolve}>{m.comments_resolve()}</button>
					{:else}
						<button type="button" class="cm-b" onclick={reopen}>{m.comments_reopen()}</button>
					{/if}
				{/if}
			</span>
		</div>
		{#if editing === one.id}
			<CommentCompose
				bind:this={editField}
				name={`edit:${one.id}`}
				placeholder={m.comments_edit()}
				{drafts}
				{live}
				{people}
				send={(text) => withOps((writes) => writes.setBody(one.id, text))}
				onsent={() => {
					if (editing === one.id) editing = null;
				}}
				edit={{ initial: toText(one.body, one.mentions), oncancel: dropEdit }}
			/>
		{:else}
			<div class="cm-text">{@render body(one)}</div>
		{/if}
	</div>
{/snippet}

<div class="cm-thread" data-thread={thread.id}>
	{#if quote && thread.quote !== null}<p class="cm-quote">{thread.quote}</p>{/if}
	{#each thread.comments as one, i (one.id)}
		{@render comment(one, i === 0)}
	{/each}
	{#if thread.resolved !== null}
		<p class="cm-resolved">
			{m.comments_resolved_by({ name: thread.resolved.by, time: versionStamp(thread.resolved.at, now, getLocale()) })}
		</p>
	{/if}
	{#if error !== null}<p role="alert" class="cm-error">{error}</p>{/if}
	{#if thread.resolved === null && ops !== null}
		<CommentCompose
			bind:this={replyField}
			name={`thread:${thread.id}`}
			placeholder={m.comments_reply()}
			{drafts}
			{live}
			{people}
			reply
			send={(text) => withOps((writes) => writes.reply(thread.id, text))}
		/>
	{/if}
</div>

<style>
	.cm-thread {
		display: flex;
		flex-direction: column;
		gap: 6px;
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

	/* A member the comment names, by the name they have now; the reader's own name on a light accent ground. */
	.cm-person {
		color: var(--accent);
		font-weight: 500;
	}

	.cm-person.cm-me {
		background: color-mix(in srgb, var(--accent) 14%, transparent);
		border-radius: 3px;
		padding: 0 2px;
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
</style>
