<!--
	offidia's *Under* button (search.js:63, `openLoc` at 113-153): a bar button that opens a pick
	list under itself — a filter field and the pages it offers — narrowing the search to one page
	and the pages under it. The list keeps the search list's keys: ↑/↓ move and wrap, Enter picks,
	the keys of an input method are left alone, and the pointer moving over a row makes it active.
	Every refill starts on the first row; the first fill after an open, on the chosen place
	(offidia's `fill(true)`). Picking sets the place and closes; closing — a pick, Escape, a press
	outside — hands the focus back with `onClosed`, which puts it in the dialog's search field.

	A `Popover` of the menu kit, unlike the dialog itself: opened inside the dialog's content it
	renders into the dialog's own container, so the modal dialog does not make it inert.
-->
<script lang="ts">
	import { Check, ChevronDown, FileText, Globe } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';
	import { tick } from 'svelte';
	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { placeOptions } from './pickers';
	import type { PlaceOption } from './pickers';
	import { stepActive } from './search';

	let {
		tree,
		recentIds,
		chosen,
		onPick,
		onClosed
	}: {
		tree: Page[];
		recentIds: string[];
		chosen: string | null;
		onPick: (id: string | null) => void;
		onClosed: () => void;
	} = $props();

	let open = $state(false);
	let field: HTMLInputElement | undefined = $state();
	let list: HTMLDivElement | undefined = $state();
	let words = $state('');
	let active = $state(0);
	// Plain, not state: the first fill after every open starts on the chosen place, every refill
	// on the first row — and closing arms the next open as a first fill.
	let firstFill = true;

	const options = $derived(
		placeOptions(tree, recentIds, chosen, words, m.editor_ph_title(), m.search_loc_all())
	);
	const place = $derived(chosen === null ? null : (tree.find((one) => one.id === chosen) ?? null));
	const label = $derived(byPlace(place));
	// The kit's trigger takes its classes as one string; `on` marks a chosen place, as in the bar.
	const buttonClass = $derived(chosen === null ? 'pick-btn' : 'pick-btn on');

	/** What the button reads: *All locations*, or *Under {title}* beside the page's own icon. */
	function byPlace(one: Page | null): string {
		if (one === null) return m.search_loc_all();
		return m.search_loc_under({ title: one.title === '' ? m.editor_ph_title() : one.title });
	}

	// The list's opening rules, as an effect so each refill re-aims `active`: while closed, the
	// field empties and the next open is a first fill; while open, the first fill lands on the
	// chosen place and every later one on the first row.
	$effect(() => {
		if (!open) {
			firstFill = true;
			words = '';
			return;
		}
		void options;
		if (firstFill) {
			firstFill = false;
			const at = options.findIndex((one) => one.id === chosen);
			active = at < 0 ? 0 : at;
		} else {
			active = 0;
		}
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
			pick(options[active]);
		}
	}

	/**
	 * A chosen place: the pick, the close, and the focus home. The kit's `onOpenChange` only
	 * speaks for closings it starts itself — Escape, a press outside — so a pick hands the focus
	 * back itself, and one `onClosed` runs whichever way the list closes.
	 */
	function pick(option: PlaceOption | undefined): void {
		if (option === undefined) return;
		open = false;
		onPick(option.id);
		onClosed();
	}
</script>

<Popover
	bind:open
	onOpenChange={(next) => {
		if (!next) onClosed();
	}}
>
	<PopoverTrigger class={buttonClass} title={m.search_loc()} aria-haspopup="listbox">
		{#if drawableIcon(place?.icon) !== null}<span><IconMark value={place?.icon} /></span>{/if}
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
			placeholder={m.search_loc_filter()}
			aria-label={m.search_loc()}
			onkeydown={onFieldKeydown}
		/>
		<div class="pl" role="listbox" bind:this={list}>
			{#each options as option, i (option.id ?? '')}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="oi"
					class:active={i === active}
					role="option"
					tabindex="-1"
					aria-selected={option.id === chosen}
					onmousedown={(event) => event.preventDefault()}
					onmousemove={() => (active = i)}
					onclick={() => pick(option)}
				>
					<span>
						{#if option.id === null}
							<Globe size={16} />
						{:else if drawableIcon(option.icon) !== null}
							<IconMark value={option.icon} />
						{:else}
							<FileText size={16} />
						{/if}
					</span>
					<span class="pt">{option.title}</span>
					{#if option.path !== ''}<small>{option.path}</small>{/if}
					{#if option.id === chosen}<span class="ck"><Check size={16} /></span>{/if}
				</div>
			{/each}
			{#if options.length === 0}<div class="pad">{m.menu_no_results()}</div>{/if}
		</div>
	</PopoverContent>
</Popover>
