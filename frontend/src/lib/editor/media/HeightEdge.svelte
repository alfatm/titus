<!--
	The bottom edge of a framed block that sets its height (offidia's `resizeHandle` / `startMediaResize`,
	block-media.js:375-398, block-media.css:29-32), shared by the PDF (D-041) and the embed (D-043). A press drags it:
	the height follows the pointer, clamped to 120-2000 px, shown through `dragged` while the drag runs, and `onset`
	gets it once on release — the caller writes it as one undo step; Escape or a lost pointer cancels it, and every
	frame stops taking the pointer meanwhile, so the page inside never swallows the release. The same edge is a
	separator the keyboard moves: ↓ taller, ↑ shorter by 20 px (Shift: 100), Home and End to the least and the most,
	`onset` once per press. The caller draws it only where the page can change.
-->
<script lang="ts">
	import { BLOCK_MAX_HEIGHT, BLOCK_MIN_HEIGHT } from '../model/schema';

	let {
		frame,
		height,
		label,
		dragged = $bindable(),
		onset
	}: {
		/** The frame the edge sits on: a drag starts from its height on screen. */
		frame: HTMLElement | null;
		/** The height shown now, in px: the keys step from it, and a screen reader reads it. */
		height: number;
		/** What the edge is called, for a screen reader and the pointer's tip. */
		label: string;
		/** The height the running drag gives; undefined when none runs. */
		dragged?: number;
		/** A new height, clamped: once per release or key press. */
		onset: (h: number) => void;
	} = $props();

	/** What one arrow press moves the edge by; Shift moves five times as far. */
	const KEY_STEP = 20;

	/** The running drag's press-time numbers; undefined when none runs. */
	let drag: { h0: number; y0: number } | undefined;
	let onEscape: ((event: KeyboardEvent) => void) | undefined;

	function clampHeight(n: number): number {
		return Math.max(BLOCK_MIN_HEIGHT, Math.min(BLOCK_MAX_HEIGHT, Math.round(n)));
	}

	const onMove = (event: PointerEvent): void => {
		const held = drag;
		if (held === undefined) return;
		dragged = clampHeight(held.h0 + event.clientY - held.y0);
	};
	const onUp = (): void => finishResize(true);
	const onCancel = (): void => finishResize(false);

	/** Ends the drag: every listener it added goes; a release hands the height on, a cancel nothing. */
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
		const h = dragged;
		dragged = undefined;
		if (save && h !== undefined) onset(h);
	}

	/** The press on the edge: the drag starts from the frame's height and the pointer's y. */
	function startResize(event: PointerEvent): void {
		if (event.button !== 0 || drag !== undefined || frame === null) return;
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
		drag = { h0: frame.getBoundingClientRect().height, y0: event.clientY };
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

	/** The edge from the keyboard, one `onset` each press. */
	function onEdgeKey(event: KeyboardEvent): void {
		const step = event.shiftKey ? KEY_STEP * 5 : KEY_STEP;
		let next: number | undefined;
		if (event.key === 'ArrowDown') next = height + step;
		else if (event.key === 'ArrowUp') next = height - step;
		else if (event.key === 'Home') next = BLOCK_MIN_HEIGHT;
		else if (event.key === 'End') next = BLOCK_MAX_HEIGHT;
		if (next === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		onset(clampHeight(next));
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

<!-- A focusable `separator` carrying values is interactive — a slider on the edge, which is what the two a11y rules
     below read as a plain `div`. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class="md-resize"
	role="separator"
	tabindex="0"
	aria-orientation="horizontal"
	aria-label={label}
	aria-valuemin={BLOCK_MIN_HEIGHT}
	aria-valuemax={BLOCK_MAX_HEIGHT}
	aria-valuenow={Math.round(height)}
	title={label}
	onmousedown={keepHandle}
	onpointerdown={startResize}
	onkeydown={onEdgeKey}
></div>

<style>
	/* offidia's `.md-resize` (block-media.css:29-30): the bottom edge, a grey bar in its middle, shown on hover of its
	   frame, on keyboard focus and while a drag runs. */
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

	:global(.md-frame:hover) > .md-resize,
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

	@media print {
		.md-resize {
			display: none;
		}
	}
</style>
