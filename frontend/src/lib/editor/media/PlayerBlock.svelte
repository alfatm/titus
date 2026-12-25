<!--
	The video and the audio block (D-041), as offidia draws them (block-media.js:443-452, block-media.css:17-18): the
	browser's own player, `preload="metadata"` so a page of many loads none of their bytes until one is played — a video
	the page's width, at most 72vh high on a black ground, `playsinline`; an audio with its file's name above. Its tools
	are the picture's dark pill (Download, Replace, Caption), on the video's corner and at the end of the audio's name
	line, shown on hover and keyboard focus; where the page cannot change only Download stands.
	The player is drawn from an uploaded file or an `https` address alone (`playUrl`); another `src` says so where the
	player would stand. A file that does not load or that the browser cannot play says so, with Download, as a broken
	picture does. An empty block offers to add one, a running or failed upload answers through `UploadNote`, and the
	caption (D-026) sits under the player as under a picture. The player element is made once per address: an edit of
	the page, of this block's caption or of another block re-renders it without making it again, so playing goes on.
	On paper the player gives way to the file's name.
-->
<script lang="ts">
	import { Captions, Download, FileMusic, FilePlay, Music, Replace, Video } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import type { BlockView } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { downloadUrl } from './download';
	import { ACCEPT, unnamedFile } from './files';
	import { pickFile } from './pick';
	import { playUrl } from './src';
	import { uploadAsset } from './upload';
	import { uploads } from './uploads.svelte';
	import type { UploadMode } from './uploads.svelte';
	import UploadNote from './UploadNote.svelte';

	let {
		model,
		undo,
		id,
		view,
		kind,
		readonly = false,
		caption,
		onCaption
	}: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		view: BlockView;
		/** Which player the block is. */
		kind: 'video' | 'audio';
		readonly?: boolean;
		/** The block's caption editable, handed in by `Block.svelte` for as long as one is shown (D-026). */
		caption?: Snippet;
		/** Ask for a caption; absent where the block cannot change, and once one is shown. */
		onCaption?: () => void;
	} = $props();

	/** Where the player reads the file: an asset or an `https` address; undefined for any other `src`. */
	const url = $derived(playUrl(view.src));
	/** What this tab shows for the block's upload, if one runs or failed here. */
	const phase = $derived(uploads.of(id));
	/** The file did not load or does not play; cleared when `url` changes. */
	let broken = $state(false);

	$effect(() => {
		void url;
		broken = false;
	});

	/** The name shown above an audio and on paper: the stored one, else *Untitled file*. */
	const name = $derived(view.name === undefined || view.name === '' ? m.media_file_unnamed() : view.name);
	const video = $derived(kind === 'video');

	/** Pick a file of this kind and upload it for this block: `fill` on an empty block, `replace` on a shown one. */
	async function choose(mode: UploadMode): Promise<void> {
		const file = await pickFile(ACCEPT[kind]);
		if (file === null) return;
		await uploads.start({ model, undo }, id, kind, file, mode, uploadAsset);
	}

	/** Save the file under its stored name, else under the name an export gives it. */
	function download(): void {
		const shown = url;
		if (shown === undefined) return;
		downloadUrl(shown, view.name || unnamedFile(view.src ?? ''));
	}

	/** The press on a tool never moves the caret elsewhere (offidia's `onmousedown: preventDefault`). */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	function onError(): void {
		broken = true;
	}
</script>

