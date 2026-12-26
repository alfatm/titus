<!--
	@component
	The side panel (offidia's `.peek`): a row of the database the page shows, opened at the right of it, the whole editor
	of the row's page under a bar, the database still at work on the left. The bar closes it, opens the row as its page,
	steps to the previous and the next row of the view as it is drawn (where the row stands among them, nothing when it
	stands among none) and says the row is locked. Its left edge is dragged, or moved by the arrows once focused, to set
	the width this browser keeps. Under 1100px it lies over the database with a shadow, as offidia's.

	Escape closes it when nothing inside took the key; Ctrl+Shift+K and Ctrl+Shift+J (offidia's) step to the previous and
	the next row, while the key is the panel's. Every way out settles what is open in the row first and gives its edits a
	moment to be stored; a press while one waits does nothing. Opened, the focus goes into the panel; closed, back to the
	row in the view.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { ChevronDown, ChevronsRight, ChevronUp, Lock, Maximize2 } from '@lucide/svelte';
	import { onDestroy, onMount, tick } from 'svelte';

	import LivePageView from '#lib/collab/LivePageView.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';
	import { menuState } from '#lib/ui/menu-state.svelte';
	import { followEdge } from './edge-drag';
	import { clampPanelWidth, closePanel, keyOwner, openInPanel, PANEL_MIN, panelMax, panelRows, readPanelWidth, storePanelWidth } from './row-panel.svelte';

	let { row, database }: { row: string; database: string } = $props();

	let box = $state<HTMLElement | undefined>();
	let view = $state<LivePageView | undefined>();
	let locked = $state(false);

	// ---- The width -------------------------------------------------------------------------------------------------

	/** The width asked for, kept in this browser; what stands is held to the room the panel shares with the database. */
	let width = $state(readPanelWidth());
	/** The width of the box the panel shares with the database; 0 until measured. */
	let room = $state(0);
	const shownWidth = $derived(room === 0 ? width : clampPanelWidth(width, room));

	function measure(): void {
		room = box?.parentElement?.clientWidth ?? 0;
	}
	onMount(measure);

	/** Ends the drag under way; null while none is. */
	let endDrag: (() => void) | null = null;

	/** The edge pressed: dragged left widens the panel, right narrows it; the width is kept once let go. */
	function onEdgeDown(event: PointerEvent): void {
		if (event.button !== 0) return;
		event.preventDefault();
		endDrag?.();
		measure();
		const w0 = shownWidth;
		endDrag = followEdge(event, 'panel-resizing', {
			move: (dx) => {
				width = clampPanelWidth(w0 - dx, room);
			},
			end: (moved) => {
				endDrag = null;
				if (moved) storePanelWidth(width);
			}
		});
	}

	/** Keys on the focused edge: the arrows walk 10px, Home and End go to the bounds; each is kept at once. */
	function onEdgeKey(event: KeyboardEvent): void {
		let want: number;
		if (event.key === 'ArrowLeft') want = shownWidth + 10;
		else if (event.key === 'ArrowRight') want = shownWidth - 10;
		else if (event.key === 'Home') want = PANEL_MIN;
		else if (event.key === 'End') want = panelMax(room);
		else return;
		event.preventDefault();
		width = clampPanelWidth(want, room);
		storePanelWidth(width);
	}

	// ---- Moving ------------------------------------------------------------------------------------------------------

	/** The rows of the view behind, in the order drawn; none when it is another database's. */
	const rows = $derived(panelRows.database === database ? panelRows.ids : []);
	const at = $derived(rows.indexOf(row));
	const apple = isApplePlatform();

	/** A way out is waiting for the row's edits: another press does nothing meanwhile. */
	let busy = false;

	/** Leave the row shown for `go`, once what it holds is settled, stored or given up by the member. */
	async function leaveFor(go: () => Promise<void>): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			const free = view === undefined ? true : await view.leave();
			if (free) await go();
		} finally {
			busy = false;
		}
	}

	/** The previous or the next row of the view. */
	function step(by: 1 | -1): void {
		const next = at < 0 ? undefined : rows[at + by];
		if (next !== undefined) void leaveFor(() => openInPanel(database, next));
	}

	function close(): void {
		void leaveFor(closePanel);
	}

	function openAsPage(): void {
		void leaveFor(() => goto(`/p/${encodeURIComponent(row)}`));
	}

	/** Whether a key pressed on `target` is pressed inside the panel, or on nothing in particular. */
	function inside(target: EventTarget | null): boolean {
		return target === null || target === document.body || (target instanceof Node && box?.contains(target) === true);
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229 || keyOwner(event.target) !== 'panel') return;
		const mod = event.ctrlKey || event.metaKey;
		if (mod && event.shiftKey && !event.altKey && (event.code === 'KeyK' || event.code === 'KeyJ')) {
			event.preventDefault();
			step(event.code === 'KeyK' ? -1 : 1);
			return;
		}
		if (event.key !== 'Escape' || mod || event.shiftKey || event.altKey || !inside(event.target)) return;
		// An open menu or dialog takes its own Escape; anything inside the panel that takes it (an editor of a value, a
		// block selection, a field of the database's) says so by the time every listener has heard it.
		const dialog = document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]');
		if (menuState.open || dialog !== null) return;
		setTimeout(() => {
			if (!event.defaultPrevented) close();
		}, 0);
	}

	// ---- The focus ---------------------------------------------------------------------------------------------------

	// Opened, or showing another row, the focus goes into the panel: its box, so a screen reader says where it is (a row
	// just made takes its title once it shows). A press on the bar keeps it there.
	$effect(() => {
		void row;
		void tick().then(() => {
			const now = document.activeElement;
			if (box !== undefined && !(now instanceof Node && box.contains(now))) box.focus({ preventScroll: true });
		});
	});

	onDestroy(() => {
		endDrag?.();
		const now = document.activeElement;
		const held = now === null || now === document.body || (now instanceof Node && box?.contains(now) === true);
		// Closed with the focus in it, the focus goes back to the row in the view, or the view.
		if (held) void tick().then(() => panelRows.focus?.(row));
	});
