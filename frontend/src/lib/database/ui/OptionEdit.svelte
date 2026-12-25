<!--
	One option of a select, a multi-select or a status (offidia's `openOptionEdit`): its name, ten colours, a status's
	group, moving it up and down among the options, and *Delete*. Each change is one edit of the database
	(`DatabaseEdit`), the name when Enter is pressed or the focus leaves it, never blank. A deleted option leaves the
	property and its values stay in the rows; the undo a toast offers is the owner's, told by `ondeleted`. The option
	follows the field: once it is gone, the panel goes back.
-->
<script lang="ts">
	import { ArrowDown, ArrowLeft, ArrowUp, Check, Trash2 } from '@lucide/svelte';
	import { onMount } from 'svelte';

	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import * as m from '#lib/paraglide/messages.js';
	import type { DatabaseEdit } from '../edit';
	import { STATUS_GROUPS } from '../types';
	import type { Field } from '../types';
	import { statusGroupLabel } from './labels';
	import OptionPill from './OptionPill.svelte';

	let {
		field,
		optionId,
		edit,
		ondone,
		ondeleted
	}: {
		field: Field;
		optionId: string;
		edit: DatabaseEdit;
		/** Back to the list. */
		ondone: () => void;
		/** The option was deleted, under this name: the owner may offer its undo. */
		ondeleted?: (name: string) => void;
	} = $props();

	const COLOR_WORDS: Readonly<Record<string, () => string>> = {
		default: m.db_color_default,
		gray: m.db_color_gray,
		brown: m.db_color_brown,
		orange: m.db_color_orange,
		yellow: m.db_color_yellow,
		green: m.db_color_green,
		blue: m.db_color_blue,
		purple: m.db_color_purple,
		pink: m.db_color_pink,
		red: m.db_color_red
	};
	const COLORS = ['default', ...COLOR_NAMES];

	const id = $props.id();
	const at = $derived(field.options.findIndex((o) => o.id === optionId));
	const option = $derived(field.options[at]);
	let nameEl = $state<HTMLInputElement | undefined>(undefined);

	// Gone (deleted here or by a peer): back to the list.
	$effect(() => {
		if (option === undefined) ondone();
	});

	onMount(() => {
		const el = nameEl;
		if (el === undefined || option === undefined) return;
		el.value = option.name;
		el.focus();
		el.select();
	});

	/** The name as it stands, when not blank and changed. */
	function rename(): void {
		const name = nameEl?.value.trim() ?? '';
		if (option === undefined || name === '' || name === option.name) return;
		edit.renameOption(field.id, option.id, name);
	}

	function onNameKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			rename();
			ondone();
		}
	}

	function recolor(color: string): void {
		if (option !== undefined) edit.recolorOption(field.id, option.id, color === 'default' ? null : color);
	}

	/** Up: after the one two before it (first at the top); down: after the next one. */
	function move(down: boolean): void {
		if (option === undefined) return;
		if (down) {
			const next = field.options[at + 1];
			if (next !== undefined) edit.moveOption(field.id, option.id, next.id);
			return;
		}
		if (at <= 0) return;
		edit.moveOption(field.id, option.id, at >= 2 ? (field.options[at - 2]?.id ?? null) : null);
	}

	function remove(): void {
		if (option === undefined) return;
		const name = option.name;
		const deleted = edit.deleteOption(field.id, option.id);
		if (deleted) ondeleted?.(name);
		ondone();
	}
</script>

{#if option !== undefined}
	<div class="oe" data-option-edit>
		<div class="top">
			<button type="button" class="ib" aria-label={m.db_option_back()} title={m.db_option_back()} onclick={ondone}>
				<ArrowLeft size={15} aria-hidden="true" />
			</button>
			<input
				bind:this={nameEl}
				class="name"
				type="text"
				spellcheck="false"
				maxlength="200"
				aria-label={m.db_option_name()}
				placeholder={m.db_option_name()}
				onkeydown={onNameKeydown}
				onblur={rename}
			/>
		</div>
		<div class="sec" id={`${id}-colors`}>{m.db_option_color()}</div>
		<div class="list" role="radiogroup" aria-labelledby={`${id}-colors`}>
			{#each COLORS as color (color)}
				{@const on = (option.color ?? 'default') === color}
				<button type="button" class="pb" role="radio" aria-checked={on} onclick={() => recolor(color)}>
					<OptionPill name="" color={color === 'default' ? undefined : color} aria-hidden="true" />
					<span class="lb">{COLOR_WORDS[color]()}</span>
					{#if on}<Check size={14} aria-hidden="true" />{/if}
				</button>
			{/each}
		</div>
		{#if field.type === 'status'}
			<div class="sec" id={`${id}-groups`}>{m.db_option_group()}</div>
			<div class="list" role="radiogroup" aria-labelledby={`${id}-groups`}>
				{#each STATUS_GROUPS as group (group)}
					{@const on = (option.group ?? 'todo') === group}
					<button
						type="button"
						class="pb"
						role="radio"
						aria-checked={on}
						onclick={() => edit.setOptionGroup(field.id, option.id, group)}
					>
						<span class="lb">{statusGroupLabel(group)}</span>
						{#if on}<Check size={14} aria-hidden="true" />{/if}
					</button>
				{/each}
			</div>
		{/if}
		<div class="acts">
			<button type="button" class="pb" disabled={at <= 0} onclick={() => move(false)}>
				<ArrowUp size={14} aria-hidden="true" /><span class="lb">{m.db_option_up()}</span>
			</button>
			<button type="button" class="pb" disabled={at >= field.options.length - 1} onclick={() => move(true)}>
				<ArrowDown size={14} aria-hidden="true" /><span class="lb">{m.db_option_down()}</span>
			</button>
			<button type="button" class="pb danger" onclick={remove}>
				<Trash2 size={14} aria-hidden="true" /><span class="lb">{m.db_option_delete()}</span>
			</button>
		</div>
	</div>
{/if}

<style>
	/* offidia's option menu (db-popovers.css `.status-option-detail`, `.status-colors`). */
	.oe {
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow: auto;
	}

	.top {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.ib {
		display: grid;
		place-items: center;
		flex: none;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.ib:hover {
		background: var(--hover);
	}

	.name {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 14px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	.name:focus-visible {
		border-color: var(--accent);
	}

	.sec {
		padding: 8px 4px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.list {
		display: grid;
		gap: 1px;
	}

	.acts {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line);
		margin-top: 6px;
		padding-top: 4px;
	}

	.pb {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		border: 0;
		background: none;
		text-align: left;
		padding: 4px 6px;
		border-radius: 5px;
		cursor: pointer;
		font: inherit;
		font-size: 14px;
		color: var(--fg);
	}

	.pb:hover:not(:disabled) {
		background: var(--hover);
	}

	.pb:focus-visible,
	.ib:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.pb:disabled {
		color: var(--faint);
		cursor: default;
	}

	.pb.danger {
		color: var(--danger);
	}

	.lb {
		flex: 1;
	}

	.pb :global([data-option-pill]) {
		width: 18px;
		height: 18px;
		padding: 0;
	}
</style>
