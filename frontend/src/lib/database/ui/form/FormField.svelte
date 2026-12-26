<!--
	One question's field in a form (D-067, offidia's `formWidget`), of its property's kind: a select's, a status's or a
	multi-select's options as a list to press, one or several; a checkbox; a date, people, related rows and files through
	the editors a cell has (`CellEditor`), opened from a button that shows what is chosen; everything else a line. Files
	are held by the page, not uploaded, until the row is made: the editor's *Upload files* and a drop add to them, and a
	reload that dropped some says so. `disabled` draws it dead, as the form's builder shows each question.
-->
<script lang="ts">
	import { Paperclip, X } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { FileUploads } from '../../file-uploads.svelte';
	import { filesIn } from '../../files';
	import { asLine, linksOf } from '../../form-answers';
	import type { Answer } from '../../form-answers';
	import type { Field, ReadWords, Row, Value } from '../../types';
	import type { CellAsk, RelatedPick } from '../cell-ask';
	import CellEditor from '../CellEditor.svelte';
	import CellValue from '../CellValue.svelte';
	import { setRowFiles } from '../files-context';
	import OptionPill from '../OptionPill.svelte';

	let {
		field,
		answer,
		words,
		members,
		related = null,
		disabled = false,
		held = [],
		dropped = 0,
		labelId,
		describedBy,
		invalid = false,
		onanswer,
		onfiles,
		onunfile,
		onenter
	}: {
		field: Field;
		answer: Answer | undefined;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		related?: RelatedPick | null;
		disabled?: boolean;
		/** The files the page holds for this question. */
		held?: readonly File[];
		/** How many files a reload dropped. */
		dropped?: number;
		/** The question's words, which name the field. */
		labelId: string;
		/** Its note and its fault. */
		describedBy?: string;
		invalid?: boolean;
		onanswer?: (answer: Answer | undefined) => void;
		onfiles?: (files: readonly File[]) => void;
		onunfile?: (at: number) => void;
		/** Enter on a line. */
		onenter?: () => void;
	} = $props();

	/** The row a cell's editor of this field is drawn over: the answer standing in as its value. */
	const FORM_ROW = 'form';

	const value = $derived(answer !== undefined && 'value' in answer ? answer.value : undefined);
	const typed = $derived(answer !== undefined && 'typed' in answer ? answer.typed : '');
	const fake = $derived<Row>({
		id: FORM_ROW,
		title: '',
		icon: null,
		position: '',
		createdBy: '',
		createdAt: '',
		editedBy: '',
		editedAt: '',
		number: null,
		values: new Map(value === undefined ? [] : [[field.id, value]])
	});

	// The editor of files adds to the files held here, never uploading: the page uploads them once the row stands.
	setRowFiles({
		uploads: new FileUploads(),
		takes: () => !disabled,
		add: (_row, _prop, files) => onfiles?.(files)
	});

	let opener = $state<HTMLButtonElement | undefined>(undefined);
	let editing = $state(false);

	function put(next: Value | null): void {
		onanswer?.(next === null ? undefined : { value: next });
	}

	const ask = $derived<CellAsk>({
		field,
		value: field.type === 'files' ? linksOf(answer) : value,
		words,
		members,
		edit: null,
		related,
		unseen: 0,
		row: FORM_ROW,
		set: put,
		close: () => {
			editing = false;
			void tick().then(() => opener?.focus());
		}
	});

	const chosen = $derived(value !== undefined && 'options' in value ? value.options : []);

	function pick(option: string): void {
		if (field.type === 'multi_select') {
			const next = chosen.includes(option) ? chosen.filter((id) => id !== option) : [...chosen, option];
			put(next.length === 0 ? null : { options: next });
		} else put(chosen[0] === option ? null : { options: [option] });
	}

	function onLineKey(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter' && !(event.currentTarget instanceof HTMLTextAreaElement)) {
			event.preventDefault();
			onenter?.();
		}
	}

	function onDrop(event: DragEvent): void {
		const files = filesIn(event.dataTransfer);
		if (files.length === 0 || disabled) return;
		event.preventDefault();
		event.stopPropagation();
		onfiles?.(files);
	}

	function onDragOver(event: DragEvent): void {
		if (disabled || event.dataTransfer?.types.includes('Files') !== true) return;
		event.preventDefault();
		event.stopPropagation();
	}
</script>

