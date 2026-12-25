<!--
	The selected version, as the panel's preview box shows it: fetched once its selection has settled,
	and drawn by the page editor in its read-only mode — with what it changed against `base`
	(*Show changes*), read beside it on the same signal. Leaving the selection aborts the fetches and
	destroys the documents, so a version only crossed on the way to the chosen one never paints.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import { livePageOps } from '#lib/collab/page-ops';
	import PageEditor from '#lib/editor/PageEditor.svelte';
	import type { PageModel } from '#lib/editor/model/page';
	import { PageUndo } from '#lib/editor/model/undo';
	import * as m from '#lib/paraglide/messages.js';
	import type { Compared } from './compare';
	import { compareModel } from './compare';
	import type { HistoryApi } from './history';
	import { versionModel } from './version-doc';

	let { id, seq, base, api }: { id: string; seq: number; base: number | null; api: HistoryApi } = $props();

	// What the page rows, the chips and a breadcrumb read: today's tree and members. The view shows one page for its life,
	// and a read-only editor calls none of its writes.
	// svelte-ignore state_referenced_locally
	const ops = livePageOps(id);

	/** How long a selection must stay before its version is fetched. */
	const SETTLE_MS = 150;

	let phase = $state<'waiting' | 'ready' | 'failed'>('waiting');
	let shown = $state.raw<{ model: PageModel; undo: PageUndo; compared: Compared | null } | null>(null);
	let baseFailed = $state(false);
	let showChanges = $state(true);
	// The kept answers, so *Show changes* rebuilds without a new fetch; plain: only `build` reads them.
	let update: string | null = null;
	let baseUpdate: string | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let controller: AbortController | null = null;
	let destroyed = false;

	/** Fetch and load the version and its base together; results that arrive after the view is gone are dropped. */
	async function load(): Promise<void> {
		phase = 'waiting';
		controller = new AbortController();
		const signal = controller.signal;
		const [own, prev] = await Promise.allSettled([
			api.get({ id, seq }, { signal }),
			base === null ? Promise.resolve(null) : api.get({ id, seq: base }, { signal })
		]);
		if (destroyed) return;
		if (own.status === 'rejected') {
			console.warn('could not read a version', own.reason);
			phase = 'failed';
			return;
		}
		try {
			update = own.value.update;
			baseFailed = prev.status === 'rejected';
			if (prev.status === 'rejected') console.warn('could not read the version before', prev.reason);
			baseUpdate = prev.status === 'fulfilled' ? (prev.value?.update ?? null) : null;
		} catch (error) {
			console.warn('could not read a version', error);
			phase = 'failed';
			return;
		}
		build();
	}

	/** Destroy what `shown` holds and let it go. */
	function drop(): void {
		if (shown !== null) {
			shown.undo.destroy();
			shown.model.doc.destroy();
			shown = null;
		}
	}

	/** Draw from the kept answers: the version compared with its base, or the version alone. */
	function build(): void {
		if (update === null) return;
		const compare = showChanges && !baseFailed;
		try {
			const compared = compare ? compareModel(update, baseUpdate) : null;
			const model = compared?.model ?? versionModel(update);
			const next = { model, undo: new PageUndo(model), compared };
			drop();
			shown = next;
			phase = 'ready';
		} catch (error) {
			console.warn('could not read a version', error);
			drop();
			phase = 'failed';
		}
	}

	function onShowChanges(event: Event): void {
		showChanges = (event.currentTarget as HTMLInputElement).checked;
		build();
	}

	/** The legend's one note: which of the three readings the comparison gives. */
	function legendNote(c: Compared): string {
		if (base === null) return m.history_diff_first();
		if (c.counts.add > 0 || c.counts.del > 0 || c.counts.chg > 0 || c.title.mark !== null) {
			return m.history_diff_base();
		}
		return m.history_diff_same();
	}

	onMount(() => {
		timer = setTimeout(() => void load(), SETTLE_MS);
	});

	onDestroy(() => {
		destroyed = true;
		clearTimeout(timer);
		controller?.abort();
		drop();
	});
</script>

<div class="hist-version" data-version-view>
	{#if phase === 'waiting'}
		<p class="hist-empty">{m.history_loading()}</p>
	{:else if phase === 'failed'}
		<p class="hist-empty">{m.history_version_failed()}</p>
		<button type="button" class="xb" onclick={() => void load()}>{m.history_retry()}</button>
	{:else if shown !== null}
		<div class="hist-bar">
			<label class="hist-toggle"><input type="checkbox" data-hist-diff checked={showChanges} disabled={baseFailed} onchange={onShowChanges} />{m.history_diff_toggle()}</label>
			{#if baseFailed}
				<span data-hist-diff-failed>{m.history_diff_failed()}</span>
				<button type="button" class="xb" onclick={() => void load()}>{m.history_retry()}</button>
			{:else if shown.compared !== null}
				{@const c = shown.compared}
				<div class="hist-legend" data-hist-legend>
					<span class="d-add">{m.history_diff_add_n({ n: c.counts.add })}</span>
					<span class="d-del">{m.history_diff_del_n({ n: c.counts.del })}</span>
					<span class="d-chg">{m.history_diff_chg_n({ n: c.counts.chg })}</span>
					<em>{legendNote(c)}</em>
				</div>
			{/if}
		</div>
		{#key shown}
			<PageEditor model={shown.model} undo={shown.undo} pageId={id} {ops} readonly marks={shown.compared?.marks} titleDiff={shown.compared?.title} before={shown.compared?.before} tables={shown.compared?.tables} />
		{/key}
	{/if}
</div>