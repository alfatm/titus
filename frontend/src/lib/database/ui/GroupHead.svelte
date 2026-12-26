<!--
	A group's heading (offidia's `groupHead`): the button that folds it, telling whether it is open, then what the group
	stands for (an option's pill, else its words, or no value of the property) and how many rows it holds. It spans the
	columns as one cell of the grid; Enter or Space on it folds, as the button does. A group within a group (D-072)
	stands indented under its group's heading.
-->
<script lang="ts">
	import { ChevronDown, ChevronRight } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { Field, Words } from '../types';
	import OptionPill from './OptionPill.svelte';
	import { groupLabel } from './group-label';
	import type { Line } from './lines';

	let {
		line,
		field,
		words,
		index,
		span,
		active,
		onfold,
		gutter = true
	}: {
		line: Line & { kind: 'head' };
		/** The property grouped by at the heading's level. */
		field: Field | undefined;
		words: Words;
		index: number;
		/** The columns the heading spans. */
		span: number;
		active: boolean;
		onfold: (key: string, folded: boolean) => void;
		/** A table's gutter before it; a list has none. */
		gutter?: boolean;
	} = $props();

	const group = $derived(line.group);
	/** What the group stands for, in words: a screen reader's name of the fold button too. */
	const label = $derived(groupLabel(group, field));
	const count = $derived(new Intl.NumberFormat(words.locale).format(group.rows.length));
</script>

<div role="row" class="tr gh" aria-rowindex={index}>
	{#if gutter}<div class="gut" role="none"></div>{/if}
	<div
		role="gridcell"
		class="ghc"
		tabindex={active ? 0 : -1}
		aria-colspan={span}
		aria-colindex={1}
		aria-expanded={!line.folded}
		style:padding-inline-start={line.depth === 1 ? '28px' : undefined}
		data-depth={line.depth ?? 0}
		data-cell
		data-line={line.key}
		data-col={0}
	>
		<button
			type="button"
			class="tg"
			tabindex="-1"
			aria-expanded={!line.folded}
			aria-label={label}
			title={line.folded ? m.db_group_unfold() : m.db_group_fold()}
			onclick={() => onfold(group.key, !line.folded)}
		>
			{#if line.folded}<ChevronRight size={14} aria-hidden="true" />{:else}<ChevronDown size={14} aria-hidden="true" />{/if}
		</button>
		{#if group.of.kind === 'option'}
			<OptionPill
				name={group.of.option.name}
				color={group.of.option.color}
				group={field?.type === 'status' ? (group.of.option.group ?? 'todo') : undefined}
			/>
		{:else}
			<span class="gl" class:faint={group.of.kind === 'none'}>{label}</span>
		{/if}
		<span class="cnt">{count}</span>
	</div>
</div>
