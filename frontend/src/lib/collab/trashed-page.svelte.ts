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
import { toast } from '#lib/ui/toast.svelte';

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

	constructor(id: string, deps: Partial<TrashedDeps> = {}) {
		this.id = id;
		this.deps = { ...DEPS, ...deps };
	}

	/** The page and its newest version, read as the history panel reads one; every failure answers
	 * `failed`, logged, and only a `not_found` `get` answers `deleted`. Never throws. */
	async load(): Promise<TrashedView> {
		try {
			await this.deps.get({ id: this.id });
		} catch (error) {
			if (error instanceof RpcError && error.is('not_found')) return { kind: 'deleted' };
			console.warn('could not read a trashed page', error);
			return { kind: 'failed' };
		}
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
	 * refresh, the Favorites and Recent seats return, and a toast names the page. False when the
	 * call failed (logged and toasted); the banner stays. Never throws. */
	async restore(): Promise<boolean> {
		let page: Page;
		try {
			page = await this.deps.restore({ id: this.id });
		} catch (error) {
			console.warn('could not restore a page from the trash', error);
			toast(m.toast_restore_failed());
			return false;
		}
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
		void queryClient.invalidateQueries({ queryKey: api.pagesservice.trash.queryKey() });
		refreshFavorites();
		void queryClient.invalidateQueries({ queryKey: ['recentservice', 'list'] });
		toast(m.toast_restored({ title: page.title }));
		return true;
	}
}
