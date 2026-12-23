<!--
	The page's icon above its title, as offidia's head renders it (`view-page.js:52-57`, D-021): with
	an icon it stands large and clicking it opens the emoji picker over it, *Remove* beside the search;
	without one, the hover row above the title (offidia's `main.css:45-53`) offers *Add icon*, whose
	picker has no *Remove* — there is nothing to remove. A set and a removal are one `structural` step
	each; picking the icon already shown writes nothing. The press on either trigger keeps the caret
	where it stands, as the callout's icon does. A read-only page shows the icon as plain text and
	offers nothing.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { ComponentProps } from 'svelte';

	import { SmilePlus } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import EmojiPicker from '#lib/ui/EmojiPicker.svelte';
	import IconMark from '#lib/ui/IconMark.svelte';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';

	let { model, undo, readonly = false }: { model: PageModel; undo: PageUndo; readonly?: boolean } = $props();

	/** The icon shown: what the model holds, kept current by `observeIcon`, a peer's change included. */
	// Deliberately bound to the initial `model` — one editor instance per page.
	// svelte-ignore state_referenced_locally
	let icon = $state(model.icon());

	// Observe from the moment this component comes into being, not from the first effect flush: a change
	// that arrives before the first tick still reaches the head. Deliberately bound to the initial
	// `model` — one editor instance per page.
	// svelte-ignore state_referenced_locally
	const stop = model.observeIcon(() => {
		icon = model.icon();
	});
	onDestroy(stop);

	/** Whether this head's emoji picker stands open. */
	let open = $state(false);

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
		open = false;
		if (emoji === icon) return;
		undo.structural(null, () => model.setIcon(emoji));
	}

	/** Close the picker, and one `structural` step takes the icon off. */
	function remove(): void {
		open = false;
		undo.structural(null, () => model.setIcon(null));
	}
</script>

{#if icon !== null}
	{#if readonly}
		<div class="page-icon"><IconMark value={icon} size={64} /></div>
	{:else}
		<Popover bind:open={open}>
			<PopoverTrigger>
				{#snippet render({ props })}
					<button
						{...props}
						class="page-icon"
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
{:else if !readonly}
	<div class="page-tools" class:shown={open}>
		<Popover bind:open={open}>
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

	.page-tools button {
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

	.page-tools button:hover {
		background: var(--hover);
		color: var(--muted);
	}

	:global(.page-head:hover) .page-tools button,
	.page-tools:has(:focus-visible) button,
	.page-tools.shown button {
		opacity: 1;
	}

	@media (hover: none) {
		.page-tools button {
			opacity: 1;
		}
	}
</style>
