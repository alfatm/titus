<!--
	@component
	The open page's history entry points: the topbar ⋯'s *Version history* row and Ctrl+Alt+H (offidia's
	`moreMenuPageX` and `X_SHORTCUT`), and the panel itself — mounted only while open, so every opening loads the
	list afresh. While the page is locked (D-039) its restore waits for an unlock.
-->
<script lang="ts">
	import { BookmarkPlus, History } from '@lucide/svelte';
	import { onDestroy } from 'svelte';
	import type { LivePage } from '#lib/collab/live-page.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { offerPageMenu } from '#lib/shell/page-menu.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';
	import type { MenuEntry } from '#lib/ui/menu';
	import HistoryPanel from './HistoryPanel.svelte';
	import { historyApi, writeBlocked } from './history';
	import type { HistoryApi } from './history';
	import type { CollabStatus } from '#lib/collab/provider';

	let {
		id,
		live,
		api = historyApi,
		row = null,
		database = false
	}: {
		/** The page's id. */
		id: string;
		/** What the history reads of the open page: its title, its status, its model, and whether this tab's own
		 * edits are stored (a restore waits for them). */
		live: Pick<LivePage, 'title' | 'status' | 'model' | 'saved'> & Partial<Pick<LivePage, 'look'>>;
		api?: HistoryApi;
		/** The database the page is a row of; null: none, or not known yet. */
		row?: string | null;
		/** The page is a database. */
		database?: boolean;
	} = $props();

	let open = $state(false);
	let nameRequested = $state(false);
	const apple = isApplePlatform();
	/** The last status that was no reconnect attempt: a `connecting` after a stop reads as that stop. */
	let settled = $state.raw<CollabStatus | null>(null);
	$effect(() => {
		const status = live.status;
		if (status.kind !== 'connecting') settled = status;
	});
	// Naming and restoring are off while the page sits in the trash or the tab cannot reach the server.
	const blocked = $derived(writeBlocked(live.status, settled));

	/** The page's ⋯ entries (offidia's `moreMenuPageX`). */
	function entries(): MenuEntry[] {
		return [
			{
				label: m.history_menu_open(),
				icon: History,
				hint: shortcutLabel('Ctrl+Alt+H', apple),
				action: () => {
					open = true;
				}
			},
			{
				label: m.history_menu_name(),
				icon: BookmarkPlus,
				hint: shortcutLabel('Ctrl+Alt+S', apple),
				disabled: blocked !== null,
				action: nameCurrent
			}
		];
	}

	/** *Name current version* (offidia's *Save version now*): the panel opens on the newest name field. */
	function nameCurrent(): void {
		if (blocked !== null) {
			toast(blocked);
			return;
		}
		nameRequested = true;
		open = true;
	}

	// The offer stands while this view lives, at rank 20: the page's export rows come first.
	const release = offerPageMenu(entries, 20);
	onDestroy(release);

	/**
	 * Ctrl+Alt+H opens the panel; Ctrl+Alt+S asks to name the newest version (the same modifier rules:
	 * the modifier is Ctrl or Meta; Alt rides with it, Shift does not). The key is read as the plain
	 * letter, never off the physical key: where AltGr arrives as Ctrl+Alt, the same key types a letter
	 * of its own. Nothing runs while the panel already stands: it takes Ctrl+Alt+S as its own.
	 */
	function onWindowKeydown(event: KeyboardEvent): void {
		if (event.isComposing || open) return;
		const mod = event.ctrlKey || event.metaKey;
		if (!mod || !event.altKey || event.shiftKey) return;
		const key = (event.key ?? '').toLowerCase();
		if (key === 'h') {
			event.preventDefault();
			open = true;
		} else if (key === 's') {
			event.preventDefault();
			nameCurrent();
		}
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if open}
	<HistoryPanel
		{id}
		title={live.title === '' ? m.editor_ph_title() : live.title}
		{api}
		{blocked}
		restoreLocked={live.look?.locked === true}
		nameOnOpen={nameRequested}
		saved={() => live.saved()}
		{row}
		{database}
		onClose={() => {
			open = false;
			nameRequested = false;
		}}
	/>
{/if}
