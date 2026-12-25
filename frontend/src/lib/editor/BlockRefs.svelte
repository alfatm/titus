<!--
	A block's counter of the blocks of other pages that link to it (D-034): `↩ N` in the row's right margin at its
	first line, after the comment badge `💬 N` (`CommentBadge.svelte`), where Logseq and Roam stand their reference
	count — a mark that reads at a glance, clear of the gutter's handle on the left. A click opens the list under it:
	one row per source, the page's icon and title and the block's text in small type, each a real link to the block — a
	plain click opens it in this tab and jumps to the block, a modified or middle click is the browser's own. The
	press keeps the caret where it stands and starts no band; the list opening and closing leave the focus there too.
	The badge is reached by Tab too: opened by the keyboard, the list takes the focus on its first row, the arrows,
	Home and End walk its rows, and closing gives the focus back to the badge.
	Drawn from the page's backlinks, on the live page only.
-->
<script lang="ts">
	import type { ComponentProps } from 'svelte';

	import { goto } from '$app/navigation';
	import { FileText } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { requestBlockJump } from './block-jump.svelte';
	import { datesInWords } from './date-text';
	import type { BlockRefSource } from './page-ops';

	/** The blocks linking to this one, at least one. */
	let { refs }: { refs: readonly BlockRefSource[] } = $props();

	/** Whether the list stands open. */
	let open = $state(false);
	/** The list was last opened by the keyboard (Enter or Space on the badge): it takes the focus. */
	let byKeys = $state(false);

	const label = $derived(m.block_refs_title({ count: refs.length }));

	/** What `PopoverTrigger`'s `render` snippet hands the badge to spread (as in `PageIcon`). */
	type TriggerProps = Parameters<NonNullable<ComponentProps<typeof PopoverTrigger>['render']>>[0]['props'];

	/** The trigger's own mousedown — the kit's, chained through `props` — then `preventDefault` and
	 * `stopPropagation`: the caret stays where it was and no band starts (offidia's `onmousedown`). */
	function badgeMousedown(props: TriggerProps, event: MouseEvent): void {
		const original = props.onmousedown;
		if (typeof original === 'function') (original as (event: MouseEvent) => void)(event);
		event.preventDefault();
		event.stopPropagation();
	}

	/** A press of a pointer opens the list for the mouse, then the trigger's own pointerdown. */
	function badgePointerdown(props: TriggerProps, event: PointerEvent): void {
		byKeys = false;
		const original = props.onpointerdown;
		if (typeof original === 'function') (original as (event: PointerEvent) => void)(event);
	}

	/** Enter or Space opens the list for the keyboard, then the trigger's own keydown, which opens it. */
	function badgeKeydown(props: TriggerProps, event: KeyboardEvent): void {
		if (event.key === 'Enter' || event.key === ' ') byKeys = true;
		const original = props.onkeydown;
		if (typeof original === 'function') (original as (event: KeyboardEvent) => void)(event);
	}

	/** The trigger's own click, then `stopPropagation`: the page under it never reads the click as its own. A click
	 * no key and no pointer made (a screen reader's) opens the list for the keyboard too. */
	function badgeClick(props: TriggerProps, event: MouseEvent): void {
		if (!open && event.detail === 0) byKeys = true;
		const original = props.onclick;
		if (typeof original === 'function') (original as (event: MouseEvent) => void)(event);
		event.stopPropagation();
	}

	/** A plain left click opens the source's block in this tab and closes the list; anything else — a modifier,
	 * another button — is the browser's (a new tab opens at the block through its hash). */
	function follow(event: MouseEvent, ref: BlockRefSource): void {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		open = false;
		requestBlockJump(ref.pageId, ref.blockId);
		void goto(`/p/${ref.pageId}#${ref.blockId}`);
	}

	/** The arrows, Home and End move the focus along the rows, the last row's next being the first. */
	function walk(event: KeyboardEvent): void {
		const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
		if (!keys.includes(event.key)) return;
		const box = event.currentTarget as HTMLElement;
		const rows = [...box.querySelectorAll<HTMLElement>('a.ref')];
		if (rows.length === 0) return;
		event.preventDefault();
		const at = rows.indexOf(document.activeElement as HTMLElement);
		let next = 0;
		if (event.key === 'End') next = rows.length - 1;
		else if (event.key === 'ArrowDown') next = (at + 1) % rows.length;
		else if (event.key === 'ArrowUp') next = at <= 0 ? rows.length - 1 : at - 1;
		rows[next]?.focus();
	}

	/** Escape closes the open list and goes no further: the caret is still in a block, which would take the key too
	 * and select itself (`keys.ts`). */
	function closeOnEscape(event: KeyboardEvent): void {
		if (!open || event.key !== 'Escape') return;
		event.preventDefault();
		event.stopPropagation();
		open = false;
	}
