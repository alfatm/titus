// A template's page reads the pages around it from `templates`, not from the tree, which leaves templates out (D-050):
// the live page's `PageOps` with the template's pages added to what a page block, a mention and a breadcrumb name —
// only while the open page stands in a template, so an ordinary page's `@` list never offers one.

import { hashKey } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { trailOf } from '#lib/editor/breadcrumb';
import type { MentionPage, PageOps } from '#lib/editor/page-ops';
import { ancestorIds, treeRows } from '#lib/shell/page-tree';
import { treePagesOf } from './templates';

/** `base` answering for the open page `openId`, with the templates' pages from `client`'s cache while it is one of them. */
export function withTemplatePages(base: PageOps, openId: string, client: QueryClient): PageOps {
	const cached = (): Page[] | undefined => client.getQueryData<Page[]>(api.pagesservice.templates.queryKey());
	/** The templates' pages, while the open page is one of them; undefined otherwise. */
	const held = (): Page[] | undefined => {
		const pages = cached();
		return pages !== undefined && pages.some((one) => one.id === openId) ? pages : undefined;
	};
	return {
		...base,
		pages: (): MentionPage[] | undefined => {
			const own = base.pages();
			const pages = held();
			if (pages === undefined) return own;
			const tree = treePagesOf(pages);
			const titles = new Map(tree.map((one) => [one.id, one.title]));
			const extra = treeRows(tree, new Set(tree.map((one) => one.id))).map((row) => ({
				id: row.page.id,
				title: row.page.title,
				icon: row.page.icon ?? null,
				path: ancestorIds(tree, row.page.id)
					.reverse()
					.map((id) => titles.get(id) ?? '')
					.join(' / ')
			}));
			return [...(own ?? []), ...extra];
		},
		trail: (pageId: string): MentionPage[] | undefined => {
			const pages = held();
			if (pages !== undefined && pages.some((one) => one.id === pageId)) return trailOf(treePagesOf(pages), pageId);
			return base.trail?.(pageId);
		},
		watchPages: (cb: () => void): (() => void) => {
			const stop = base.watchPages(cb);
			const own = hashKey(api.pagesservice.templates.queryKey());
			const unsubscribe = client.getQueryCache().subscribe((event) => {
				if (event.query === undefined || hashKey(event.query.queryKey) !== own) return;
				if (event.type === 'updated' && event.action.type === 'success') cb();
			});
			return () => {
				stop();
				unsubscribe();
			};
		}
	};
}
