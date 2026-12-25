<!--
	@component
	The cover's picker (offidia's `openCoverPicker`, D-039): three tabs and *Remove* at their end. Gallery holds
	offidia's 8 colours and 16 gradients; a click on one sets it and leaves the picker open, the one shown marked.
	Upload asks the system for a picture, the owner closing the picker and showing the upload on the cover. Link takes
	an `https://` address on Apply or Enter; any other is refused with a toast and nothing is written.
-->
<script lang="ts">
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import { COVER_GRADIENTS, COVER_SOLIDS, coverOf, presetBackground, presetCover } from './cover';
	import type { CoverPreset } from './cover';

	let {
		cover,
		onpick,
		onupload,
		onremove
	}: {
		/** The cover the page shows now: its swatch is marked. */
		cover: string | undefined;
		/** A swatch (`close` false) or a link (`close` true) was chosen. */
		onpick: (cover: string, close: boolean) => void;
		/** *Upload a picture* was pressed: the owner asks for the file, inside this press. */
		onupload: () => void;
		onremove: () => void;
	} = $props();

	type Tab = 'gallery' | 'upload' | 'link';
	let tab = $state<Tab>('gallery');
	let address = $state('');
	let field = $state<HTMLInputElement | null>(null);

	/** The words of each preset: the colours share the text colours' names. */
	const NAMES: Record<CoverPreset, () => string> = {
		red: m.color_red,
		orange: m.color_orange,
		yellow: m.color_yellow,
		green: m.color_green,
		blue: m.color_blue,
		purple: m.color_purple,
		pink: m.color_pink,
		gray: m.color_gray,
		sunrise: m.cover_preset_sunrise,
		peach: m.cover_preset_peach,
		rose: m.cover_preset_rose,
		sunset: m.cover_preset_sunset,
		lavender: m.cover_preset_lavender,
		sky: m.cover_preset_sky,
		ocean: m.cover_preset_ocean,
		mint: m.cover_preset_mint,
		forest: m.cover_preset_forest,
		aurora: m.cover_preset_aurora,
		dusk: m.cover_preset_dusk,
		night: m.cover_preset_night,
		grape: m.cover_preset_grape,
		candy: m.cover_preset_candy,
		sand: m.cover_preset_sand,
		steel: m.cover_preset_steel
	};

	/** Show tab `next`; the link's field takes the focus (offidia's `focus: 'input'`). */
	async function show(next: Tab): Promise<void> {
		tab = next;
		if (next !== 'link') return;
		await tick();
		field?.focus({ preventScroll: true });
	}

	/** The address typed, when it is an `https://` picture address `coverOf` takes; else a toast and nothing. */
	function apply(): void {
		const typed = address.trim();
		const https = /^https:\/\//i.test(typed);
		const taken = https ? coverOf(typed) : undefined;
		if (taken === undefined) {
			toast(m.cover_link_https());
			return;
		}
		onpick(taken, true);
	}

	function onFieldKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || event.isComposing) return;
		event.preventDefault();
		apply();
	}
</script>

{#snippet swatches(names: readonly CoverPreset[])}
	<div class="cv-grid">
		{#each names as name (name)}
			{@const value = presetCover(name)}
			<button
				type="button"
				aria-label={NAMES[name]()}
				title={NAMES[name]()}
				aria-pressed={cover === value}
				data-cover-preset={name}
				style:background={presetBackground(name)}
				onclick={() => onpick(value, false)}
			></button>
		{/each}
	</div>
{/snippet}

<div class="cp" data-cover-picker>
	<div class="cp-tabs">
		<div role="tablist">
			<button type="button" role="tab" aria-selected={tab === 'gallery'} onclick={() => void show('gallery')}>{m.cover_tab_gallery()}</button>
			<button type="button" role="tab" aria-selected={tab === 'upload'} onclick={() => void show('upload')}>{m.cover_tab_upload()}</button>
			<button type="button" role="tab" aria-selected={tab === 'link'} onclick={() => void show('link')}>{m.cover_tab_link()}</button>
		</div>
		<button type="button" class="cp-remove" data-cover-picker-remove onclick={onremove}>{m.cover_remove()}</button>
	</div>
	<div role="tabpanel">
		{#if tab === 'gallery'}
			<div class="cp-scroll">
				<div class="cp-sec">{m.cover_colors()}</div>
				{@render swatches(COVER_SOLIDS)}
				<div class="cp-sec">{m.cover_gradients()}</div>
				{@render swatches(COVER_GRADIENTS)}
			</div>
		{:else if tab === 'upload'}
			<div class="cp-up">
				<button type="button" class="primary" data-cover-upload onclick={onupload}>{m.cover_upload_button()}</button>
				<small>{m.cover_upload_note()}</small>
			</div>
		{:else}
			<div class="cp-up">
				<div class="row">
					<input
						type="text"
						bind:this={field}
						bind:value={address}
						placeholder={m.cover_link_placeholder()}
						aria-label={m.cover_link_placeholder()}
						spellcheck="false"
						data-cover-link
						onkeydown={onFieldKeydown}
					/>
					<button type="button" class="primary" onclick={apply}>{m.cover_link_apply()}</button>
				</div>
				<small>{m.cover_link_note()}</small>
			</div>
		{/if}
	</div>
</div>

<style>
	/* offidia's `.menu.epick` and its cover half (icon-cover.css:2-36). */
	.cp {
		width: 356px;
		max-width: calc(100vw - 16px);
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
	}

	.cp-tabs {
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 4px 8px 0;
		border-bottom: 1px solid var(--line);
	}

	.cp-tabs [role='tablist'] {
		display: flex;
		flex: 1;
		gap: 2px;
	}

	.cp-tabs [role='tab'] {
		border: 0;
		background: none;
		font: inherit;
		font-size: 14px;
		padding: 6px 8px;
		cursor: pointer;
		color: var(--muted);
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
	}

	.cp-tabs [role='tab'][aria-selected='true'] {
		color: var(--fg);
		border-bottom-color: var(--fg);
	}

	.cp-remove {
		border: 0;
		background: none;
		font: inherit;
		font-size: 13px;
		padding: 4px 8px;
		border-radius: 5px;
		cursor: pointer;
		color: var(--muted);
	}

	.cp-remove:hover {
		background: var(--hover);
	}

	.cp-scroll {
		height: 264px;
		overflow: auto;
		padding: 0 8px 8px;
	}

	.cp-sec {
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
		padding: 8px 2px 4px;
	}

	.cv-grid {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 6px;
	}

	.cv-grid button {
		border: 0;
		height: 52px;
		border-radius: 5px;
		cursor: pointer;
		padding: 0;
		box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.25);
	}

	.cv-grid button:hover,
	.cv-grid button:focus-visible {
		outline: none;
		box-shadow: 0 0 0 2px var(--accent);
	}

	.cv-grid button[aria-pressed='true'] {
		box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent);
	}

	.cp-up {
		padding: 14px 12px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.cp-up .row {
		display: flex;
		gap: 6px;
	}

	.cp-up input {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 14px;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
		padding: 4px 8px;
		outline: none;
	}

	.cp-up input:focus {
		border-color: var(--accent);
	}

	.cp-up button {
		border: 1px solid var(--line);
		background: var(--bg);
		color: var(--fg);
		font: inherit;
		font-size: 14px;
		border-radius: 5px;
		padding: 5px 12px;
		cursor: pointer;
	}

	.cp-up button.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}

	.cp-up small {
		color: var(--faint);
		font-size: 12px;
		line-height: 1.5;
	}
</style>
