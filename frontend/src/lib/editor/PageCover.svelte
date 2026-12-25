<!--
	@component
	The page's cover above its head (offidia's `renderCover`, D-039), as wide as the scroller whatever the page's width.
	A preset draws its colour or gradient; a picture stands at its stored height, and one that does not load says so,
	keeping its tools. Over the cover, on hover or focus, the editable page offers *Change cover* (the picker),
	*Reposition* (pictures only) and *Remove*; a read-only or locked page draws it with none.
	*Reposition* drags the picture up and down, or moves it with the arrow keys, until *Save position* (one undo step)
	or *Cancel*; Escape cancels. An upload chosen in the picker shows its progress and its failure on the cover as a
	picture block's does, and lands as one undo step only over the cover it was started from: a cover changed meanwhile,
	here or elsewhere, stays. This component's end — the editor made afresh at a lock, another page — ends a drag, a
	picker and an upload with no write.
	Motion is offidia's: a cover set where there was none unfolds from nothing, a changed one fades in from .3, a removed
	one folds away — a peer's change and an undo alike; opening a page plays none, nor does reduced motion.
-->
<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import type { ComponentProps } from 'svelte';

	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import CoverPicker from './CoverPicker.svelte';
	import { COVER_POS_DEFAULT, coverBackground, coverIsPicture } from './cover';
	import { IMAGE_TYPES } from './media/files';
	import { pickFile } from './media/pick';
	import { mediaUrl } from './media/src';
	import UploadNote from './media/UploadNote.svelte';
	import { uploadAsset } from './media/upload';
	import type { Uploader } from './media/upload';
	import { reasonOf } from './media/uploads.svelte';
	import type { UploadPhase } from './media/uploads.svelte';
	import { DRAWER, EASE_OUT, reducedMotion } from './motion';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';

	let {
		model,
		undo,
		cover,
		pos = COVER_POS_DEFAULT,
		tools = false,
		uploader = uploadAsset
	}: {
		model: PageModel;
		undo: PageUndo;
		/** The cover the page holds (`PageLook.cover`); undefined for none. */
		cover: string | undefined;
		/** Where a picture cover stands, 0 to 100. */
		pos?: number;
		/** The editable page: the tools stand. */
		tools?: boolean;
		/** How a chosen file is uploaded; tests hand in a fake. */
		uploader?: Uploader;
	} = $props();

	/** The cover drawn: `cover`, except while a removed one folds away. */
	// svelte-ignore state_referenced_locally
	let drawn = $state(cover);
	/** The cover last followed: what a change is measured against. */
	// svelte-ignore state_referenced_locally
	let seen = cover;
	let figure = $state<HTMLElement | null>(null);
	/** The picture of the cover drawn did not load. */
	let failed = $state(false);
	/** A removed cover folding away: its tools gone. */
	let folding = $state(false);
	let pickerOpen = $state(false);
	/** *Reposition* stands: the position being dragged, not yet saved. */
	let moving = $state<number | null>(null);
	let upload = $state<{ phase: UploadPhase; file: File } | null>(null);
	/** The upload under way: a later one, or this component's end, leaves an earlier one writing nothing. */
	let uploadRun: object | null = null;
	let running: Animation[] = [];
	let stopDrag: (() => void) | null = null;
	let destroyed = false;

	const background = $derived(coverBackground(drawn));
	const src = $derived(coverIsPicture(drawn) ? mediaUrl(drawn) : undefined);
	const shownPos = $derived(moving ?? pos);

	// A change of the cover, whoever made it: the motion, and whatever stood over the old one ends.
	$effect(() => {
		const next = cover;
		untrack(() => follow(next));
	});

	onDestroy(() => {
		destroyed = true;
		uploadRun = null;
		stopDrag?.();
		for (const one of running) one.cancel();
	});

	function follow(next: string | undefined): void {
		const was = seen;
		seen = next;
		if (was === next) return;
		for (const one of running) one.cancel();
		running = [];
		endMove();
		failed = false;
		folding = false;
		if (next === undefined) {
			pickerOpen = false;
			const el = figure;
			if (el === null || reducedMotion()) drawn = undefined;
			else fold(el);
			return;
		}
		drawn = next;
		if (reducedMotion()) return;
		void tick().then(() => {
			if (figure !== null && seen === next) unfold(figure, was === undefined);
		});
	}

	/** offidia's `coverUnfold`: from nothing, the height and the opacity, the picture settling from 1.08; another
	 * cover over one, a fade from .3. */
	function unfold(el: HTMLElement, grow: boolean): void {
		if (!grow) {
			running = [el.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 320, easing: EASE_OUT })];
			return;
		}
		const height = el.getBoundingClientRect().height;
		if (height === 0) return;
		const img = el.querySelector('img');
		running = [
			el.animate([{ height: '0px', minHeight: '0px' }, { height: `${height}px`, minHeight: `${height}px` }], {
				duration: 460,
				easing: DRAWER
			}),
			el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: EASE_OUT })
		];
		if (img !== null) running.push(img.animate([{ scale: 1.08 }, { scale: 1 }], { duration: 760, easing: EASE_OUT }));
	}

	/** offidia's `coverFold`: the tools go, the cover folds to nothing and fades, then it is drawn no more. */
	function fold(el: HTMLElement): void {
		const height = el.getBoundingClientRect().height;
		if (height === 0) {
			drawn = undefined;
			return;
		}
		folding = true;
		const run = el.animate(
			[
				{ height: `${height}px`, minHeight: `${height}px`, opacity: 1 },
				{ height: '0px', minHeight: '0px', opacity: 0 }
			],
			{ duration: 360, easing: DRAWER, fill: 'forwards' }
		);
		running = [run];
		run.onfinish = () => {
			if (running[0] !== run) return;
			running = [];
			folding = false;
			drawn = undefined;
			run.cancel();
		};
	}

	/** What `PopoverTrigger`'s `render` snippet hands the button to spread (as in `PageIcon.svelte`). */
	type TriggerProps = Parameters<NonNullable<ComponentProps<typeof PopoverTrigger>['render']>>[0]['props'];

	/** The trigger's own mousedown, then `preventDefault`: the caret stays where it was. */
	function keepCaret(props: TriggerProps, event: MouseEvent): void {
		const original = props.onmousedown;
		if (typeof original === 'function') (original as (event: MouseEvent) => void)(event);
		event.preventDefault();
	}

	/** One undo step sets the cover (or takes it off, with `null`); asking for the one shown writes nothing. */
	function setCover(next: string | null): void {
		if ((next ?? undefined) === model.look().cover) return;
		undo.structural(null, () => model.setLook({ cover: next }));
	}

	function pick(next: string, close: boolean): void {
		if (close) pickerOpen = false;
		setCover(next);
	}

	function remove(): void {
		pickerOpen = false;
		setCover(null);
	}

	/** *Upload a picture* in the picker, or *Choose another file* on a failure: the picker closes, the system asks. */
	function chooseFile(): void {
		pickerOpen = false;
		void pickFile('image/*').then((file) => {
			if (file !== null && !destroyed) void send(file);
		});
	}

	/** Upload `file`; it lands as one undo step only while the page shows the cover it was started over. */
	async function send(file: File): Promise<void> {
		if (!IMAGE_TYPES.has(file.type)) {
			toast(m.cover_not_picture());
			return;
		}
		const run = {};
		uploadRun = run;
		const from = model.look().cover;
		upload = { phase: { phase: 'uploading', name: file.name, size: file.size }, file };
		let landed: string;
		try {
			const asset = await uploader(file);
			landed = asset.src;
		} catch (error) {
			const reason = await reasonOf(error);
			if (uploadRun !== run) return;
			uploadRun = null;
			upload = { phase: { phase: 'failed', name: file.name, size: file.size, reason }, file };
			return;
		}
		if (uploadRun !== run) return;
		uploadRun = null;
		upload = null;
		const now = model.look().cover;
		if (now !== from) {
			toast(m.cover_upload_overtaken());
			return;
		}
		setCover(landed);
	}

	function retry(): void {
		const file = upload?.file;
		if (file !== undefined) void send(file);
	}

	function dismiss(): void {
		uploadRun = null;
		upload = null;
	}

	/** *Reposition*: the picture moves under the pointer or the arrow keys, which the drag area takes the focus for. */
	async function startMove(): Promise<void> {
		pickerOpen = false;
		moving = pos;
		await tick();
		figure?.querySelector<HTMLElement>('.cover-drag')?.focus({ preventScroll: true });
	}

	/** Leave *Reposition* with nothing written; a drag under way ends. */
	function endMove(): void {
		stopDrag?.();
		stopDrag = null;
		moving = null;
	}

	/** Back to the tools, the focus on *Reposition* again when it was inside the cover. */
	async function closeMove(): Promise<void> {
		const inside = figure !== null && figure.contains(document.activeElement);
		endMove();
		if (!inside) return;
		await tick();
		figure?.querySelector<HTMLElement>('[data-cover-reposition]')?.focus({ preventScroll: true });
	}

	/** *Save position*: one undo step, none when the picture stands where it stood. */
	function savePosition(): void {
		const at = moving;
		void closeMove();
		if (at === null) return;
		const next = Math.round(at);
		if (next === pos) return;
		undo.structural(null, () => model.setLook({ coverPos: next }));
	}

	/** offidia's drag: the hidden height of the picture is what 0 to 100 spans, so the picture follows the pointer. */
	function onDragDown(event: PointerEvent): void {
		if (event.button !== 0 || moving === null || figure === null) return;
		event.preventDefault();
		const el = figure;
		const img = el.querySelector('img');
		if (img === null) return;
		const y0 = event.clientY;
		const p0 = moving;
		const hidden = (el.clientWidth * img.naturalHeight) / (img.naturalWidth || 1) - el.clientHeight;
		const move = (e: PointerEvent): void => {
			if (hidden <= 0 || moving === null) return;
			moving = Math.max(0, Math.min(100, p0 - ((e.clientY - y0) / hidden) * 100));
		};
		const up = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			if (stopDrag === up) stopDrag = null;
		};
		stopDrag?.();
		stopDrag = up;
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
	}

	/** The drag area's keys: up shows more of the picture's bottom, as a drag upward does; Home and End its ends. */
	function onDragKeydown(event: KeyboardEvent): void {
		if (moving === null) return;
		const step = event.shiftKey ? 1 : 5;
		let next: number;
		if (event.key === 'ArrowUp') next = moving + step;
		else if (event.key === 'ArrowDown') next = moving - step;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = 100;
		else return;
		event.preventDefault();
		moving = Math.max(0, Math.min(100, Math.round(next)));
	}

	/** Escape anywhere in the cover while *Reposition* stands cancels it, and goes no further. */
	function onCoverKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || moving === null) return;
		event.preventDefault();
		event.stopPropagation();
		void closeMove();
	}
