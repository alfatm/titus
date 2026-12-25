<!--
	The embed block (D-043), offidia's `renderEmbed` (block-media.js:399-418, block-media.css:19-41): another site's
	page in a frame — a known service's own player or board at the address `embedInfo` rewrites it to, any other site as
	it stands — with the service's name and the address under it. The frame is 16:9 for a video service, else the
	service's height, until the block keeps one; its bottom edge drags the height as a PDF's does (`HeightEdge`). The
	frame's rights are `embedPlan`'s: a known service gets offidia's sandbox, any other site the same without its own
	origin. An address of this install (typed, or the one a service's address is rewritten to), an `http` address on an
	`https` page, an address no frame can show, and any address while the browser is offline show the link card with
	the reason instead. The frame is made once per address: an edit of the page re-renders the block without reloading
	it. The caption (D-026) sits under it; on paper the link card stands where the frame is.
-->
<script lang="ts">
	import { Captions, ExternalLink, Globe } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import type { BlockView } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { embedPlan } from './embed-url';
	import type { CardReason, EmbedInfo } from './embed-url';
	import { sandboxedFrame } from './frame';
	import HeightEdge from './HeightEdge.svelte';
	import { changeAddress } from './link-place';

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

	/** The browser's word on the network, kept up to date. */
	let online = $state(typeof navigator === 'undefined' || navigator.onLine !== false);
	$effect(() => {
		const update = (): void => {
			online = navigator.onLine !== false;
		};
		window.addEventListener('online', update);
		window.addEventListener('offline', update);
		return () => {
			window.removeEventListener('online', update);
			window.removeEventListener('offline', update);
		};
	});

	const plan = $derived(embedPlan(view.src, location.href, online));
	/** The frame's address and rights, as strings, so a re-render handing the same ones makes no new frame. */
	const frameSrc = $derived(plan.kind === 'frame' ? plan.src : '');
	const frameSandbox = $derived(plan.kind === 'frame' ? plan.sandbox : '');
	const info = $derived<EmbedInfo | undefined>(plan.info);
	const label = $derived(info?.label ?? m.embed_link());
	/** The address the card and the line under the frame open: a web address only (`embedPlan` read it as one). */
	const openUrl = $derived(info === undefined ? undefined : view.src);

	let frameEl = $state<HTMLElement | null>(null);
	/** The frame's height on screen, for the edge's keys when the block keeps none. */
	let measured = $state(0);
	let dragH = $state<number | undefined>(undefined);
	const height = $derived(dragH ?? view.height);
	const shownHeight = $derived(height ?? (measured > 0 ? measured : (info?.height ?? 480)));

	/** One undo step to `h`; the height the block keeps already records nothing. */
	function setHeight(h: number): void {
		if (h === view.height) return;
		undo.structural(null, () => model.set(id, { height: h }));
	}

	/** What the card says under the service's name. */
	function reasonOf(reason: CardReason, note: EmbedInfo['note']): string {
		switch (reason) {
			case 'own':
				return m.embed_card_own();
			case 'insecure':
				return m.embed_card_insecure();
			case 'offline':
				return m.embed_card_offline();
			case 'unreadable':
				return m.embed_card_unreadable();
			case 'unframed':
				if (note === 'gmaps-short') return m.embed_note_gmaps_short();
				if (note === 'ymaps-short') return m.embed_note_ymaps_short();
				if (note === 'ymaps-place') return m.embed_note_ymaps_place();
				return m.embed_note_gmaps_place();
		}
	}

	function keepCaret(event: MouseEvent): void {
		event.preventDefault();
	}
</script>

{#snippet card(note: string)}
	{#if openUrl !== undefined}
		<a class="md-card" href={openUrl} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" draggable="false">
			<span class="ic"><Globe size={20} /></span>
			<span class="nm"><b>{label}</b><small>{note}</small><small class="addr">{openUrl}</small></span>
			<span class="dl"><ExternalLink size={14} />{m.media_open()}</span>
		</a>
	{:else}
		<div class="md-card bare">
			<span class="ic"><Globe size={20} /></span>
			<span class="nm"><b>{note}</b><small class="addr">{(view.src ?? '').slice(0, 200)}</small></span>
		</div>
	{/if}
{/snippet}

{#snippet captionTool()}
	{#if !readonly && onCaption !== undefined && caption === undefined}
		<div class="md-tools" role="toolbar" aria-label={m.embed_tools()}>
			<button type="button" title={m.media_caption()} aria-label={m.media_caption()} onmousedown={keepCaret} onclick={onCaption}
				><Captions size={14} /></button
			>
		</div>
	{/if}
{/snippet}

{#if view.src === undefined}
	{#if !readonly}
		<button class="media-add" type="button" onmousedown={keepCaret} onclick={() => changeAddress({ model, undo }, id, 'embed', null)}>
			<Globe size={16} />
			<span>{m.embed_add()}</span>
		</button>
	{/if}
	{#if caption !== undefined}
		<div class="media-caption bare">{@render caption()}</div>
	{/if}
{:else}
	<figure class="md" data-plan={plan.kind}>
		{#if plan.kind === 'frame'}
			<div
				class="md-frame"
				bind:this={frameEl}
				bind:offsetHeight={measured}
				style:height={height === undefined ? (info?.ratio === undefined ? `${info?.height ?? 480}px` : undefined) : `${height}px`}
				style:aspect-ratio={height === undefined ? info?.ratio : undefined}
			>
				<div class="frame-host" use:sandboxedFrame={{ src: frameSrc, sandbox: frameSandbox, title: m.embed_title({ name: label }) }}></div>
				{#if !readonly}
					<HeightEdge frame={frameEl} height={shownHeight} label={m.embed_height()} bind:dragged={dragH} onset={setHeight} />
				{/if}
			</div>
			<div class="md-src">
				<span>{label}</span>
				<a href={openUrl} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" draggable="false">{openUrl}</a>
			</div>
			<!-- On paper the frame shows nothing: the link card stands in its place. -->
			<div class="md-print">{@render card(label)}</div>
			{@render captionTool()}
		{:else}
			{@render card(reasonOf(plan.reason, info?.note))}
			{@render captionTool()}
		{/if}
		{#if caption !== undefined}
			<figcaption class="media-caption">{@render caption()}</figcaption>
		{/if}
	</figure>
{/if}

<style>
	.md {
		position: relative;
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

	.frame-host {
		width: 100%;
		height: 100%;
	}

	.frame-host :global(iframe) {
		display: block;
		width: 100%;
		height: 100%;
		border: 0;
		background: #fff;
	}

	/* offidia's `.md-src` (block-media.css:40-41): the service, and the address it was given. */
	.md-src {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: var(--muted);
		min-width: 0;
	}

	.md-src span {
		flex: none;
	}

	.md-src a {
		color: inherit;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* offidia's `mediaLinkCard` (`.md-file`, block-media.css:33-39). */
	.md-card {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		border-radius: 6px;
		background: var(--callout);
		color: var(--fg);
		text-decoration: none;
		break-inside: avoid;
	}

	a.md-card:hover {
		background: var(--hover);
	}

	.md-card .ic {
		flex: none;
		display: flex;
		color: var(--muted);
	}

	.md-card .nm {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		line-height: 1.4;
	}

	.md-card .nm b {
		font-weight: 500;
		font-size: 14px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.md-card small {
		font-size: 12px;
		color: var(--muted);
	}

	.md-card .addr {
		color: var(--faint);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.md-card .dl {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 12px;
		color: var(--muted);
	}

	.md-print {
		display: none;
	}

	.md-tools {
		position: absolute;
		top: 6px;
		right: 6px;
		z-index: 2;
		display: flex;
		gap: 4px;
		opacity: 0;
	}

	.md:hover .md-tools,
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
		.md-frame,
		.md-src,
		.md-tools {
			display: none;
		}

		.md-print {
			display: block;
		}
	}
</style>
