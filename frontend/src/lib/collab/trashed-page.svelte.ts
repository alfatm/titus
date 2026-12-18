// A page the room calls `gone` (D-028): what it holds, and the way back. `load` reads it — the page
// itself (`get`, which a trashed page answers too), its newest version through the history (`list`,
// then `get`), loaded read-only like the history panel's preview — and `restore` brings it back the
// way the trash dialog does, so the kept queries and the Favorites and Recent seats follow. Nothing
// here ever throws into the view: an unreadable page answers `failed` (logged), a failed restore
// only toasts, and the doc the tab holds is never touched — the version model is a fresh document
// nothing connects to the room.

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import type { PageModel } from '#lib/editor/model/page';
import type { HistoryApi } from '#lib/history/history';
import { historyApi } from '#lib/history/history';
import { versionModel } from '#lib/history/version-doc';
import * as m from '#lib/paraglide/messages.js';
import { refreshFavorites } from '#lib/shell/favorites.svelte';
import { restoredToast } from '#lib/shell/restored-toast';
import { toast } from '#lib/ui/toast.svelte';

/** What a probe of a gone page answers: the page stands (in the trash), it is deleted for good, or
 * the read failed (unknown — the view keeps the way back). */
export type TrashedState = 'trashed' | 'deleted' | 'failed';

/** What the read of a gone page answers: its newest version, no stored version at all, deleted for
 * good, or a read that failed. */
export type TrashedView =
	| { kind: 'version'; model: PageModel }
	| { kind: 'empty' }
	| { kind: 'deleted' }
	| { kind: 'failed' };

export interface TrashedDeps {
	/** `api.pagesservice.get.call` by default. */
	get(input: { id: string }): Promise<Page>;
	/** `historyApi` by default. */
	history: Pick<HistoryApi, 'list' | 'get'>;
	/** `api.pagesservice.restore.call` by default. */
	restore(input: { id: string }): Promise<Page>;
}

const DEPS: TrashedDeps = {
	get: (input) => api.pagesservice.get.call(input),
	history: historyApi,
	restore: (input) => api.pagesservice.restore.call(input)
};

/** Reads a page the room calls gone, and brings it back. */
export class TrashedPage {
	private readonly id: string;
	private readonly deps: TrashedDeps;
	/** The page as the probe's `get` read it — the restore toast's `before`; null while no probe
	 * has answered (a restore without one toasts over the restored page itself). */
	private before: Page | null = null;

	constructor(id: string, deps: Partial<TrashedDeps> = {}) {
		this.id = id;
		this.deps = { ...DEPS, ...deps };
	}

	/** Whether the page still stands: `get` answering → `'trashed'` (the page it read stands as the
	 * toast's `before`), a `not_found` `RpcError` → `'deleted'`, anything else → `'failed'` (logged).
	 * Never throws. */
	async probe(): Promise<TrashedState> {
		try {
			this.before = await this.deps.get({ id: this.id });
			return 'trashed';
		} catch (error) {
			if (error instanceof RpcError && error.is('not_found')) return 'deleted';
			console.warn('could not read a trashed page', error);
			return 'failed';
		}
	}

	/** The page and its newest version, read as the history panel reads one; every failure answers
	 * `failed`, logged, and only a `not_found` `get` answers `deleted`. Never throws. */
	async load(): Promise<TrashedView> {
		const state = await this.probe();
		if (state === 'deleted') return { kind: 'deleted' };
		if (state === 'failed') return { kind: 'failed' };
		try {
			const versions = await this.deps.history.list({ id: this.id });
			if (versions.versions.length === 0) return { kind: 'empty' };
			const newest = versions.versions[0];
			const doc = await this.deps.history.get({ id: this.id, seq: newest.seq });
			return { kind: 'version', model: versionModel(doc.update) };
		} catch (error) {
			console.warn('could not read a trashed page', error);
			return { kind: 'failed' };
		}
	}

	/** The page back into the tree, as the trash dialog restores it: the tree and trash queries
	 * refresh, the Favorites and Recent seats return, and the toast names the page — the dialog's
	 * own toast. `'restored'` when the page is back, `'deleted'` when the server no longer knows
	 * it (no toast), `'failed'` when the call failed (logged and toasted): the banner stays in the
	 * last case. Never throws. */
	async restore(): Promise<'restored' | 'deleted' | 'failed'> {
		let page: Page;
		try {
			page = await this.deps.restore({ id: this.id });
		} catch (error) {
			if (error instanceof RpcError && error.is('not_found')) return 'deleted';
			console.warn('could not restore a page from the trash', error);
			toast(m.toast_restore_failed());
			return 'failed';
		}
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.trash.queryKey() });
		refreshFavorites();
		void queryClient.invalidateQueries({ queryKey: ['recentservice', 'list'] });
		restoredToast(this.before ?? page, page);
		return 'restored';
	}
}