</script>

{#if drawn !== undefined}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the cover only hears Escape bubbling up from its own
	     tools and drag area while *Reposition* stands. -->
	<figure
		class="page-cover"
		class:moving={moving !== null}
		class:open={pickerOpen}
		bind:this={figure}
		style:background
		data-page-cover
		onkeydown={onCoverKeydown}
	>
		{#if src !== undefined && !failed}
			<img {src} alt="" draggable="false" referrerpolicy="no-referrer" style:object-position="center {shownPos}%" onerror={() => (failed = true)} />
		{:else if background === undefined}
			<div class="cover-missing" data-cover-missing>{m.cover_missing()}</div>
		{/if}
		{#if tools && !folding}
			{#if moving !== null}
				<div
					class="cover-drag"
					role="slider"
					tabindex="0"
					aria-label={m.cover_drag_hint()}
					aria-orientation="vertical"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(moving)}
					onpointerdown={onDragDown}
					onkeydown={onDragKeydown}
				>
					<span class="cover-hint">{m.cover_drag_hint()}</span>
				</div>
			{/if}
			<div class="cover-tools">
				{#if moving !== null}
					<button type="button" data-cover-save onclick={savePosition}>{m.cover_save_position()}</button>
					<button type="button" data-cover-cancel onclick={() => void closeMove()}>{m.cover_cancel()}</button>
				{:else}
					<Popover bind:open={pickerOpen}>
						<PopoverTrigger>
							{#snippet render({ props })}
								<button {...props} type="button" data-cover-change onmousedown={(event) => keepCaret(props, event)}>{m.cover_change()}</button>
							{/snippet}
						</PopoverTrigger>
						<PopoverContent side="bottom" align="end" sideOffset={4} aria-label={m.cover_picker()}>
							<CoverPicker cover={drawn} onpick={pick} onupload={chooseFile} onremove={remove} />
						</PopoverContent>
					</Popover>
					{#if src !== undefined && !failed}
						<button type="button" data-cover-reposition onclick={() => void startMove()}>{m.cover_reposition()}</button>
					{/if}
					<button type="button" data-cover-remove onclick={remove}>{m.cover_remove()}</button>
				{/if}
			</div>
			{#if upload !== null}
				<div class="cover-upload">
					<UploadNote phase={upload.phase} onretry={retry} ondismiss={dismiss} onchoose={chooseFile} />
				</div>
			{/if}
		{/if}
	</figure>
{/if}

<style>
	/* offidia's `.page-cover` (page-look.css): a band 30% of the window high, between 150px and 300px. */
	.page-cover {
		position: relative;
		margin: 0;
		height: 30vh;
		min-height: 150px;
		max-height: 300px;
		overflow: hidden;
		background-color: var(--side);
		background-position: center;
		background-size: cover;
		background-repeat: no-repeat;
		user-select: none;
		-webkit-print-color-adjust: exact;
		print-color-adjust: exact;
	}

	.page-cover img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		pointer-events: none;
	}

	.cover-missing {
		display: grid;
		place-items: center;
		height: 100%;
		color: var(--faint);
		font-size: 14px;
	}

	/* The tools at the bottom right, shown on hover, on focus, while the picker stands or a position is being set. */
	.cover-tools {
		position: absolute;
		right: 16px;
		bottom: 12px;
		z-index: 2;
		display: flex;
		gap: 1px;
		opacity: 0;
		transition: opacity 0.15s;
		border-radius: 5px;
		overflow: hidden;
		background: var(--line);
		box-shadow: var(--shadow);
	}

	.page-cover:hover .cover-tools,
	.page-cover:focus-within .cover-tools,
	.page-cover.open .cover-tools,
	.page-cover.moving .cover-tools {
		opacity: 1;
	}

	@media (hover: none) {
		.cover-tools {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.cover-tools {
			transition: none;
		}
	}

	.cover-tools button {
		border: 0;
		background: var(--bg);
		color: var(--muted);
		font: inherit;
		font-size: 12px;
		padding: 5px 10px;
		cursor: pointer;
	}

	.cover-tools button:hover,
	.cover-tools button:focus-visible {
		color: var(--fg);
	}

	.cover-drag {
		position: absolute;
		inset: 0;
		z-index: 1;
		display: grid;
		place-items: center;
		cursor: ns-resize;
		outline: none;
	}

	.cover-drag:focus-visible {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.cover-hint {
		background: rgba(0, 0, 0, 0.5);
		color: #fff;
		font-size: 13px;
		padding: 5px 12px;
		border-radius: 5px;
		pointer-events: none;
		white-space: nowrap;
	}

	/* The upload's note at the top left, clear of the tools. */
	.cover-upload {
		position: absolute;
		left: 16px;
		top: 12px;
		right: 16px;
		z-index: 2;
		max-width: 520px;
	}

	@media print {
		.page-cover {
			height: 180px;
			min-height: 0;
			margin-bottom: 12px;
		}

		.cover-tools,
		.cover-drag,
		.cover-upload {
			display: none;
		}
	}
</style>
