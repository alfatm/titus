<!--
	The page's tags under its title (offidia's `renderPageTags` and `openTagPop`, page-tags.js:87-144, D-047): the tags
	as coloured pills in key order, each with `×` on hover, and *+ Tag*. A press on a pill opens the search on `#tag`.
	Where the page cannot change — locked, in the trash, a version — the pills stand alone, and a press still searches.

	*+ Tag* opens the picker: the tags worn here with `×`, a field *Find or make a tag*, and the workspace's tags not worn
	here ranked as `tagRank` ranks them, each with how many pages wear it as the list answered, then *Make "name"* when no
	tag has that key. A pick takes the name the workspace already writes, empties the field and leaves the picker open
	for more; ↑/↓ move and wrap, Enter picks, Escape closes, Backspace in the empty field takes the last tag off. Each tag
	put on or taken off is one undo step. The workspace's list is asked each time the picker opens, never while the
	member types in the page. The index reads pages a few seconds late and the list does not say whether it counted this
	page, so its counts are shown as they came. A tag picked before the list answered takes the workspace's name once it
	does, as one more undo step, unless it was changed or taken off meanwhile.

	The row stands while the page wears a tag, or while `row` asks for it (*Add tag* above the title, which then calls
	`start`); `onRowDone` tells the owner the picker closed, and with no tag picked the row goes.
-->
<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';

	import { Plus, Tag, X } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { openSearch } from '#lib/search/search-dialog.svelte';
	import TagPill from './TagPill.svelte';
	import { tagClean, tagKey, tagRank, tagToken, TAGS_PER_PAGE, wornTags } from './model/tag';
	import type { WornTag } from './model/tag';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';

	let {
		model,
		undo,
		editable,
		row = false,
		onRowDone
	}: {
		model: PageModel;
		undo: PageUndo;
		/** Whether the tags can change here: false on a locked page, in the trash and in a version. */
		editable: boolean;
		/** The row asked for with no tag yet (*Add tag*). */
		row?: boolean;
		/** The picker closed: the owner stops asking for the row. */
		onRowDone?: () => void;
	} = $props();

	/** The most rows the picker lists (offidia's 100). */
	const LIMIT = 100;

	// Deliberately bound to the initial `model` — one editor instance per page.
	// svelte-ignore state_referenced_locally
	let tags = $state.raw(model.tags());
	// svelte-ignore state_referenced_locally
	const stop = model.observeTags(() => {
		tags = model.tags();
	});
	onDestroy(stop);

	let open = $state(false);
	let field: HTMLInputElement | undefined = $state();
	let list: HTMLDivElement | undefined = $state();
	let words = $state('');
	let active = $state(0);
	/** The workspace's tags, as the list answered; empty until it does. */
	let listed = $state.raw<WornTag[]>([]);
	/** Bumped by every ask, so an answer that comes after a newer ask is dropped. */
	let asks = 0;
	/** Whether the last ask is still waiting for its answer. */
	let asking = false;
	/** The tags picked while the list was asked, by key, in the name put on then. */
	let early = new Map<string, string>();

	const shown = $derived(tags.length > 0 || row || open);
	const worn = $derived(new Set(tags.map(tagKey)));

	/** One row of the picker's list: a workspace tag to put on, or the name typed to make. */
	interface Option {
		name: string;
		count: number | null;
	}

	const options: Option[] = $derived.by(() => {
		if (tags.length >= TAGS_PER_PAGE) return [];
		const name = tagClean(words);
		const key = name.toLowerCase();
		const out: Option[] = tagRank(
			listed.filter((one) => !worn.has(one.key)),
			words
		)
			.slice(0, LIMIT)
			.map((one) => ({ name: one.name, count: one.count }));
		if (key !== '' && !worn.has(key) && !listed.some((one) => one.key === key)) out.push({ name, count: null });
		return out;
	});
	const emptyText = $derived(
		worn.has(tagKey(words))
			? m.page_tags_worn()
			: tags.length >= TAGS_PER_PAGE
				? m.page_tags_limit({ n: TAGS_PER_PAGE })
				: m.page_tags_type()
	);

	// Each open asks the list again; a closed picker forgets its words.
	$effect(() => {
		if (!open) {
			words = '';
			return;
		}
		untrack(() => void load());
	});

	// Every refill starts on the first row.
	$effect(() => {
		void options;
		active = 0;
	});

	/** Ask the workspace's tags, then give each tag picked meanwhile the workspace's name. A failed ask leaves the
	 * list empty: a tag can still be made. */
	async function load(): Promise<void> {
		asks += 1;
		const ask = asks;
		asking = true;
		early = new Map();
		let answer: Array<{ name: string; count: number }> | null = null;
		try {
			answer = await api.pagesservice.tags.call();
		} catch {
			answer = null;
		}
		if (ask !== asks) return;
		asking = false;
		if (answer === null) return;
		listed = wornTags(answer);
		renameEarly(listed);
	}

	/** Each tag picked before the list answered, still worn in the name it was put on in, takes the name `list` writes
	 * it in: one undo step. One the member or a peer changed or took off since is left alone. */
	function renameEarly(list: readonly WornTag[]): void {
		const names = new Map(list.map((one) => [one.key, one.name]));
		const now = new Set(model.tags());
		const renames: Array<[string, string]> = [];
		for (const [key, put] of early) {
			const name = names.get(key);
			if (name !== undefined && name !== put && now.has(put)) renames.push([put, name]);
		}
		early = new Map();
		if (renames.length === 0) return;
		undo.structural(null, () => {
			for (const [put, name] of renames) {
				model.removeTag(put);
				model.addTag(name);
			}
		});
	}

	/** *Add tag*: the picker opens on the row the owner just asked for. */
	export function start(): void {
		open = true;
	}

	/** A press on a pill: the search, on the tag's token. */
	function search(name: string): void {
		openSearch(tagToken(name) + ' ');
	}

	/** Take `name` off: one undo step. */
	function remove(name: string): void {
		undo.structural(null, () => model.removeTag(name));
	}

	/** Put the option's tag on, in the name the workspace writes: one undo step; the field empties for the next. */
	function pick(option: Option | undefined): void {
		if (option === undefined) return;
		let put = false;
		undo.structural(null, () => {
			put = model.addTag(option.name);
		});
		if (put && asking) early.set(tagKey(option.name), tagClean(option.name));
		words = '';
		field?.focus();
	}

	async function onFieldKeydown(event: KeyboardEvent): Promise<void> {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (options.length === 0) return;
			const delta = event.key === 'ArrowDown' ? 1 : -1;
			active = (active + delta + options.length) % options.length;
			await tick();
			list?.querySelectorAll('[role="option"]')[active]?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			event.preventDefault();
			pick(options[active]);
		} else if (event.key === 'Backspace' && words === '' && tags.length > 0) {
			event.preventDefault();
			const last = tags[tags.length - 1];
			if (last !== undefined) remove(last);
		}
	}
