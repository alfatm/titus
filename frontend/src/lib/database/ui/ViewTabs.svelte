<!--
	The views of a database as tabs (offidia's `renderDbBar` tabs): a tab a view, named by its name or, without one, its
	kind's word, its kind's mark before it. A press on another tab shows that view; a press on the one shown opens its
	settings. One stop of Tab: ←/→ go to the view before or after and show it, Home and End to the first and the last;
	Enter or Space on the one shown opens its settings. *Add a view* follows them, offering a kind each, on a database
	that is not locked. The tabs scroll sideways when they do not fit, the one shown kept in sight.
-->
<script lang="ts">
	import { Plus } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import type { DatabaseEdit } from '../edit';
	import type { View } from '../types';
	import { kindIcon, kindLabel } from './labels';
	import { newViewEntries } from './menus';

	let {
		views,
		current,
		edit,
		onselect,
		onsettings
	}: {
		views: readonly View[];
		/** The id of the view shown. */
		current: string;
		/** Null: a locked database, or one that cannot change; no view can be added. */
		edit: DatabaseEdit | null;
		onselect: (viewId: string) => void;
		/** The view shown was pressed: its settings open under `anchor`. */
		onsettings: (anchor: HTMLElement) => void;
	} = $props();

	let list = $state<HTMLDivElement | undefined>(undefined);

	/** The tab of `viewId`. */
	function tabOf(viewId: string): HTMLElement | null {
		return list?.querySelector<HTMLElement>(`[data-view="${CSS.escape(viewId)}"]`) ?? null;
	}

	// The tab shown stays in sight when the tabs scroll sideways: brought there when another view is shown, never at a
	// write of the database, whose scroll would close the menu or picker standing open. Derived, so that a view read
	// again under the same id is no change.
	const shownId = $derived(current);
	$effect(() => {
		const tab = tabOf(shownId);
		tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
	});

	/** Show the view at place `to`, kept within the tabs, and take the focus to its tab. */
	async function go(to: number): Promise<void> {
		const next = views[Math.max(0, Math.min(views.length - 1, to))];
		if (next === undefined) return;
		if (next.id !== current) onselect(next.id);
		await tick();
		tabOf(next.id)?.focus();
	}

	function onKeydown(event: KeyboardEvent, at: number): void {
		if (event.isComposing) return;
		if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
			event.preventDefault();
			void go(at + (event.key === 'ArrowRight' ? 1 : -1));
		} else if (event.key === 'Home' || event.key === 'End') {
			event.preventDefault();
			void go(event.key === 'Home' ? 0 : views.length - 1);
		}
	}
</script>

<div class="db-tabs" role="tablist" aria-label={m.db_views()} bind:this={list}>
	{#each views as view, at (view.id)}
		{@const Kind = kindIcon(view.kind)}
		{@const shown = view.id === current}
		<button
			type="button"
			role="tab"
			class="db-tab"
			class:on={shown}
			aria-selected={shown}
			aria-haspopup={shown ? 'dialog' : undefined}
			title={shown ? m.db_view_settings() : undefined}
			tabindex={shown ? 0 : -1}
			data-view={view.id}
			onclick={(event) => (shown ? onsettings(event.currentTarget) : onselect(view.id))}
			onkeydown={(event) => onKeydown(event, at)}
		>
			<span class="vi"><Kind size={14} aria-hidden="true" /></span><span class="vn">{view.name === '' ? kindLabel(view.kind) : view.name}</span>
		</button>
	{/each}
</div>
{#if edit !== null}
	{@const can = edit}
	<button
		type="button"
		class="db-tab add"
		title={m.db_view_add()}
		aria-label={m.db_view_add()}
		aria-haspopup="menu"
		onclick={(event) => openMenu(event.currentTarget, newViewEntries(can, onselect))}><Plus size={16} aria-hidden="true" /></button
	>
{/if}

<style>
	/* offidia's tabs (db-base.css `.db-tabs`, `.db-tab`). */
	.db-tabs {
		display: flex;
		gap: 2px;
		flex: 0 1 auto;
		min-width: 0;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.db-tab {
		position: relative;
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 7px 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		font: inherit;
		white-space: nowrap;
		cursor: pointer;
	}

	.db-tab:hover {
		background: var(--hover);
	}

	.db-tab.on {
		color: var(--fg);
		font-weight: 600;
	}

	.db-tab.on::after {
		content: '';
		position: absolute;
		left: 6px;
		right: 6px;
		bottom: 0;
		height: 2px;
		background: var(--fg);
		border-radius: 1px;
	}

	.db-tab:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.vi {
		display: inline-flex;
	}

	.db-tab.add {
		flex: none;
		color: var(--faint);
		padding: 4px 8px;
	}
</style>
