<!--
	@component
	offidia's history panel (`openHistory`) as a modal dialog: the version list at the right (Notion and
	Google Docs, where offidia puts it left), grouped by day, paged with `next`; the preview box at the
	left draws the selected version read-only (lane H11c); the list's keys are the menu kit's (D-016).
	Mounted only while shown: each opening loads the list afresh; it calls `onClose` once its closing has
	finished.
-->
<script lang="ts">
	import { X } from '@lucide/svelte';
	import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from '@ui-sdk/svelte/dialog';
	import { onMount, tick } from 'svelte';
	import type { PageVersion } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { groupByDay, headLines, historyApi, rowLines } from './history';
	import type { HistoryApi } from './history';
	import { toast } from '#lib/ui/toast.svelte';
	import VersionView from './VersionView.svelte';

	let {
		id,
		title,
		api = historyApi,
		onClose
	}: {
		/** The page's id. */
		id: string;
		/** The page's title as the tab shows it (the placeholder when untitled). */
		title: string;
		api?: HistoryApi;
		/** Runs once the dialog has finished closing; the owner unmounts the panel then. */
		onClose: () => void;
	} = $props();

	let shown = $state(true);
	let versions = $state.raw<PageVersion[]>([]);
	let next = $state<number | null>(null);
	let phase = $state<'loading' | 'ready' | 'failed'>('loading');
	let loadingOlder = $state(false);
	let selected = $state(0);

	const uid = $props.id();
	const locale = getLocale();
	// The labels are fixed for the panel's life: a day heading must not change under a reading eye.
	const now = new Date();

	const days = $derived(groupByDay(versions, now, locale));
	const chosen = $derived(versions[selected]);

	async function loadFirst(): Promise<void> {
		phase = 'loading';
		try {
			const answer = await api.list({ id });
			versions = answer.versions;
			next = answer.next ?? null;
			selected = 0;
			phase = 'ready';
		} catch (error) {
			console.warn('could not load the history', error);
			phase = 'failed';
		}
	}

	async function loadOlder(): Promise<void> {
		if (next === null || loadingOlder) return;
		loadingOlder = true;
		try {
			const answer = await api.list({ id, before: next });
			versions = [...versions, ...answer.versions];
			next = answer.next ?? null;
		} catch (error) {
			console.warn('could not load the older history', error);
			toast(m.history_load_failed());
		} finally {
			loadingOlder = false;
		}
	}

	async function select(index: number): Promise<void> {
		selected = index;
		await tick();
		const row = document.getElementById(optionId(index));
		if (row !== null) row.scrollIntoView({ block: 'nearest' });
	}

	// The menu kit's keys (D-016): the arrows move the selection and wrap, Home and End stand at the
	// ends of the loaded list. Escape is the dialog's own; every other key rides on untouched.
	function onListKeydown(event: KeyboardEvent): void {
		const count = versions.length;
		if (count === 0) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			void select((selected + 1) % count);
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			void select((selected - 1 + count) % count);
		} else if (event.key === 'Home') {
			event.preventDefault();
			void select(0);
		} else if (event.key === 'End') {
			event.preventDefault();
			void select(count - 1);
		}
	}

	// The kit's rows are not focusable (the listbox answers for them through `aria-activedescendant`),
	// so the audit's keyboard pair is not theirs to carry: the click rides the listbox itself, which
	// holds the keydown, and finds the row under the pointer. The rows stay plain `role="option"` divs.
	function onListClick(event: MouseEvent): void {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const item = target.closest('[data-seq]');
		if (item === null) return;
		const seq = Number(item.getAttribute('data-seq'));
		const index = versions.findIndex((one) => one.seq === seq);
		if (index !== -1) void select(index);
	}

	function optionId(index: number): string {
		return `${uid}-v${index}`;
	}

	onMount(() => {
		void loadFirst();
	});
</script>

<Dialog
	bind:open={shown}
	onOpenChangeComplete={(open) => {
		if (!open) onClose();
	}}
>
	<DialogBackdrop class="hist-backdrop" />
	<DialogContent class="hist-panel" initialFocus="[data-hist-list]" data-history-panel>
		<div class="hist-top">
			<DialogTitle class="hist-title">{m.history_title({ title })}</DialogTitle>
			<DialogClose class="hist-x" aria-label={m.history_close()} title={m.history_close()}
				><X size={16} /></DialogClose
			>
		</div>
		<div class="hist">
			<div class="hist-view">
				{#if chosen !== undefined}
					{@const head = headLines(chosen, versions, now, locale)}
					<div class="hist-head" data-hist-head><b>{head.main}</b><small>{head.sub}</small></div>
					<div class="hist-prev" data-hist-prev>
						{#key chosen.seq}
							<VersionView {id} seq={chosen.seq} {api} />
						{/key}
					</div>
				{/if}
			</div>
			<div class="hist-side">
				<div
					class="hist-list"
					data-hist-list
					role="listbox"
					tabindex="0"
					aria-label={m.history_list_label()}
					aria-activedescendant={chosen === undefined ? undefined : optionId(selected)}
					onkeydown={onListKeydown}
					onclick={onListClick}
				>
					{#each days as day (day.key)}
						<div role="group" aria-labelledby="{uid}-d{day.key}">
							<div class="hist-day" id="{uid}-d{day.key}">{day.label}</div>
							{#each day.rows as row (row.version.first_seq)}
								{@const lines = rowLines(row.version, versions, now, locale)}
								<div
									id={optionId(row.index)}
									class="hist-item"
									class:on={row.index === selected}
									role="option"
									tabindex="-1"
									aria-selected={row.index === selected}
									data-seq={row.version.seq}
								>
									<b>{lines.main}</b
									>{#if row.index === 0}<span class="hist-current"
											>{m.history_current()}</span
										>{/if}
									<small>{lines.sub}</small>
								</div>
							{/each}
						</div>
					{/each}
				</div>
				{#if phase === 'loading'}
					<p class="hist-empty">{m.history_loading()}</p>
				{:else if phase === 'failed'}
					<p class="hist-empty">{m.history_load_failed()}</p>
					<button type="button" class="xb" onclick={() => void loadFirst()}>{m.history_retry()}</button>
				{:else if versions.length === 0}
					<p class="hist-empty">{m.history_empty()}</p>
				{/if}
				{#if next !== null}
					<button
						type="button"
						class="xb hist-older"
						disabled={loadingOlder}
						onclick={() => void loadOlder()}
					>
						{loadingOlder ? m.history_loading() : m.history_load_older()}
					</button>
				{/if}
			</div>
		</div>
	</DialogContent>
</Dialog>
