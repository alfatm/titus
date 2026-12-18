// The live page's answers to the editor's `PageOps` (D-022): the plain `tree()` call for the pages to move
// between — never through the query cache, as in `pageCheck` — and `createBlocks` for the write into the
// target page's room. Bound to the open page's id; built once per open page.

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { AppendResult, PageOps, PageTarget } from '#lib/editor/page-ops';
import { treeRows } from '#lib/shell/page-tree';
import type { TreePage } from '#lib/shell/page-tree';

/** The live page's `PageOps` over the API: the tree for the targets, `createBlocks` for the write. */
export function livePageOps(openId: string): PageOps {
	return {
		targets: async (): Promise<PageTarget[]> => {
			const pages = await api.pagesservice.tree.call();
			const tree: TreePage[] = pages.map((page) => ({
				id: page.id,
				parentId: page.parent_id ?? null,
				title: page.title,
				icon: page.icon ?? null
			}));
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
				return { ok: true, count: created.count };
			} catch (error) {
				const rpc = error instanceof RpcError ? error : null;
				const gone = rpc !== null && (rpc.is('not_found') || rpc.is('page_trashed'));
				const tooLarge = rpc !== null && rpc.is('blocks_too_large');
				if (gone) return { ok: false, reason: 'gone' };
				if (tooLarge) return { ok: false, reason: 'too-large' };
				return { ok: false, reason: 'failed' };
			}
		}
	};
}
