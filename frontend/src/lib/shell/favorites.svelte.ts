/**
 * The one door to `FavoritesService` (D-015): the favourites query the sidebar's section, the topbar's star
 * and the tree's row menu all read, so the three share one cache, and the two writes plus the refresh that
 * walk it. Each write answers the member's new list, and the answer replaces the cached list as it comes —
 * no refetch behind a change the server already named. A refusal leaves the list as it stands and says so
 * in a toast; nothing here ever throws.
 *
 * `dropAfter` is the section's drag arithmetic, offidia's `reorderFav` turned into the `after` id
 * `setPlace` takes; it is a pure function, tested on its own.
 */
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { FavoriteSetPlaceInput } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

/** The favourites query's options, shared by the section, the star and the tree's menu so they read one cache. */
export function favoritesQuery(): ReturnType<typeof api.favoritesservice.list.queryOptions> {
	return api.favoritesservice.list.queryOptions();
}

/**
 * Mark (`on`) or unmark page `id` for the caller. The answer (the new list) replaces the cached list, and a
 * toast says so: `favorite_added` / `favorite_removed`. A refusal leaves the cache as it was and toasts
 * `favorite_trashed` for `page_trashed`, `favorite_failed` for anything else. Never throws.
 */
export async function setFavorite(id: string, on: boolean): Promise<void> {
	try {
		const list = await api.favoritesservice.set.call({ page_id: id, favorite: on });
		queryClient.setQueryData(api.favoritesservice.list.queryKey(), list);
		toast(on ? m.favorite_added() : m.favorite_removed());
	} catch (error) {
		if (error instanceof RpcError && error.is('page_trashed')) toast(m.favorite_trashed());
		else toast(m.favorite_failed());
	}
}

/**
 * Move favourite `id` to stand after `afterId` (first when null); the answer replaces the cached list. A
 * refusal re-reads the list (invalidate) and toasts `favorite_failed`. Never throws.
 */
export async function placeFavorite(id: string, afterId: string | null): Promise<void> {
	const input: FavoriteSetPlaceInput = { page_id: id };
	if (afterId !== null) input.after_id = afterId;
	try {
		const list = await api.favoritesservice.setPlace.call(input);
		queryClient.setQueryData(api.favoritesservice.list.queryKey(), list);
	} catch {
		refreshFavorites();
		toast(m.favorite_failed());
	}
}

/** Refresh the cached list: a page trashed or restored changes what it holds. */
export function refreshFavorites(): void {
	void queryClient.invalidateQueries({ queryKey: api.favoritesservice.list.queryKey() });
}

/**
 * The favourite `ids[from]` dropped before the row `k` (0..ids.length; `ids.length` is "after the last"):
 * `undefined` when it lands where it stands (`k === from` or `k === from + 1`), else the id it stands after —
 * `null` for the head. Offidia's `reorderFav` (favorites.js:15-21) splices the row out and in again; the
 * splice's `k > from ? k - 1 : k` shift is what reads here as `ids[k - 1]` — the row above the slot, the
 * one the drop jumped over downward.
 */
export function dropAfter(ids: readonly string[], from: number, k: number): string | null | undefined {
	if (k === from || k === from + 1) return undefined;
	if (k === 0) return null;
	return ids[k - 1];
}