<!-- The caption of a block that shows no player: under the offer or the note, so its words are never out of sight
	 (D-026). Only one already shown comes here: there is nothing to put a caption on. -->
{#snippet bareCaption()}
	{#if caption !== undefined}
		<div class="media-caption bare">{@render caption()}</div>
	{/if}
{/snippet}

{#snippet tools()}
	<div class="md-tools" role="toolbar" aria-label={video ? m.media_video_tools() : m.media_audio_tools()}>
		<button
			type="button"
			title={m.media_download()}
			aria-label={m.media_download()}
			onmousedown={keepCaret}
			onclick={download}
		><Download size={14} /></button>
		{#if !readonly}
			<button
				type="button"
				title={m.media_replace()}
				aria-label={m.media_replace()}
				onmousedown={keepCaret}
				onclick={() => void choose('replace')}
			><Replace size={14} /></button>
		{/if}
		{#if onCaption !== undefined && caption === undefined}
			<!-- The caption is asked for, not typed blind: with one shown this button is gone (D-026). -->
			<button
				type="button"
				title={m.media_caption()}
				aria-label={m.media_caption()}
				onmousedown={keepCaret}
				onclick={onCaption}
			><Captions size={14} /></button>
		{/if}
	</div>
{/snippet}

{#if view.src === undefined}
	{#if readonly}
		<!-- the history preview of an empty block shows nothing but its caption -->
	{:else if phase !== undefined}
		<UploadNote
			{phase}
			onretry={() => void uploads.retry(id)}
			ondismiss={() => uploads.dismiss(id)}
			onchoose={() => void choose('fill')}
		/>
	{:else}
		<button class="media-add" type="button" onmousedown={keepCaret} onclick={() => void choose('fill')}>
			{#if video}<Video size={16} />{:else}<Music size={16} />{/if}
			<span>{video ? m.media_add_video() : m.media_add_audio()}</span>
		</button>
	{/if}
	{@render bareCaption()}
{:else if url === undefined}
	<div class="media-missing">
		<span>{m.media_play_unreadable()}</span>
		<small>{view.src.slice(0, 200)}</small>
	</div>
	{@render bareCaption()}
{:else if broken}
	<div class="media-missing">
		<span>{video ? m.media_video_broken() : m.media_audio_broken()}</span>
		<small>{view.name || view.src.slice(0, 200)}</small>
		<button class="media-dl" type="button" onmousedown={keepCaret} onclick={download}>{m.media_download()}</button>
	</div>
	{@render bareCaption()}
{:else}
	<figure class="md" data-kind={kind}>
		{#if video}
			<div class="md-frame">
				<!-- svelte-ignore a11y_media_has_caption: a member's own recording carries no captions track. -->
				<video src={url} controls preload="metadata" playsinline aria-label={name} onerror={onError}></video>
				{@render tools()}
			</div>
		{:else}
			<div class="md-head">
				<span class="md-name">{name}</span>
				{@render tools()}
			</div>
			<audio src={url} controls preload="metadata" aria-label={name} onerror={onError}></audio>
		{/if}
		<!-- On paper the player shows nothing: the file's name stands in its place. -->
		<div class="md-print">
			{#if video}<FilePlay size={16} />{:else}<FileMusic size={16} />{/if}
			<span>{name}</span>
		</div>
		{#if caption !== undefined}
			<figcaption class="media-caption">{@render caption()}</figcaption>
		{/if}
	</figure>
	{#if phase !== undefined && !readonly}
		<UploadNote
			{phase}
			onretry={() => void uploads.retry(id)}
			ondismiss={() => uploads.dismiss(id)}
			onchoose={() => void choose('replace')}
		/>
	{/if}
{/if}

<style>
	.media-add {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		border: 0;
		background: var(--callout);
		border-radius: 6px;
		padding: 12px 16px;
		margin: 4px 0;
		color: var(--muted);
		font-size: 14px;
		cursor: pointer;
	}

	.media-add:hover {
		background: var(--hover);
	}

	/* offidia's `.img-missing` box, as a picture's note. */
	.media-missing {
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: var(--callout);
		border-radius: 6px;
		padding: 14px;
		margin: 4px 0;
		color: var(--muted);
		font-size: 14px;
	}

	.media-missing small {
		font-size: 11px;
		color: var(--faint);
		word-break: break-all;
	}

	.media-dl {
		align-self: flex-start;
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		padding: 1px 8px;
		cursor: pointer;
		font-size: 12px;
		color: var(--fg);
	}

	.media-dl:hover {
		background: var(--hover);
	}

	/* offidia's `.blk figure.md` (block-media.css:2). */
	figure {
		margin: 6px 0;
		min-width: 0;
	}

	.md-frame {
		position: relative;
	}

	/* offidia's `.md video` and `.md audio` (block-media.css:17-18). */
	video {
		display: block;
		width: 100%;
		max-height: 72vh;
		border-radius: 4px;
		background: #000;
	}

	audio {
		display: block;
		width: 100%;
	}

	/* The audio's name line, its tools at the end. */
	.md-head {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		margin-bottom: 4px;
	}

	.md-name {
		flex: 1;
		min-width: 0;
		font-size: 14px;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* The picture's dark pill (gutter-select.css:81-89): on the video's corner, at the end of the audio's name line;
	   shown on hover and keyboard focus. */
	.md-tools {
		display: flex;
		gap: 1px;
		padding: 2px;
		border-radius: 6px;
		background: rgba(30, 30, 30, 0.74);
		opacity: 0;
		transition: opacity 0.12s;
	}

	.md-frame .md-tools {
		position: absolute;
		top: 6px;
		right: 6px;
		z-index: 2;
	}

	figure:hover .md-tools,
	.md-tools:focus-within {
		opacity: 1;
	}

	@media (prefers-reduced-motion: reduce) {
		.md-tools {
			transition: none;
		}
	}

	.md-tools button {
		border: 0;
		background: none;
		color: #fff;
		width: 26px;
		height: 24px;
		padding: 0;
		border-radius: 4px;
		cursor: pointer;
		display: grid;
		place-items: center;
	}

	.md-tools button:hover {
		background: rgba(255, 255, 255, 0.2);
	}

	/* offidia's `.md-print` (block-media.css:44): the name, on paper only. */
	.md-print {
		display: none;
		align-items: center;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 6px;
		background: var(--callout);
		font-size: 14px;
	}

	.media-caption {
		font-size: 14px;
		color: var(--muted);
		padding-top: 6px;
		min-width: 0;
	}

	.media-caption.bare {
		padding-top: 2px;
	}

	@media print {
		.md-frame,
		.md-head,
		audio {
			display: none;
		}

		.md-print {
			display: flex;
			break-inside: avoid;
		}
	}
</style>
