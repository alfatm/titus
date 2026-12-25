<!--
	The emoji picker, offidia's emoji tab (`emoji.js:307-349`): a search field, a row of jump buttons —
	one per category, *Recent* first when there is a recent list — and a scrolling area of grids. With a
	blank query it shows the recent picks (when any) then one section per category; with a query, one
	grid of `searchEmoji` hits or *No results*. A jump button scrolls its section to the top; Enter in
	the field picks the first hit. A pick stores it as recent and hands it to `onPick`.

	With the optional `onRemove` a *Remove* text button stands at the right end of the search field's
	row and a click on it calls that — closing the popover stays the caller's.

	The content of a popover, not a popover: the caller owns the `Popover` (as `PlacePicker` does its).
	The kit's `initialFocus` default — the content's first focusable element — lands the focus in the
	search field, which stands first, when it opens. Styles follow offidia's `.ep-*` and `.emoji-grid`
	(icon-cover.css:9-21), scoped here.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { EMOJI_DATA } from './emoji-data';
	import type { EmojiCategory } from './emoji-data';
	import { EMOJI_CATS, recentEmoji, rememberEmoji, searchEmoji } from './emoji';
	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import IconMark from './IconMark.svelte';
	import { iconIndex, iconValue } from './page-icon';

	let { onPick, onRemove, icons = false }: { onPick: (emoji: string) => void; onRemove?: () => void; icons?: boolean } = $props();

	let scroll = $state<HTMLDivElement | null>(null);
	let words = $state('');
	let tab = $state<'emoji' | 'icons'>('emoji');
	let active = $state(0);
	function readColor(): string {
		try {
			const color = localStorage.getItem('titus:icon-color') ?? '';
			return COLOR_NAMES.includes(color) ? color : '';
		} catch { return ''; }
	}
	let color = $state(readColor());
	/** The icon set, loaded when the *Icons* tab first shows: it stays out of the main bundle. */
	let iconSet = $state.raw<Awaited<ReturnType<typeof iconIndex>> | null>(null);
	$effect(() => {
		if (tab !== 'icons' || iconSet !== null) return;
		let alive = true;
		void iconIndex().then((loaded) => { if (alive) iconSet = loaded; });
		return () => { alive = false; };
	});
	const iconHits = $derived(iconSet === null ? [] : iconSet.searchIcons(words, 300));
	/** The icons whose cells have come near the visible part of the list; a drawn icon stays drawn. */
	let drawn = $state.raw<ReadonlySet<string>>(new Set());
	// One observer on the scroller, 200px ahead of each edge: a cell draws (and fetches its icon) only as
	// it nears the view, by the wheel or by the arrows' `scrollIntoView`. The cells hold their size, so
	// nothing jumps when one draws. Every new list of hits watches its own cells.
	$effect(() => {
		const box = scroll;
		void iconHits;
		if (box === null || tab !== 'icons') return;
		const observer = new IntersectionObserver(
			(entries) => {
				const near = entries.filter((one) => one.isIntersecting).map((one) => (one.target as HTMLElement).dataset.icon ?? '');
				const fresh = near.filter((name) => name !== '' && !drawn.has(name));
				if (fresh.length > 0) drawn = new Set([...drawn, ...fresh]);
			},
			{ root: box, rootMargin: '200px 0px' }
		);
		for (const cell of box.querySelectorAll<HTMLElement>('[data-icon]')) observer.observe(cell);
		return () => observer.disconnect();
	});
	const colorLabels: Record<string, () => string> = {
		'': m.color_default, gray: m.color_gray, brown: m.color_brown, orange: m.color_orange,
		yellow: m.color_yellow, green: m.color_green, blue: m.color_blue, purple: m.color_purple,
		pink: m.color_pink, red: m.color_red
	};

	function chooseColor(next: string): void {
		color = next;
		try { localStorage.setItem('titus:icon-color', next); } catch { /* This tab keeps the choice. */ }
	}

	function iconKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229 || iconHits.length === 0) return;
		const delta: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -9, ArrowDown: 9 };
		if (event.key === 'Enter') {
			event.preventDefault();
			onPick(iconValue(iconHits[Math.min(active, iconHits.length - 1)], color));
		} else if (event.key in delta) {
			event.preventDefault();
			active = (Math.min(active, iconHits.length - 1) + delta[event.key] % iconHits.length + iconHits.length) % iconHits.length;
			scroll?.querySelectorAll('button')[active]?.scrollIntoView({ block: 'nearest' });
		}
	}

	const recent = $derived(recentEmoji());
	const hits = $derived(searchEmoji(words));
	const searching = $derived(words.trim() !== '');

	/** The category label message by category. */
	const CAT_LABEL: Record<EmojiCategory, () => string> = {
		people: m.emoji_cat_people,
		nature: m.emoji_cat_nature,
		food: m.emoji_cat_food,
		activity: m.emoji_cat_activity,
		travel: m.emoji_cat_travel,
		objects: m.emoji_cat_objects,
		symbols: m.emoji_cat_symbols,
		flags: m.emoji_cat_flags
	};

	/** The words of every emoji the data holds, by emoji. */
	const WORDS = new Map<string, string>(EMOJI_DATA.map(([emoji, word]) => [emoji, word]));

	/** The emoji of one category, with their words, in `EMOJI_DATA`'s order; built once. */
	const BY_CAT = new Map<EmojiCategory, Array<readonly [string, string]>>();
	for (const [emoji, word, cat] of EMOJI_DATA) {
		const list = BY_CAT.get(cat);
		if (list === undefined) BY_CAT.set(cat, [[emoji, word]]);
		else list.push([emoji, word]);
	}

	/** The words of a stored recent emoji; one the data does not hold names itself. */
	function wordsOf(emoji: string): string {
		return WORDS.get(emoji) ?? emoji;
	}

	/** offidia's `jump`: the section's top becomes the scroll's. */
	function jump(cat: string): void {
		const box = scroll;
		if (box === null) return;
		const section = box.querySelector<HTMLElement>(`[data-cat="${cat}"]`);
		if (section === null) return;
		box.scrollTop = section.offsetTop;
	}

	/** A pick, offidia's `pick` minus the tabs: remembered, then handed over (the caller closes). */
	function pick(emoji: string): void {
		rememberEmoji(emoji);
		onPick(emoji);
	}

	/** Enter picks the first hit; a composition's Enter belongs to the IME, *No results* answers nothing. */
	function onFieldKeydown(event: KeyboardEvent): void {
		if (tab === 'icons') {
			iconKeydown(event);
			return;
		}
		if (event.isComposing || event.key !== 'Enter') return;
		event.preventDefault();
		const first = searchEmoji(words)[0];
		if (first === undefined) return;
		pick(first);
	}
