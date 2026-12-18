// The live page's answers to the editor's `PageOps` (D-022): the plain `tree()` call for the pages to move
// between — never through the query cache, as in `pageCheck` — `createBlocks` for the write into the
// target page's room, and `create` for the child page *Turn into page* asks for. A page the call made or
// renamed is a change to the tree, so the tree query is invalidated after it. Bound to the open page's id;
// built once per open page.

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import type { AppendResult, PageOps, PageTarget } from '#lib/editor/page-ops';
import { lastChildId, treeRows } from '#lib/shell/page-tree';
import type { TreePage } from '#lib/shell/page-tree';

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

/** The live page's `PageOps` over the API: the tree for the targets, `createBlocks` for the write, `create`
 * for the child page. */
export function livePageOps(openId: string): PageOps {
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
		append: async (id, blocks, title): Promise<AppendResult> => {
			try {
				const created = await api.pagesservice.createBlocks.call({ id, title, blocks });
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
		}
	};
}
