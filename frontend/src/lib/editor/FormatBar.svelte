<!--
	The format bar over a selection (offidia's ui-format-toolbar.js), mounted once by `PageEditor`
	unless the editor is readonly: *Turn into* ▾ over a rich-text block, then B, I, U, S, Code and
	Highlight, then *Colour* ▾ — a `mousedown` on the bar is prevented so the selection stays, and
	every button acts on `click`. The state, the recompute and the actions are `format-bar.svelte.ts`.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import { ChevronDown, Code, Highlighter } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';
	import { bar, openColorMenu, openTurnMenu, runInlineToggle, runWordCommand } from './format-bar.svelte';
	import type { BarHost } from './format-bar.svelte';
	import { TURN_ITEMS } from './kinds';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';
	import type { EditorNav } from './nav';

	let { model, undo, nav, blocks }: {
		model: PageModel;
		undo: PageUndo;
		nav: EditorNav;
		blocks: HTMLElement | null;
	} = $props();

	let barEl = $state<HTMLDivElement | null>(null);

	/** The handle the recompute and the buttons' actions act through. */
	function host(): BarHost {
		return { model, undo, nav, blocks };
	}

	// The bar recomputes on every selection of the document while this editor is mounted (offidia's
	// `updateFmt` on `selectionchange`); it starts clean, so no earlier editor's selection lingers.
	bar.clear();
	const onSelectionChange = (): void => bar.update(host());
	document.addEventListener('selectionchange', onSelectionChange);
	onDestroy(() => document.removeEventListener('selectionchange', onSelectionChange));

	// Placed against its own measured size once it shows (offidia measures `offsetWidth` right after
	// building it, :84); the effect reads `bar.anchor`, so every recompute places again.
	$effect(() => {
		if (bar.visible && barEl !== null) bar.place(barEl.offsetWidth, barEl.offsetHeight);
	});

	const apple = isApplePlatform();
	const key = (chord: string): string => shortcutLabel(chord, apple);

	/** The turn button's face: the current kind's label (offidia's `kind.label`, :69). */
	const turnLabel = $derived(TURN_ITEMS.find((item) => item.kind === bar.kind)?.label() ?? m.format_turn_into());
</script>

{#if bar.visible}
	<div
		bind:this={barEl}
		class="fmtbar"
		role="toolbar"
		tabindex="-1"
		aria-label={m.format_bar()}
		style="left:{bar.left}px; top:{bar.top}px"
		onmousedown={(event) => event.preventDefault()}
	>
		{#if bar.turnable}
			<button
				type="button"
				class="turn"
				data-fmt="turn"
				title={m.format_turn_into()}
				onclick={(event) => openTurnMenu(host(), event.currentTarget)}
			>
				{turnLabel}
				<ChevronDown size={13} />
			</button>
			<span class="sep"></span>
		{/if}
		<button
			type="button"
			data-fmt="bold"
			class="bold"
			title={m.format_bold({ key: key('Ctrl+B') })}
			aria-pressed={bar.bold}
			onclick={() => runWordCommand(host(), 'bold')}
		>B</button>
		<button
			type="button"
			data-fmt="italic"
			class="italic"
			title={m.format_italic({ key: key('Ctrl+I') })}
			aria-pressed={bar.italic}
			onclick={() => runWordCommand(host(), 'italic')}
		>I</button>
		<button
			type="button"
			data-fmt="underline"
			class="underline"
			title={m.format_underline({ key: key('Ctrl+U') })}
			aria-pressed={bar.underline}
			onclick={() => runWordCommand(host(), 'underline')}
		>U</button>
		<button
			type="button"
			data-fmt="strike"
			class="strike"
			title={m.format_strike({ key: key('Ctrl+Shift+S') })}
			aria-pressed={bar.strike}
			onclick={() => runInlineToggle(host(), 's')}
		>S</button>
		<button
			type="button"
			data-fmt="code"
			title={m.format_code({ key: key('Ctrl+E') })}
			aria-pressed={bar.code}
			onclick={() => runInlineToggle(host(), 'code')}
		><Code size={14} /></button>
		<button
			type="button"
			data-fmt="highlight"
			title={m.format_highlight({ key: key('Ctrl+Shift+H') })}
			aria-pressed={bar.mark}
			onclick={() => runInlineToggle(host(), 'mark')}
		><Highlighter size={14} /></button>
		<span class="sep"></span>
		<button
			type="button"
			data-fmt="color"
			class="color"
			title={m.format_color()}
			aria-pressed={bar.colored}
			onclick={(event) => openColorMenu(host(), event.currentTarget)}
		>
			A
			<ChevronDown size={13} />
		</button>
	</div>
{/if}

<style>
	/* offidia's `.fmtbar` (ui-format-toolbar.js): a fixed bar over the selection, above the page's own
	   layers (the deepest of which wears 70) and below the menu, which the SDK portals over every layer. */
	.fmtbar {
		position: fixed;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 1px;
		padding: 3px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--glass-shadow);
	}

	.fmtbar button {
		border: 0;
		background: none;
		color: var(--fg);
		font: inherit;
		font-size: 13px;
		line-height: 1;
		border-radius: 4px;
		padding: 4px 6px;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 2px;
	}

	.fmtbar button:hover {
		background: var(--hover);
	}

	.fmtbar button[aria-pressed='true'] {
		background: var(--sel);
	}

	.fmtbar .bold {
		font-weight: 700;
	}

	.fmtbar .italic {
		font-style: italic;
	}

	.fmtbar .underline {
		text-decoration: underline;
	}

	.fmtbar .strike {
		text-decoration: line-through;
	}

	.fmtbar .turn {
		color: var(--muted);
	}

	.fmtbar .sep {
		width: 1px;
		align-self: stretch;
		margin: 3px 2px;
		background: var(--line);
	}
</style>
