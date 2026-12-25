<!--
	The file block as offidia's file card (`mediaFileCard`, block-media.js:421-437; `.md-file`,
	block-media.css:33-39): the icon its name's extension picks, the name, its size — a remote file's host
	with it — and *Download* or *Open*. A click on the card saves the file (Titus has no file viewer in v1):
	an asset or a `data:` source carries `download`, an `http(s)` one opens in a new tab, `noopener
	noreferrer`. An empty block offers *Add a file*; a running or failed upload answers through `UploadNote`,
	as the image block's does; a `src` no browser opens says so where a card would stand. Under the card
	sits the block's own shared text as its caption (D-026), the editable `Block.svelte` owns and hands in
	as `caption`; *Caption* is the card's ask for one. A caption the block holds stays under *Add a file* or the
	unreadable note too, read and edited there, with no *Caption* to ask for one. `readonly` shows the card and
	its caption alone. A PDF block (D-041) draws its card here too, `kind` `pdf`: its picker offers PDFs, its upload
	lands in a PDF block, and its empty block offers *Add a PDF*.
-->
<script lang="ts">
	import {
		Captions,
		File,
		FileArchive,
		FileImage,
		FileMusic,
		FilePlay,
		FileSpreadsheet,
		FileText,
		Paperclip,
		Presentation
	} from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import type { BlockView } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { ACCEPT, fileShape, fmtBytes, unnamedFile } from './files';
	import type { FileShape } from './files';
	import { pickFile } from './pick';
	import { isRemote, mediaUrl } from './src';
	import { uploadAsset } from './upload';
	import { uploads } from './uploads.svelte';
	import type { UploadMode } from './uploads.svelte';
	import UploadNote from './UploadNote.svelte';

	let { model, undo, id, view, kind = 'file', readonly = false, caption, onCaption }: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		view: BlockView;
		/** The block's type: a file, or a PDF whose card this is. */
		kind?: 'file' | 'pdf';
		readonly?: boolean;
		/** The block's caption editable, handed in by `Block.svelte` for as long as one is shown (D-026). */
		caption?: Snippet;
		/** Ask for a caption; absent where the block cannot change, and once one is shown. */
		onCaption?: () => void;
	} = $props();

	/** The card's Lucide mark by the file's look (offidia's `fileIcon`, block-media.js:94-105). */
	const ICON: Record<FileShape, typeof FileText> = {
		pdf: FileText,
		video: FilePlay,
		audio: FileMusic,
		archive: FileArchive,
		sheet: FileSpreadsheet,
		slides: Presentation,
		doc: FileText,
		image: FileImage,
		other: File
	};

	/** Where the card links: `mediaUrl`'s answer for the stored `src` — an asset, an `http(s)` address or a
	 * picture's `data:` URL; undefined for anything else, which is the unreadable note's turn. */
	const url = $derived(mediaUrl(view.src));
	/** This block's upload in this tab; undefined while none runs and none failed. */
	const phase = $derived(uploads.of(id));
	/** The block's stored name; an empty one is none. */
	const stored = $derived(view.name === '' ? undefined : view.name);
	/** The card's words: the stored name, else *Untitled file*. */
	const name = $derived(stored ?? m.media_file_unnamed());
	const remote = $derived(isRemote(view.src));
	/** An asset or a `data:` source saves under the stored name, else under `unnamedFile` (the name an export gives
	 * it too), never under the card's *Untitled file*; a remote link's `download` the browser would only ignore, so
	 * it opens in a new tab instead. */
	const downloadable = $derived(url !== undefined && !remote);
	const downloadName = $derived(downloadable ? (stored ?? unnamedFile(view.src ?? '')) : undefined);
	const host = $derived(remote ? hostOf(view.src ?? '') : '');
	/** The small line: the size and, for a remote file, its host — either alone when the other is empty. */
	const sub = $derived(
		[view.size === undefined ? '' : fmtBytes(view.size), host].filter((piece) => piece !== '').join(' · ')
	);
	/** The card's mark, capitalised as Svelte wants a component reference. */
	const Icon = $derived(ICON[kind === 'pdf' ? 'pdf' : fileShape(name)]);

	/** Offer the person a file, then send it for this block: `fill` while it shows none, `replace` over the
	 * one it shows — read when the picker answers, so *Choose another* after a failed replace replaces. */
	async function choose(): Promise<void> {
		const file = await pickFile(ACCEPT[kind]);
		if (file === null) return;
		const mode: UploadMode = view.src === undefined ? 'fill' : 'replace';
		await uploads.start({ model, undo }, id, kind, file, mode, uploadAsset);
	}

	/** The press on the button never moves the caret (as the code block's language button does). */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	/** The address's host (offidia's `hostOf`); `''` when `new URL` reads it as nothing — the only `src` that
	 * reaches the card is one `mediaUrl` already read, so this is a guard, not a branch that fires. */
	function hostOf(src: string): string {
		try {
			return new URL(src).hostname;
		} catch {
			return '';
		}
	}
</script>

