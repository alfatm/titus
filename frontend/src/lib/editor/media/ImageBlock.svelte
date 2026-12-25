<!--
	The image block as offidia draws it (view-page.js:229-246, block-image-tools.js:1-34,83-104,105-165 and
	gutter-select.css:59-100): the picture at its natural size (or its `width`), centred unless the model's
	`align` places it left or right, offidia's dark tool pill on hover — align, Download, Full screen, Replace,
	Caption.
	An empty block offers to add one; a `src` that is not one of the safe forms, or a picture that fails to
	load, says so instead of showing a broken icon; a caption the block holds stays under that offer or note,
	where it is read and edited as under a picture, but no Caption button asks for one there. Under the frame
	sits the block's own shared text as its caption (D-026), in the `figcaption` offidia gives it: `Block.svelte` owns the editable and hands it in
	as `caption`, and `onCaption` is the pill's ask for one. The frame's two dark edge handles drag the
	picture's width (M11), and a double click on a shown picture (a click where the page cannot change) opens
	it full screen (M12, `open-lightbox.ts`).
-->
<script lang="ts">
	import {
		Captions,
		Download,
		ImagePlus,
		Maximize2,
		Replace,
		TextAlignCenter,
		TextAlignEnd,
		TextAlignStart
	} from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { BlockView } from '../model/schema';
	import type { PageModel } from '../model/page';
	import type { PageUndo } from '../model/undo';
	import { downloadUrl } from './download';
	import { unnamedFile } from './files';
	import { openLightbox } from './open-lightbox';
	import { pickFile } from './pick';
	import { resizedWidth } from './resize';
	import { mediaUrl } from './src';
	import UploadNote from './UploadNote.svelte';
	import { uploads } from './uploads.svelte';
	import type { UploadMode } from './uploads.svelte';
	import { uploadAsset } from './upload';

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

	/** Where the picture is shown from; undefined for a `src` that is not one of the safe forms. */
	const url = $derived(mediaUrl(view.src));
	/** What this tab shows for the block's upload, if one runs or failed here. */
	const phase = $derived(uploads.of(id));
	/** The picture failed to load (offidia swaps in its `.img-missing` box); cleared when `url` changes. */
	let broken = $state(false);

	$effect(() => {
		void url;
		broken = false;
	});

	/** The current placement: the model keeps `left` and `right`, absent means centred (owner decision 2b). */
	function alignNow(): 'left' | 'center' | 'right' {
		return view.align ?? 'center';
	}

	/** One undo step to a new placement; pressing the current one records nothing (offidia's `setImageAlign`). */
	function setAlign(a: 'left' | 'center' | 'right'): void {
		if (alignNow() === a) return;
		undo.structural(null, () => model.set(id, { align: a === 'center' ? undefined : a }));
	}

	/** Pick a file and upload it for this block: `fill` on an empty block, `replace` on a shown one. */
	async function choose(mode: UploadMode): Promise<void> {
		const file = await pickFile('image/*');
		if (file === null) return;
		await uploads.start({ model, undo }, id, 'image', file, mode, uploadAsset);
	}

	function download(): void {
		const shown = url;
		if (shown === undefined) return;
		downloadUrl(shown, view.name || unnamedFile(view.src ?? '', 'image'));
	}

	/** The press on a tool never moves the caret elsewhere (offidia's `onmousedown: preventDefault`). */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	function onError(): void {
		broken = true;
	}

	// ---- full screen (M12, offidia's `openLightbox`, block-image-tools.js:105-165) ------------------------

	/** The close of the viewer this block opened, undefined while none is open. */
	let closeViewer: (() => void) | undefined;

	/** Shows the picture full screen (only a shown one can ask: the button and the picture's own click live
	 * in the branch that draws it). */
	function fullScreen(): void {
		closeViewer = openLightbox(view);
	}

	// A destroy with the viewer open takes it with it.
	$effect(() => () => {
		closeViewer?.();
	});

	// ---- resizing by the edges (M11, offidia's `startImageResize`, block-image-tools.js:36-71) -----------

	/** The frame, to read its and its parent's width at a press. */
	let frameEl = $state<HTMLElement | null>(null);
	/** The width the drag has given since its press; undefined when no drag runs — the model's width shows
	 * then. The drag never touches the model: it writes once, on release. */
	let dragW = $state<number | undefined>(undefined);
	/** The frame carries `.resizing` while a drag runs (the handles stay shown, the body takes the cursor). */
	let resizing = $state(false);
	/** The running drag's press-time numbers; undefined when none runs. */
	let drag: { side: 'l' | 'r'; w0: number; max: number; x0: number } | undefined;
	/** The Escape listener the drag added; removed when it ends. */
	let onEscape: ((event: KeyboardEvent) => void) | undefined;

	/** The frame's inline width: the drag's while one runs, the model's after it, natural between. */
	const frameStyle = $derived(
		dragW !== undefined ? `width:${dragW}px` : view.width === undefined ? undefined : `width:${view.width}px`
	);

	/** The block's placement as the resize reads it: the model keeps `left` and `right`, absent means
	 * centred, and only the centred picture grows on both sides. */
	function resizeAlign(): 'center' | 'right' | undefined {
		if (view.align === undefined) return 'center';
		return view.align === 'right' ? 'right' : undefined;
	}

	const onMove = (event: PointerEvent): void => {
		const held = drag;
		if (held === undefined) return;
		dragW = resizedWidth(held.w0, event.clientX - held.x0, held.side, resizeAlign(), held.max);
	};

	const onUp = (): void => finishResize(true);
	const onCancel = (): void => finishResize(false);

	/** Ends the drag: every listener it added and both classes go, and the frame back to the model's width;
	 * a release that moved writes the width as one undo step, a cancel writes nothing. */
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
		resizing = false;
		document.body.classList.remove('img-resizing');
		const w = dragW;
		dragW = undefined;
		if (save && w !== undefined && w !== Math.round(held.w0)) {
			undo.structural(null, () => model.set(id, { width: w }));
		}
	}

	/** The press on a handle: the drag starts from the frame's width and the pointer's x, and the pointer
	 * capture guards a release lost outside the window (a synthetic press has no pointer to capture). */
	function startResize(event: PointerEvent, side: 'l' | 'r'): void {
		if (event.button !== 0) return;
		const frame = frameEl;
		if (frame === null || drag !== undefined) return;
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
		drag = {
			side,
			w0: frame.getBoundingClientRect().width,
			max: frame.parentElement?.getBoundingClientRect().width ?? 0,
			x0: event.clientX
		};
		resizing = true;
		document.body.classList.add('img-resizing');
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onCancel);
		onEscape = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				finishResize(false);
			}
		};
		window.addEventListener('keydown', onEscape, true);
	}

	/** The handle's press never moves the caret, starts the gutter's drag or selects the block. */
	function keepHandle(event: MouseEvent): void {
		event.stopPropagation();
	}

	// A destroy mid-drag takes the drag with it: no listener outlives the component.
	$effect(() => () => {
		if (drag !== undefined) finishResize(false);
	});
