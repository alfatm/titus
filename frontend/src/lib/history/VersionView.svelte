<!--
	The selected version, as the panel's preview box shows it: fetched once its selection has settled,
	and drawn by the page editor in its read-only mode — with what it changed against `base`
	(*Show changes*), read beside it on the same signal. Leaving the selection aborts the fetches and
	destroys the documents, so a version only crossed on the way to the chosen one never paints.
	A version of a row (`row`, its database) shows its properties under its title, read with today's database (D-073):
	that database is read beside the version, and the rows its relations name for their titles once it is; a database
	that cannot be read leaves the version its text, and a line with *Try again*. A version of a database (`database`)
	shows its properties and views where its view would stand. What either changed counts with the blocks.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import { api as rpc } from '#lib/api';
	import type { DatabaseRow, DatabaseRowsInput, RpcCallOptions } from '#lib/api/generated';
	import { livePageOps } from '#lib/collab/page-ops';
	import { readDatabase } from '#lib/database/read';
	import { readRowValues } from '#lib/database/row-doc';
	import { ROWS_MAX } from '#lib/database/types';
	import type { Database, Field, ReadWords, RelatedShow, Value } from '#lib/database/types';
	import { wordsOf } from '#lib/database/ui/labels';
	import type { DiffMark } from '#lib/editor/model/diff';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import PageEditor from '#lib/editor/PageEditor.svelte';
	import type { PageModel } from '#lib/editor/model/page';
	import { PageUndo } from '#lib/editor/model/undo';
	import * as m from '#lib/paraglide/messages.js';
	import type { Compared } from './compare';
	import { compareModel } from './compare';
	import type { HistoryApi } from './history';
	import { versionModel, todayDatabase } from './version-doc';
	import type { TodayDatabase } from './version-doc';
	import { compareDatabase, compareRow, versionFields } from './row-compare';
	import VersionDatabase from './VersionDatabase.svelte';
	import VersionProps from './VersionProps.svelte';

	/** Reads rows of a database by id, for the titles of a relation's rows. */
	type RowsRead = (input: DatabaseRowsInput, options?: RpcCallOptions) => Promise<DatabaseRow[]>;

	let {
		id,
		seq,
		base,
		api,
		row = null,
		database = false,
		rows = (input, options) => rpc.databasesservice.rows.call(input, options)
	}: {
		id: string;
		seq: number;
		base: number | null;
		api: HistoryApi;
		/** The database this page is a row of; null: none. */
		row?: string | null;
		/** The page is a database. */
		database?: boolean;
		rows?: RowsRead;
	} = $props();

	// What the page rows, the chips and a breadcrumb read: today's tree and members. The view shows one page for its life,
	// and a read-only editor calls none of its writes.
	// svelte-ignore state_referenced_locally
	const ops = livePageOps(id);

	/** How long a selection must stay before its version is fetched. */
	const SETTLE_MS = 150;

	let phase = $state<'waiting' | 'ready' | 'failed'>('waiting');
	/** A version drawn: its model, its comparison with the blocks, and what a row's or a database's comparison reads:
	 * the version's values and database, and the version before's (null: none before it; undefined: not compared). */
	let shown = $state.raw<{
		model: PageModel;
		undo: PageUndo;
		compared: Compared | null;
		values: ReadonlyMap<string, Value>;
		before: ReadonlyMap<string, Value> | null | undefined;
		db: Database | null;
		dbBefore: Database | null | undefined;
	} | null>(null);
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
			const was = compare ? beforeOf(baseUpdate) : undefined;
			const next = {
				model,
				undo: new PageUndo(model),
				compared,
				values: readRowValues(model.doc),
				before: was === undefined ? undefined : (was?.values ?? null),
				db: database ? readDatabase(model.doc) : null,
				dbBefore: was === undefined ? undefined : (was?.db ?? null)
			};
			drop();
			shown = next;
			phase = 'ready';
		} catch (error) {
			console.warn('could not read a version', error);
			drop();
			phase = 'failed';
		}
	}

	/** What a row's or a database's comparison reads of the version before: null for none before it; undefined for a
	 * page that is neither. Throws as `versionModel`; its document is destroyed in any case. */
	function beforeOf(prev: string | null): { values: ReadonlyMap<string, Value>; db: Database | null } | null | undefined {
		if (row === null && !database) return undefined;
		if (prev === null) return null;
		const model = versionModel(prev);
		try {
			return { values: readRowValues(model.doc), db: database ? readDatabase(model.doc) : null };
		} finally {
			model.doc.destroy();
		}
	}

	// ---- A row's database, read as it stands (D-073) ----

	let today = $state.raw<TodayDatabase | null>(null);
	let todayFailed = $state(false);
	let todayController: AbortController | null = null;

	/** Read the row's database as it stands; a failure leaves a line with *Try again*. */
	async function loadToday(): Promise<void> {
		const db = row;
		if (db === null) return;
		todayFailed = false;
		todayController?.abort();
		todayController = new AbortController();
		try {
			const read = await todayDatabase(api, db, todayController.signal);
			if (destroyed) return;
			today = read;
		} catch (error) {
			if (destroyed) return;
			console.warn('could not read the database of a row', error);
			todayFailed = true;
		}
	}

	/** The titles of the rows the version's relations name, by database; a database absent while read, null when it
	 * could not be. */
	let titles = $state.raw<ReadonlyMap<string, ReadonlyMap<string, { title: string; icon: string | null }> | null>>(new Map());
	/** The databases whose rows were asked for, so each is asked once. */
	const asked = new Set<string>();
	/** Aborted as the view goes. */
	const life = new AbortController();

	// once the database and the version stand, the rows their relations name are read, each database once
	$effect(() => {
		const db = today;
		const held = shown;
		if (db === null || held === null) return;
		const wanted = new Map<string, Set<string>>();
		for (const p of versionFields(db.database)) {
			if (p.type !== 'relation' || p.target === undefined) continue;
			for (const values of [held.values, held.before ?? null]) {
				const v = values?.get(p.id);
				if (v === undefined || !('rows' in v)) continue;
				const ids = wanted.get(p.target) ?? new Set<string>();
				for (const one of v.rows) ids.add(one);
				wanted.set(p.target, ids);
			}
		}
		for (const [target, ids] of wanted) {
			if (asked.has(target)) continue;
			asked.add(target);
			void readTitles(target, [...ids].slice(0, ROWS_MAX));
		}
	});

	async function readTitles(target: string, ids: string[]): Promise<void> {
		let found: ReadonlyMap<string, { title: string; icon: string | null }> | null;
		try {
			const answer = await rows({ database_id: target, ids }, { signal: life.signal });
			found = new Map(answer.map((one) => [one.id, { title: one.title, icon: one.icon ?? null }]));
		} catch (error) {
			console.warn('could not read the rows of a relation', error);
			found = null;
		}
		if (destroyed) return;
		titles = new Map([...titles, [target, found]]);
	}

	/** The words a version's values are read with: today's members, and the related rows as read. */
	const words = $derived.by((): ReadWords => {
		const base = wordsOf((ops.people?.() ?? []).map((one) => ({ id: one.id, name: one.name })), new Date(), getLocale());
		const known = titles;
		return {
			...base,
			row: (target, rowId) => {
				const read = known.get(target);
				if (read === undefined || read === null) return undefined;
				return read.get(rowId) ?? null;
			},
			related: (field: Field): RelatedShow => {
				const read = field.target === undefined ? undefined : known.get(field.target);
				return read === undefined ? 'reading' : read === null ? 'refused' : 'ready';
			}
		};
	});
	const members = $derived((ops.people?.() ?? []).map((one) => ({ id: one.id, name: one.name })));

	/** What the version changed in the row's values, with today's database. */
	const rowChanges = $derived(
		shown === null || today === null || shown.before === undefined ? null : compareRow(versionFields(today.database), shown.values, shown.before)
	);
	/** The version of a database: its properties and views, marked when compared. */
	const dbChanges = $derived(shown === null || shown.db === null ? null : compareDatabase(shown.db, shown.dbBefore));
	/** The changes the legend counts: the blocks', the values' and the database's. */
	const counts = $derived.by((): Record<DiffMark, number> | null => {
		const c = shown?.compared;
		if (c === undefined || c === null) return null;
		const out = { ...c.counts };
		for (const more of [rowChanges?.counts, dbChanges?.counts]) {
			if (more === undefined) continue;
			out.add += more.add;
			out.del += more.del;
			out.chg += more.chg;
		}
		return out;
	});

	function onShowChanges(event: Event): void {
		showChanges = (event.currentTarget as HTMLInputElement).checked;
		build();
	}

	/** The legend's one note: which of the three readings the comparison gives. */
	function legendNote(c: Compared, n: Record<DiffMark, number>): string {
		if (base === null) return m.history_diff_first();
		if (n.add > 0 || n.del > 0 || n.chg > 0 || c.title.mark !== null) {
			return m.history_diff_base();
		}
		return m.history_diff_same();
	}

	onMount(() => {
		timer = setTimeout(() => {
			void load();
			void loadToday();
		}, SETTLE_MS);
	});

	onDestroy(() => {
		destroyed = true;
		clearTimeout(timer);
		controller?.abort();
		todayController?.abort();
		life.abort();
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
			{:else if shown.compared !== null && counts !== null}
				{@const c = shown.compared}
				<div class="hist-legend" data-hist-legend>
					<span class="d-add">{m.history_diff_add_n({ n: counts.add })}</span>
					<span class="d-del">{m.history_diff_del_n({ n: counts.del })}</span>
					<span class="d-chg">{m.history_diff_chg_n({ n: counts.chg })}</span>
					<em>{legendNote(c, counts)}</em>
				</div>
			{/if}
		</div>
		{@const held = shown}
		{#snippet rowHead()}
			<VersionProps
				{id}
				title={held.model.title()}
				icon={held.model.icon()}
				values={held.values}
				{today}
				failed={todayFailed}
				changes={rowChanges}
				{words}
				{members}
				onretry={() => void loadToday()}
			/>
		{/snippet}
		{#snippet dbBody()}
			{#if dbChanges !== null}<VersionDatabase changes={dbChanges} />{/if}
		{/snippet}
		{#key shown}
			<PageEditor
				model={shown.model}
				undo={shown.undo}
				pageId={id}
				{ops}
				readonly
				marks={shown.compared?.marks}
				titleDiff={shown.compared?.title}
				before={shown.compared?.before}
				tables={shown.compared?.tables}
				headEnd={row === null ? undefined : rowHead}
				body={database ? dbBody : undefined}
			/>
		{/key}
	{/if}
</div>