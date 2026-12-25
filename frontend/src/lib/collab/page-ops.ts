// The live page's answers to the editor's `PageOps` (D-022): the plain `tree()` call for the pages to move
// between — never through the query cache, as in `pageCheck` — `createBlocks` for the write into the
// target page's room, each moved block naming its own page and id (`from`), `create` for the child page
// *Turn into page* asks for, and the tree query's cache for the page mentions (`pages`/`watchPages`, which
// never call the API themselves). A page the call made or renamed is a change to the tree, so the tree query
// is invalidated after it. The block chips' answers (`block`/`watchBlocks`, D-034) are this page's own
// `BlockRefs` over `resolveBlocks`, asked again on each fresh tree answer. Bound to the open page's id; built
// once per open page.

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { hashKey } from '@tanstack/svelte-query';
import type { AppendResult, MentionPage, PageOps, PageTarget } from '#lib/editor/page-ops';
import { ancestorIds, lastChildId, treeRows } from '#lib/shell/page-tree';
import type { TreePage } from '#lib/shell/page-tree';
import { BlockRefs } from './block-refs';

/** The tree answer as `page-tree` reads it. */
function toTreePages(pages: Page[]): TreePage[] {
	return pages.map((page) => ({
		id: page.id,
		parentId: page.parent_id ?? null,
		title: page.title,
		icon: page.icon ?? null
	}));
}

/** Say the tree query may be stale; nobody watches it from here, so the answer is nobody's business. */
function refreshTree(): void {
	void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
}

/** How long after a failed read of the tree a mention's read starts no other. A read's start and its failure are
 * themselves changes `watchPages` tells, and its reader asks here again, so without the wait a failing server would
 * be asked without end. */
const TREE_RETRY_MS = 10_000;

/** The tree query's cached answer as mentions show it: every standing page in the tree's order, each with
 * the ancestors' titles as its path. `undefined` while the cache holds no answer; a `prefetchQuery` is
 * started then, unless one is under way or failed just now, so a later read (or a `watchPages` notice) finds one. */
function mentionPages(): MentionPage[] | undefined {
	const key = api.pagesservice.tree.queryKey();
	const cached = queryClient.getQueryData<Page[]>(key);
	if (cached === undefined) {
		const state = queryClient.getQueryState(key);
		const idle = (state?.fetchStatus ?? 'idle') === 'idle';
		if (idle && Date.now() - (state?.errorUpdatedAt ?? 0) >= TREE_RETRY_MS) {
			void queryClient.prefetchQuery(api.pagesservice.tree.queryOptions());
		}
		return undefined;
	}
	const tree = toTreePages(cached);
	const titles = new Map(tree.map((page) => [page.id, page.title]));
	return treeRows(tree, new Set(tree.map((page) => page.id))).map((row) => ({
		id: row.page.id,
		title: row.page.title,
		icon: row.page.icon ?? null,
		path: ancestorIds(tree, row.page.id)
			.reverse()
			.map((id) => titles.get(id) ?? '')
			.join(' / ')
	}));
}

/** Call `cb` on every change to the tree query's cache entry, or — `fresh` — only when a fetch answered. */
function watchTree(cb: () => void, fresh: boolean): () => void {
	const own = hashKey(api.pagesservice.tree.queryKey());
	return queryClient.getQueryCache().subscribe((event) => {
		if (event.query === undefined || hashKey(event.query.queryKey) !== own) return;
		if (fresh && !(event.type === 'updated' && event.action.type === 'success')) return;
		cb();
	});
}

/** The live page's `PageOps` over the API: the tree for the targets, `createBlocks` for the write, `create`
 * for the child page, `resolveBlocks` for the block chips. */
export function livePageOps(openId: string): PageOps {
	const blocks = new BlockRefs(
		(refs) =>
			api.pagesservice.resolveBlocks.call({
				refs: refs.map((r) => ({ page_id: r.pageId, block_id: r.blockId }))
			}),
		(cb) => watchTree(cb, true)
	);
	return {
		targets: async (): Promise<PageTarget[]> => {
			const pages = await api.pagesservice.tree.call();
			const tree = toTreePages(pages);
			const titles = new Map(tree.map((page) => [page.id, page.title]));
			const out: PageTarget[] = [];
			for (const row of treeRows(tree, new Set(tree.map((page) => page.id)))) {
				const page = row.page;
				if (page.id === openId) continue;
				const parentId = page.parentId ?? null;
				const parentTitle = parentId === null ? '' : (titles.get(parentId) ?? '');
				out.push({ id: page.id, title: page.title, icon: page.icon ?? null, parentTitle });
			}
			return out;
		},
		append: async (id, blocks, title, from): Promise<AppendResult> => {
			// a moved block names where it stood: the open page and its own id there
			const sent = blocks.map((block, i) => {
				const blockId = from?.[i];
				if (typeof blockId !== 'string') return block;
				return { ...block, from: { page_id: openId, block_id: blockId } };
			});
			try {
				const created = await api.pagesservice.createBlocks.call({ id, title, blocks: sent });
				// A success that carried a title renamed the page: the tree's title copy changed.
				if (title !== undefined && title !== '') refreshTree();
				return { ok: true, count: created.count };
			} catch (error) {
				const rpc = error instanceof RpcError ? error : null;
				const gone = rpc !== null && (rpc.is('not_found') || rpc.is('page_trashed'));
				const tooLarge = rpc !== null && rpc.is('blocks_too_large');
				if (gone) return { ok: false, reason: 'gone' };
				if (tooLarge) return { ok: false, reason: 'too-large' };
				return { ok: false, reason: 'failed' };
			}
		},
		createChild: async (): Promise<string | null> => {
			try {
				const pages = await api.pagesservice.tree.call();
				const after = lastChildId(toTreePages(pages), openId);
				const created = await api.pagesservice.create.call({
					parent_id: openId,
					after_id: after ?? undefined
				});
				refreshTree();
				return created.id;
			} catch {
				return null;
			}
		},
		pages: mentionPages,
		watchPages: (cb): (() => void) => watchTree(cb, false),
		block: (pageId, blockId) => blocks.get(pageId, blockId),
		watchBlocks: (cb) => blocks.watch(cb)
	};
}
