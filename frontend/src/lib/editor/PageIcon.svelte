<!--
	The page's icon above its title, as offidia's head renders it (`view-page.js:52-57`, D-021): with
	an icon it stands large and clicking it opens the emoji picker over it, *Remove* beside the search;
	without one, the hover row above the title (offidia's `main.css:45-53`) offers *Add icon*, whose
	picker has no *Remove* — there is nothing to remove. A set and a removal are one `structural` step
	each; picking the icon already shown writes nothing. The press on either trigger keeps the caret
	where it stands, as the callout's icon does. A read-only page shows the icon as plain text and
	offers nothing; a locked one (D-039) shows it so too, and its row keeps the live page's tools. While the page has no
	cover and can change, the row offers *Add cover* after *Add icon* (D-039), and while it wears no tag, *Add tag* after
	them (D-047). A set icon pops in, a changed one pops from a little smaller, and a removed one
	shrinks out where it stood — a peer's change and an undo alike, never on opening the page, none under
	reduced motion. The row also carries the tools the live page hands it (*Backlinks N*); with an icon it
	stands between the icon and the title, holding those tools only, as offidia's head (`view-page.js:86-99`).
-->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import type { ComponentProps, Snippet } from 'svelte';

	import { ImagePlus, SmilePlus, Tag } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import EmojiPicker from '#lib/ui/EmojiPicker.svelte';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { popIn, shrinkOut } from './motion';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';

	let {
		model,
		undo,
		readonly = false,
		locked = false,
		tools,
		addCover,
		addTag
	}: {
		model: PageModel;
		undo: PageUndo;
		readonly?: boolean;
		/** A locked page (D-039): the icon cannot change, the tools stand. */
		locked?: boolean;
		/** Buttons the live page hands the hover row (*Backlinks N*); with them the row stands under an icon too. */
		tools?: Snippet;
		/** *Add cover*, handed only while the page has none and can change. */
		addCover?: () => void;
		/** *Add tag*, handed only while the page wears none and can change. */
		addTag?: () => void;
	} = $props();

	/** The icon shown: what the model holds, kept current by `observeIcon`, a peer's change included. */
	// Deliberately bound to the initial `model` — one editor instance per page.
	// svelte-ignore state_referenced_locally
	let icon = $state(model.icon());

	/** The icon's element — the button, or the read-only mark: what the pop and the shrink act on. */
	let iconEl = $state<HTMLElement | null>(null);

	// Observe from the moment this component comes into being, not from the first effect flush: a change
	// that arrives before the first tick still reaches the head. Deliberately bound to the initial
	// `model` — one editor instance per page.
	// svelte-ignore state_referenced_locally
	const stop = model.observeIcon(() => {
		const was = icon;
		const next = model.icon();
		if (next === was) return;
		// offidia's `headIconAfter` (view-page.js:32-41): a removed icon's copy shrinks out where it stood, taken
		// before the element leaves; a set icon pops from .4 and a changed one from .7, once it stands.
		if (next === null && iconEl !== null) shrinkOut(iconEl);
		// A peer's set or removal swaps the head's branch: the picker that stood goes with its trigger,
		// and the other one does not open on its own.
		if ((next === null) !== (was === null)) {
			changeOpen = false;
			addOpen = false;
		}
		icon = next;
		if (next === null) return;
		void tick().then(() => {
			if (iconEl !== null) popIn(iconEl, was === null ? 0.4 : 0.7);
		});
	});
	onDestroy(stop);

	/** Whether the icon's own picker stands open; *Add icon*'s is apart, so a peer's set that swaps the
	 * branch mounts no popover already open. */
	let changeOpen = $state(false);
	/** Whether *Add icon*'s picker stands open. */
	let addOpen = $state(false);

	/** What `PopoverTrigger`'s `render` snippet hands the button to spread (as in `Block.svelte`). */
	type TriggerProps = Parameters<NonNullable<ComponentProps<typeof PopoverTrigger>['render']>>[0]['props'];

	/** The trigger's own mousedown — the kit's, chained through `props` — then `preventDefault`: the
	 * caret and the selection stay where they were (offidia keeps it where it was). */
	function triggerMousedown(props: TriggerProps, event: MouseEvent): void {
		const original = props.onmousedown;
		if (typeof original === 'function') (original as (event: MouseEvent) => void)(event);
		event.preventDefault();
	}

	/** Close the picker, and one `structural` step sets the icon. Picking the icon already shown
	 * records nothing (as the callout's `pickIcon`). */
	function pick(emoji: string): void {
		changeOpen = false;
		addOpen = false;
		if (emoji === icon) return;
		undo.structural(null, () => model.setIcon(emoji));
	}

	/** Close the picker, and one `structural` step takes the icon off. */
	function remove(): void {
		changeOpen = false;
		undo.structural(null, () => model.setIcon(null));
	}
</script>

{#if icon !== null}
	{#if readonly || locked}
		<div class="page-icon" bind:this={iconEl}><IconMark value={icon} size={64} /></div>
	{:else}
		<Popover bind:open={changeOpen}>
			<PopoverTrigger>
				{#snippet render({ props })}
					<button
						{...props}
						class="page-icon"
						bind:this={iconEl}
						aria-label={m.page_icon_change()}
						title={m.page_icon_change()}
						onmousedown={(event) => triggerMousedown(props, event)}
					><IconMark value={icon} size={64} /></button>
				{/snippet}
			</PopoverTrigger>
			<PopoverContent side="bottom" align="start" sideOffset={4}>
				<EmojiPicker onPick={pick} onRemove={remove} icons />
			</PopoverContent>
		</Popover>
	{/if}
{/if}
{#if !readonly && ((icon === null && !locked) || addCover !== undefined || addTag !== undefined || tools !== undefined)}
	<div class="page-tools" class:shown={addOpen && icon === null}>
		{#if icon === null && !locked}
			<Popover bind:open={addOpen}>
				<PopoverTrigger>
					{#snippet render({ props })}
						<button
							{...props}
							aria-label={m.page_icon_add()}
							onmousedown={(event) => triggerMousedown(props, event)}
						>
							<SmilePlus size={16} />
							{m.page_icon_add()}
						</button>
					{/snippet}
				</PopoverTrigger>
				<PopoverContent side="bottom" align="start" sideOffset={4}>
					<EmojiPicker onPick={pick} icons />
				</PopoverContent>
			</Popover>
		{/if}
		{#if addCover !== undefined}
			<button type="button" data-add-cover onmousedown={(event) => event.preventDefault()} onclick={addCover}>
				<ImagePlus size={16} />
				{m.page_cover_add()}
			</button>
		{/if}
		{#if addTag !== undefined}
			<button type="button" data-add-tag onmousedown={(event) => event.preventDefault()} onclick={addTag}>
				<Tag size={16} />
				{m.page_tag_add()}
			</button>
		{/if}
		{@render tools?.()}
	</div>
{/if}

<style>
	/* offidia's main.css:42-44 — the icon itself, and its button's ground on hover. */
	.page-icon {
		font-size: 64px;
		line-height: 1.1;
		width: fit-content;
		border-radius: 6px;
		margin-bottom: 6px;
	}

	button.page-icon {
		border: 0;
		background: none;
		padding: 0;
		cursor: pointer;
	}

	button.page-icon:hover {
		background: var(--hover);
	}

	/* offidia's main.css:47-53 — the hover row above the title: invisible until the head is hovered,
	   the button holds a focus or stands with its picker open, or the screen is touch-only. */
	.page-tools {
		height: 28px;
		display: flex;
		align-items: center;
		gap: 2px;
		margin-left: -6px;
	}

	.page-tools :global(button) {
		border: 0;
		background: none;
		color: var(--faint);
		border-radius: 4px;
		padding: 2px 6px;
		font-size: 14px;
		display: inline-flex;
		align-items: center;
		gap: 0.45em;
		white-space: nowrap;
		cursor: pointer;
		opacity: 0;
	}

	.page-tools :global(button:hover) {
		background: var(--hover);
		color: var(--muted);
	}

	:global(.page-head:hover) .page-tools :global(button),
	.page-tools:has(:focus-visible) :global(button),
	.page-tools.shown :global(button) {
		opacity: 1;
	}

	@media (hover: none) {
		.page-tools :global(button) {
			opacity: 1;
		}
	}
</style>
