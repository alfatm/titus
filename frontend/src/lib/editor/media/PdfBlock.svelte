<!--
	The PDF block (D-041), as offidia draws it (block-media.js:453-460, block-media.css:19-21,29-32): the browser's own
	viewer in a frame 600px high, or the block's `height`, with the file card under it (`FileBlock`, `kind` `pdf`: its
	*Download*, its *Replace* and *Caption*, its caption, the empty block's offer and the upload's note). The frame's
	bottom edge drags the height, 120 to 2000, written as one undo step on release; the same edge is a separator the
	arrow keys move, a step each press. Where the page cannot change there is no edge.
	The frame shows only an uploaded file, and only from bytes this tab typed (`pdf.ts`): read when the block comes near
	the screen, put into a `Blob` of `application/pdf`, its address revoked when the block goes. Bytes that are no PDF,
	an `https` PDF and a browser that shows no PDF inside a page leave the card alone; a file that does not load says
	so, with Download, as a broken picture does. On paper the frame gives way to the card.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import { BLOCK_MAX_HEIGHT, BLOCK_MIN_HEIGHT } from '../model/schema';
	import type { BlockView } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { downloadUrl } from './download';
	import { unnamedFile } from './files';
	import FileBlock from './FileBlock.svelte';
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
	/** What one arrow press moves the edge by; Shift moves five times as far. */
	const KEY_STEP = 20;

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

	// ---- the height (offidia's `startMediaResize`, block-media.js:379-398) ----------------------------------

	/** The height the drag has given since its press; undefined when none runs — the model's shows then. */
	let dragH = $state<number | undefined>(undefined);
	/** The running drag's press-time numbers; undefined when none runs. */
	let drag: { h0: number; y0: number } | undefined;
	let onEscape: ((event: KeyboardEvent) => void) | undefined;

	const height = $derived(dragH ?? view.height ?? DEFAULT_HEIGHT);

	function clampHeight(n: number): number {
		return Math.max(BLOCK_MIN_HEIGHT, Math.min(BLOCK_MAX_HEIGHT, Math.round(n)));
	}

	/** One undo step to `h`, clamped; the height the block shows already records nothing. */
	function setHeight(h: number): void {
		const next = clampHeight(h);
		if (next === (view.height ?? DEFAULT_HEIGHT)) return;
		undo.structural(null, () => model.set(id, { height: next }));
	}

	const onMove = (event: PointerEvent): void => {
		const held = drag;
		if (held === undefined) return;
		dragH = clampHeight(held.h0 + event.clientY - held.y0);
	};
	const onUp = (): void => finishResize(true);
	const onCancel = (): void => finishResize(false);

	/** Ends the drag: every listener it added goes; a release writes the height as one step, a cancel nothing. */
	function finishResize(save: boolean): void {
		const held = drag;
		if (held === undefined) return;
		drag = undefined;
		window.removeEventListener('pointermove', onMove);
		window.removeEventListener('pointerup', onUp);
		window.removeEventListener('pointercancel', onCancel);
		if (onEscape !== undefined) {
			window.removeEventListener('keydown', onEscape, true);
			onEscape = undefined;
		}
		document.body.classList.remove('md-resizing');
		const h = dragH;
		dragH = undefined;
		if (save && h !== undefined) setHeight(h);
	}

	/** The press on the edge: the drag starts from the frame's height and the pointer's y; the frame stops taking the
	 * pointer meanwhile (`md-resizing`), so the viewer inside never swallows the release. */
	function startResize(event: PointerEvent): void {
		if (event.button !== 0 || drag !== undefined || frameEl === null) return;
		event.preventDefault();
		event.stopPropagation();
		const target = event.currentTarget;
		if (target instanceof HTMLElement) {
			try {
				target.setPointerCapture(event.pointerId);
			} catch {
				// no active pointer to capture (a test's synthetic press): the window listeners carry on
			}
		}
		drag = { h0: frameEl.getBoundingClientRect().height, y0: event.clientY };
		document.body.classList.add('md-resizing');
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onCancel);
		onEscape = (key: KeyboardEvent): void => {
			if (key.key !== 'Escape') return;
			key.preventDefault();
			key.stopPropagation();
			finishResize(false);
		};
		window.addEventListener('keydown', onEscape, true);
	}

	/** The edge from the keyboard: ↓ taller, ↑ shorter, by `KEY_STEP` (Shift: five times), Home and End to the least
	 * and the most; one undo step each press. */
	function onEdgeKey(event: KeyboardEvent): void {
		const now = view.height ?? DEFAULT_HEIGHT;
		const step = event.shiftKey ? KEY_STEP * 5 : KEY_STEP;
		let next: number | undefined;
		if (event.key === 'ArrowDown') next = now + step;
		else if (event.key === 'ArrowUp') next = now - step;
		else if (event.key === 'Home') next = BLOCK_MIN_HEIGHT;
		else if (event.key === 'End') next = BLOCK_MAX_HEIGHT;
		if (next === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		setHeight(next);
	}

	/** The edge's press never moves the caret, starts the gutter's drag or selects the block. */
	function keepHandle(event: MouseEvent): void {
		event.stopPropagation();
	}

	// A destroy mid-drag takes the drag with it: no listener outlives the component.
	$effect(() => () => {
		if (drag !== undefined) finishResize(false);
	});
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
					<!-- A focusable `separator` carrying values is interactive — a slider on the edge, which is what the two
					     a11y rules below read as a plain `div`. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
					<div
						class="md-resize"
						role="separator"
						tabindex="0"
						aria-orientation="horizontal"
						aria-label={m.media_pdf_height()}
						aria-valuemin={BLOCK_MIN_HEIGHT}
						aria-valuemax={BLOCK_MAX_HEIGHT}
						aria-valuenow={height}
						title={m.media_pdf_height()}
						onmousedown={keepHandle}
						onpointerdown={startResize}
						onkeydown={onEdgeKey}
					></div>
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

	/* offidia's `.md-resize` (block-media.css:29-30): the bottom edge, a grey bar in its middle, shown on hover, on
	   keyboard focus and while a drag runs. */
	.md-resize {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 12px;
		cursor: ns-resize;
		opacity: 0;
		touch-action: none;
	}

	.md-resize::after {
		content: '';
		position: absolute;
		left: 50%;
		bottom: 3px;
		width: 48px;
		height: 5px;
		margin-left: -24px;
		border-radius: 3px;
		background: rgba(127, 127, 127, 0.75);
		box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.6);
	}

	.md-frame:hover .md-resize,
	.md-resize:focus-visible,
	:global(body.md-resizing) .md-resize {
		opacity: 1;
	}

	.md-resize:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	/* offidia's `body.md-resizing` (block-media.css:31-32): the page takes the cursor, and no frame the pointer. */
	:global(body.md-resizing) {
		cursor: ns-resize;
		user-select: none;
	}

	:global(body.md-resizing iframe) {
		pointer-events: none;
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
