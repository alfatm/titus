<!--
	A form filled in (D-067, offidia's `formFill`): its title and description, a field a question with its words, its note
	and a mark when required, then *Submit* and *Clear*. *Submit* checks every answer first: a required one missing (a
	required checkbox not ticked) and what a value cannot read are said at their question, the first of them shown and
	focused, and nothing is sent. Sent, the answers stay on the screen, read only, until the server takes the row; refused,
	they stand as typed with why and *Try again*, which checks and sends them as *Submit* does. Taken, the form says so with *Fill in again* and *Open the row*.
-->
<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { FormShape } from '../../form';
	import { checkAnswers } from '../../form-answers';
	import type { Checked } from '../../form-answers';
	import { answerFaultText } from '../../form-fill.svelte';
	import type { FormFill } from '../../form-fill.svelte';
	import type { ReadWords } from '../../types';
	import type { RelatedPick } from '../cell-ask';
	import { fieldName } from '../labels';
	import FormField from './FormField.svelte';

	let {
		shape,
		title,
		fill,
		words,
		members,
		related = null,
		can,
		sending,
		refused,
		canOpen,
		onsubmit,
		onplain,
		onopen
	}: {
		shape: FormShape;
		/** The form's title as shown: its own, else the database's. */
		title: string;
		fill: FormFill;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		related?: RelatedPick | null;
		/** Answers may be sent: not in the trash. */
		can: boolean;
		/** The row sent is on its way. */
		sending: boolean;
		/** Why the row sent was refused; null: it was not. */
		refused: { text: string; plain: boolean } | null;
		/** The row made may be opened. */
		canOpen: boolean;
		/** The answers checked: make the row. */
		onsubmit: (checked: Checked) => void;
		/** *Empty row* on a refusal whose template is gone. */
		onplain: () => void;
		onopen: (row: string) => void;
	} = $props();

	const id = $props.id();
	let card = $state<HTMLElement | undefined>(undefined);

	async function submit(): Promise<void> {
		if (!can || sending) return;
		const checked = checkAnswers(shape, fill.draft.answers, fill.heldCounts(), words);
		fill.fault(checked.faults);
		if (checked.faults.size > 0) {
			await tick();
			const first = card?.querySelector<HTMLElement>('.fm-field.err');
			first?.scrollIntoView({ block: 'center' });
			first?.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled]), button:not([disabled])')?.focus({ preventScroll: true });
			return;
		}
		onsubmit(checked);
	}

	async function again(): Promise<void> {
		fill.again();
		await tick();
		card?.querySelector<HTMLElement>('.fm-field input, .fm-field textarea, .fm-field button')?.focus();
	}
</script>

