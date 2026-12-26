<!--
	The full-screen picture, offidia's `openLightbox` as it is (block-image-tools.js:105-165,
	gutter-select.css:91-99): the picture fit to the window, zoomed to 800% by `+`/`−`/`0`, the wheel or a click
	on the picture, the caption under it, the bar with Download and Close; Escape or a click on the dark ground
	closes and the focus goes back. Given a row's pictures (`pictures`), it steps through them by ‹ and › in the bar
	or ← and →, each named as its caption. Mounted under `body` by `open-lightbox.ts` — every block row is its own
	stacking context, and a fixed overlay inside one would sit under the rows after it.
-->
<script lang="ts">
	import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import { clampZoom, keepPoint } from './lightbox';
	import { downloadUrl } from './download';

	let {
		src,
		alt,
		caption,
		name,
		pictures,
		at = 0,
		onclose
	}: {
		src: string;
		alt: string;
		/** Plain text, the block's caption; empty draws nothing. */
		caption: string;
		name: string;
		/** Pictures to step through, served addresses and names, in place of `src` and `name`; the one shown first is `at`. */
		pictures?: readonly { src: string; name: string }[];
		at?: number;
		onclose: () => void;
	} = $props();

	/** The picture shown among `pictures`. */
	// svelte-ignore state_referenced_locally
	let index = $state(at);
	const one = $derived(pictures?.[index]);
	const shownSrc = $derived(one?.src ?? src);
	const shownName = $derived(one?.name ?? name);
	const shownAlt = $derived(one?.name ?? alt);
	const shownCaption = $derived(one?.name ?? caption);
	const many = $derived(pictures !== undefined && pictures.length > 1);

	/** Show the picture `by` places on, round the ends, at fit. */
	function step(by: number): void {
		const count = pictures?.length ?? 0;
		if (count < 2) return;
		index = (index + by + count) % count;
		zoom = 1;
		fitW = 0;
	}

	let rootEl = $state<HTMLElement | null>(null);
	let stageEl = $state<HTMLElement | null>(null);
	let imgEl = $state<HTMLImageElement | null>(null);
	/** The zoom now; 1 is fit to the window. */
	let zoom = $state(1);
	/** The picture's fit width, read at the first zoom past fit; 0 until then. */
	let fitW = $state(0);
	/** What held the focus before the viewer opened, to get it back on close. */
	let back: Element | null = null;

	const imgStyle = $derived(zoom > 1 && fitW > 0 ? `width:${Math.round(fitW * zoom)}px` : undefined);
	const pct = $derived(zoom > 1 ? `${Math.round(zoom * 100)}%` : m.media_fit());

	function close(): void {
		onclose();
		const held = back;
		back = null;
		if (held !== null && document.contains(held) && held instanceof HTMLElement) {
			held.focus({ preventScroll: true });
		}
	}

	/** Sets the zoom (offidia's `setZoom`): the fit width read at the first zoom past fit, the pointed spot —
	 * the pointer's or the stage's middle — held over its own spot of the picture by `keepPoint`. */
	function setZoom(z: number, at?: { x: number; y: number }): void {
		const stage = stageEl;
		const img = imgEl;
		if (stage === null || img === null) return;
		const wanted = clampZoom(z);
		if (zoom === 1) fitW = img.getBoundingClientRect().width;
		if (wanted === zoom || fitW <= 0) return;
		const before = img.getBoundingClientRect();
		const box = stage.getBoundingClientRect();
		const px = at !== undefined ? at.x : box.left + box.width / 2;
		const py = at !== undefined ? at.y : box.top + box.height / 2;
		zoom = wanted;
		void holdPoint(stage, img, before, px, py);
	}

	/** Once the new box is laid out, scrolls the stage by the correction `keepPoint` answers. */
	async function holdPoint(
		stage: HTMLElement,
		img: HTMLImageElement,
		before: DOMRect,
		px: number,
		py: number
	): Promise<void> {
		await tick();
		const after = img.getBoundingClientRect();
		const fix = keepPoint(before, after, px, py);
		stage.scrollLeft += fix.dx;
		stage.scrollTop += fix.dy;
	}

	const onWheel = (event: WheelEvent): void => {
		event.preventDefault();
		setZoom(zoom * (event.deltaY < 0 ? 1.25 : 0.8), { x: event.clientX, y: event.clientY });
	};

	/** The keys of the viewer (offidia's `key`): the four it answers; every other key is stopped from reaching
	 * the editor behind, a bare modifier excepted. */
	const onKey = (event: KeyboardEvent): void => {
		if (event.key === 'Escape') {
			close();
		} else if (event.key === '+' || event.key === '=') {
			setZoom(zoom * 1.5);
		} else if (event.key === '-') {
			setZoom(zoom / 1.5);
		} else if (event.key === '0') {
			setZoom(1);
		} else if (many && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
			step(event.key === 'ArrowLeft' ? -1 : 1);
		} else {
			const mod = event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta';
			if (!mod) event.stopPropagation();
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	};

	$effect(() => {
		const root = rootEl;
		if (root === null) return;
		back = document.activeElement;
		root.focus({ preventScroll: true });
		document.addEventListener('keydown', onKey, true);
		root.addEventListener('wheel', onWheel, { passive: false });
		return () => {
			document.removeEventListener('keydown', onKey, true);
			root.removeEventListener('wheel', onWheel);
		};
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events: the ground closes on a click, Escape on a key. -->
<div
	bind:this={rootEl}
	class="lightbox"
	tabindex="-1"
	role="dialog"
	aria-modal="true"
	aria-label={m.media_full_screen()}
	onclick={(event) => {
		if (event.target === rootEl) close();
	}}
>
	<!-- svelte-ignore a11y_click_events_have_key_events: a click on the stage beside the picture closes, Escape closes. -->
	<!-- svelte-ignore a11y_no_static_element_interactions: the stage's own ground closes the viewer. -->
	<div
		class="lb-stage"
		bind:this={stageEl}
		onclick={(event) => {
			if (event.target === stageEl) close();
		}}
	>
		<!-- svelte-ignore a11y_click_events_have_key_events: the picture zooms on a click. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the click on the picture is offidia's own. -->
	<img
			bind:this={imgEl}
			src={shownSrc}
			alt={shownAlt}
			draggable="false"
			class:zoomed={zoom > 1}
			style={imgStyle}
			onclick={(event) => {
				event.stopPropagation();
				setZoom(zoom > 1 ? 1 : 2, { x: event.clientX, y: event.clientY });
			}}
		/>
	</div>
	<!-- svelte-ignore a11y_click_events_have_key_events: a click on the bar never closes the viewer. -->
	<!-- svelte-ignore a11y_no_static_element_interactions: the bar swallows clicks so they never reach the ground. -->
	<div class="lb-bar" onclick={(event) => event.stopPropagation()}>
		{#if many}
			<button type="button" title={m.media_previous()} aria-label={m.media_previous()} onclick={() => step(-1)}
				><ChevronLeft size={16} /></button
			>
			<span class="lb-pct" data-lightbox-at>{`${index + 1} / ${pictures?.length ?? 0}`}</span>
			<button type="button" title={m.media_next()} aria-label={m.media_next()} onclick={() => step(1)}
				><ChevronRight size={16} /></button
			>
		{/if}
		<button type="button" title={m.media_zoom_out()} aria-label={m.media_zoom_out()} onclick={() => setZoom(zoom / 1.5)}
			><ZoomOut size={16} /></button
		>
		<span class="lb-pct">{pct}</span>
		<button type="button" title={m.media_zoom_in()} aria-label={m.media_zoom_in()} onclick={() => setZoom(zoom * 1.5)}
			><ZoomIn size={16} /></button
		>
		<button
			type="button"
			title={m.media_download()}
			aria-label={m.media_download()}
			onclick={() => downloadUrl(shownSrc, shownName)}><Download size={16} /></button
		>
		<button type="button" title={m.media_close()} aria-label={m.media_close()} onclick={close}><X size={16} /></button>
	</div>
	{#if shownCaption !== ''}
		<div class="lb-cap">{shownCaption}</div>
	{/if}
</div>

<style>
	/* offidia's `.lightbox` (gutter-select.css:91): the fixed dark ground over everything. */
	.lightbox {
		position: fixed;
		inset: 0;
		z-index: 85;
		display: flex;
		background: rgba(15, 15, 15, 0.9);
		outline: none;
	}

	/* offidia's `.lb-stage` (gutter-select.css:92-93): the scrolling stage, the picture centred by `margin: auto`. */
	.lb-stage {
		flex: 1;
		min-width: 0;
		display: flex;
		overflow: auto;
		padding: 52px 24px;
	}

	.lb-stage img {
		flex: none;
		margin: auto;
		max-width: 100%;
		max-height: 100%;
		object-fit: contain;
		cursor: zoom-in;
		border-radius: 2px;
		user-select: none;
	}

	.lb-stage img.zoomed {
		max-width: none;
		max-height: none;
		cursor: zoom-out;
	}

	/* offidia's `.lb-bar` and `.lb-pct` (gutter-select.css:94-97): the bar at the top right. */
	.lb-bar {
		position: fixed;
		top: 10px;
		right: 16px;
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 3px;
		border-radius: 8px;
		background: rgba(45, 45, 45, 0.9);
	}

	.lb-bar button {
		border: 0;
		background: none;
		color: #fff;
		min-width: 30px;
		height: 28px;
		border-radius: 5px;
		cursor: pointer;
		display: grid;
		place-items: center;
	}

	.lb-bar button:hover {
		background: rgba(255, 255, 255, 0.18);
	}

	.lb-pct {
		min-width: 44px;
		text-align: center;
		font-size: 12px;
		color: #ddd;
	}

	/* offidia's `.lb-cap` (gutter-select.css:98): the caption under the picture, one line. */
	.lb-cap {
		position: fixed;
		left: 50%;
		bottom: 14px;
		transform: translateX(-50%);
		max-width: 80vw;
		padding: 4px 12px;
		border-radius: 6px;
		background: rgba(45, 45, 45, 0.85);
		color: #eee;
		font-size: 14px;
		pointer-events: none;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>