<!--
	The *Created by* button (Notion's, added to offidia's bar per D-018): it opens a pick list
	under itself — a filter field and the members who created a page of the tree, each with how
	many pages they created — keeping the search to pages by the chosen members. A pick toggles
	the member and keeps the list open, since several may stand chosen at once. The list keeps the
	search list's keys, and every refill — an open included — starts on the first row. Closing, by
	Escape or a press outside, hands the focus back with `onClosed`.

	Only members who created a standing page are offered: there is no member list to read names
	from yet (the members lane). Like `PlacePicker`, a `Popover` opened inside the dialog's content,
	so the modal dialog does not make it inert.
-->
<script lang="ts">
	import { Check, ChevronDown } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';
	import { tick } from 'svelte';
	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { authorOptions } from './pickers';
	import { stepActive } from './search';

	let {
		tree,
		chosen,
		onToggle,
		onClosed
	}: {
		tree: Page[];
		chosen: string[];
		onToggle: (id: string) => void;
		onClosed: () => void;
	} = $props();

	let open = $state(false);
	let field: HTMLInputElement | undefined = $state();
	let list: HTMLDivElement | undefined = $state();
	let words = $state('');
	let active = $state(0);

	const locale = $derived(getLocale());
	const options = $derived(authorOptions(tree, words, locale));
	// The chosen members, in the order the member picked them: the button reads the first name.
	const picked = $derived(chosen.map((id) => authorOptions(tree, '', locale).find((one) => one.id === id)));
	const label = $derived(buttonLabel());
	// The kit's trigger takes its classes as one string; `on` marks a chosen member, as in the bar.
	const buttonClass = $derived(chosen.length === 0 ? 'pick-btn' : 'pick-btn on');

	/** What the button reads: *Created by*, *Created by {name}*, or *Created by {name} +{n}*. */
	function buttonLabel(): string {
		const first = picked[0];
		if (picked.length === 0 || first === undefined) return m.search_by();
		if (picked.length === 1) return m.search_by_one({ name: first.name });
		return m.search_by_more({ name: first.name, n: picked.length - 1 });
	}

	// Every refill makes the first row active, and the field starts empty on each open.
	$effect(() => {
		if (!open) {
			words = '';
			return;
		}
		void options;
		active = 0;
	});

	/** The keys of the search list, on the picker's own field. */
	async function onFieldKeydown(event: KeyboardEvent): Promise<void> {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (options.length === 0) return;
			const delta: 1 | -1 = event.key === 'ArrowDown' ? 1 : -1;
			active = stepActive(active, delta, options.length);
			await tick();
			const row = list?.querySelectorAll('.oi')[active];
			row?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const one = options[active];
			if (one !== undefined) onToggle(one.id);
		}
	}
</script>

<Popover
	bind:open
	onOpenChange={(next) => {
		if (!next) onClosed();
	}}
>
	<PopoverTrigger class={buttonClass} title={m.search_by()} aria-haspopup="listbox">
		<span>{label}</span>
		<ChevronDown size={14} />
	</PopoverTrigger>
	<PopoverContent
		class="search-pick"
		side="bottom"
		align="start"
		sideOffset={4}
		initialFocus={() => field}
		finalFocus="none"
	>
		<input
			bind:this={field}
			bind:value={words}
			class="pq"
			type="text"
			spellcheck="false"
			placeholder={m.search_by_filter()}
			aria-label={m.search_by()}
			onkeydown={onFieldKeydown}
		/>
		<div class="pl" role="listbox" bind:this={list}>
			{#each options as one, i (one.id)}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="oi"
					class:active={i === active}
					role="option"
					tabindex="-1"
					aria-selected={chosen.includes(one.id)}
					onmousedown={(event) => event.preventDefault()}
					onmousemove={() => (active = i)}
					onclick={() => onToggle(one.id)}
				>
					<span class="pt">{one.name}</span>
					<small>{one.pages}</small>
					{#if chosen.includes(one.id)}<span class="ck"><Check size={16} /></span>{/if}
				</div>
			{/each}
			{#if options.length === 0}<div class="pad">{m.menu_no_results()}</div>{/if}
		</div>
	</PopoverContent>
</Popover>