</script>

{#if shown}
	<div class="page-tags" role="group" aria-label={m.page_tags()} data-page-tags>
		<span class="ptag-ic" aria-hidden="true"><Tag size={16} /></span>
		{#each tags as name (tagKey(name))}
			<span class="ptag">
				<TagPill {name}>
					<button
						type="button"
						class="ptag-b"
						title={m.page_tag_find()}
						aria-label={m.page_tag_find_named({ name })}
						onclick={() => search(name)}
					></button>
					{#if editable}
						<button
							type="button"
							class="x"
							title={m.page_tag_remove()}
							aria-label={m.page_tag_remove_named({ name })}
							onmousedown={(event) => event.preventDefault()}
							onclick={() => remove(name)}><X size={13} /></button
						>
					{/if}
				</TagPill>
			</span>
		{/each}
		{#if editable}
			<Popover
				bind:open
				onOpenChange={(next) => {
					if (!next) onRowDone?.();
				}}
			>
				<PopoverTrigger>
					{#snippet render({ props })}
						<button {...props} type="button" class="ptag-add" aria-label={m.page_tag_add()} data-tag-add>
							<Plus size={14} />
							{m.page_tags_add()}
						</button>
					{/snippet}
				</PopoverTrigger>
				<PopoverContent side="bottom" align="start" sideOffset={4} initialFocus={() => field} aria-label={m.page_tags()}>
					<div class="tp" data-tag-picker>
						{#if tags.length > 0}
							<div class="cur">
								{#each tags as name (tagKey(name))}
									<TagPill {name}>
										<button
											type="button"
											class="x shown"
											title={m.page_tag_remove()}
											aria-label={m.page_tag_remove_named({ name })}
											onmousedown={(event) => event.preventDefault()}
											onclick={() => remove(name)}><X size={13} /></button
										>
									</TagPill>
								{/each}
							</div>
						{/if}
						<input
							bind:this={field}
							bind:value={words}
							class="tq"
							type="text"
							spellcheck="false"
							placeholder={m.page_tags_find()}
							aria-label={m.page_tags_find()}
							role="combobox"
							aria-expanded="true"
							aria-controls="page-tag-options"
							onkeydown={onFieldKeydown}
						/>
						<div class="hint">{m.page_tags_hint()}</div>
						<div class="tl" id="page-tag-options" role="listbox" aria-label={m.page_tags()} bind:this={list}>
							{#each options as option, i (option.count === null ? '' : tagKey(option.name))}
								<!-- svelte-ignore a11y_click_events_have_key_events: the field drives the keys -->
								<div
									class="oi"
									class:active={i === active}
									role="option"
									tabindex="-1"
									aria-selected={i === active}
									onmousedown={(event) => event.preventDefault()}
									onmousemove={() => (active = i)}
									onclick={() => pick(option)}
								>
									{#if option.count === null}<span class="make">{m.page_tag_make()}</span>{/if}
									<TagPill name={option.name} />
									{#if option.count !== null}<small>{option.count}</small>{/if}
								</div>
							{/each}
							{#if options.length === 0}<div class="pad">{emptyText}</div>{/if}
						</div>
					</div>
				</PopoverContent>
			</Popover>
		{/if}
	</div>
{/if}

<style>
	/* offidia's page-tags.css: the row under the title, its pills, `×` and *+ Tag*. */
	.page-tags {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		margin: -6px 0 14px;
		min-height: 26px;
	}

	.ptag-ic {
		display: inline-flex;
		color: var(--faint);
		margin-right: 2px;
	}

	/* The pill's press covers the whole pill; `×` stands over it at its end. */
	.ptag {
		position: relative;
		display: inline-flex;
		max-width: 100%;
	}

	.ptag-b {
		position: absolute;
		inset: 0;
		border: 0;
		background: none;
		padding: 0;
		cursor: pointer;
		border-radius: 3px;
	}

	.ptag-b:hover {
		background: color-mix(in srgb, var(--fg) 8%, transparent);
	}

	.ptag-b:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.x {
		position: relative;
		margin-left: 4px;
		border: 0;
		background: none;
		padding: 0;
		color: var(--muted);
		display: inline-flex;
		border-radius: 3px;
		cursor: pointer;
		opacity: 0;
	}

	.x:hover {
		color: var(--fg);
		background: color-mix(in srgb, var(--fg) 12%, transparent);
	}

	.x.shown,
	.ptag:hover .x,
	.ptag:focus-within .x {
		opacity: 1;
	}

	@media (hover: none) {
		.x {
			opacity: 1;
		}
	}

	.ptag-add {
		border: 0;
		background: none;
		color: var(--faint);
		border-radius: 4px;
		padding: 1px 6px;
		cursor: pointer;
		font: inherit;
		font-size: 14px;
		display: inline-flex;
		align-items: center;
		gap: 0.2em;
		white-space: nowrap;
	}

	.ptag-add:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.ptag-add:focus-visible {
		outline: 2px solid var(--accent);
	}

	/* The picker (offidia's `.opop` of `openPickPop`). */
	.tp {
		width: min(320px, calc(100vw - 16px));
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 6px;
	}

	.cur {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-bottom: 6px;
	}

	.tq {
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

	.tq:focus-visible {
		border-color: var(--accent);
	}

	.hint {
		padding: 6px 8px 2px;
		font-size: 12px;
		color: var(--faint);
	}

	.tl {
		max-height: 280px;
		overflow: auto;
	}

	.oi {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border-radius: 5px;
		cursor: pointer;
		min-width: 0;
	}

	.oi.active {
		background: var(--hover);
	}

	.oi small {
		margin-left: auto;
		color: var(--faint);
		font-size: 12px;
	}

	.make {
		color: var(--faint);
		font-size: 14px;
	}

	.pad {
		padding: 5px 8px;
		color: var(--faint);
		font-size: 14px;
	}

	@media print {
		.ptag-add,
		.x {
			display: none;
		}
	}
</style>
