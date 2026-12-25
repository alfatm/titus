// A page's backlinks (D-034): one query per page, shared by the *Backlinks N* button, its list and each block's
// counter (`refsByBlock`), so the page asks once. Asked again each time a view mounts it (the page opened) and
// whenever the tree query takes a fresh answer.
// Which lists stand open is this tab's, as offidia's `BL_OPEN`: forgotten on reload.

import { goto } from '$app/navigation';
import { hashKey } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { SvelteSet } from 'svelte/reactivity';

import { api } from '#lib/api';
import type { PageBacklinks, QueryOptionsResult } from '#lib/api/generated';
import { requestBlockJump } from '#lib/editor/block-jump.svelte';
import type { BlockRefSource } from '#lib/editor/page-ops';

/** The backlinks query of page `id`: the generated options, never served stale. */
export function backlinksOptions(id: string): QueryOptionsResult<PageBacklinks> & { staleTime: 0 } {
	return { ...api.pagesservice.backlinks.queryOptions({ id }), staleTime: 0 };
}

/** Every backlinks query invalidated whenever the tree query of `client` takes a fresh answer (a `success` update of
 * its key); answers the unsubscribe. */
export function watchTreeForBacklinks(client: QueryClient): () => void {
	const tree = hashKey(api.pagesservice.tree.queryKey());
	return client.getQueryCache().subscribe((event) => {
		if (event.type !== 'updated' || event.action.type !== 'success') return;
		if (hashKey(event.query.queryKey) !== tree) return;
		void client.invalidateQueries({ queryKey: ['pagesservice', 'backlinks'] });
	});
}

/** The pages whose backlinks list stands open in this tab. */
export const backlinksOpen: SvelteSet<string> = new SvelteSet();

/** One row of the list: a block of another page that links to this page or to a block of it. */
export interface BacklinkRow {
	pageId: string;
	title: string;
	icon: string | null;
	blockId: string;
	text: string;
}

/** The answer's entries as the list shows them: one row per source page and block, in the answer's order, the first
 * entry of each kept. */
export function backlinkRows(answer: PageBacklinks | undefined): BacklinkRow[] {
	if (answer === undefined) return [];
	const seen = new Set<string>();
	const rows: BacklinkRow[] = [];
	for (const link of answer.links) {
		const key = `${link.page.id}\n${link.block_id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		rows.push({
			pageId: link.page.id,
			title: link.page.title,
			icon: link.page.icon ?? null,
			blockId: link.block_id,
			text: link.text
		});
	}
	return rows;
}

/** The answer's links to blocks, by the block of the open page they name: each source page and block once per
 * target, in the answer's order. A link to the page itself names no block and is in no entry. */
export function refsByBlock(answer: PageBacklinks | undefined): ReadonlyMap<string, BlockRefSource[]> {
	const refs = new Map<string, BlockRefSource[]>();
	if (answer === undefined) return refs;
	const seen = new Set<string>();
	for (const link of answer.links) {
		const target = link.target_block_id;
		if (target === undefined || target === null) continue;
		const key = `${target}\n${link.page.id}\n${link.block_id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const source: BlockRefSource = {
			pageId: link.page.id,
			title: link.page.title,
			icon: link.page.icon ?? null,
			blockId: link.block_id,
			text: link.text
		};
		const list = refs.get(target);
		if (list === undefined) refs.set(target, [source]);
		else list.push(source);
	}
	return refs;
}

/** Open the source at its block: the jump asked first, then `/p/<pageId>#<blockId>` in this tab. */
export function openBacklink(row: { pageId: string; blockId: string }): void {
	requestBlockJump(row.pageId, row.blockId);
	void goto(`/p/${row.pageId}#${row.blockId}`);
}