</script>

<svelte:window onkeydown={onWindowKeydown} onresize={measure} />

<aside class="row-panel" bind:this={box} aria-label={m.row_panel_label()} tabindex="-1" data-row-panel style:width="{shownWidth}px">
	<!-- A focusable `separator` carrying values is interactive, as the sidebar's edge: a slider on the border. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="rz"
		role="separator"
		aria-orientation="vertical"
		aria-label={m.row_panel_width()}
		aria-valuenow={shownWidth}
		aria-valuemin={PANEL_MIN}
		aria-valuemax={room === 0 ? undefined : panelMax(room)}
		tabindex="0"
		onpointerdown={onEdgeDown}
		onkeydown={onEdgeKey}
	></div>
	<div class="bar">
		<button type="button" onclick={close} title={m.row_panel_close()} aria-label={m.row_panel_close()} data-panel-close>
			<ChevronsRight size={16} aria-hidden="true" />
		</button>
		<button type="button" class="word" onclick={openAsPage} data-panel-page>
			<Maximize2 size={14} aria-hidden="true" />{m.row_panel_open_page()}
		</button>
		<span class="sep"></span>
		<button
			type="button"
			onclick={() => step(-1)}
			disabled={at <= 0}
			title={m.row_panel_previous({ key: shortcutLabel('Ctrl+Shift+K', apple) })}
			aria-label={m.row_panel_previous({ key: shortcutLabel('Ctrl+Shift+K', apple) })}
			data-panel-previous
		>
			<ChevronUp size={16} aria-hidden="true" />
		</button>
		<button
			type="button"
			onclick={() => step(1)}
			disabled={at < 0 || at >= rows.length - 1}
			title={m.row_panel_next({ key: shortcutLabel('Ctrl+Shift+J', apple) })}
			aria-label={m.row_panel_next({ key: shortcutLabel('Ctrl+Shift+J', apple) })}
			data-panel-next
		>
			<ChevronDown size={16} aria-hidden="true" />
		</button>
		{#if at >= 0}
			<span class="pos" aria-label={m.row_panel_position({ at: at + 1, count: rows.length })} data-panel-position>{at + 1} / {rows.length}</span>
		{/if}
		<span class="grow"></span>
		{#if locked}
			<span class="lock" data-panel-locked><Lock size={13} aria-hidden="true" />{m.page_locked()}</span>
		{/if}
	</div>
	<div class="scroller">
		{#key row}
			<LivePageView bind:this={view} id={row} panel bind:lockShown={locked} />
		{/key}
	</div>
</aside>

<style>
	/* offidia's `.peek.side` (db-peek.css): beside the database, its own border, the width this browser keeps, always
	   leaving the database 200px. */
	.row-panel {
		flex: none;
		display: flex;
		flex-direction: column;
		position: relative;
		min-width: 0;
		min-height: 0;
		max-width: calc(100% - 200px);
		border-left: 1px solid var(--line);
		background: var(--bg);
		outline: none;
		animation: panel-in 180ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	@keyframes panel-in {
		from {
			transform: translateX(24px);
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.row-panel {
			animation: none;
		}
	}

	/* Under 1100px it lies over the database, with a shadow (offidia's narrow rule). */
	@media (max-width: 1100px) {
		.row-panel {
			position: absolute;
			top: 0;
			right: 0;
			bottom: 0;
			z-index: 6;
			max-width: calc(100% - 40px);
			box-shadow: var(--shadow);
		}
	}

	/* offidia's `.peek-rz`: a strip straddling the left border. */
	.rz {
		position: absolute;
		left: -4px;
		top: 0;
		bottom: 0;
		width: 8px;
		cursor: col-resize;
		z-index: 7;
	}

	/* While the edge is dragged every cursor reads as the resize, and nothing selects on the way, as for the sidebar. */
	:global(body.panel-resizing),
	:global(body.panel-resizing) * {
		cursor: col-resize !important;
		user-select: none !important;
	}

	.rz:hover,
	.rz:focus-visible {
		background: var(--accent);
		opacity: 0.35;
		outline: none;
	}

	/* offidia's `.peek-bar`. */
	.bar {
		flex: none;
		display: flex;
		align-items: center;
		gap: 2px;
		height: 40px;
		padding: 0 8px;
		font-size: 13px;
		color: var(--muted);
		border-bottom: 1px solid var(--line);
	}

	.bar button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		border: 0;
		background: none;
		color: var(--muted);
		border-radius: 5px;
		padding: 4px 8px;
		cursor: pointer;
		font: inherit;
		white-space: nowrap;
	}

	.bar button:hover:not(:disabled) {
		background: var(--hover);
		color: var(--fg);
	}

	.bar button:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.bar button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.sep {
		width: 1px;
		height: 16px;
		background: var(--line);
		margin: 0 4px;
	}

	.pos {
		color: var(--faint);
		padding: 0 6px;
		font-variant-numeric: tabular-nums;
	}

	.grow {
		flex: 1;
	}

	.lock {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 0 6px;
		white-space: nowrap;
	}

	.scroller {
		flex: 1;
		min-height: 0;
		overflow: auto;
		position: relative;
		isolation: isolate;
	}

	/* offidia's `.peek .page`: narrower margins in the panel, the title a size down; a database shown here keeps them. */
	.scroller :global(.page),
	.scroller :global(.page-entry.db .page) {
		max-width: none;
		padding-top: 22px;
		padding-left: 56px;
		padding-right: 56px;
	}

	.scroller :global(.page-title) {
		font-size: 32px;
	}

	.scroller :global(.status),
	.scroller :global(.trash-banner),
	.scroller :global(.template-line) {
		max-width: none;
		padding-left: 56px;
		padding-right: 56px;
	}

	@media print {
		.row-panel {
			display: none;
		}
	}
</style>
