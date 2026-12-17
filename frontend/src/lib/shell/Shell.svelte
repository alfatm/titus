<!--
	@component
	The app's frame, as offidia builds it: the sidebar at the left, the main area beside it, and inside the main area a
	46px head row and a scroll box holding whatever the route shows.

	Two keys work here, both offidia's: Ctrl with the backslash key (Command on a Mac) shows or hides the sidebar,
	Ctrl+Shift+L switches the appearance. offidia takes Ctrl+Alt+L for the same flip as well, because Edge hands
	Ctrl+Shift+L to its own search-and-paste, so that one goes in with it.

	The sidebar leaves the tree rather than being hidden beside it: what it would hold arrives with a later lane, and a
	column that is gone should not stay in the tab order. offidia keeps it mounted for the width drag and the peek on
	hover, which arrive with those.
-->
<script lang="ts">
	import { PanelLeftClose, PanelLeftOpen } from '@lucide/svelte';
	import { Button } from '@ui-sdk/svelte/button';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { theme } from '#lib/theme/theme.svelte';
	import Sidebar from './Sidebar.svelte';
	import { sidebar } from './sidebar.svelte';

	let { children }: { children: Snippet } = $props();

	/** Names the modifier the way the keyboard under this browser names it, as offidia's shortcut labels do. */
	function modifierKey(): string {
		const hardware = navigator.platform || navigator.userAgent;
		return /Mac|iPhone|iPad/i.test(hardware) ? '⌘' : 'Ctrl';
	}

	const sidebarLabel = m.shell_sidebar_toggle({ mod: modifierKey() });

	/**
	 * offidia's global branching: the modifier alone, never with AltGr (a `Ctrl+Alt` pair types a character instead of
	 * asking for a shortcut), and the physical key for the letter, so neither a Shift nor a keyboard that is mid-input
	 * can change what was pressed.
	 */
	function onWindowKeydown(event: KeyboardEvent): void {
		const mod = event.ctrlKey || event.metaKey;
		if (!mod || event.altKey) return;
		const key = (event.key ?? '').toLowerCase();
		if (key === '\\') {
			event.preventDefault();
			sidebar.toggle();
			return;
		}
		const themeKey = event.code === 'KeyL' || key === 'l';
		const flipsTheme = (event.shiftKey || event.altKey) && themeKey;
		if (flipsTheme) {
			event.preventDefault();
			theme.toggle();
		}
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div id="app">
	{#if sidebar.open}
		<Sidebar />
	{/if}
	<main class="main" class:side-hidden={!sidebar.open}>
		<div class="topbar">
			<!-- The button floats over the sidebar's head row and the main area alike, offidia's side-toggle. A
			     `@ui-sdk/svelte` part takes its look from utilities: a class named in this file's own style would say
			     nothing to an element another component renders. -->
			<Button
				class="fixed top-[9px] left-[10px] z-[41] grid h-[28px] w-[30px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)] hover:text-[color:var(--fg)]"
				onclick={() => sidebar.toggle()}
				title={sidebarLabel}
				aria-label={sidebarLabel}
				aria-expanded={sidebar.open}
			>
				{#if sidebar.open}
					<PanelLeftClose size={18} strokeWidth={1.75} />
				{:else}
					<PanelLeftOpen size={18} strokeWidth={1.75} />
				{/if}
			</Button>
		</div>
		<div class="scroller">
			{@render children()}
		</div>
	</main>
</div>

<style>
	/* offidia's main.css: the main area takes the rest of the row and is never squeezed below its own content. */
	.main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		position: relative;
	}

	.topbar {
		height: 46px;
		flex: none;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 0 10px;
		font-size: 14px;
	}

	/* With the sidebar gone, the head row keeps its left 46px clear of the button that floats there. */
	.main.side-hidden .topbar {
		padding-left: 46px;
	}

	/* The scroll box is a stacking context of its own. offidia's note: without it, a block-level composited video or
	   iframe can paint over the sidebar and its peeking cover in some browsers. */
	.scroller {
		flex: 1;
		overflow: auto;
		position: relative;
		isolation: isolate;
	}
</style>