</script>

<!-- The caption of a block that shows no picture: under the offer or the note, so its words are never out of
	 sight (D-026). Only one already shown comes here: there is nothing to put a caption on. -->
{#snippet bareCaption()}
	{#if caption !== undefined}
		<div class="media-caption bare">{@render caption()}</div>
	{/if}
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
			<ImagePlus size={16} />
			<span>{m.media_add_image()}</span>
		</button>
	{/if}
	{@render bareCaption()}
{:else if url === undefined}
	<div class="media-missing">
		<span>{m.media_image_unreadable()}</span>
		<small>{view.src.slice(0, 200)}</small>
	</div>
	{@render bareCaption()}
{:else if broken}
	<div class="media-missing">
		<span>{m.media_image_broken()}</span>
		<small>{view.src.slice(0, 200)}</small>
		<button class="media-dl" type="button" onmousedown={keepCaret} onclick={download}>{m.media_download()}</button>
	</div>
	{@render bareCaption()}
{:else}
	<figure data-align={view.align}>
		<div
			bind:this={frameEl}
			class="img-frame"
			class:sized={view.width !== undefined || dragW !== undefined}
			class:resizing={resizing}
			style={frameStyle}
		>
			<!-- svelte-ignore a11y_click_events_have_key_events: the picture's own click opens the viewer. -->
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the click is offidia's (block-image-tools.js:23). -->
			<img
				src={url}
				alt={view.name ?? ''}
				loading="lazy"
				referrerpolicy="no-referrer"
				draggable="false"
				class:zoomable={readonly}
				onerror={onError}
				ondblclick={readonly ? undefined : fullScreen}
				onclick={readonly ? fullScreen : undefined}
			/>
			<div class="img-tools" role="toolbar" aria-label={m.media_image_tools()}>
				{#if !readonly}
					<button
						type="button"
						title={m.media_align_left()}
						aria-label={m.media_align_left()}
						aria-pressed={alignNow() === 'left'}
						onmousedown={keepCaret}
						onclick={() => setAlign('left')}
					><TextAlignStart size={14} /></button>
					<button
						type="button"
						title={m.media_align_center()}
						aria-label={m.media_align_center()}
						aria-pressed={alignNow() === 'center'}
						onmousedown={keepCaret}
						onclick={() => setAlign('center')}
					><TextAlignCenter size={14} /></button>
					<button
						type="button"
						title={m.media_align_right()}
						aria-label={m.media_align_right()}
						aria-pressed={alignNow() === 'right'}
						onmousedown={keepCaret}
						onclick={() => setAlign('right')}
					><TextAlignEnd size={14} /></button>
				{/if}
				<button
					type="button"
					title={m.media_download()}
					aria-label={m.media_download()}
					onmousedown={keepCaret}
					onclick={download}
				><Download size={14} /></button>
				<button
					type="button"
					title={m.media_full_screen()}
					aria-label={m.media_full_screen()}
					onmousedown={keepCaret}
					onclick={fullScreen}
				><Maximize2 size={14} /></button>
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
			{#if !readonly}
				<!-- offidia's edge handles (gutter-select.css:85-88): drag the picture's width from either side -->
				<div
					class="img-rs l"
					role="presentation"
					title={m.media_resize()}
					onmousedown={keepHandle}
					onpointerdown={(event) => startResize(event, 'l')}
				></div>
				<div
					class="img-rs r"
					role="presentation"
					title={m.media_resize()}
					onmousedown={keepHandle}
					onpointerdown={(event) => startResize(event, 'r')}
				></div>
			{/if}
			{#if dragW !== undefined}
				<div class="img-size">{dragW}px</div>
			{/if}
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

	/* offidia's `.img-missing` box (gutter-select.css:71): the note with its small `src` line. */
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

	figure {
		margin: 6px 0;
		min-width: 0;
	}

	img {
		display: block;
		max-width: 100%;
		border-radius: 4px;
	}

	/* the read-only picture answers a click with the full-screen viewer (offidia's zoom-in cursor). */
	img.zoomable {
		cursor: zoom-in;
	}

	/* offidia's `.img-frame` (gutter-select.css:75-80): the picture at its natural size, centred by
	   default, `data-align` placing it; `view.width` fixes the frame and the picture fills it. */
	.img-frame {
		position: relative;
		width: fit-content;
		max-width: 100%;
		margin-left: auto;
		margin-right: auto;
	}

	figure[data-align='left'] .img-frame {
		margin-left: 0;
		margin-right: 0;
	}

	figure[data-align='right'] .img-frame {
		margin-right: 0;
	}

	/* offidia's `.blk[data-type=image] figcaption` (gutter-select.css:61,77-78): the caption under the
	   picture, muted, and placed as the frame is — no alignment means centred, as the model keeps it. */
	.media-caption {
		font-size: 14px;
		color: var(--muted);
		padding-top: 6px;
		max-width: 100%;
		text-align: center;
	}

	/* Under the offer or the note, which stand at the left: the caption starts there too. */
	.media-caption.bare {
		text-align: left;
		padding-top: 2px;
	}

	figure[data-align='left'] .media-caption {
		text-align: left;
	}

	figure[data-align='right'] .media-caption {
		text-align: right;
	}

	.img-frame.sized img {
		width: 100%;
	}

	/* offidia's `.img-tools` pill (gutter-select.css:81-89): shown on the frame's hover and keyboard
	   focus; the pressed alignment carries offidia's `on` ground. */
	.img-tools {
		position: absolute;
		top: 6px;
		right: 6px;
		z-index: 2;
		display: flex;
		gap: 1px;
		padding: 2px;
		border-radius: 6px;
		background: rgba(30, 30, 30, 0.74);
		opacity: 0;
		transition: opacity 0.12s;
	}

	.img-frame:hover .img-tools,
	.img-tools:focus-within {
		opacity: 1;
	}

	.img-tools button {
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
		font-size: 13px;
		line-height: 1;
	}

	.img-tools button:hover {
		background: rgba(255, 255, 255, 0.2);
	}

	.img-tools button[aria-pressed='true'] {
		background: rgba(255, 255, 255, 0.32);
	}

	/* offidia's `.img-rs` (gutter-select.css:85-88): the resize handle on the frame's edge — 16px wide, a
	   dark rounded bar in the middle, shown on the frame's hover and while a drag runs. */
	.img-rs {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 16px;
		cursor: ew-resize;
		opacity: 0;
		z-index: 1;
		touch-action: none;
	}

	.img-rs.l {
		left: 0;
	}

	.img-rs.r {
		right: 0;
	}

	.img-rs::after {
		content: '';
		position: absolute;
		top: 50%;
		left: 5px;
		width: 6px;
		height: 48px;
		max-height: 60%;
		transform: translateY(-50%);
		border-radius: 3px;
		background: rgba(30, 30, 30, 0.62);
		box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.75);
	}

	.img-frame:hover .img-rs,
	.img-frame.resizing .img-rs {
		opacity: 1;
	}

	/* offidia's `.img-size` (gutter-select.css:89): the size tip at the frame's bottom left while a drag
	   runs, telling the width the picture takes. */
	.img-size {
		position: absolute;
		left: 6px;
		bottom: 6px;
		z-index: 2;
		background: rgba(30, 30, 30, 0.74);
		color: #fff;
		font-size: 12px;
		padding: 1px 7px;
		border-radius: 4px;
		pointer-events: none;
	}

	/* offidia's `body.img-resizing` (gutter-select.css:90): the whole page takes the resize cursor and
	   drops text selection while a drag runs. */
	:global(body.img-resizing) {
		cursor: ew-resize;
		user-select: none;
	}
</style>