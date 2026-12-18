<!--
	The image block as offidia draws it (view-page.js:229-246, block-image-tools.js:1-34,83-104 and
	gutter-select.css:59-100): the picture at its natural size (or its `width`), centred unless the model's
	`align` places it left or right, offidia's dark tool pill on hover — align, Download, Replace, Caption.
	An empty block offers to add one; a `src` that is not one of the safe forms, or a picture that fails to
	load, says so instead of showing a broken icon. Under the frame sits the block's own shared text as its
	caption (D-026), in the `figcaption` offidia gives it: `Block.svelte` owns the editable and hands it in
	as `caption`, and `onCaption` is the pill's ask for one. Resize (M11) and full screen (M12) come next;
	the pill leaves room for them.
-->
<script lang="ts">
	import { AlignCenterHorizontal, AlignEndHorizontal, AlignStartHorizontal, Captions, Download, ImagePlus, Replace } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { BlockView } from '../model/schema';
	import type { PageModel } from '../model/page';
	import type { PageUndo } from '../model/undo';
	import { downloadUrl } from './download';
	import { pickFile } from './pick';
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
		downloadUrl(shown, view.name ?? 'image');
	}

	/** The press on a tool never moves the caret elsewhere (offidia's `onmousedown: preventDefault`). */
	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}

	function onError(): void {
		broken = true;
	}
</script>

{#if view.src === undefined}
	{#if readonly}
		<!-- the history preview of an empty block shows nothing -->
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
{:else if url === undefined}
	<div class="media-missing">
		<span>{m.media_image_unreadable()}</span>
		<small>{view.src.slice(0, 200)}</small>
	</div>
{:else if broken}
	<div class="media-missing">
		<span>{m.media_image_broken()}</span>
		<small>{view.src.slice(0, 200)}</small>
		<button class="media-dl" type="button" onmousedown={keepCaret} onclick={download}>{m.media_download()}</button>
	</div>
{:else}
	<figure data-align={view.align}>
		<div
			class="img-frame"
			class:sized={view.width !== undefined}
			style={view.width === undefined ? undefined : `width:${view.width}px`}
		>
			<img
				src={url}
				alt={view.name ?? ''}
				loading="lazy"
				referrerpolicy="no-referrer"
				draggable="false"
				onerror={onError}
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
					><AlignStartHorizontal size={14} /></button>
					<button
						type="button"
						title={m.media_align_center()}
						aria-label={m.media_align_center()}
						aria-pressed={alignNow() === 'center'}
						onmousedown={keepCaret}
						onclick={() => setAlign('center')}
					><AlignCenterHorizontal size={14} /></button>
					<button
						type="button"
						title={m.media_align_right()}
						aria-label={m.media_align_right()}
						aria-pressed={alignNow() === 'right'}
						onmousedown={keepCaret}
						onclick={() => setAlign('right')}
					><AlignEndHorizontal size={14} /></button>
				{/if}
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
</style>