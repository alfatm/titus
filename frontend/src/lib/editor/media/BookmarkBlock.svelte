<!--
	The bookmark block (D-043), offidia's card (`bookmarkCard`, block-media.js:345-366, block-media.css:7-16): the page's
	title — else its host, else the address — its description in two lines at most, the address with the site's small
	icon, and its picture at the right; the whole card a link opening in a new tab, with no referrer. The title, the
	description, the picture and the icon are what the server read of the page (D-042), filled outside undo when the
	bookmark is made, or what a member wrote in *Edit bookmark*; the picture and the icon are shown only from uploaded
	files, and one that does not load goes. An address that is no web address says so where the card would stand; an
	empty block offers the address field. The caption (D-026) sits under the card. Where the page can change, the card's
	corner holds *Edit* and *Caption*; on paper the card prints as it stands.
-->
<script lang="ts">
	import { Bookmark, Captions, Globe, Pencil } from '@lucide/svelte';
	import { untrack } from 'svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import type { BlockView } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { bookmarkShown } from './bookmark';
	import { bookmarkEditing, editBookmark } from './bookmark-edit.svelte';
	import BookmarkEdit from './BookmarkEdit.svelte';
	import { hostOf } from './embed-url';
	import { changeAddress } from './link-place';
	import { assetIdOf, mediaUrl, webSrc } from './src';

	let {
		model,
		undo,
		id,
		view,
		readonly = false,
		caption,
		onCaption
	}: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		view: BlockView;
		readonly?: boolean;
		/** The block's caption editable, handed in by `Block.svelte` for as long as one is shown (D-026). */
		caption?: Snippet;
		/** Ask for a caption; absent where the block cannot change, and once one is shown. */
		onCaption?: () => void;
	} = $props();

	// A bookmark back from a removal (an undo) whose preview came while it was gone asks for it again.
	$effect(() => {
		if (!readonly) untrack(() => bookmarkShown(model, id));
	});

	/** The page the card opens: a web address as stored, else undefined (a peer's `javascript:` never reaches `href`). */
	const url = $derived(webSrc(view.src));
	const host = $derived(hostOf(url));
	const title = $derived(view.name || host || url || '');
	/** The picture and the icon, shown only from uploaded files. */
	const thumbUrl = $derived(assetIdOf(view.thumb) === undefined ? undefined : mediaUrl(view.thumb));
	const iconUrl = $derived(assetIdOf(view.icon) === undefined ? undefined : mediaUrl(view.icon));
	/** The picture or the icon did not load; cleared when it changes. */
	let thumbBroken = $state(false);
	let iconBroken = $state(false);
	$effect(() => {
		void thumbUrl;
		thumbBroken = false;
	});
	$effect(() => {
		void iconUrl;
		iconBroken = false;
	});

	/** The press on a tool never moves the caret elsewhere. */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}
</script>

