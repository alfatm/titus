<!--
	The PDF block (D-041), as offidia draws it (block-media.js:453-460, block-media.css:19-21,29-32): the browser's own
	viewer in a frame 600px high, or the block's `height`, with the file card under it (`FileBlock`, `kind` `pdf`: its
	*Download*, its *Replace* and *Caption*, its caption, the empty block's offer and the upload's note). The frame's
	bottom edge drags the height, 120 to 2000, written as one undo step on release; the same edge is a separator the
	arrow keys move, a step each press (`HeightEdge`, shared with the embed). Where the page cannot change there is no
	edge.
	The frame shows only an uploaded file, and only from bytes this tab typed (`pdf.ts`): read when the block comes near
	the screen, put into a `Blob` of `application/pdf`, its address revoked when the block goes. Bytes that are no PDF,
	an `https` PDF and a browser that shows no PDF inside a page leave the card alone; a file that does not load says
	so, with Download, as a broken picture does. On paper the frame gives way to the card.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import type { BlockView } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { downloadUrl } from './download';
	import { unnamedFile } from './files';
	import FileBlock from './FileBlock.svelte';
	import HeightEdge from './HeightEdge.svelte';
	import { pdfViewer, readPdf } from './pdf';
	import { assetIdOf, mediaUrl } from './src';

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

	/** The height a PDF is shown at when its block keeps none (offidia's 600). */
	const DEFAULT_HEIGHT = 600;

	/** Where the frame reads the file from: an uploaded one only, in a browser that shows a PDF inside a page. */
	const source = $derived<string | undefined>(
		assetIdOf(view.src) !== undefined && pdfViewer() ? mediaUrl(view.src) : undefined
	);

	/** The frame's story: waiting to come near the screen or for its bytes, shown, or given up. */
	type Shown = { kind: 'waiting' } | { kind: 'shown'; url: string } | { kind: 'not-pdf' } | { kind: 'failed' };
	/** The last read's story and the source it was for: a story of another source is none. */
	let read = $state<{ source: string; shown: Shown } | undefined>(undefined);
	const shown = $derived<Shown>(read !== undefined && read.source === source ? read.shown : { kind: 'waiting' });
	/** The frame's element, watched for coming near the screen. */
	let frameEl = $state<HTMLElement | null>(null);

	// One read per `source`, once the frame is within a screen of the viewport; a new source, or the block going,
	// stops a read under way and revokes the address it made. A read that ends in no PDF takes the frame away, and its
	// story, kept for that source, keeps it away: nothing is read again.
	$effect(() => {
		const url = source;
		const frame = frameEl;
		if (url === undefined || frame === null) return;
		const stop = new AbortController();
		let made: string | undefined;
		const near = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				near.disconnect();
				void readPdf(url, stop.signal).then(
					(answer) => {
						if (answer.kind !== 'pdf') {
							read = { source: url, shown: answer };
							return;
						}
						made = URL.createObjectURL(answer.blob);
						read = { source: url, shown: { kind: 'shown', url: made } };
					},
					() => {} // aborted: the block went, or its file changed
				);
			},
			{ rootMargin: '100% 0px' }
		);
		near.observe(frame);
		return () => {
			near.disconnect();
			stop.abort();
			if (made === undefined) return;
			URL.revokeObjectURL(made);
			// the same file may come back (an undo): it is read again, never shown from the address just revoked
			read = undefined;
		};
	});

	/** The name the frame is told by and the file saves under. */
	const name = $derived(view.name === undefined || view.name === '' ? m.media_file_unnamed() : view.name);

	function download(): void {
		const url = mediaUrl(view.src);
		if (url === undefined) return;
		downloadUrl(url, view.name || unnamedFile(view.src ?? ''));
	}

	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	// ---- the height (the shared edge, `HeightEdge`) -------------------------------------------------------------

	/** The height the edge's drag gives while one runs; undefined otherwise — the model's shows then. */
	let dragH = $state<number | undefined>(undefined);

	const height = $derived(dragH ?? view.height ?? DEFAULT_HEIGHT);

	/** One undo step to `h`; the height the block shows already records nothing. */
	function setHeight(h: number): void {
		if (h === (view.height ?? DEFAULT_HEIGHT)) return;
		undo.structural(null, () => model.set(id, { height: h }));
	}
</script>

<div class="pdf">
	{#if source !== undefined && shown.kind !== 'not-pdf'}
		{#if shown.kind === 'failed'}
			<div class="media-missing">
				<span>{m.media_pdf_broken()}</span>
				<small>{name}</small>
				<button class="media-dl" type="button" onmousedown={keepCaret} onclick={download}>{m.media_download()}</button>
			</div>
		{:else}
			<div class="md-frame" bind:this={frameEl} style:height="{height}px">
				{#if shown.kind === 'shown'}
					<iframe src={shown.url} title={name} referrerpolicy="no-referrer"></iframe>
				{/if}
				{#if !readonly}
					<HeightEdge frame={frameEl} {height} label={m.media_pdf_height()} bind:dragged={dragH} onset={setHeight} />
				{/if}
			</div>
		{/if}
	{/if}
	<FileBlock {model} {undo} {id} {view} kind="pdf" {readonly} {caption} {onCaption} />
</div>

<style>
	.pdf {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 6px 0;
		min-width: 0;
	}

	/* offidia's `.md-frame` (block-media.css:19-21). */
	.md-frame {
		position: relative;
		width: 100%;
		border: 1px solid var(--line);
		border-radius: 6px;
		overflow: hidden;
		background: var(--callout);
	}

	.md-frame iframe {
		display: block;
		width: 100%;
		height: 100%;
		border: 0;
		background: #fff;
	}

	.media-missing {
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: var(--callout);
		border-radius: 6px;
		padding: 14px;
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

	@media print {
		.md-frame,
		.media-missing {
			display: none;
		}
	}
</style>
