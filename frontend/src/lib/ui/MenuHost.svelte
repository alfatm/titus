<!--
	@component
	The app's one menu (offidia's module-global `menu`): it renders whatever `menu-state.svelte.ts` says
	is open, at its anchor, with the SDK's `Menu` driven by a controller — opening another menu replaces
	the open one, and the closing rules are offidia's: an outside press still reaches what it hit, a
	scroll or a resize anywhere outside closes it, and the window losing focus does not. The store
	outlives the host, so this host acts only on opens and closes counted after it mounted. A keyboard
	menu is drawn with the host's own rows and highlight, and focus stays where it was. Consecutive tile rows stand
	side by side, each an ordinary row for keys; a checked row's ✓ is said to a screen reader as a word. Notes stand
	as plain lines under their block's rows, the menu's description.
-->
<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { createMenuController, Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem } from '@ui-sdk/svelte/menu';
	import type { ComponentProps } from 'svelte';
	import { onDestroy, untrack } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from './IconMark.svelte';
	import { drawableIcon } from './page-icon';
	import { isApplePlatform, menuBlocks, sdkAnchor, shortcutLabel, tileRuns } from './menu';
	import type { MenuItemData, MenuRow } from './menu';
	import {
		closeMenu,
		continueInSubmenu,
		forgetPress,
		menuOpenChanged,
		menuState,
		notePress,
		pickRow,
		setActive,
		showEntries
	} from './menu-state.svelte';

	const controller = createMenuController<number>();

	// What was already asked before this host mounted is not this host's to act on.
	const mountedAt = untrack(() => ({
		generation: menuState.generation,
		closes: menuState.closes,
		fills: menuState.fills
	}));

	const blocks = $derived(menuBlocks(menuState.entries));
	/** The ids of the notes' boxes, one per block that holds notes: what the menu is described by, so a screen reader
	 * reads them with it although no key stops at them. */
	const noteIds = $derived(
		blocks.flatMap((block, at) => (block.notes.length > 0 ? [`menu-notes-${menuState.generation}-${at}`] : []))
	);

	/** The last open's row stagger: the content wears `mo-in` until the last row has had its turn. */
	let entering = $state(false);
	let enterTimer: ReturnType<typeof setTimeout> | null = null;

	$effect(() => {
		const generation = menuState.generation;
		if (generation <= mountedAt.generation) return;
		untrack(() => {
			const anchor = menuState.anchor;
			if (anchor !== null) {
				void controller.open({
					anchor: sdkAnchor(anchor),
					payload: generation,
					focus: menuState.keyboard ? 'none' : 'first'
				});
			}
			entering = true;
			if (enterTimer !== null) clearTimeout(enterTimer);
			enterTimer = setTimeout(() => {
				entering = false;
				enterTimer = null;
			}, 520);
		});
	});

	// A close asked before a newer open is that open's to replace, not to close: `closeMenu();
	// openMenu(…)` in one tick shows the new menu, as offidia's `openMenu` closes first and opens.
	$effect(() => {
		if (menuState.closes <= mountedAt.closes) return;
		untrack(() => {
			if (menuState.generation > menuState.closedAt) return;
			controller.close();
		});
	});

	// A refill shows at once, without the opening stagger (offidia's `fillMenu`, ui-menu.js:86-87).
	$effect(() => {
		const fills = menuState.fills;
		if (fills <= mountedAt.fills) return;
		untrack(() => {
			entering = false;
			if (enterTimer !== null) {
				clearTimeout(enterTimer);
				enterTimer = null;
			}
		});
	});

	// The highlighted row stays in view (offidia's `setActive`, ui-menu.js:119).
	$effect(() => {
		const active = menuState.active;
		const entries = menuState.entries;
		if (!menuState.keyboard || !menuState.open || entries.length === 0) return;
		const rows = document.querySelectorAll<HTMLElement>('.menu[data-slot="menu-content"] .item');
		rows[active]?.scrollIntoView({ block: 'nearest' });
	});

	/** What the SDK hands `onOpenChange` beside the new state. */
	type OpenChangeDetails = Parameters<NonNullable<ComponentProps<typeof Menu>['onOpenChange']>>[1];

	function onOpenChange(open: boolean, details: OpenChangeDetails): void {
		// offidia's menu survives the window losing focus; only the presses it means close it.
		if (!open && details.reason === 'window-blur') {
			details.cancel();
			return;
		}
		if (!open && details.reason === 'outside-press') {
			notePress(details.event);
		}
		menuOpenChanged(open);
	}

	/** Tab picks the highlighted row (offidia's, ui-menu.js:146) — the SDK's Tab would only close. */
	function onTab(event: KeyboardEvent): void {
		if (event.key !== 'Tab') return;
		event.preventDefault();
		event.stopPropagation();
		if (!(event.currentTarget instanceof Element)) return;
		event.currentTarget.querySelector<HTMLElement>('[data-slot="menu-item"][data-highlighted]')?.click();
	}

	// offidia closes on the page scroller's scroll and leaves a menu hanging away from its row on a
	// sidebar scroll; here every outside scroll closes it, the same reaction on both.
	$effect(() => {
		if (!menuState.open) return;
		const onScroll = (event: Event): void => {
			const target = event.target;
			if (target instanceof Element && target.closest('[data-slot="menu-content"]') !== null) return;
			closeMenu();
		};
		const onResize = (): void => closeMenu();
		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		window.addEventListener('resize', onResize);
		return () => {
			document.removeEventListener('scroll', onScroll, { capture: true });
			window.removeEventListener('resize', onResize);
		};
	});

	// Every new press begins clean, and a press is gone once its click has been handled (offidia's
	// `popInit` and its after-click `setTimeout`, ui-menu.js:21-30,39). A forget never wipes a press
	// recorded from the very event it is given: another listener may have recorded it first — the
	// SDK's runs before this host's whenever a layer already lived when the host mounted.
	$effect(() => {
		const onPointerDown = (event: Event): void => forgetPress(event);
		const onClick = (): void => {
			setTimeout(() => forgetPress(), 0);
		};
		window.addEventListener('pointerdown', onPointerDown, { capture: true });
		window.addEventListener('click', onClick);
		return () => {
			window.removeEventListener('pointerdown', onPointerDown, { capture: true });
			window.removeEventListener('click', onClick);
		};
	});

	onDestroy(() => {
		if (enterTimer !== null) clearTimeout(enterTimer);
		// The SDK says nothing when its menu goes with the host: an open menu would keep the editor's
		// keys and its `onClose` would never run. Closing it here keeps the store true to the screen.
		if (menuState.open) menuOpenChanged(false);
	});

	/** A keyboard menu keeps the caret in the block: no press anywhere on it — a row, a section head,
	 * the No results line, the padding — may take focus out of the editor. */
	function keepCaret(event: MouseEvent): void {
		if (menuState.keyboard) event.preventDefault();
	}

	/**
	 * Choosing closes the menu, then runs the action (ui-menu.js:125-126): the microtask keeps an action
	 * that opens another menu from being closed by this one's closing. A submenu goes on with the same menu.
	 */
	function choose(item: MenuItemData): void {
		if (item.submenu !== undefined) continueInSubmenu();
		queueMicrotask(() => {
			if (item.submenu !== undefined) showEntries(item.submenu);
			else item.action?.();
		});
	}
