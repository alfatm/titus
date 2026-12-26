<!--
	The format bar over a selection (offidia's ui-format-toolbar.js), mounted once by `PageEditor`
	unless the editor is readonly: *Turn into* ▾ over a rich-text block, then B, I, U, S, Code, √x (an equation, D-040),
	Highlight, Link and, where a comment on the selected words can be written, 💬, then *Colour* ▾ — a
	`mousedown` on the bar is prevented so the selection stays, and every button acts on `click`. While
	the link input stands (`bar.linkOpen`) the bar keeps its place and shows the address field and
	*Apply* instead of its buttons. The state, the recompute and the actions are `format-bar.svelte.ts`.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import { ChevronDown, Code, Highlighter, Link, MessageSquare, Radical } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';
	import {
		bar,
		cancelLink,
		finishLink,
		openColorMenu,
		openTurnMenu,
		runInlineToggle,
		runTex,
		runWordCommand,
		startTextComment,
		startLink
	} from './format-bar.svelte';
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

	/** Whether the bar stands over this editor's blocks. */
	function owns(): boolean {
		const el = bar.el;
		return el !== null && blocks !== null && blocks.contains(el);
	}

	/** Whether the document's selection stands in this editor's blocks. */
	function selectionHere(): boolean {
		const sel = document.getSelection();
		const node = sel === null || sel.rangeCount === 0 ? null : sel.getRangeAt(0).commonAncestorContainer;
		return node !== null && blocks !== null && blocks.contains(node);
	}

	// The bar recomputes on every selection of the document while this editor is mounted (offidia's
	// `updateFmt` on `selectionchange`); it starts clean, so no earlier editor's selection lingers. The bar is one for
	// the window, and a second editor may stand beside this one (a row open beside its database): each recomputes only
	// a selection in its own blocks, or the bar it stands over, and only the editor the bar stands over draws it.
	if (bar.el === null || !bar.el.isConnected) bar.clear();
	const onSelectionChange = (): void => {
		if (selectionHere() || owns()) bar.update(host());
	};
	document.addEventListener('selectionchange', onSelectionChange);
	onDestroy(() => document.removeEventListener('selectionchange', onSelectionChange));

	// The words move without the selection changing: the page or any scroller in it scrolls (caught on the way
	// down, a scroll does not bubble), the window changes size, or the text under them changes — a peer's edit,
	// a menu's pick. Each recomputes the bar over the same selection, at most once a frame; while rows still slide
	// into place after such a change (the re-render's FLIP moves the words with no mutation), every frame until
	// they stand.
	let frame = 0;
	const onMove = (): void => {
		if (frame !== 0) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			if (selectionHere() || owns()) bar.refresh(host());
			const sliding = blocks?.getAnimations({ subtree: true }).some((one) => one.playState === 'running') ?? false;
			if (sliding) onMove();
		});
	};
	document.addEventListener('scroll', onMove, { capture: true, passive: true });
	window.addEventListener('resize', onMove);
	onDestroy(() => {
		document.removeEventListener('scroll', onMove, { capture: true });
		window.removeEventListener('resize', onMove);
		cancelAnimationFrame(frame);
	});
	$effect(() => {
		if (blocks === null) return;
		const watch = new MutationObserver(onMove);
		watch.observe(blocks, { childList: true, subtree: true, characterData: true });
		return () => watch.disconnect();
	});

	// Placed against its own measured size once it shows (offidia measures `offsetWidth` right after
	// building it, :84); the effect reads `bar.anchor`, so every recompute places again. Until it has been placed
	// over the current words it is laid out unseen (`bar.placed`), never at the place it stood before.
	$effect(() => {
		if (bar.visible && barEl !== null) bar.place(barEl.offsetWidth, barEl.offsetHeight);
	});
	const seen = $derived(bar.placed !== null && bar.placed === bar.anchor);

	const apple = isApplePlatform();
	const key = (chord: string): string => shortcutLabel(chord, apple);

	/** The turn button's face: the current kind's label (offidia's `kind.label`, :69). */
	const turnLabel = $derived(TURN_ITEMS.find((item) => item.kind === bar.kind)?.label() ?? m.format_turn_into());

	let linkInput = $state<HTMLInputElement | null>(null);

	/** The address field mounts prefilled and focused (offidia's `input.value` / `input.focus()`,
	 * :102 and :118); the bar's own `onmousedown` guard keeps the block's selection while it is used. */
	function linkField(el: HTMLInputElement): void {
		el.value = bar.linkHref;
		el.focus();
	}

	/** Enter or *Apply* (offidia's `apply`, :101): the field's text is the address, empty removes. */
	function applyLinkField(): void {
		finishLink(host(), linkInput?.value ?? '');
	}

	/** Escape anywhere (offidia's events.js:67): the bar goes until the selection changes. A standing link field
	 * answers its own Escape (`linkKeydown`); with the focus elsewhere it is put down the same way. */
	function onWindowKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.isComposing || !bar.visible || !owns()) return;
		if (!bar.linkOpen) bar.dismiss();
		else if (event.target !== linkInput) cancelLink(host());
	}

	/** A press outside the standing link field puts it down as Escape does (offidia's ui-format-toolbar.js:117): the
	 * address typed and not applied is dropped. */
	function onWindowMousedown(event: MouseEvent): void {
		if (!bar.linkOpen || barEl === null) return;
		if (event.target instanceof Node && barEl.contains(event.target)) return;
		cancelLink(host());
	}

	/** The field's own keys (offidia's `keydown`, :111-114): Enter applies, Escape puts the field
	 * down and the selection back. */
	function linkKeydown(event: KeyboardEvent): void {
		if (event.isComposing) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			applyLinkField();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation(); // the field's Escape puts only the field down: the bar stays over the words
			cancelLink(host());
		}
	}
