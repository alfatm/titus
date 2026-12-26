<!--
	The frame of a list picked by typing (offidia's `openPickPop`, as `PageTags` has it): a popover at the cell holding
	what is chosen, a field that finds, a hint and the rows. ↑/↓ move and wrap, Enter picks the active row (one
	chosen already in a single choice stays, and the list closes), Backspace in an empty field takes the last chosen one off, → at the field's end opens what the active row offers (an option's
	editor); Tab and Shift+Tab close towards the next or the previous cell, Escape or a press outside closes where it
	stands. A `panel` stands in the list's place while it is given (an option being edited), and Escape then goes back to
	the list. A key of an input method's composition is the composition's. The field holds the focus; the active row is
	told to a screen reader as the field's active descendant, the chosen ones as selected.
-->
<script lang="ts" generics="T">
	import { tick, untrack } from 'svelte';
	import type { Snippet } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import type { CloseTo } from './cell-ask';

	let {
		anchor,
		label,
		placeholder,
		hint,
		items,
		key,
		selected,
		section,
		multi,
		empty,
		query = $bindable(''),
		pick,
		removeLast,
		drill,
		close,
		back,
		head,
		row,
		panel
	}: {
		anchor: HTMLElement;
		/** What the picker is, for a screen reader. */
		label: string;
		placeholder: string;
		hint: string;
		items: readonly T[];
		key: (item: T) => string;
		/** Whether a row is chosen. */
		selected: (item: T) => boolean;
		/** The heading a row stands under, shown before the first row of each (a status's group); its rows say it too. */
		section?: (item: T) => string;
		multi: boolean;
		/** What the list says when it has no row. */
		empty: string;
		query?: string;
		pick: (item: T) => void;
		/** Backspace in the empty field. */
		removeLast?: () => void;
		/** → at the field's end on the active row. */
		drill?: (item: T) => void;
		close: (to: CloseTo) => void;
		/** Escape while `panel` stands. */
		back?: () => void;
		/** What is chosen, above the field. */
		head?: Snippet;
		row: Snippet<[T]>;
		panel?: Snippet;
	} = $props();

	const id = $props.id();
	let field = $state<HTMLInputElement | null | undefined>(undefined);
	let list = $state<HTMLDivElement | undefined>(undefined);
	let active = $state(0);
	let closed = false;
	/** The field that last took the focus: each new one takes it, on opening (the kit's initial focus finds no field while
	 * it is still being drawn) and back from a panel. */
	let focused: HTMLInputElement | null | undefined;

	$effect(() => {
		const el = field;
		if (el === undefined || el === null || el === focused) return;
		focused = el;
		el.focus();
	});

	// A new list starts on its first row, the whole list of a single choice on the row chosen; a shorter one keeps the
	// active row within it.
	$effect(() => {
		const whole = query === '';
		active = untrack(() => (whole && !multi ? Math.max(0, items.findIndex(selected)) : 0));
		if (untrack(() => active) > 0) void tick().then(showActive);
	});
	$effect(() => {
		if (active >= items.length) active = Math.max(0, items.length - 1);
	});

	/** Bring the active row into the list's window. */
	function showActive(): void {
		list?.querySelector(`#${CSS.escape(`${id}-${active}`)}`)?.scrollIntoView({ block: 'nearest' });
	}

	/** Close once, towards `to`. */
	function shut(to: CloseTo): void {
		if (closed) return;
		closed = true;
		close(to);
	}

	/** Pick `item`; the field empties for the next. */
	function choose(item: T | undefined): void {
		if (item === undefined) return;
		pick(item);
		query = '';
		field?.focus();
	}

	async function onKeydown(event: KeyboardEvent): Promise<void> {
		if (event.isComposing || event.keyCode === 229) return;
		const el = field;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (items.length === 0) return;
			active = (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
			await tick();
			showActive();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const item = items[active];
			// Enter takes a row, never a single choice off: the one chosen stays (Backspace, or a press on it, takes it off)
			if (item !== undefined && !multi && selected(item)) shut('stay');
			else choose(item);
		} else if (event.key === 'Tab') {
			event.preventDefault();
			shut(event.shiftKey ? 'back' : 'next');
		} else if (event.key === 'Backspace' && query === '' && removeLast !== undefined) {
			event.preventDefault();
			removeLast();
		} else if (event.key === 'ArrowRight' && drill !== undefined && el && el.selectionStart === query.length) {
			const item = items[active];
			if (item === undefined) return;
			event.preventDefault();
			drill(item);
		}
	}
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next, details) => {
		if (next) return;
		if (panel !== undefined && details.reason === 'escape-key') {
			details.cancel();
			back?.();
			return;
		}
		shut('stay');
	}}
>
	<PopoverContent class="db-picker" {anchor} side="bottom" align="start" sideOffset={4} initialFocus={() => field} aria-label={label}>
		<div class="pk" data-picker>
			{#if panel !== undefined}
				{@render panel()}
			{:else}
				{#if head !== undefined}<div class="cur">{@render head()}</div>{/if}
				<input
					bind:this={field}
					bind:value={query}
					class="pq"
					type="text"
					spellcheck="false"
					{placeholder}
					aria-label={placeholder}
					role="combobox"
					aria-expanded="true"
					aria-autocomplete="list"
					aria-controls={`${id}-list`}
					aria-activedescendant={items.length === 0 ? undefined : `${id}-${active}`}
					onkeydown={onKeydown}
				/>
				<div class="hint" id={`${id}-hint`}>{hint}</div>
				<div
					class="pl"
					id={`${id}-list`}
					role="listbox"
					aria-label={label}
					aria-multiselectable={multi}
					aria-describedby={`${id}-hint`}
					bind:this={list}
				>
					{#each items as item, i (key(item))}
						{@const heading = section?.(item)}
						{#if heading !== undefined && (i === 0 || section?.(items[i - 1]) !== heading)}
							<div class="sec" role="presentation">{heading}</div>
						{/if}
						<!-- svelte-ignore a11y_click_events_have_key_events: the field drives the keys -->
						<div
							class="oi"
							class:active={i === active}
							id={`${id}-${i}`}
							role="option"
							tabindex="-1"
							aria-selected={selected(item)}
							onmousedown={(event) => event.preventDefault()}
							onmousemove={() => (active = i)}
							onclick={() => choose(item)}
						>
							{@render row(item)}
						</div>
					{/each}
					{#if items.length === 0}<div class="pad">{empty}</div>{/if}
				</div>
			{/if}
		</div>
	</PopoverContent>
</Popover>

<style>
	/* offidia's `.dbpop.wide` box and its `.opop` (db-popovers.css). The content is the kit's element. */
	:global(.db-picker[data-slot='popover-content']) {
		z-index: 55;
	}

	.pk {
		width: min(320px, calc(100vw - 16px));
		max-height: min(70vh, 460px);
		display: flex;
		flex-direction: column;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 6px;
		font-size: 14px;
		color: var(--fg);
	}

	.cur {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-bottom: 6px;
	}

	.cur:empty {
		display: none;
	}

	.pq {
		width: 100%;
		font: inherit;
		font-size: 14px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	.pq:focus-visible {
		border-color: var(--accent);
	}

	.hint {
		padding: 6px 8px 2px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.pl {
		min-height: 0;
		overflow: auto;
	}

	.oi {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 30px;
		padding: 2px 4px 2px 8px;
		border-radius: 5px;
		cursor: pointer;
		min-width: 0;
	}

	.oi.active {
		background: var(--hover);
	}

	.sec {
		padding: 8px 8px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.pad {
		padding: 5px 8px;
		color: var(--faint);
	}
</style>
