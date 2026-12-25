<!--
	offidia's *Tags* button (search.js:66, `openTagPick` at 75-112): a bar button that opens a pick list under itself — a
	filter field and the workspace's tags (D-047), each with how many pages wear it, ranked as `tagRank` ranks them, a
	tick on those the query asks for. A pick puts the tag's token in the query, or takes it out when it stood there, and
	closes; closing hands the focus back with `onClosed`. The list keeps the search list's keys: ↑/↓ move and wrap, Enter
	picks, the keys of an input method are left alone, and the pointer moving over a row makes it active. The button
	wears `on` while the query names a tag. Like `PlacePicker`, a `Popover` opened inside the dialog's content, so the
	modal dialog does not make it inert.
-->
<script lang="ts">
	import { Check, ChevronDown, Tag } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';
	import { tick } from 'svelte';
	import TagPill from '#lib/editor/TagPill.svelte';
	import { tagRank } from '#lib/editor/model/tag';
	import type { WornTag } from '#lib/editor/model/tag';
	import * as m from '#lib/paraglide/messages.js';
	import { stepActive } from './search';
	import { tagQuery, wornKeys } from './tag-query';

	let {
		tags,
		query,
		onPick,
		onClosed
	}: {
		tags: WornTag[];
		/** The dialog's query: which tags it names. */
		query: string;
		onPick: (name: string) => void;
		onClosed: () => void;
	} = $props();

	/** The most rows the list shows (offidia's 100). */
	const LIMIT = 100;

	let open = $state(false);
	let field: HTMLInputElement | undefined = $state();
	let list: HTMLDivElement | undefined = $state();
	let words = $state('');
	let active = $state(0);

	const options = $derived(tagRank(tags, words).slice(0, LIMIT));
	const ticked = $derived(wornKeys(query));
	const buttonClass = $derived(tagQuery(query).tags.length > 0 ? 'pick-btn on' : 'pick-btn');

	// Every refill, an open included, starts on the first row; a closed list forgets its words.
	$effect(() => {
		if (!open) {
			words = '';
			return;
		}
		void options;
		active = 0;
	});

	async function onFieldKeydown(event: KeyboardEvent): Promise<void> {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (options.length === 0) return;
			active = stepActive(active, event.key === 'ArrowDown' ? 1 : -1, options.length);
			await tick();
			list?.querySelectorAll('.oi')[active]?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			event.preventDefault();
			pick(options[active]);
		}
	}

	/** A picked tag: the close, the query changed, the focus home. */
	function pick(option: WornTag | undefined): void {
		if (option === undefined) return;
		open = false;
		onPick(option.name);
		onClosed();
	}
</script>

<Popover
	bind:open
	onOpenChange={(next) => {
		if (!next) onClosed();
	}}
>
	<PopoverTrigger class={buttonClass} title={m.search_tags_filter()} aria-haspopup="listbox" data-search-tags>
		<Tag size={14} />
		<span>{m.search_tags()}</span>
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
			placeholder={m.search_tags_find()}
			aria-label={m.search_tags_filter()}
			onkeydown={onFieldKeydown}
		/>
		<div class="pl" role="listbox" aria-label={m.search_tags()} bind:this={list}>
			{#each options as option, i (option.key)}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="oi"
					class:active={i === active}
					role="option"
					tabindex="-1"
					aria-selected={ticked.has(option.key)}
					onmousedown={(event) => event.preventDefault()}
					onmousemove={() => (active = i)}
					onclick={() => pick(option)}
				>
					<TagPill name={option.name} />
					<small>{option.count}</small>
					{#if ticked.has(option.key)}<span class="ck"><Check size={16} /></span>{/if}
				</div>
			{/each}
			{#if options.length === 0}<div class="pad">{m.menu_no_results()}</div>{/if}
		</div>
	</PopoverContent>
</Popover>