</script>

<svelte:window onkeydown={onWindowKeydown} onmousedowncapture={onWindowMousedown} />

{#if bar.visible && owns()}
	<div
		bind:this={barEl}
		class="fmtbar"
		role="toolbar"
		tabindex="-1"
		aria-label={m.format_bar()}
		style="left:{bar.left}px; top:{bar.top}px; visibility:{seen ? 'visible' : 'hidden'}"
		onmousedown={(event) => event.preventDefault()}
	>
		{#if bar.linkOpen}
			<input
				data-fmt="link-input"
				type="text"
				spellcheck="false"
				placeholder={m.link_placeholder()}
				bind:this={linkInput}
				use:linkField
				onkeydown={linkKeydown}
			/>
			<button type="button" data-fmt="link-apply" onclick={applyLinkField}>{m.link_apply()}</button>
		{:else}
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
				data-fmt="equation"
				title={m.format_equation({ key: key('Ctrl+Shift+E') })}
				onclick={() => runTex(host())}
			><Radical size={14} /></button>
			<button
				type="button"
				data-fmt="highlight"
				title={m.format_highlight({ key: key('Ctrl+Shift+H') })}
				aria-pressed={bar.mark}
				onclick={() => runInlineToggle(host(), 'mark')}
			><Highlighter size={14} /></button>
			<button
				type="button"
				data-fmt="link"
				title={m.format_link({ key: key('Ctrl+K') })}
				aria-pressed={bar.link}
				onclick={() => startLink(host())}
			><Link size={14} /></button>
			{#if bar.commentable && nav.comments?.writable() === true}
				<button
					type="button"
					data-fmt="comment"
					title={m.format_comment({ key: key('Ctrl+Shift+M') })}
					onclick={() => startTextComment(host())}
				><MessageSquare size={14} /></button>
			{/if}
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
		{/if}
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

	/* the link's address field, in the bar's own shape (offidia builds it as the bar's only child) */
	.fmtbar input {
		font: inherit;
		font-size: 13px;
		color: var(--fg);
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 4px;
		padding: 4px 6px;
		width: 260px;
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
