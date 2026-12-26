/**
 * The jsdom project (see `vitest.config.ts`): a template's page reads the pages around it from `templates` (D-050) —
 * its sub-pages' titles and its breadcrumb — while an ordinary page's `@` list never offers a template. Over a plain
 * `QueryClient` holding the answers and a stand-in for the live page's own `PageOps`. Each test names in a comment the
 * mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/svelte-query';

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import type { MentionPage, PageOps } from '#lib/editor/page-ops';
import { withTemplatePages } from './template-ops';

function wire(id: string, opts: { parent?: string | null; title?: string; template?: boolean } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: opts.template ?? false,
		database: false,
		title: opts.title ?? id,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

const TREE_PAGE: MentionPage = { id: 'p1', title: 'Home', icon: null, path: '' };

/** The live page's own answers: the tree's one page, nothing about templates. */
function base(): PageOps {
	return {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		createDatabase: async () => null,
		pages: () => [TREE_PAGE],
		trail: (pageId: string) => (pageId === 'p1' ? [TREE_PAGE] : []),
		watchPages: () => () => {},
		people: () => [],
		me: () => null,
		block: () => undefined,
		watchBlocks: () => () => {}
	} as unknown as PageOps;
}

function client(): QueryClient {
	const held = new QueryClient();
	held.setQueryData(api.pagesservice.templates.queryKey(), [
		wire('t1', { title: 'Plan', template: true }),
		wire('s1', { parent: 't1', title: 'Notes' })
	]);
	return held;
}

describe('a template\'s page and the pages around it', () => {
	it('names the template\'s pages and draws its breadcrumb from the templates, only on a template\'s page', () => {
		// Mutation caught: the templates' pages offered on an ordinary page (its `@` list would show a template); a
		// template's sub-page block left untitled; the breadcrumb of a sub-page read from the tree, which lacks it.
		const held = client();
		const plain = withTemplatePages(base(), 'p1', held);
		expect(plain.pages()?.map((one) => one.id)).toEqual(['p1']);
		const inTemplate = withTemplatePages(base(), 's1', held);
		expect(inTemplate.pages()?.map((one) => [one.id, one.path])).toEqual([
			['p1', ''],
			['t1', ''],
			['s1', 'Plan']
		]);
		expect(inTemplate.trail?.('s1')?.map((one) => one.title)).toEqual(['Plan', 'Notes']);
		expect(inTemplate.trail?.('p1')?.map((one) => one.id)).toEqual(['p1']);
	});

	it('tells the editor when the templates answer again', async () => {
		// Mutation caught: only the tree watched, so a sub-page renamed in a template keeps its old title in the
		// template's page block until the tree happens to answer.
		const held = client();
		const ops = withTemplatePages(base(), 's1', held);
		const told = vi.fn();
		const stop = ops.watchPages(told);
		await held.fetchQuery({
			queryKey: api.pagesservice.templates.queryKey(),
			queryFn: async () => [wire('t1', { title: 'Plan 2', template: true })],
			staleTime: 0
		});
		expect(told).toHaveBeenCalled();
		stop();
	});
});
