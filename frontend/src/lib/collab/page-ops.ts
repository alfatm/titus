// The live page's answers to the editor's `PageOps` (D-022): the plain `tree()` call for the pages to move
// between — never through the query cache, as in `pageCheck` — `createBlocks` for the write into the
// target page's room, each moved block naming its own page and id (`from`), `create` for the child page
// *Turn into page* asks for, the tree query's cache for the page mentions and a breadcrumb's path and the member
// list's for a person's chip (`pages`/`trail`/`people`/`watchPages`, which never call the API themselves but to fill
// an empty or old cache), and the session's cache for the member signed in, whom a reminder names first (`me`). A page the
// call made or renamed is a change to the tree, so the tree query
// is invalidated after it. The block chips' answers (`block`/`watchBlocks`, D-034) are this page's own
// `BlockRefs` over `resolveBlocks`, asked again on each fresh tree answer for the chips that still stand. A member picked in the text is handed to
// the page's `MentionTells` (`tellNamed`, D-036), there only when the page gives one. Bound to the open page's id;
// built once per open page.

import { api } from '#lib/api';
import type { Member, Page, QueryOptionsResult } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { hashKey } from '@tanstack/svelte-query';
import { trailOf } from '#lib/editor/breadcrumb';
import type { BlockRef } from '#lib/editor/model/block-ref';
import type { AppendResult, MentionPage, MentionPerson, PageOps, PageTarget } from '#lib/editor/page-ops';
import { ancestorIds, lastChildId, treeRows } from '#lib/shell/page-tree';
import { whoamiOptions } from '#lib/session/session.svelte';
import type { TreePage } from '#lib/shell/page-tree';
import { BlockRefs } from './block-refs';
import type { MentionTells } from './mention-tells';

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

/** How long after a failed read of the tree or the member list a mention's read starts no other: a reader woken by
 * any other change would otherwise ask a failing server again at once. */
const TREE_RETRY_MS = 10_000;

/** How old a cached member list may grow before `people()` asks for it again; the old answer is shown meanwhile. */
const PEOPLE_STALE_MS = 5 * 60_000;

/** The cached answer of the query `options` names, or undefined while the cache holds none. A `prefetchQuery` is
 * started when there is none or — `staleMs` — the one there is older than that, unless a read is under way or failed
 * within `TREE_RETRY_MS`, so a later read (or a `watchPages` notice) finds a fresh one. */
function cachedAnswer<T>(options: QueryOptionsResult<T> & { gcTime?: number }, staleMs = Infinity): T | undefined {
	const state = queryClient.getQueryState<T>(options.queryKey);
	const cached = state?.data;
	const now = Date.now();
	if (cached === undefined || now - (state?.dataUpdatedAt ?? 0) >= staleMs) {
		const idle = (state?.fetchStatus ?? 'idle') === 'idle';
		if (idle && now - (state?.errorUpdatedAt ?? 0) >= TREE_RETRY_MS) void queryClient.prefetchQuery(options);
	}
	return cached;
}

/** The member list's cached answer as a person's chip and the `@` list show it, in its own order (`cachedAnswer`,
 * asked again past `PEOPLE_STALE_MS`). Kept in the cache while nobody watches it, so the old answer stands while the
 * next is read. */
function mentionPeople(): MentionPerson[] | undefined {
	const cached = cachedAnswer({ ...api.membersservice.list.queryOptions(), gcTime: Infinity }, PEOPLE_STALE_MS);
	return cached?.map((member) => ({ id: member.id, name: member.name, email: member.email ?? null }));
}

/** The tree query's cached answer as mentions show it: every standing page in the tree's order, each with
 * the ancestors' titles as its path. `undefined` while the cache holds no answer (`cachedAnswer`). */
function mentionPages(): MentionPage[] | undefined {
	const cached = cachedAnswer(api.pagesservice.tree.queryOptions());
	if (cached === undefined) return undefined;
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

/** Page `pageId`'s path in the tree query's cached answer, as a breadcrumb shows it (`trailOf`); `undefined` while the
 * cache holds no answer (`cachedAnswer`). */
function mentionTrail(pageId: string): MentionPage[] | undefined {
	const cached = cachedAnswer(api.pagesservice.tree.queryOptions());
	return cached === undefined ? undefined : trailOf(toTreePages(cached), pageId);
}

/** Call `cb` when the cached answer of one of `keys` changed — taken in, replaced by another, or gone from the cache —
 * never for an observer joining, a read starting or failing, or a staleness flip; or — `fresh` — whenever a fetch
 * answered, the same answer again included. */
function watchQueries(keys: readonly (readonly unknown[])[], cb: () => void, fresh: boolean): () => void {
	const own = new Set(keys.map((key) => hashKey(key)));
	/** The answer last told of, by key: the cache shares an answer equal to the last one, so a refetch that brings the
	 * same answer keeps it. */
	const told = new Map<string, unknown>(keys.map((key) => [hashKey(key), queryClient.getQueryData(key)]));
	return queryClient.getQueryCache().subscribe((event) => {
		if (event.query === undefined) return;
		const hash = hashKey(event.query.queryKey);
		if (!own.has(hash)) return;
		if (fresh) {
			if (event.type === 'updated' && event.action.type === 'success') cb();
			return;
		}
		const answer = event.type === 'removed' ? undefined : event.query.state.data;
		if (told.get(hash) === answer) return;
		told.set(hash, answer);
		cb();
	});
}

/** Whether a block chip naming `ref` stands in this document: in the page's text, a table cell or a caption. */
function chipShown(ref: BlockRef): boolean {
	for (const a of document.querySelectorAll('a[data-block]')) {
		if (a.getAttribute('data-block') === ref.blockId && a.getAttribute('data-page') === ref.pageId) return true;
	}
	return false;
}

/** The live page's `PageOps` over the API: the tree for the targets, `createBlocks` for the write, `create`
 * for the child page, `resolveBlocks` for the block chips, `tells` for a member picked in the text. */
export function livePageOps(openId: string, tells?: Pick<MentionTells, 'tell'>): PageOps {
	const blocks = new BlockRefs(
		(refs) =>
			api.pagesservice.resolveBlocks.call({
				refs: refs.map((r) => ({ page_id: r.pageId, block_id: r.blockId }))
			}),
		(cb) => watchQueries([api.pagesservice.tree.queryKey()], cb, true),
		chipShown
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
		trail: mentionTrail,
		watchPages: (cb): (() => void) =>
			watchQueries([api.pagesservice.tree.queryKey(), api.membersservice.list.queryKey()], cb, false),
		people: mentionPeople,
		me: () => queryClient.getQueryData<Member>(whoamiOptions().queryKey)?.id ?? null,
		block: (pageId, blockId) => blocks.get(pageId, blockId),
		watchBlocks: (cb) => blocks.watch(cb),
		...(tells === undefined ? {} : { tellNamed: (blockId, person) => tells.tell(blockId, person) })
	};
}