</script>

<Menu {controller} modal={false} {onOpenChange}>
	<MenuContent
		class={['menu', menuState.cls, entering ? 'mo-in' : ''].filter(Boolean).join(' ')}
		side="bottom"
		align="start"
		sideOffset={6}
		collisionPadding={8}
		onkeydowncapture={onTab}
		onmousedown={keepCaret}
		aria-describedby={noteIds.length > 0 ? noteIds.join(' ') : undefined}
	>
		{#key menuState.generation}
			{#each blocks as block, at}
				<MenuGroup>
					{#if block.heading !== null}
						<MenuGroupLabel class="sec" style="--mo-i: {Math.min(block.order, 11)}">{block.heading}</MenuGroupLabel>
					{/if}
					{#each tileRuns(block.rows) as run}
						{#if Array.isArray(run)}
							<!-- Consecutive tile rows side by side; each stays an ordinary row for keys and screen readers. -->
							<div class="tiles" role="none">
								{#each run as row}{@render menuRow(row)}{/each}
							</div>
						{:else}
							{@render menuRow(run)}
						{/if}
					{/each}
					{#if block.notes.length > 0}
						<!-- Plain lines (offidia's `.pl-stats`): nothing to pick, so no key stops at them; the menu names
						     them as its description, which a screen reader reads with it. -->
						<div class="notes" id="menu-notes-{menuState.generation}-{at}">
							{#each block.notes as note}<div class="note">{note}</div>{/each}
						</div>
					{/if}
				</MenuGroup>
			{/each}
			{#if blocks.every((block) => block.rows.length === 0)}
				<!-- Offidia's "No results" line (ui-menu.js:111): the menu holds no row to pick. -->
				<div class="empty">{m.menu_no_results()}</div>
			{/if}
		{/key}
	</MenuContent>
</Menu>

{#snippet menuRow(row: MenuRow)}
	{@const item = row.item}
	{#if menuState.keyboard}
		<!-- The keyboard mode's own row: focus never leaves the editor, so the store's
		     `active` is the highlight, and the content's `keepCaret` keeps the press off
		     the caret. `tabindex="-1"` satisfies the a11y rule for an interactive role. The
		     keys are the editor's — `menuKeydown` takes them where the caret is — so the row
		     has no handler of its own. -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div
			class="item"
			role="menuitem"
			tabindex="-1"
			aria-disabled={item.disabled === true ? 'true' : undefined}
			data-highlighted={row.index === menuState.active ? '' : undefined}
			data-destructive={item.danger === true ? '' : undefined}
			data-disabled={item.disabled === true ? '' : undefined}
			data-checked={item.checked === true ? '' : undefined}
			style="--mo-i: {Math.min(row.order, 11)}"
			onmousemove={() => setActive(row.index)}
			onclick={() => pickRow(row.index)}
		>
			{@render rowBody(item)}
		</div>
	{:else}
		<MenuItem
			class="item"
			label={item.label}
			destructive={item.danger}
			disabled={item.disabled}
			data-checked={item.checked === true ? '' : undefined}
			style="--mo-i: {Math.min(row.order, 11)}"
			onSelect={() => choose(item)}
		>
			{@render rowBody(item)}
		</MenuItem>
	{/if}
{/snippet}

{#snippet rowBody(item: MenuItemData)}
	{@const icon = item.icon}
	{#if item.tile !== undefined}
		<!-- A tile: `Ag` in its own face over the name (offidia's `.pl-fonts`); the name is what a reader hears. -->
		<span class="tile-ag" aria-hidden="true" style={item.tile.style}>Ag</span>
		<span class="lb">{item.label}</span>
	{:else}
		{#if typeof icon === 'string'}
			<!-- The style rides an inner span, so a colour swatch's ground hugs the mark instead of the whole icon box. -->
			<!-- A page icon goes through IconMark; anything else is the menu's own text mark (a swatch's `A`, `¶`). -->
			<span class="ic" aria-hidden="true"><span style={item.iconStyle}
				>{#if drawableIcon(icon) !== null}<IconMark value={icon} size={18} />{:else}{icon}{/if}</span></span>
		{:else if icon !== undefined}
			{@const Icon = icon}
			<span class="ic" aria-hidden="true"><Icon size={18} /></span>
		{/if}
		<span class="lb">
			{item.label}
			{#if item.hint !== undefined}
				{@const shownHint = shortcutLabel(item.hint, isApplePlatform())}
				<small title={shownHint}>{shownHint}</small>
			{/if}
		</span>
		{#if item.checked}
			<span class="mk" aria-hidden="true"><Check size={16} /></span>
		{/if}
	{/if}
	<!-- The ✓ is drawn for the eye only: a screen reader hears the word. -->
	{#if item.checked}<span class="sr-only">{m.menu_checked()}</span>{/if}
{/snippet}

<style>
	/* offidia's `.pl-fonts` (page-look.css): the tiles share a row, `Ag` large over a small muted name, the chosen one
	   in the accent colour. The content is another component's, so the rules reach it globally. */
	:global(.menu .tiles) {
		display: flex;
		gap: 4px;
		padding: 4px 10px 6px;
	}

	:global(.menu .tiles .item) {
		flex: 1;
		flex-direction: column;
		justify-content: center;
		gap: 2px;
		block-size: auto;
		margin: 0;
		padding: 6px 2px;
		font-size: 12px;
		color: var(--muted);
	}

	:global(.menu .tiles .item .lb) {
		flex: none;
		text-align: center;
	}

	:global(.menu .tiles .tile-ag) {
		font-size: 24px;
		font-weight: 500;
		line-height: 1.2;
		color: var(--fg);
	}

	/* offidia's `.pl-stats` (page-look.css): small faint lines under a rule, at the menu's foot. */
	:global(.menu .notes) {
		margin-block-start: 6px;
		padding: 8px 14px 4px;
		border-block-start: 1px solid var(--line);
		font-size: 12px;
		line-height: 1.75;
		color: var(--faint);
	}

	:global(.menu .tiles .item[data-checked]),
	:global(.menu .tiles .item[data-checked] .tile-ag) {
		color: var(--accent);
	}
</style>