</script>

<div class="ep">
	<div class="ep-row">
		<input
			bind:value={words}
			class="ep-field"
			type="text"
			spellcheck="false"
			placeholder={m.emoji_search_placeholder()}
			aria-label={m.emoji_search_label()}
			onkeydown={onFieldKeydown}
			oninput={() => (active = 0)}
		/>
		{#if onRemove !== undefined}
			<button type="button" class="ep-remove" onclick={onRemove}>{m.emoji_remove()}</button>
		{/if}
	</div>
	{#if icons}
		<div class="ep-tabs" role="tablist">
			<button type="button" role="tab" aria-selected={tab === 'emoji'} onclick={() => { tab = 'emoji'; active = 0; }}>{m.picker_tab_emoji()}</button>
			<button type="button" role="tab" aria-selected={tab === 'icons'} onclick={() => { tab = 'icons'; active = 0; }}>{m.picker_tab_icons()}</button>
		</div>
	{/if}
	{#if tab === 'icons'}
		<div class="ep-colors" role="radiogroup" aria-label={m.color_section()}>
			{#each ['', ...COLOR_NAMES] as option (option)}
				<button type="button" role="radio" aria-label={colorLabels[option]()} aria-checked={color === option}
					style:color={option === '' ? 'var(--fg)' : `var(--t-${option})`} onclick={() => chooseColor(option)}>●</button>
			{/each}
		</div>
		<div class="ep-scroll" bind:this={scroll}>
			{#if iconHits.length}
				<div class="emoji-grid">
					{#each iconHits as name, index (name)}
						<button type="button" aria-label={name} class:active={active === index} data-icon={name}
							onkeydown={iconKeydown} onclick={() => onPick(iconValue(name, color))}>
							{#if drawn.has(name)}<IconMark value={iconValue(name, color)} size={20} />{/if}
						</button>
					{/each}
				</div>
			{:else}
				<div class="ep-none">{m.emoji_none()}</div>
			{/if}
		</div>
	{:else}
	<div class="ep-cats" class:hidden={searching}>
		{#if recent.length > 0}
			<button type="button" title={m.emoji_recent()} onclick={() => jump('recent')}>🕘</button>
		{/if}
		{#each EMOJI_CATS as [cat, glyph] (cat)}
			<button type="button" title={CAT_LABEL[cat]()} onclick={() => jump(cat)}>{glyph}</button>
		{/each}
	</div>
	<div class="ep-scroll" bind:this={scroll}>
		{#if searching}
			{#if hits.length > 0}
				<div class="emoji-grid">
					{#each hits as emoji (emoji)}
						<button type="button" aria-label={wordsOf(emoji)} onclick={() => pick(emoji)}>
							{emoji}
						</button>
					{/each}
				</div>
			{:else}
				<div class="ep-none">{m.emoji_none()}</div>
			{/if}
		{:else}
			{#if recent.length > 0}
				<div class="ep-sec" data-cat="recent">{m.emoji_recent()}</div>
				<div class="emoji-grid">
					{#each recent as emoji (emoji)}
						<button type="button" aria-label={wordsOf(emoji)} onclick={() => pick(emoji)}>
							{emoji}
						</button>
					{/each}
				</div>
			{/if}
			{#each EMOJI_CATS as [cat] (cat)}
				{@const list = BY_CAT.get(cat) ?? []}
				<div class="ep-sec" data-cat={cat}>{CAT_LABEL[cat]()}</div>
				<div class="emoji-grid">
					{#each list as [emoji, word] (emoji)}
						<button type="button" aria-label={word} onclick={() => pick(emoji)}>{emoji}</button>
					{/each}
				</div>
			{/each}
		{/if}
	</div>
	{/if}
</div>

<style>
	.ep-tabs, .ep-colors {
		display: flex;
		gap: 2px;
		padding: 4px 0;
	}

	.ep-tabs button, .ep-colors button {
		border: 0;
		border-radius: 5px;
		background: none;
		padding: 4px 6px;
		cursor: pointer;
	}

	.ep-tabs button[aria-selected='true'], .ep-colors button[aria-checked='true'],
	.emoji-grid button.active {
		background: var(--press);
	}
	/* ---- offidia's icon-cover.css:9-21, the picker's half, at 9 columns of 32px cells ---- */
	.ep {
		width: 320px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 8px;
	}

	.ep-row {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.ep-field {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 13px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	/* *Remove*, at the field's row end: offidia's picker footer as a plain text button. */
	.ep-remove {
		border: 0;
		background: none;
		font: inherit;
		font-size: 12px;
		color: var(--faint);
		padding: 5px 8px;
		border-radius: 6px;
		cursor: pointer;
		white-space: nowrap;
	}

	.ep-remove:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.ep-cats {
		display: flex;
		gap: 1px;
		padding: 4px 0 4px;
	}

	.ep-cats.hidden {
		display: none;
	}

	.ep-cats button {
		flex: 1;
		border: 0;
		background: none;
		height: 28px;
		border-radius: 5px;
		cursor: pointer;
		font-size: 16px;
		padding: 0;
		filter: grayscale(0.6);
		opacity: 0.7;
	}

	.ep-cats button:hover {
		background: var(--hover);
		filter: none;
		opacity: 1;
	}

	.ep-scroll {
		height: 280px;
		overflow: auto;
		position: relative;
	}

	.ep-sec {
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
		padding: 8px 2px 4px;
	}

	.ep-none {
		padding: 24px 8px;
		color: var(--faint);
		text-align: center;
	}

	.emoji-grid {
		display: grid;
		grid-template-columns: repeat(9, 1fr);
	}

	.emoji-grid button {
		border: 0;
		background: none;
		font-size: 20px;
		height: 32px;
		border-radius: 5px;
		cursor: pointer;
		padding: 0;
		line-height: 1;
	}

	.emoji-grid button:hover {
		background: var(--hover);
	}
</style>
