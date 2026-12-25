<!--
	The link card (D-027): a plain click on a link leaves the caret where the browser put it and stands
	this card 6 px under the link — the address (at most 60 characters; a mention of the open page reads
	that page's title), then *Open*, *Edit* and *Remove*. `PageEditor.svelte` mounts it once and hands
	it the clicked link; it hides when the caret leaves the link, on Escape, on a click outside it, or
	the moment the link is gone, and a `mousedown` on it is prevented so the caret stays where it stands.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import { ExternalLink, LinkOff, Pencil } from '@lucide/svelte';

	import { openTitle } from '#lib/collab/open-title.svelte';
	import * as m from '#lib/paraglide/messages.js';

	import { editableCtx } from './assist';
	import { startLink } from './format-bar.svelte';
	import { openHref, removeLink } from './link';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';
	import type { EditorNav } from './nav';

	let { model, undo, nav, blocks, link, onclose }: {
		model: PageModel;
		undo: PageUndo;
		nav: EditorNav;
		blocks: HTMLElement | null;
		/** The clicked `<a>`, null while the card hides. */
		link: HTMLAnchorElement | null;
		onclose: () => void;
	} = $props();

	let cardEl = $state<HTMLElement | null>(null);
	/** Where the card stands, once measured: fixed, under the link, left-aligned with it, clamped in. */
	let left = $state(0);
	let top = $state(0);

	$effect(() => {
		const a = link;
		if (a === null || cardEl === null) return;
		const rect = a.getBoundingClientRect();
		left = Math.max(8, Math.min(rect.left, window.innerWidth - cardEl.offsetWidth - 8));
		top = rect.bottom + 6;
	});

	const href = $derived(link?.getAttribute('href') ?? '');

	/** The address, at most 60 characters, an ellipsis past that; a mention of the open page shows
	 * that page's title in its place. */
	const shown = $derived.by(() => {
		if (href.startsWith('#p/') && openTitle.id === href.slice(3)) return openTitle.title;
		return href.length > 60 ? href.slice(0, 60) + '…' : href;
	});

	// The link leaving the document closes the card at once, whoever took it out: a peer's edit, an undo, a
	// re-render of the block.
	$effect(() => {
		const a = link;
		if (a === null) return;
		const watch = new MutationObserver(() => {
			if (!a.isConnected) onclose();
		});
		watch.observe(blocks ?? document.body, { childList: true, subtree: true });
		return () => watch.disconnect();
	});

	// The card dies when the caret leaves the link or the link leaves the document (its own buttons
	// answered the click before either could move anything).
	const onSelectionChange = (): void => {
		const a = link;
		if (a === null) return;
		if (!a.isConnected) {
			onclose();
			return;
		}
		const sel = document.getSelection();
		if (sel === null || sel.rangeCount === 0) {
			onclose();
			return;
		}
		const n = sel.getRangeAt(0).startContainer;
		const e = n.nodeType === 1 ? (n as Element) : n.parentElement;
		if (e === null || !a.contains(e)) onclose();
	};
	document.addEventListener('selectionchange', onSelectionChange);
	onDestroy(() => document.removeEventListener('selectionchange', onSelectionChange));

	function onKeydown(event: KeyboardEvent): void {
		if (link !== null && event.key === 'Escape') onclose();
	}

	/** *Edit*: the link's own characters are selected, then the bar's address field takes over. */
	function edit(): void {
		const a = link;
		if (a === null) return;
		const sel = document.getSelection();
		if (sel === null) return;
		const r = document.createRange();
		r.selectNodeContents(a);
		sel.removeAllRanges();
		sel.addRange(r);
		onclose();
		startLink({ model, undo, nav, blocks });
	}

	/** *Remove*: the link goes out of the document, its characters kept — stored in the text it stands in, a
	 * table cell's included (D-031). */
	function remove(): void {
		const a = link;
		if (a === null) return;
		const el = a.closest<HTMLElement>('.txt');
		if (el === null) return;
		const ctx = editableCtx({ model, undo, nav }, el);
		if (ctx === null) return;
		onclose();
		removeLink(ctx, a);
	}
</script>

<svelte:window onkeydown={onKeydown} />

{#if link !== null}
	<!-- svelte-ignore a11y_click_events_have_key_events: the card's buttons are real buttons; the
	     div's own mousedown and click only hold the caret and keep the click from closing it. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the `mousedown` prevention is what
	     keeps the caret where the click put it; Escape on the window closes the card. -->
	<div
		bind:this={cardEl}
		class="linkcard"
		data-card="link"
		role="group"
		aria-label={m.link_card()}
		style="left:{left}px; top:{top}px"
		onmousedown={(event) => event.preventDefault()}
		onclick={(event) => event.stopPropagation()}
	>
		<span class="addr" title={href}>{shown}</span>
		<button type="button" data-link="open" title={m.link_open()} onclick={() => openHref(href)}>
			<ExternalLink size={14} />
		</button>
		<button type="button" data-link="edit" title={m.link_edit()} onclick={edit}>
			<Pencil size={14} />
		</button>
		<button type="button" data-link="remove" title={m.link_remove()} onclick={remove}>
			<LinkOff size={14} />
		</button>
	</div>
{/if}

<style>
	/* the card on the format bar's own layer: over the page, under the menu and the dialogs. */
	.linkcard {
		position: fixed;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 1px;
		max-width: calc(100vw - 16px);
		padding: 3px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--glass-shadow);
	}

	.linkcard .addr {
		max-width: 46ch;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--muted);
		font-size: 13px;
		padding: 0 4px;
	}

	.linkcard button {
		border: 0;
		background: none;
		color: var(--fg);
		font: inherit;
		line-height: 1;
		border-radius: 4px;
		padding: 4px 6px;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
	}

	.linkcard button:hover {
		background: var(--hover);
	}
</style>
