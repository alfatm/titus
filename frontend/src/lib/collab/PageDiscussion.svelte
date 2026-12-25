<!--
	@component
	The page's own discussion under its title, as offidia's `.cm-page` (comments.js:216-263, D-035): every open thread
	of the page as a whole, the oldest first, each boxed, with its reply field; and, once *Add comment* above the title
	opened it, the field for a new one. The resolved threads are not here. A field left blank closes as the focus
	leaves it; a written one stays, and Escape closes it with its text kept for the next opening. Without writes (a page
	in the trash) the threads are read only. Nothing of it is printed: a printed page is an export, and an export
	carries no comments.

	It stands inside the page, whose undo must not answer for its fields: the box is not editable (no band starts on
	it), and a field's `beforeinput` stops here, so Ctrl+Z undoes the field's own text.
-->
<script lang="ts">
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { closeMentionList } from '#lib/editor/comment-mentions';
	import CommentCompose from '#lib/editor/CommentCompose.svelte';
	import CommentThread from '#lib/editor/CommentThread.svelte';
	import type { CommentOps, CommentResult, ThreadView } from '#lib/editor/comments';

	let {
		threads,
		me,
		ops,
		drafts,
		composing = $bindable(false)
	}: {
		/** The page's own threads, in the answer's order, resolved ones included. */
		threads: ThreadView[];
		me: string | null;
		ops: CommentOps | null;
		drafts: Map<string, string>;
		/** Whether the field for a new thread stands open. */
		composing: boolean;
	} = $props();

	/** The new thread's field's name among the drafts. */
	const NAME = 'page';

	const shown = $derived(threads.filter((thread) => thread.resolved === null));
	/** When the stamps are read against: the moment the threads last changed. */
	const now = $derived.by(() => {
		void threads;
		return new Date();
	});

	/** The comment being edited, one at a time; null: none. */
	let editing = $state<string | null>(null);
	let field = $state<CommentCompose | undefined>();
	/** The threads on screen, by id. */
	const boxes: Record<string, CommentThread | undefined> = {};

	/** The field for a new thread opens and takes the focus; open already, it only takes the focus. */
	export async function focusNew(): Promise<void> {
		composing = true;
		await tick();
		field?.focus();
	}

	/** The members the new thread's field may name; none without writes. */
	const people = $derived.by(() => {
		const writes = ops;
		return writes === null ? undefined : () => writes.people();
	});

	function create(body: string): Promise<CommentResult> {
		const writes = ops;
		if (writes === null) return Promise.resolve({ ok: false, reason: 'gone' });
		return writes.create(null, body);
	}

	/** The focus left the new thread's field: blank, it closes, once the click that took the focus away has put the
	 * caret where it landed. */
	function onFieldFocusOut(event: FocusEvent): void {
		const box = event.currentTarget;
		if (!(box instanceof HTMLElement)) return;
		setTimeout(() => {
			if (!box.isConnected || box.contains(document.activeElement)) return;
			if ((drafts.get(NAME) ?? '').trim() !== '') return;
			drafts.delete(NAME);
			composing = false;
		}, 0);
	}

	/** Escape: a field's list of members closes; else an edit under way is cancelled; else the new thread's field
	 * closes, its text kept; else a reply field lets the focus go. A composition's Escape is the IME's. */
	function onKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
		const closed = closeMentionList();
		if (closed) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		const target = event.target;
		const id = editing;
		if (id !== null) {
			const thread = shown.find((one) => one.comments.some((comment) => comment.id === id));
			const box = thread === undefined ? undefined : boxes[thread.id];
			if (box !== undefined) {
				box.cancelEdit();
			} else {
				drafts.delete(`edit:${id}`);
				editing = null;
			}
		} else if (target instanceof Element && target.closest('.pd-new') !== null) {
			composing = false;
		} else if (target instanceof HTMLTextAreaElement) {
			target.blur();
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	}
</script>

{#if shown.length > 0 || (composing && ops !== null)}
	<!-- svelte-ignore a11y_no_static_element_interactions: Escape answers for the fields inside, which keep their own
	     keys; the box itself takes no focus. -->
	<div
		class="page-discussion"
		contenteditable="false"
		onbeforeinput={(event) => event.stopPropagation()}
		onkeydown={onKeydown}
	>
		{#each shown as thread (thread.id)}
			<CommentThread bind:this={boxes[thread.id]} bind:editing {thread} {me} {ops} {drafts} {now} />
		{/each}
		{#if composing && ops !== null}
			<div class="pd-new" onfocusout={onFieldFocusOut}>
				<CommentCompose
					bind:this={field}
					name={NAME}
					placeholder={m.comments_add()}
					{drafts}
					{people}
					send={create}
					onsent={() => (composing = false)}
				/>
			</div>
		{/if}
	</div>
{/if}

<style>
	/* offidia's comments.css `.cm-page`: a column under the title, each thread boxed. */
	.page-discussion {
		font-family: var(--font); /* the app's own, whatever the page's (D-039) */
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: -6px 0 18px;
		font-size: 14px;
	}

	.page-discussion > :global(.cm-thread) {
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 8px 12px 10px;
	}

	@media print {
		.page-discussion {
			display: none;
		}
	}
</style>