{#if asLine(field)}
	{#if field.type === 'text'}
		<textarea
			class="fm-in"
			rows="2"
			{disabled}
			value={typed}
			aria-labelledby={labelId}
			aria-describedby={describedBy}
			aria-invalid={invalid}
			placeholder={m.db_form_answer()}
			oninput={(event) => onanswer?.({ typed: event.currentTarget.value })}
			data-form-input
		></textarea>
	{:else}
		<input
			class="fm-in"
			type={field.type === 'url' ? 'url' : field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
			inputmode={field.type === 'number' ? 'decimal' : undefined}
			spellcheck="false"
			{disabled}
			value={typed}
			aria-labelledby={labelId}
			aria-describedby={describedBy}
			aria-invalid={invalid}
			placeholder={field.type === 'number' ? m.db_form_number() : field.type === 'url' ? 'https://' : field.type === 'email' ? 'name@example.com' : m.db_form_answer()}
			oninput={(event) => onanswer?.({ typed: event.currentTarget.value })}
			onkeydown={onLineKey}
			data-form-input
		/>
	{/if}
{:else if field.type === 'select' || field.type === 'multi_select' || field.type === 'status'}
	<div class="fm-opts" role="group" aria-labelledby={labelId} aria-describedby={describedBy}>
		{#each field.options as option (option.id)}
			{@const on = chosen.includes(option.id)}
			<button type="button" class="fm-opt" class:on aria-pressed={on} {disabled} onclick={() => pick(option.id)} data-form-option={option.id}>
				<span class="fm-mk" class:sq={field.type === 'multi_select'} aria-hidden="true"></span>
				<OptionPill name={option.name} color={option.color} group={field.type === 'status' ? option.group : undefined} />
			</button>
		{:else}
			<span class="faint">{m.db_form_no_options()}</span>
		{/each}
	</div>
{:else if field.type === 'checkbox'}
	<label class="fm-ck">
		<input
			type="checkbox"
			{disabled}
			checked={value !== undefined && 'check' in value}
			aria-describedby={describedBy}
			aria-invalid={invalid}
			onchange={(event) => put(event.currentTarget.checked ? { check: true } : null)}
			data-form-input
		/>
		<span id={`${labelId}-yes`}>{m.db_form_yes()}</span>
	</label>
{:else}
	<!-- svelte-ignore a11y_no_static_element_interactions: a drop of files on the question, which the editor takes too -->
	<div class="fm-pick" ondragover={field.type === 'files' ? onDragOver : undefined} ondrop={field.type === 'files' ? onDrop : undefined}>
		<button
			bind:this={opener}
			type="button"
			class="fm-in fm-open"
			{disabled}
			aria-labelledby={labelId}
			aria-describedby={describedBy}
			class:bad={invalid}
			aria-haspopup="dialog"
			aria-expanded={editing}
			onclick={() => (editing = true)}
			data-form-open
		>
			{#if (field.type === 'files' ? linksOf(answer) : value) !== undefined}
				<CellValue {field} row={fake} {words} wrap />
			{:else}
				<span class="faint">{field.type === 'files' ? m.db_form_files_add() : m.db_form_pick()}</span>
			{/if}
		</button>
		{#if field.type === 'files'}
			{#if held.length > 0}
				<ul class="fm-held" aria-label={m.db_form_files_held()}>
					{#each held as file, i (i)}
						<li data-form-held>
							<Paperclip size={13} aria-hidden="true" />
							<span class="nm">{file.name}</span>
							{#if !disabled}
								<button type="button" class="x" aria-label={m.db_form_file_remove({ name: file.name })} onclick={() => onunfile?.(i)}>
									<X size={13} aria-hidden="true" />
								</button>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if dropped > 0}
				<p class="fm-note" role="status" data-form-dropped>{m.db_form_files_dropped({ n: dropped })}</p>
			{/if}
		{/if}
	</div>
	{#if editing && opener !== undefined && !disabled}
		<CellEditor {ask} anchor={opener} />
	{/if}
{/if}

<style>
	/* offidia's form fields (db-view-form.css `.fm-in`, `.fm-opts`, `.fm-opt`, `.fm-mk`, `.fm-ck`). */
	.fm-in {
		display: block;
		box-sizing: border-box;
		width: 100%;
		margin-top: 6px;
		padding: 7px 10px;
		border: 1px solid var(--line);
		border-radius: 6px;
		outline: none;
		background: var(--bg);
		color: var(--fg);
		font: inherit;
		font-size: 15px;
		resize: vertical;
	}

	.fm-in:focus,
	.fm-in:focus-visible {
		border-color: var(--accent);
		box-shadow: 0 0 0 2px var(--sel);
	}

	.fm-in[aria-invalid='true'],
	.fm-in.bad {
		border-color: var(--danger);
	}

	.fm-open {
		min-height: 36px;
		text-align: left;
		cursor: pointer;
	}

	.fm-open:disabled,
	.fm-opt:disabled {
		cursor: default;
	}

	.fm-opts {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		margin-top: 6px;
	}

	.fm-opt {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		max-width: 100%;
		padding: 4px 10px 4px 8px;
		border: 1px solid transparent;
		border-radius: 6px;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.fm-opt:hover:not(:disabled) {
		background: var(--hover);
	}

	.fm-opt.on {
		border-color: var(--accent);
		background: var(--sel);
	}

	.fm-opt:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.fm-mk {
		flex: none;
		width: 14px;
		height: 14px;
		box-sizing: border-box;
		border: 1.5px solid var(--faint);
		border-radius: 50%;
	}

	.fm-mk.sq {
		border-radius: 3px;
	}

	.fm-opt.on .fm-mk {
		border-color: var(--accent);
		background: var(--accent);
		box-shadow: inset 0 0 0 2px var(--bg);
	}

	.fm-ck {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin-top: 6px;
		cursor: pointer;
	}

	.fm-ck input {
		width: 15px;
		height: 15px;
		margin: 0;
		accent-color: var(--accent);
	}

	.fm-held {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin: 6px 0 0;
		padding: 0;
		list-style: none;
		font-size: 13px;
	}

	.fm-held li {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.fm-held .nm {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.fm-held .x {
		display: grid;
		place-items: center;
		padding: 2px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}

	.fm-held .x:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.fm-note {
		margin: 4px 0 0;
		color: var(--muted);
		font-size: 13px;
	}

	.faint {
		color: var(--faint);
	}
</style>
