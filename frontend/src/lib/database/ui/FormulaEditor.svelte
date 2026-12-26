<!--
	The editor of a formula (D-057), in its property's menu: the formula in the reader's names, a line under it saying
	what is wrong (pressing it marks the place in the text) or the result's type and the first row's result, the
	properties to put in at the caret, the functions found by typing with what each does, a number's format, and names
	offered as they are typed (`role="listbox"`: ↑ ↓ move, Enter or Tab put the active one in, Escape closes the list).

	A draft is stored only when it is right: on leaving the field, on Ctrl+Enter, and when the editor is taken down;
	Escape stores nothing. A draft that is not stays in the field with its fault and the stored formula stands; `settle` says so and keeps the
	focus, as a cell holding no number does. Until the member types, the field follows the stored formula, so a renamed
	property shows by its new name. Without `edit` (a locked database) the formula and its result are shown, read only.
-->
<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { TriangleAlert } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { DatabaseEdit } from '../edit';
	import { toTyped } from '../formula/names';
	import { NUMBER_FORMATS } from '../types';
	import type { Field, NumberFormat, Row, Words } from '../types';
	import { shown } from '../values';
	import { insertion, refOf, review, suggestAt } from './formula-edit';
	import type { Suggestion } from './formula-edit';
	import { FUNCTION_HELP, faultText, functionsByGroup, groupLabel, signature } from './formula-words';
	import { fieldName, madeAs, typeIcon, typeLabel } from './labels';

	let {
		field,
		fields,
		edit,
		sample,
		words,
		autofocus = false
	}: {
		/** The formula property, its text as stored. */
		field: Field;
		/** The title and every property of the database, other formulas with their text. */
		fields: readonly Field[];
		/** Null: a locked database; the formula is read only. */
		edit: DatabaseEdit | null;
		/** The first row shown, whose result the line under the field says. */
		sample: Row | undefined;
		words: Words;
		/** The field takes the focus once drawn. */
		autofocus?: boolean;
	} = $props();

	const id = $props.id();
	const FORMAT_WORDS: Readonly<Record<NumberFormat | 'plain', () => string>> = {
		plain: m.db_format_plain,
		comma: m.db_format_comma,
		percent: m.db_format_percent
	};

	let area = $state<HTMLTextAreaElement | undefined>(undefined);
	// svelte-ignore state_referenced_locally
	let draft = $state(toTyped(field.expr ?? '', fields));
	/** Whether the member typed since the formula was last stored: until then the field follows the stored one. */
	let typed = $state(false);
	/** Where the caret stood last in the field, for a property or a function put in from outside it. */
	let sel = { start: 0, end: 0 };
	let find = $state('');
	let suggest = $state<{ from: number; items: Suggestion[]; quoted: boolean } | null>(null);
	let active = $state(0);

	const checked = $derived(review(draft, field.id, fields, sample, words));
	const others = $derived(fields.filter((f) => f.id !== field.id));
	const groups = $derived.by(() => {
		const q = find.trim().toLowerCase();
		return functionsByGroup()
			.map((g) => ({ ...g, functions: g.functions.filter((fn) => q === '' || fn.name.toLowerCase().includes(q)) }))
			.filter((g) => g.functions.length > 0);
	});
	const line = $derived.by(() => {
		if ('blank' in checked) return m.db_fx_hint();
		if ('fault' in checked) return faultText(checked.fault, fields);
		const type = typeLabel(checked.type);
		if (!checked.row) return m.db_fx_result_none({ type });
		const value = checked.value === undefined ? '' : shown({ ...field, type: checked.type, computed: true }, { ...(sample as Row), values: new Map([[field.id, checked.value]]) }, words);
		return m.db_fx_result({ type, value: value === '' ? m.db_fx_result_empty() : value });
	});

	// The stored formula, while nothing is typed: a peer's change and a renamed property show.
	$effect(() => {
		const next = toTyped(field.expr ?? '', fields);
		if (typed) return;
		draft = next;
		void tick().then(grow);
	});

	function grow(): void {
		const el = area;
		if (el === undefined) return;
		el.style.height = 'auto';
		el.style.height = `${el.scrollHeight + 2}px`;
	}

	onMount(() => {
		grow();
		if (autofocus && edit !== null) area?.focus();
	});

	/** Store the draft when it is right and typed; false when it is not right, and nothing is stored. */
	function store(): boolean {
		if (!typed || edit === null) return true;
		const now = checked;
		if ('fault' in now) return false;
		edit.setExpr(field.id, now.stored);
		typed = false;
		return true;
	}

	/** Whether the editor may be taken down with nothing typed lost: a right draft is stored now; one that is not says
	 * so and keeps the focus. */
	export function settle(): boolean {
		if (store()) return true;
		area?.focus();
		return false;
	}

	/** Whether a draft stands that is not stored. */
	export function holding(): boolean {
		return typed;
	}

	onDestroy(() => {
		store();
	});

	function keepSel(): void {
		if (area !== undefined) sel = { start: area.selectionStart, end: area.selectionEnd };
	}

	/** `text` put in place of `from`…`to` of the draft, the caret `caret` into it; the field keeps the focus. */
	function put(text: string, from: number, to: number, caret: number): void {
		draft = draft.slice(0, from) + text + draft.slice(to);
		typed = true;
		suggest = null;
		const at = from + caret;
		sel = { start: at, end: at };
		void tick().then(() => {
			grow();
			area?.focus();
			area?.setSelectionRange(at, at);
		});
	}

	function putProperty(f: Field): void {
		const ref = refOf(f, fields);
		put(ref, sel.start, sel.end, ref.length);
	}

	function putFunction(name: string): void {
		put(`${name}()`, sel.start, sel.end, name.length + 1);
	}

	function pickSuggestion(item: Suggestion): void {
		const s = suggest;
		if (s === null) return;
		const { text, caret } = insertion(item, fields, s.quoted);
		put(text, s.from, sel.start, caret);
	}

	function onInput(): void {
		typed = true;
		keepSel();
		grow();
		suggest = area === undefined ? null : suggestAt(draft, area.selectionStart, fields, field.id);
		active = 0;
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		const s = suggest;
		if (s !== null && s.items.length > 0) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				const n = s.items.length;
				active = (active + (event.key === 'ArrowDown' ? 1 : n - 1)) % n;
				return;
			}
			if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey) || event.key === 'Tab') {
				event.preventDefault();
				const item = s.items[active];
				if (item !== undefined) pickSuggestion(item);
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				suggest = null;
				return;
			}
		}
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			store();
		} else if (event.key === 'Escape') {
			// Escape writes nothing: the draft goes, and the menu takes the key on
			typed = false;
		}
	}

	/** The fault's place marked in the field. */
	function showFault(): void {
		const now = checked;
		if (!('fault' in now) || area === undefined) return;
		area.focus();
		area.setSelectionRange(now.fault.at, Math.max(now.fault.at, now.fault.end));
	}

	function suggestionLabel(item: Suggestion): string {
		return 'fn' in item ? signature(item.fn) : fieldName(item.field);
	}