</script>

<svelte:window onkeydowncapture={closeOnEscape} />

<Popover bind:open={open}>
	<PopoverTrigger>
		{#snippet render({ props })}
			<button
				{...props}
				type="button"
				class="refs-badge"
				contenteditable="false"
				title={label}
				aria-label={label}
				onpointerdown={(event) => badgePointerdown(props, event)}
				onkeydown={(event) => badgeKeydown(props, event)}
				onmousedown={(event) => badgeMousedown(props, event)}
				onclick={(event) => badgeClick(props, event)}
			>↩<span>{refs.length}</span></button>
		{/snippet}
	</PopoverTrigger>
	<PopoverContent
		side="bottom"
		align="end"
		sideOffset={4}
		initialFocus={byKeys ? 'auto' : 'none'}
		finalFocus={byKeys ? 'trigger' : 'none'}
		class="refs-pop"
		aria-label={m.block_refs_list()}
		onkeydown={walk}
	>
		{#each refs as ref (`${ref.pageId}#${ref.blockId}`)}
			<a class="ref" href="/p/{ref.pageId}#{ref.blockId}" onclick={(event) => follow(event, ref)}>
				<span class="ref-i">{#if drawableIcon(ref.icon) !== null}<IconMark value={ref.icon} />{:else}<FileText size={16} />{/if}</span>
				<span class="ref-t">{ref.title === '' ? m.editor_ph_title() : ref.title}</span>
				{#if ref.text !== ''}<small>{datesInWords(ref.text, new Date(), getLocale())}</small>{/if}
			</a>
		{/each}
	</PopoverContent>
</Popover>

<style>
	/* offidia's comments.css:6-7,41 — the comment badge's look; the row's marks place it in the right margin,
	   after 💬 N when the block has comments. Narrow, the number hidden. */
	.refs-badge {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		border: 0;
		background: none;
		color: var(--muted);
		font-size: 12px;
		line-height: 1.4;
		padding: 2px 3px;
		border-radius: 4px;
		cursor: pointer;
		white-space: nowrap;
		user-select: none;
	}

	.refs-badge:hover {
		background: var(--hover);
		color: var(--fg);
	}

	@media (max-width: 760px) {
		.refs-badge {
			padding: 2px 1px;
		}

		.refs-badge span {
			display: none;
		}
	}

	/* The list: the backlinks list's rows in a box. */
	:global(.refs-pop) {
		display: flex;
		flex-direction: column;
		background: var(--bg);
		box-shadow: var(--shadow);
		border-radius: 8px;
		padding: 4px;
		min-width: 220px;
		max-width: 340px;
		max-height: 320px;
		overflow-y: auto;
		font-size: 14px;
	}

	.ref {
		display: flex;
		flex: none;
		gap: 8px;
		align-items: baseline;
		padding: 3px 6px;
		border-radius: 4px;
		color: var(--fg);
		text-decoration: none;
		min-width: 0;
	}

	.ref:hover {
		background: var(--hover);
	}

	.ref-i {
		display: inline-flex;
		flex: none;
		align-self: center;
	}

	.ref-t {
		font-weight: 500;
	}

	.ref small {
		color: var(--faint);
		font-size: 12px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
