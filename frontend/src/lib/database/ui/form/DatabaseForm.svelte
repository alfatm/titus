<!--
	A view of kind *Form* (D-067, offidia's `formView`): a bar with *Edit form* and *Fill in*, each member's own in this
	tab, how many responses the database holds, and *Full screen*; under it the form built or filled in. *Fill in* comes
	first once the form was saved with questions of its own, else *Edit form*; a locked database or one in the trash
	shows *Fill in* alone. Full screen is a dialog over the app with the form alone; Escape or *Close* leaves it, the
	draft staying.
-->
<script lang="ts">
	import { Maximize2, X } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { DatabaseEdit } from '../../edit';
	import { formOf } from '../../form';
	import type { Checked } from '../../form-answers';
	import type { FormFill } from '../../form-fill.svelte';
	import type { Database, ReadWords, View } from '../../types';
	import type { Relations } from '../cell-ask';
	import FormAnswers from './FormAnswers.svelte';
	import FormBuild from './FormBuild.svelte';

	let {
		database,
		view,
		title: dbTitle,
		total,
		words,
		members,
		relations = null,
		edit,
		readonly = false,
		fill,
		sending,
		refused,
		onsubmit,
		onplain,
		onopen,
		ondeleted
	}: {
		database: Database;
		view: View;
		/** The database's title: an untitled form's. */
		title: string;
		/** The rows of the database: its responses. */
		total: number;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		relations?: Relations | null;
		/** Null: a locked database or the trash, where the form is filled in alone. */
		edit: DatabaseEdit | null;
		readonly?: boolean;
		fill: FormFill;
		sending: boolean;
		refused: { text: string; plain: boolean } | null;
		onsubmit: (checked: Checked) => void;
		onplain: () => void;
		onopen: (row: string) => void;
		ondeleted?: (name: string) => void;
	} = $props();

	const shape = $derived(formOf(view.form, database));
	// The form's own mode is settled when it is first drawn in this tab: the builder's first change stores the questions,
	// and must not turn the screen into *Fill in* under the member's hands.
	$effect.pre(() => {
		if (fill.mode === null) fill.mode = shape.stored && shape.questions.length > 0 ? 'fill' : 'edit';
	});
	const mode = $derived(edit === null ? 'fill' : (fill.mode ?? 'edit'));
	const shownTitle = $derived(shape.title !== '' ? shape.title : dbTitle !== '' ? dbTitle : m.db_form_untitled());

	let full = $state(false);
	let fullEl = $state<HTMLElement | undefined>(undefined);
	let fullButton = $state<HTMLButtonElement | undefined>(undefined);

	async function openFull(): Promise<void> {
		full = true;
		await tick();
		const first = fullEl?.querySelector<HTMLElement>('.fm-field input:not([disabled]), .fm-field textarea:not([disabled]), .fm-field button:not([disabled])');
		(first ?? fullEl)?.focus({ preventScroll: true });
	}

	async function closeFull(): Promise<void> {
		full = false;
		await tick();
		fullButton?.focus();
	}

	function onFullKey(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
		event.preventDefault();
		event.stopPropagation();
		void closeFull();
	}

	function opened(row: string): void {
		full = false;
		onopen(row);
	}
</script>

{#snippet answers()}
	<FormAnswers
		{shape}
		title={shownTitle}
		{fill}
		{words}
		{members}
		related={relations}
		can={!readonly}
		{sending}
		{refused}
		canOpen={!readonly}
		{onsubmit}
		{onplain}
		onopen={opened}
	/>
{/snippet}

<div class="db-form" data-form>
	<div class="fm-bar">
		{#if edit !== null}
			<div class="seg" role="radiogroup" aria-label={m.db_form_mode()}>
				<button type="button" role="radio" class:on={mode === 'edit'} aria-checked={mode === 'edit'} onclick={() => (fill.mode = 'edit')} data-form-mode="edit">{m.db_form_edit()}</button>
				<button type="button" role="radio" class:on={mode === 'fill'} aria-checked={mode === 'fill'} onclick={() => (fill.mode = 'fill')} data-form-mode="fill">{m.db_form_fill()}</button>
			</div>
		{/if}
		<span class="faint" data-form-count>{m.db_form_responses({ n: total })}</span>
		<span class="sp"></span>
		<button type="button" class="fm-fullbtn" bind:this={fullButton} onclick={() => void openFull()} data-form-full>
			<Maximize2 size={13} aria-hidden="true" /><span>{m.db_form_full()}</span>
		</button>
	</div>
	{#if mode === 'edit' && edit !== null}
		<FormBuild {shape} titleHint={shownTitle} viewId={view.id} {database} {edit} {words} {members} {relations} {ondeleted} />
	{:else if !full}
		{@render answers()}
	{/if}
</div>

{#if full}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions: Escape leaves the dialog from anywhere in it -->
	<div class="fm-full" role="dialog" aria-modal="true" aria-label={shownTitle} tabindex="-1" bind:this={fullEl} onkeydown={onFullKey} data-form-dialog>
		<button type="button" class="fm-close" onclick={() => void closeFull()} data-form-close>
			<X size={14} aria-hidden="true" /><span>{m.db_form_close()}</span>
		</button>
		{@render answers()}
	</div>
{/if}

<style>
	/* offidia's form view (db-view-form.css `.db-form`, `.fm-bar`, `.fm-fullbtn`, `.fm-full`, `.fm-close`). */
	.db-form {
		padding: 10px 0;
	}

	.fm-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		padding: 0 0 12px;
		font-size: 13px;
	}

	.sp {
		flex: 1;
	}

	.faint {
		color: var(--faint);
	}

	.seg {
		display: inline-flex;
		padding: 2px;
		border-radius: 6px;
		background: var(--side);
	}

	.seg button {
		padding: 3px 10px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		font: inherit;
		cursor: pointer;
	}

	.seg button.on {
		background: var(--bg);
		color: var(--fg);
		box-shadow: 0 1px 2px rgba(15, 15, 15, 0.1);
	}

	.fm-fullbtn,
	.fm-close {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 3px 10px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.fm-fullbtn:hover,
	.fm-close:hover {
		background: var(--hover);
	}

	.seg button:focus-visible,
	.fm-fullbtn:focus-visible,
	.fm-close:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.fm-full {
		position: fixed;
		inset: 0;
		z-index: 45;
		overflow: auto;
		padding: 64px 16px 80px;
		outline: none;
		background: var(--side);
	}

	.fm-close {
		position: fixed;
		top: 14px;
		right: 20px;
		z-index: 1;
	}

	@media print {
		.fm-bar {
			display: none;
		}
	}
</style>
