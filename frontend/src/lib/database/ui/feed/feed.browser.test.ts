/**
 * A feed (D-068) in real Chromium over the real rows' store with its calls and the history's calls stood in for: a
 * card's page text drawn read only and cut, hidden by the view's setting, a press opening the row, a link inside
 * followed instead, and a database inside named only. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../../app.css';
import { goto } from '$app/navigation';
import { api } from '#lib/api';
import type { PageVersionDocument, PageVersions } from '#lib/api/generated';
import { PageModel } from '#lib/editor/model/page';
import type { NewBlock } from '#lib/editor/model/schema';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../../edit';
import { readDatabase } from '../../read';
import { RelatedDatabases } from '../../related.svelte';
import type { RowsCalls } from '../../rows-api';
import type { Row } from '../../types';
import DatabaseView, { PageRows } from '../DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));
const openInPanel = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('#lib/shell/row-panel.svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('#lib/shell/row-panel.svelte')>()), openInPanel }));

const ID = '11111111-1111-4111-8111-1111111111db';
const MEMBER = 'u-1';
const LONG = '11111111-1111-4111-8111-11111111aa01';
const LINKED = '11111111-1111-4111-8111-11111111aa02';
const OTHER = '11111111-1111-4111-8111-11111111aa03';

function stored(id: string, title: string): Row {
	return {
		id,
		title,
		icon: null,
		position: `a${id}`,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: null,
		values: new Map()
	};
}

/** A page holding `blocks`, as `version/get` answers it. */
function update(blocks: NewBlock[]): string {
	const doc = new Y.Doc();
	new PageModel(doc).insert({}, blocks);
	const bytes = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	let raw = '';
	for (const byte of bytes) raw += String.fromCharCode(byte);
	return btoa(raw);
}

const PAGES: Record<string, NewBlock[]> = {
	[LONG]: Array.from({ length: 80 }, (_, i) => ({ type: 'p', indent: 0, html: `Paragraph ${i} of a long post.` })),
	[LINKED]: [
		{ type: 'p', indent: 0, html: `See <a href="#p/${OTHER}">the other page</a> first.` },
		{ type: 'database', indent: 0, page: OTHER }
	]
};

function calls(rows: Row[]): RowsCalls {
	return {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: async (row) => stored(row, ''),
		setTitle: async (_row, title) => title,
		create: async (_after, made) => made.map((one) => stored(one.id, one.title)),
		createFromTemplate: async (_after, row) => stored(row.id, row.title),
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(DatabaseView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

let mounted: { app: ReturnType<typeof mount>; container: HTMLElement; rows: PageRows } | null = null;

function mountFeed(doc: Y.Doc) {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.databasesservice.rowTemplates, 'queryOptions').mockImplementation((input) => ({
		queryKey: api.databasesservice.rowTemplates.queryKey(input),
		queryFn: async () => []
	}));
	const list = vi.spyOn(api.historyservice.list, 'call').mockImplementation(async (input) => ({ versions: input.id in PAGES ? [{ seq: 1 }] : [] }) as unknown as PageVersions);
	vi.spyOn(api.historyservice.get, 'call').mockImplementation(async (input) => ({ update: update(PAGES[input.id] ?? []) }) as unknown as PageVersionDocument);
	const rows = new PageRows(ID, calls([stored(LONG, 'Long post'), stored(LINKED, 'Linked post')]));
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no related page');
		},
		rows: () => {
			throw new Error('no related rows');
		}
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, { target: container, props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } } });
	mounted = { app, container, rows };
	return { container, list };
}

/** A database whose only view is a feed. */
function feedDoc() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const view = edit.addView('feed', '') as string;
	edit.deleteView(readDatabase(doc).views.find((one) => one.id !== view)?.id ?? '');
	return { doc, edit, view };
}

const body = (c: HTMLElement, row: string): HTMLElement | null => c.querySelector<HTMLElement>(`[data-feed-body="${row}"]`);

afterEach(async () => {
	if (mounted !== null) {
		await unmount(mounted.app);
		mounted.container.remove();
		mounted.rows.destroy();
		mounted = null;
	}
	vi.restoreAllMocks();
	openInPanel.mockClear();
	vi.mocked(goto).mockClear();
});

describe('a feed', () => {
	it('draws each card’s page text read only, cut at its height with the rest faded, its block ids renamed', async () => {
		// Mutation: the text not drawn, drawn whole past sixty blocks or past the card's height, drawn editable, or its
		// blocks answering to block ids the page around would find.
		const { doc } = feedDoc();
		const { container } = mountFeed(doc);
		await expect.poll(() => body(container, LONG)?.textContent).toContain('Paragraph 0 of a long post.');
		const shown = body(container, LONG) as HTMLElement;
		expect(shown.classList.contains('more')).toBe(true);
		expect(shown.getBoundingClientRect().height).toBeLessThanOrEqual(420);
		expect(shown.textContent).not.toContain('Paragraph 60 ');
		expect(shown.querySelector('[contenteditable="true"]')).toBeNull();
		expect(shown.querySelector('[data-id]')).toBeNull();
		expect(shown.querySelectorAll('[data-fid]').length).toBeGreaterThan(0);
		expect(container.querySelector(`[data-feed-card="${LONG}"]`)?.textContent).toContain('Long post');
	});

	it('hides the pages’ text when the view says so, reading none', async () => {
		// Mutation: the setting not written, the text drawn anyway, or the pages read for nothing.
		const { doc, edit, view } = feedDoc();
		expect(edit.setNoBody(view, true)).toBe(true);
		expect(readDatabase(doc).views[0]?.noBody).toBe(true);
		const { container, list } = mountFeed(doc);
		await expect.poll(() => container.querySelector(`[data-feed-card="${LONG}"]`)).not.toBeNull();
		await new Promise((done) => setTimeout(done, 100));
		expect(container.querySelector('[data-feed-body], [data-feed-reading]')).toBeNull();
		expect(list).not.toHaveBeenCalled();
		edit.setNoBody(view, false);
		await expect.poll(() => body(container, LONG) ?? null).not.toBeNull();
	});

	it('opens the row on a press on its card or its text, and follows a link inside instead', async () => {
		// Mutation: a press on the text swallowed, or a press on a link opening the row as well as, or instead of, the
		// page it names.
		const { doc } = feedDoc();
		const { container } = mountFeed(doc);
		await expect.poll(() => body(container, LINKED)?.querySelector('a[href]') ?? null).not.toBeNull();
		const link = body(container, LINKED)?.querySelector<HTMLAnchorElement>('a[href]') as HTMLAnchorElement;
		link.click();
		flushSync();
		expect(goto).toHaveBeenCalledWith(`/p/${OTHER}`);
		expect(openInPanel).not.toHaveBeenCalled();
		body(container, LINKED)?.querySelector<HTMLElement>('[data-fid]')?.click();
		await expect.poll(() => openInPanel.mock.calls.length).toBe(1);
		expect(openInPanel).toHaveBeenCalledWith(ID, LINKED, expect.anything());
	});

	it('shows a database inside a page by its name alone', async () => {
		// Mutation: the database drawn as itself in the card (its rows read, a view inside a view), or not said at all.
		const { doc } = feedDoc();
		const { container } = mountFeed(doc);
		await expect.poll(() => body(container, LINKED)?.textContent).toContain('🗂 Database');
		expect(body(container, LINKED)?.querySelector('[data-db], .db')).toBeNull();
	});
});
