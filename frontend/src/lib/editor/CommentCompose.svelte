<!--
	@component
	One comment field (D-035) with its refusal line and its buttons: a new thread, a reply, or the edit of one's own
	comment. What is typed is kept in the page's `drafts` under the field's name until it is sent, so a field closed and
	opened again, or the same field shown in another place, holds the same text. A send the server refuses keeps the
	text and says why under the field, or in a toast once its place has closed. A text that shows nothing (whitespace,
	zero-width characters) is empty, as the server reads it: not sent, and an edit's empty or unchanged text cancels.
	A member the field names by their label is sent as the member (`toBody`); the draft, and what is compared, is the
	text as the field shows it.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import CommentInput from './CommentInput.svelte';
	import { toBody } from './comment-mentions';
	import type { CommentResult, TextCommentResult } from './comments';
	import type { MentionPerson } from './page-ops';

	let {
		name,
		placeholder,
		drafts,
		send,
		onsent,
		reply = false,
		edit,
		live = true,
		people
	}: {
		/** The field's name among the drafts: `thread:<id>`, `block:<id>`, `edit:<comment id>`, `text`, `page`. */
		name: string;
		placeholder: string;
		/** What was typed and not sent, by field; reactive, one map for the page. */
		drafts: Map<string, string>;
		/** The write; it never rejects. */
		send: (body: string) => Promise<CommentResult | TextCommentResult>;
		/** Runs once the text is sent and the field emptied. */
		onsent?: () => void;
		/** A reply: its button shows only while the field has the focus. */
		reply?: boolean;
		/** An edit: the text it starts from. Its button reads *Save*, a *Cancel* stands beside it, and an empty or
		 * unchanged text cancels instead of being sent. */
		edit?: { initial: string; oncancel: () => void };
		/** Whether its place stands open: a refusal that comes once it closes is said in a toast. True by default. */
		live?: boolean;
		/** The members an `@` in the field may name; without it, an `@` is text. */
		people?: () => Promise<readonly MentionPerson[]>;
	} = $props();

	let input = $state<CommentInput | undefined>();
	/** Whether a send is under way. */
	let sending = $state(false);
	/** The line under the field saying what was refused; null: none. */
	let error = $state<string | null>(null);

	/** A text of characters that show nothing, as the server reads an empty comment: whitespace, the zero-width space
	 * and joiners, the word joiner, the soft hyphen and the byte-order mark. */
	const SHOWS_NOTHING = /^[\s\u{ad}\u{200b}-\u{200d}\u{2060}\u{feff}]*$/u;

	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});

	const text = $derived(drafts.get(name) ?? edit?.initial ?? '');

	/** The caret into the field at the end of its text. */
	export function focus(): void {
		input?.focus();
	}

	/** A keystroke: its text kept as the draft, the refusal line taken down. An empty field's key goes, but an edit's,
	 * which keeps `''` so that the initial text does not come back. */
	function typed(value: string): void {
		if (value === '' && edit === undefined) drafts.delete(name);
		else drafts.set(name, value);
		error = null;
	}

	/** The words for a refused send. */
	function refusedWords(reason: 'gone' | 'invalid' | 'offline' | 'failed' | 'changed'): string {
		if (reason === 'gone') return m.comments_failed_gone();
		if (reason === 'invalid') return m.comments_failed_invalid();
		if (reason === 'changed') return m.comments_failed_changed();
		if (reason === 'offline') return m.comments_failed_offline();
		return m.comments_failed_send();
	}

	/** Nothing for an empty text or while a send is under way; sent, the draft goes and `onsent` runs, unless the field,
	 * closed and opened again meanwhile, holds another text by then, which stays as it is; refused, the text stays and
	 * the refusal is said under the field, or in a toast once its place has closed. */
	async function submit(): Promise<void> {
		if (sending) return;
		const body = text.trim();
		const empty = SHOWS_NOTHING.test(body);
		if (edit !== undefined && (empty || body === edit.initial)) {
			edit.oncancel();
			return;
		}
		if (empty) return;
		error = null;
		sending = true;
		const result = await send(toBody(body));
		sending = false;
		if (result.ok) {
			const kept = drafts.get(name);
			if (kept !== undefined && kept.trim() !== body) return;
			drafts.delete(name);
			onsent?.();
			return;
		}
		const words = refusedWords(result.reason);
		if (destroyed || !live) toast(words);
		else error = words;
	}
</script>

{#if edit === undefined}
	<div class="cm-compose" class:cm-reply={reply}>
		<CommentInput
			bind:this={input}
			value={text}
			{placeholder}
			label={placeholder}
			readonly={sending}
			{people}
			oninput={typed}
			onsubmit={() => void submit()}
		/>
		{#if error !== null}<p role="alert" class="cm-error">{error}</p>{/if}
		<div class="cm-row">
			<button type="button" class="cm-b cm-primary" disabled={sending} onclick={() => void submit()}>{m.comments_send()}</button>
		</div>
	</div>
{:else}
	{@const oncancel = edit.oncancel}
	<CommentInput
		bind:this={input}
		value={text}
		{placeholder}
		label={placeholder}
		readonly={sending}
		{people}
		oninput={typed}
		onsubmit={() => void submit()}
	/>
	{#if error !== null}<p role="alert" class="cm-error">{error}</p>{/if}
	<div class="cm-row">
		<button type="button" class="cm-b" onclick={oncancel}>{m.comments_cancel()}</button>
		<button type="button" class="cm-b cm-primary" disabled={sending} onclick={() => void submit()}>{m.comments_save()}</button>
	</div>
{/if}

<style>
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
</style>