{#snippet note()}
	{#if phase !== undefined && !readonly}
		<UploadNote {phase} onretry={() => uploads.retry(id)} ondismiss={() => uploads.dismiss(id)} onchoose={choose} />
	{/if}
{/snippet}

<!-- The caption of a block that shows no card: under the offer or the note, so its words are never out of sight
	 (D-026). Only one already shown comes here: there is no file to put a caption on. -->
{#snippet bareCaption()}
	{#if caption !== undefined}
		<div class="media-caption bare">{@render caption()}</div>
	{/if}
{/snippet}

{#if view.src === undefined}
	<!-- A peer or another tab may have the upload; in a preview the block simply shows nothing. -->
	{@render note()}
	{#if phase === undefined && !readonly}
		<button class="media-add" type="button" onclick={choose}>
			<Paperclip size={14} />
			<span>{kind === 'pdf' ? m.media_add_pdf() : m.media_add_file()}</span>
		</button>
	{/if}
	{@render bareCaption()}
{:else if url === undefined}
	<div class="media-missing" role="alert">
		<span>{m.media_file_unreadable()}</span>
		<small>{view.src.slice(0, 200)}</small>
	</div>
	{@render bareCaption()}
{:else}
	<figure class="file">
		<!-- The card is a link: its `mousedown` is the browser's, not prevented. -->
		<a
			class="file-card"
			href={url}
			download={downloadName}
			target={remote ? '_blank' : undefined}
			rel={remote ? 'noopener noreferrer' : undefined}
			draggable="false"
		>
			<span class="ic"><Icon size={20} /></span>
			<span class="nm">
				<span class="name">{name}</span>
				{#if sub !== ''}<small>{sub}</small>{/if}
			</span>
			<span class="dl">{remote ? m.media_open() : m.media_download()}</span>
		</a>
		{#if !readonly}
			<div class="file-tools">
				{#if caption === undefined && onCaption !== undefined}
					<!-- The caption is asked for, not typed blind: with one shown this button is gone (D-026). -->
					<button
						class="cap"
						type="button"
						title={m.media_caption()}
						aria-label={m.media_caption()}
						onmousedown={keepCaret}
						onclick={onCaption}
					><Captions size={14} /></button>
				{/if}
				<button class="replace" type="button" onmousedown={keepCaret} onclick={choose}>{m.media_replace()}</button>
			</div>
		{/if}
		{@render note()}
		{#if caption !== undefined}
			<figcaption class="media-caption">{@render caption()}</figcaption>
		{/if}
	</figure>
{/if}

<style>
	/* ---- offidia's block-media.css:33-39, the `.md-file` card ---- */
	.file {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 0; /* the card is a `figure`, so offidia's caption has somewhere to sit */
	}

	.file-card {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		border-radius: 6px;
		background: var(--callout);
		color: var(--fg);
		text-decoration: none;
		cursor: pointer;
	}

	.file-card:hover {
		background: var(--hover);
	}

	.file-card .ic {
		flex: none;
		display: flex;
	}

	.file-card .nm {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		line-height: 1.4;
	}

	.file-card .name {
		font-weight: 500;
		font-size: 14px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.file-card small {
		font-size: 12px;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.file-card .dl {
		flex: none;
		font-size: 12px;
		color: var(--muted);
	}

	/* The empty block's offer: a quiet dashed row, offidia's `.img-remote` ground for want of one of its own. */
	.media-add {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		border: 1px dashed var(--line);
		background: none;
		border-radius: 6px;
		padding: 10px 14px;
		font: inherit;
		font-size: 14px;
		color: var(--muted);
		cursor: pointer;
	}

	.media-add:hover {
		background: var(--hover);
		color: var(--fg);
	}

	/* A `src` no browser opens (offidia's `.img-missing`): the words, and the address small below. */
	.media-missing {
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: var(--callout);
		border-radius: 6px;
		padding: 10px 14px;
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

	/* *Replace* and *Caption* ride the card's corner, offidia's hover-only tool (`.md-resize`,
	   block-media.css:30). */
	.file-tools {
		position: absolute;
		top: 6px;
		right: 8px;
		display: flex;
		gap: 4px;
	}

	.replace {
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		padding: 1px 8px;
		font-size: 12px;
		color: var(--fg);
		cursor: pointer;
		opacity: 0;
	}

	/* *Caption* is the same tool, its word traded for Lucide's caption mark. */
	.cap {
		display: grid;
		place-items: center;
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		width: 24px;
		height: 24px;
		padding: 0;
		color: var(--fg);
		cursor: pointer;
		opacity: 0;
	}

	.file:hover .replace,
	.replace:focus-visible,
	.file:hover .cap,
	.cap:focus-visible {
		opacity: 1;
	}

	/* D-026: the block's own text under the card; the 6px above is the column's own gap. */
	.media-caption {
		font-size: 14px;
		color: var(--muted);
		min-width: 0;
	}

	/* Outside the card's column there is no gap above: the caption keeps it on its own. */
	.media-caption.bare {
		padding-top: 6px;
	}
</style>
