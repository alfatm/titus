<!--
	The selected version, as the panel's preview box shows it: fetched once its selection has settled,
	and drawn by the page editor in its read-only mode. Leaving the selection aborts the fetch and
	destroys the document, so a version only crossed on the way to the chosen one never paints.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import type { PageVersionDocument } from '#lib/api/generated';
	import PageEditor from '#lib/editor/PageEditor.svelte';
	import type { PageModel } from '#lib/editor/model/page';
	import { PageUndo } from '#lib/editor/model/undo';
	import * as m from '#lib/paraglide/messages.js';
	import type { HistoryApi } from './history';
	import { versionModel } from './version-doc';

	let { id, seq, api }: { id: string; seq: number; api: HistoryApi } = $props();

	/** How long a selection must stay before its version is fetched. */
	const SETTLE_MS = 150;

	let phase = $state<'waiting' | 'ready' | 'failed'>('waiting');
	let shown = $state.raw<{ model: PageModel; undo: PageUndo } | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let controller: AbortController | null = null;
	let destroyed = false;

	/** Fetch and load the version; a result that arrives after the view is gone is dropped. */
	async function load(): Promise<void> {
		phase = 'waiting';
		controller = new AbortController();
		const signal = controller.signal;
		let answer: PageVersionDocument;
		try {
			answer = await api.get({ id, seq }, { signal });
		} catch (error) {
			if (destroyed) return;
			console.warn('could not read a version', error);
			phase = 'failed';
			return;
		}
		if (destroyed) return;
		let model: PageModel;
		try {
			model = versionModel(answer.update);
		} catch (error) {
			console.warn('could not read a version', error);
			phase = 'failed';
			return;
		}
		shown = { model, undo: new PageUndo(model) };
		phase = 'ready';
	}

	onMount(() => {
		timer = setTimeout(() => void load(), SETTLE_MS);
	});

	onDestroy(() => {
		destroyed = true;
		clearTimeout(timer);
		controller?.abort();
		if (shown !== null) {
			shown.undo.destroy();
			shown.model.doc.destroy();
		}
	});
</script>

<div class="hist-version" data-version-view>
	{#if phase === 'waiting'}
		<p class="hist-empty">{m.history_loading()}</p>
	{:else if phase === 'failed'}
		<p class="hist-empty">{m.history_version_failed()}</p>
		<button type="button" class="xb" onclick={() => void load()}>{m.history_retry()}</button>
	{:else if shown !== null}
		<PageEditor model={shown.model} undo={shown.undo} pageId={id} readonly />
	{/if}
</div>