<div class="fm-card fill" bind:this={card} data-form-fill>
	<h2 class="fm-title">{title}</h2>
	{#if shape.desc !== ''}
		<p class="fm-desc">{shape.desc}</p>
	{/if}
	{#if fill.done !== null}
		{@const row = fill.done}
		<div class="fm-done" role="status" data-form-done>
			<div class="ok" aria-hidden="true"><Check size={24} /></div>
			<b>{m.db_form_done()}</b>
			<p class="faint">{m.db_form_done_note()}</p>
			<div class="fm-acts">
				<button type="button" class="fm-btn primary" onclick={() => void again()} data-form-again>{m.db_form_again()}</button>
				{#if canOpen}
					<button type="button" class="fm-btn" onclick={() => onopen(row)} data-form-open-row>{m.db_form_open_row()}</button>
				{/if}
			</div>
		</div>
	{:else}
		{#if shape.questions.length === 0}
			<p class="db-empty">{m.db_form_no_questions_fill()}</p>
		{/if}
		{#each shape.questions as q (q.field.id)}
			{@const fault = fill.faults.get(q.field.id)}
			{@const qid = `${id}-${q.field.id}`}
			<div class="fm-field" class:err={fault !== undefined} data-form-question={q.field.id}>
				<div class="fm-label" id={`${qid}-l`}>
					{q.label === '' ? fieldName(q.field) : q.label}
					{#if q.required}<span class="req" title={m.db_form_required()}> *<span class="sr">{m.db_form_required()}</span></span>{/if}
				</div>
				{#if q.desc !== ''}
					<div class="fm-help" id={`${qid}-d`}>{q.desc}</div>
				{/if}
				<FormField
					field={q.field}
					answer={fill.draft.answers.get(q.field.id)}
					{words}
					{members}
					{related}
					disabled={!can || sending}
					held={fill.held.get(q.field.id) ?? []}
					dropped={fill.dropped.get(q.field.id) ?? 0}
					labelId={`${qid}-l`}
					describedBy={[q.desc !== '' ? `${qid}-d` : '', fault !== undefined ? `${qid}-e` : ''].filter((one) => one !== '').join(' ') || undefined}
					invalid={fault !== undefined}
					onanswer={(answer) => fill.answer(q.field.id, answer)}
					onfiles={(files) => fill.addFiles(q.field.id, files)}
					onunfile={(at) => fill.removeFile(q.field.id, at)}
					onenter={() => void submit()}
				/>
				{#if fault !== undefined}
					<div class="fm-err" id={`${qid}-e`} role="alert" data-form-fault>{answerFaultText(fault, q.field, words.locale)}</div>
				{/if}
			</div>
		{/each}
		{#if refused !== null}
			<p class="fm-refused" role="alert" data-form-refused>
				<span>{refused.text}</span>
				<button type="button" class="fm-btn" onclick={() => void submit()} data-form-retry>{m.db_cell_retry()}</button>
				{#if refused.plain}
					<button type="button" class="fm-btn" onclick={onplain}>{m.db_tpl_empty_row()}</button>
				{/if}
			</p>
		{/if}
		{#if shape.questions.length > 0}
			<div class="fm-acts">
				<button type="button" class="fm-btn primary" disabled={!can || sending} aria-busy={sending} onclick={() => void submit()} data-form-submit>
					{sending ? m.db_form_sending() : m.db_form_submit()}
				</button>
				<button type="button" class="fm-btn" disabled={sending} onclick={() => fill.clear()} data-form-clear>{m.db_form_clear()}</button>
			</div>
		{/if}
	{/if}
</div>

<style>
	/* offidia's form card (db-view-form.css `.fm-card`, `.fm-field`, `.fm-acts`, `.fm-btn`, `.fm-done`). */
	.fm-card {
		box-sizing: border-box;
		max-width: 640px;
		margin: 0 auto;
		padding: 22px 28px 26px;
		border: 1px solid var(--line);
		border-top: 6px solid var(--accent);
		border-radius: 10px;
		background: var(--bg);
	}

	.fm-title {
		margin: 0 0 4px;
		color: var(--fg);
		font-size: 26px;
		font-weight: 700;
		line-height: 1.3;
		overflow-wrap: anywhere;
	}

	.fm-desc {
		margin: 0 0 8px;
		color: var(--muted);
		font-size: 15px;
		white-space: pre-wrap;
	}

	.fm-field {
		margin: 20px 0 0;
	}

	.fm-label {
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.req {
		color: var(--danger);
	}

	.fm-help {
		color: var(--muted);
		font-size: 13px;
		white-space: pre-wrap;
	}

	.fm-err {
		margin-top: 4px;
		color: var(--danger);
		font-size: 13px;
	}

	.fm-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 24px;
	}

	.fm-btn {
		padding: 6px 16px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		font: inherit;
		cursor: pointer;
	}

	.fm-btn:hover {
		background: var(--hover);
	}

	.fm-btn:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.fm-btn.primary {
		border-color: var(--accent);
		background: var(--accent);
		color: #fff;
		font-weight: 600;
	}

	.fm-btn.primary:hover {
		filter: brightness(1.08);
	}

	.fm-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.fm-refused {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin: 20px 0 0;
		color: var(--danger);
		font-size: 13px;
	}

	.fm-done {
		padding: 22px 0 4px;
		text-align: center;
	}

	.fm-done .ok {
		display: grid;
		place-items: center;
		width: 48px;
		height: 48px;
		margin: 0 auto 10px;
		border-radius: 50%;
		background: var(--ok, #2e7d32);
		color: #fff;
	}

	.fm-done p {
		margin: 4px 0 0;
	}

	.fm-done .fm-acts {
		justify-content: center;
	}

	.db-empty,
	.faint {
		color: var(--faint);
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
