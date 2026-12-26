<!--
	The editor of a title, a text, a URL, an e-mail, a phone or a number (offidia's `editCell`): a field standing over the
	cell itself, at least its size, its text selected on opening. A text takes line breaks with Shift+Enter and grows;
	the others hold one line. What stands is written when it closes by Enter, Tab or the focus leaving, never by Escape;
	an unchanged value writes nothing. A number that is none, or a text past its limit, is neither written nor lost: the
	field stays open on what was typed, the words saying what is wrong beside it and tied to it for a screen reader. Until
	the member types, the field follows the row, so a peer's change shows. Taken down while it stands (the view left, the
	row gone), it writes what was typed when that is a value. A key of an input method's composition is the
	composition's, never ours.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { sameValue } from '../values';
	import { TEXT_MAX } from '../types';
	import { TITLE_MAX_CHARS } from '#lib/import/fit';
	import { cellText, typedCell } from './cell-ask';
	import type { CellAsk, CloseTo } from './cell-ask';
	import { fieldName } from './labels';

	let { ask, anchor }: { ask: CellAsk; anchor: HTMLElement } = $props();

	const id = $props.id();
	const multiline = $derived(ask.field.type === 'text');

	let field = $state<HTMLInputElement | HTMLTextAreaElement | undefined>(undefined);
	/** Why what stands cannot be written; null while it can. */
	let wrong = $state<'number' | 'long' | null>(null);
	/** Whether the member typed: until then the field follows the row. */
	let typed = false;
	/** What was typed last, kept beyond the field itself. */
	let last = '';
	/** Closed once: the close that unmounts the field must not write a second time on its blur. */
	let done = false;
	let box = $state({ left: 0, top: 0, width: 0, height: 0 });

	const message = $derived(
		wrong === 'number'
			? m.db_cell_number_bad()
			: wrong === 'long'
				? m.db_cell_text_long({
						max: (ask.field.type === 'title' ? TITLE_MAX_CHARS : TEXT_MAX).toLocaleString(ask.words.locale)
					})
				: ''
	);

	/** Over the cell: its corner, at least its size. */
	function place(): void {
		const r = anchor.getBoundingClientRect();
		box = { left: r.left, top: r.top, width: r.width, height: r.height };
	}

	/** A text grows with its lines. */
	function grow(): void {
		const el = field;
		if (el === undefined || !multiline) return;
		el.style.height = 'auto';
		el.style.height = `${el.scrollHeight}px`;
	}

	onMount(() => {
		place();
		const el = field;
		if (el === undefined) return;
		el.value = cellText(ask.value);
		grow();
		el.focus();
		el.select();
	});

	// The row's value, while nothing is typed yet.
	$effect(() => {
		const next = cellText(ask.value);
		const el = field;
		if (el === undefined || typed || el.value === next) return;
		el.value = next;
		grow();
	});

	/** Write what stands, when it is a value and differs, then close towards `to`; what is wrong keeps the field. */
	function finish(to: CloseTo): void {
		if (done) return;
		const typedNow = typedCell(ask.field, field?.value ?? '', ask.words);
		if ('wrong' in typedNow) {
			wrong = typedNow.wrong;
			return;
		}
		done = true;
		const next = typedNow.value ?? undefined;
		if (!sameValue(next, ask.value)) ask.set(typedNow.value);
		ask.close(to);
	}

	/** Whether the field may be taken down with nothing lost: what was typed is a value, to be written as it goes. One that
	 * is none says so and keeps the focus. */
	export function settle(): boolean {
		if (done || !typed) return true;
		const left = typedCell(ask.field, last, ask.words);
		if (!('wrong' in left)) return true;
		wrong = left.wrong;
		field?.focus();
		return false;
	}

	onDestroy(() => {
		if (done || !typed) return;
		done = true;
		const left = typedCell(ask.field, last, ask.words);
		if (!('wrong' in left) && !sameValue(left.value ?? undefined, ask.value)) ask.set(left.value);
	});

	function onKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			done = true;
			ask.close('stay');
		} else if (event.key === 'Enter' && !(multiline && event.shiftKey)) {
			event.preventDefault();
			event.stopPropagation();
			finish('down');
		} else if (event.key === 'Tab') {
			event.preventDefault();
			event.stopPropagation();
			finish(event.shiftKey ? 'back' : 'next');
		}
	}

	function onInput(): void {
		typed = true;
		last = field?.value ?? '';
		wrong = null;
		grow();
	}
</script>

<svelte:window onresize={place} />
<svelte:document onscrollcapture={place} />

<div
	class="ci"
	style:left={`${box.left}px`}
	style:top={`${box.top}px`}
	style:min-width={`${box.width}px`}
	style:min-height={`${box.height}px`}
	data-cell-input
>
	{#if multiline}
		<textarea
			bind:this={field}
			class="cf"
			rows="1"
			spellcheck="false"
			aria-label={fieldName(ask.field)}
			aria-invalid={wrong !== null}
			aria-describedby={wrong === null ? undefined : `${id}-wrong`}
			onkeydown={onKeydown}
			oninput={onInput}
			onblur={() => finish('stay')}
		></textarea>
	{:else}
		<input
			bind:this={field}
			class="cf"
			type="text"
			spellcheck="false"
			inputmode={ask.field.type === 'number' ? 'decimal' : ask.field.type === 'email' ? 'email' : ask.field.type === 'phone' ? 'tel' : ask.field.type === 'url' ? 'url' : undefined}
			aria-label={fieldName(ask.field)}
			aria-invalid={wrong !== null}
			aria-describedby={wrong === null ? undefined : `${id}-wrong`}
			onkeydown={onKeydown}
			oninput={onInput}
			onblur={() => finish('stay')}
		/>
	{/if}
	{#if wrong !== null}
		<p class="wrong" id={`${id}-wrong`} role="alert">{message}</p>
	{/if}
</div>

<style>
	/* offidia's `.db-cell-input`: the cell's own box, raised over its neighbours while it is edited. */
	.ci {
		position: fixed;
		z-index: 50;
		display: flex;
		flex-direction: column;
		max-width: min(560px, calc(100vw - 16px));
		background: var(--bg);
		border-radius: 3px;
		box-shadow:
			0 0 0 2px var(--accent),
			var(--shadow);
	}

	.cf {
		flex: 1;
		width: 100%;
		min-width: 0;
		margin: 0;
		padding: 5px 8px;
		border: 0;
		background: none;
		color: var(--fg);
		font: inherit;
		font-size: 14px;
		line-height: 22px;
		outline: none;
		resize: none;
		overflow: hidden;
	}

	.cf[aria-invalid='true'] {
		color: var(--danger);
	}

	.wrong {
		margin: 0;
		padding: 4px 8px 6px;
		font-size: 12px;
		color: var(--danger);
		border-top: 1px solid var(--line);
	}
</style>