</script>

<div class="fx" data-formula-editor>
	<label class="sec" for={`${id}-in`}>{m.db_fx_title()}</label>
	<textarea
		bind:this={area}
		bind:value={draft}
		id={`${id}-in`}
		class="in"
		rows="2"
		spellcheck="false"
		readonly={edit === null}
		placeholder={edit === null ? undefined : m.db_fx_placeholder()}
		aria-describedby={`${id}-line`}
		aria-invalid={'fault' in checked ? 'true' : undefined}
		aria-autocomplete="list"
		aria-controls={suggest === null ? undefined : `${id}-list`}
		aria-activedescendant={suggest === null ? undefined : `${id}-opt-${active}`}
		data-formula-input
		oninput={onInput}
		onkeydown={onKeydown}
		onkeyup={keepSel}
		onclick={keepSel}
		onselect={keepSel}
		onblur={() => {
			suggest = null;
			store();
		}}
	></textarea>
	{#if suggest !== null}
		<div class="sg" id={`${id}-list`} role="listbox" aria-label={m.db_fx_suggest()} data-formula-suggest>
			{#each suggest.items as item, i (('fn' in item ? 'f:' + item.fn.name : 'p:' + item.field.id))}
				<!-- svelte-ignore a11y_click_events_have_key_events: the field drives the keys -->
				<div
					class="oi"
					class:active={i === active}
					id={`${id}-opt-${i}`}
					role="option"
					tabindex="-1"
					aria-selected={i === active}
					onmousedown={(event) => event.preventDefault()}
					onmousemove={() => (active = i)}
					onclick={() => pickSuggestion(item)}
				>
					{#if 'fn' in item}
						<code>{suggestionLabel(item)}</code>
					{:else}
						{@const Icon = typeIcon(madeAs(item.field))}
						<Icon size={14} aria-hidden="true" /><span>{suggestionLabel(item)}</span>
					{/if}
				</div>
			{/each}
		</div>
	{/if}
	{#if 'fault' in checked}
		<button type="button" class="line err" id={`${id}-line`} title={m.db_fx_fault_show()} onclick={showFault} data-formula-line>
			<TriangleAlert size={13} aria-hidden="true" /><span>{line}</span>
		</button>
	{:else}
		<p class="line" id={`${id}-line`} data-formula-line>{line}</p>
	{/if}
	{#if edit !== null}
		{#if 'type' in checked && checked.type === 'number'}
			<label class="row">
				<span class="lb">{m.db_prop_format()}</span>
				<select
					class="sel"
					value={field.format ?? 'plain'}
					onchange={(event) => {
						const v = event.currentTarget.value;
						edit?.setFormat(field.id, NUMBER_FORMATS.includes(v as NumberFormat) ? (v as NumberFormat) : null);
					}}
				>
					{#each ['plain', ...NUMBER_FORMATS] as const as f (f)}
						<option value={f}>{FORMAT_WORDS[f]()}</option>
					{/each}
				</select>
			</label>
		{/if}
		<div class="sec" id={`${id}-props`}>{m.db_fx_props()}</div>
		<div class="chips" role="group" aria-labelledby={`${id}-props`}>
			{#each others as f (f.id)}
				{@const Icon = typeIcon(madeAs(f))}
				<button
					type="button"
					class="chip"
					aria-label={m.db_fx_insert({ name: fieldName(f) })}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => putProperty(f)}
					data-formula-prop={f.id}
				>
					<Icon size={13} aria-hidden="true" /><span>{fieldName(f)}</span>
				</button>
			{/each}
		</div>
		<div class="sec" id={`${id}-fns`}>{m.db_fx_functions()}</div>
		<input class="find" type="search" spellcheck="false" placeholder={m.db_fx_find()} aria-label={m.db_fx_find()} bind:value={find} />
		<div class="fns" role="group" aria-labelledby={`${id}-fns`}>
			{#each groups as g (g.group)}
				<div class="gh">{groupLabel(g.group)}</div>
				{#each g.functions as fn (fn.name)}
					<button
						type="button"
						class="fn"
						aria-label={m.db_fx_insert({ name: fn.name })}
						onmousedown={(event) => event.preventDefault()}
						onclick={() => putFunction(fn.name)}
						data-formula-fn={fn.name}
					>
						<code>{signature(fn)}</code>
						<span class="does">{FUNCTION_HELP[fn.name]?.does()}</span>
					</button>
				{/each}
			{/each}
			{#if groups.length === 0}<div class="pad">{m.db_fx_found_none()}</div>{/if}
		</div>
	{/if}
</div>

<style>
	/* offidia's formula editor (db-prop-types.css `.fx-*`). */
	.fx {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.sec {
		padding: 8px 6px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.in {
		font: inherit;
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 13px;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
		padding: 6px 8px;
		outline: none;
		width: 100%;
		resize: none;
		min-height: 58px;
		overflow: hidden;
	}

	.in:focus {
		border-color: var(--accent);
	}

	.line {
		display: flex;
		align-items: baseline;
		gap: 4px;
		margin: 0;
		padding: 3px 2px;
		min-height: 20px;
		font-size: 12px;
		color: var(--muted);
		word-break: break-word;
		border: 0;
		background: none;
		text-align: left;
		font-family: inherit;
	}

	.line.err {
		color: var(--danger);
		cursor: pointer;
	}

	.sg {
		display: flex;
		flex-direction: column;
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 3px;
		background: var(--bg);
	}

	.oi {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 26px;
		padding: 2px 6px;
		border-radius: 5px;
		cursor: pointer;
		font-size: 13px;
	}

	.oi.active {
		background: var(--hover);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.lb {
		flex: 1;
	}

	.sel,
	.find {
		font: inherit;
		font-size: 13px;
		min-height: 26px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 0 2px;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		border: 1px solid var(--line);
		background: var(--bg);
		color: var(--fg);
		border-radius: 4px;
		padding: 1px 6px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.fns {
		display: flex;
		flex-direction: column;
		margin-top: 4px;
	}

	.gh {
		padding: 6px 4px 2px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.fn {
		display: flex;
		gap: 8px;
		align-items: baseline;
		width: 100%;
		border: 0;
		background: none;
		text-align: left;
		padding: 2px 4px;
		border-radius: 4px;
		cursor: pointer;
		font: inherit;
		font-size: 12px;
		color: var(--fg);
	}

	.fn code,
	.oi code {
		font-size: 12px;
		white-space: nowrap;
	}

	.does {
		margin-left: auto;
		text-align: right;
		color: var(--faint);
	}

	.chip:hover,
	.fn:hover {
		background: var(--hover);
	}

	.pad {
		padding: 5px 8px;
		color: var(--faint);
	}

	.chip:focus-visible,
	.fn:focus-visible,
	.line:focus-visible,
	.sel:focus-visible,
	.find:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