{#snippet bareCaption()}
	{#if caption !== undefined}
		<div class="media-caption bare">{@render caption()}</div>
	{/if}
{/snippet}

{#if view.src === undefined}
	{#if !readonly}
		<button class="media-add" type="button" onmousedown={keepCaret} onclick={() => changeAddress({ model, undo }, id, 'bookmark', null)}>
			<Bookmark size={16} />
			<span>{m.bookmark_add()}</span>
		</button>
	{/if}
	{@render bareCaption()}
{:else if url === undefined}
	<div class="media-missing">
		<span>{m.bookmark_unreadable()}</span>
		<small>{view.src.slice(0, 200)}</small>
	</div>
	{@render bareCaption()}
{:else}
	<figure class="bm-fig">
		<a class="bm" href={url} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" draggable="false">
			<span class="bm-t">
				<span class="bm-title">{title}</span>
				{#if view.desc}<span class="bm-desc">{view.desc}</span>{/if}
				<span class="bm-url">
					{#if iconUrl !== undefined && !iconBroken}
						<img src={iconUrl} alt="" onerror={() => (iconBroken = true)} />
					{:else}
						<Globe size={14} />
					{/if}
					<span>{url}</span>
				</span>
			</span>
			{#if thumbUrl !== undefined && !thumbBroken}
				<span class="bm-img"><img src={thumbUrl} alt="" loading="lazy" onerror={() => (thumbBroken = true)} /></span>
			{/if}
		</a>
		{#if !readonly}
			<div class="md-tools" role="toolbar" aria-label={m.bookmark_tools()}>
				<button
					type="button"
					title={m.bookmark_edit()}
					aria-label={m.bookmark_edit()}
					onmousedown={keepCaret}
					onclick={() => editBookmark(id, null)}
				><Pencil size={14} /></button>
				{#if onCaption !== undefined && caption === undefined}
					<button type="button" title={m.media_caption()} aria-label={m.media_caption()} onmousedown={keepCaret} onclick={onCaption}
						><Captions size={14} /></button
					>
				{/if}
			</div>
		{/if}
		{#if caption !== undefined}
			<figcaption class="media-caption">{@render caption()}</figcaption>
		{/if}
	</figure>
{/if}
{#if !readonly && bookmarkEditing.id === id}
	<BookmarkEdit {model} {undo} {id} />
{/if}

<style>
	.bm-fig {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 6px 0;
		min-width: 0;
	}

	/* offidia's `.bm` card (block-media.css:7-16). */
	.bm {
		display: flex;
		border: 1px solid var(--line);
		border-radius: 6px;
		overflow: hidden;
		color: var(--fg);
		text-decoration: none;
		break-inside: avoid;
	}

	.bm:hover {
		background: var(--hover);
	}

	.bm:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.bm-t {
		flex: 1;
		min-width: 0;
		padding: 12px 14px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		justify-content: center;
	}

	.bm-title {
		font-size: 14px;
		font-weight: 500;
		line-height: 1.4;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bm-desc {
		font-size: 12px;
		color: var(--muted);
		line-height: 1.45;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.bm-url {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		line-height: 1.4;
		margin-top: 2px;
		min-width: 0;
		color: var(--muted);
	}

	.bm-url img {
		width: 16px;
		height: 16px;
		flex: none;
		border-radius: 2px;
	}

	.bm-url span {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bm-img {
		flex: 0 0 33%;
		max-width: 240px;
		min-height: 106px;
		position: relative;
		border-left: 1px solid var(--line);
	}

	.bm-img img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	@media (max-width: 560px) {
		.bm-img {
			display: none;
		}
	}

	/* The card's corner tools (offidia's `.md-tools`, block-media.css:42-45), shown on hover and keyboard focus. */
	.md-tools {
		position: absolute;
		top: 6px;
		right: 6px;
		z-index: 2;
		display: flex;
		gap: 4px;
		opacity: 0;
	}

	.bm-fig:hover .md-tools,
	.md-tools:focus-within {
		opacity: 1;
	}

	.md-tools button {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 1px solid var(--line);
		background: var(--bg);
		color: var(--fg);
		border-radius: 4px;
		cursor: pointer;
	}

	.md-tools button:hover {
		background: var(--hover);
	}

	.media-add {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		border: 1px dashed var(--line);
		background: none;
		border-radius: 6px;
		padding: 10px 14px;
		margin: 4px 0;
		font: inherit;
		font-size: 14px;
		color: var(--muted);
		cursor: pointer;
	}

	.media-add:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.media-missing {
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: var(--callout);
		border-radius: 6px;
		padding: 10px 14px;
		margin: 4px 0;
		color: var(--muted);
		font-size: 14px;
	}

	.media-missing small {
		font-size: 12px;
		color: var(--faint);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.media-caption {
		font-size: 14px;
		color: var(--muted);
		min-width: 0;
	}

	.media-caption.bare {
		padding-top: 6px;
	}

	@media (prefers-reduced-motion: no-preference) {
		.md-tools {
			transition: opacity 0.12s;
		}
	}

	@media print {
		.md-tools {
			display: none;
		}
	}
</style>
