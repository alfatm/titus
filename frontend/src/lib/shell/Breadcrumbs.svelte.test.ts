/**
 * The jsdom project: the topbar's breadcrumbs — the trail of the open page, its fold behind a `…`, and
 * the menu that fold opens — against a `QueryClient` seeded with the tree for the query's key (the
 * sidebar's tree fills the same cache; nothing here fetches but the seeded refetch) and the stubbed
 * `$app/navigation`'s `goto`, the way the sidebar's own component tests stub theirs.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { openTitle } from '#lib/collab/open-title.svelte';
import { isRow } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import { menuState } from '#lib/ui/menu-state.svelte';
import { tasksView } from '#lib/tasks/tasks.svelte';
import { closeTemplates, templatesDialog } from '#lib/templates/templates-dialog.svelte';
import QueryClientWrapper, { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import Breadcrumbs from './Breadcrumbs.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

/** One page on the wire; the parents make the chains the fixtures below stand on. */
function wire(id: string, parent: string | null): Page {
	return {
		id,
		parent_id: parent,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: `Title ${id}`,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** `root` → `child` → `grand`: three deep, whole in one line. */
const SHALLOW: Page[] = [wire('root', null), wire('child', 'root'), wire('grand', 'child')];

/** `c0` → … → `c5`: six deep, past the four a line holds. */
const DEEP: Page[] = [
	wire('c0', null),
	wire('c1', 'c0'),
	wire('c2', 'c1'),
	wire('c3', 'c2'),
	wire('c4', 'c3'),
	wire('c5', 'c4')
];

/** The breadcrumbs with the tree seeded: `setQueryData` fills the query the component reads, and the
 * stubbed wire answers the same pages to the refetch the stale seed draws. */
function renderCrumbs(pages: Page[]) {
	const client = testQueryClient();
	client.setQueryData(api.pagesservice.tree.queryKey(), pages);
	fetchStub.mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: pages }) } as Response);
	return render(Breadcrumbs, {}, { wrapper: QueryClientWrapper, wrapperProps: { client } });
}

const hrefs = (nav: Element): (string | null)[] =>
	[...nav.querySelectorAll('a')].map((link) => link.getAttribute('href'));
const labels = (entries: typeof menuState.entries): string[] =>
	entries.map((entry) => ('label' in entry ? (entry as MenuItemData).label : ''));

describe('Breadcrumbs', () => {
	beforeEach(() => {
		gotoStub.mockReset();
		fetchStub.mockReset();
		openTitle.id = null;
		openTitle.title = '';
	});

	afterEach(() => {
		cleanup();
		openTitle.id = null;
		openTitle.title = '';
	});

	it('links the ancestors and keeps the open page as the live current crumb', async () => {
		// Mutation caught: the ancestors drawn deepest-first (the path reads back from the page), the
		// open page left as a link with no `aria-current="page"` on it, or its crumb showing the
		// tree's stale title (or an empty one) instead of the live `openTitle.title` with the
		// *Untitled* placeholder for an empty one.
		openTitle.id = 'grand';
		openTitle.title = 'Deep down';
		const view = renderCrumbs(SHALLOW);
		const nav = view.container.querySelector('nav');
		expect(nav).not.toBeNull();
		expect(hrefs(nav as Element)).toEqual(['/p/root', '/p/child']);
		expect((nav as Element).querySelector('[aria-current="page"]')?.textContent).toBe('Deep down');

		openTitle.title = '';
		await tick();
		expect((nav as Element).querySelector('[aria-current="page"]')?.textContent).toBe('Untitled');
	});

	it('folds a six-deep trail behind a `…` whose menu goes to the hidden pages', async () => {
		// Mutation caught: the fold counting from the wrong end (the first crumb hidden behind the
		// `…`), the `…` menu listing the wrong pages or in the wrong order, or a picked row going
		// nowhere — `goto` never called with the page's own address.
		openTitle.id = 'c5';
		openTitle.title = 'Six';
		const view = renderCrumbs(DEEP);
		const nav = view.container.querySelector('nav');
		expect(hrefs(nav as Element)).toEqual(['/p/c0', '/p/c4']);
		expect((nav as Element).querySelector('[aria-current="page"]')?.textContent).toBe('Six');

		const more = view.getByRole('button', { name: 'Show hidden pages' });
		expect(more.textContent?.trim()).toBe('…');
		await fireEvent.click(more);
		expect(menuState.anchor).toBe(more);
		expect(labels(menuState.entries)).toEqual(['Title c1', 'Title c2', 'Title c3']);

		const picked = menuState.entries[1];
		if (picked !== undefined && isRow(picked)) picked.action?.();
		expect(gotoStub).toHaveBeenCalledWith('/p/c2');
	});

	it('renders nothing while no page is open', () => {
		// Mutation caught: the nav rendered with nothing in it (an empty labelled box in the topbar) —
		// the home route would carry a breadcrumbs frame for a page that is not open.
		const view = renderCrumbs(SHALLOW);
		expect(view.container.querySelector('nav')).toBeNull();
	});

	it('says *Tasks* while the Tasks page stands, and nothing once it is left', async () => {
		// Mutation caught: the Tasks page left with an empty topbar, its crumb a link or not the current one, or the crumb
		// staying after the page is left.
		tasksView.shown = true;
		const view = renderCrumbs(SHALLOW);
		const current = view.container.querySelector('nav [aria-current="page"]');
		expect(current?.textContent).toBe('Tasks');
		expect(view.container.querySelector('nav a')).toBeNull();

		tasksView.shown = false;
		await tick();
		expect(view.container.querySelector('nav')).toBeNull();
	});

	it('a template\'s page reads its trail from the templates, after *Templates*, which opens the dialog', async () => {
		// Mutation caught: a template's page showing no crumbs (the tree lacks it); the *Templates* crumb missing or
		// opening nothing; the template's own crumb not a link back to it.
		const templates: Page[] = [{ ...wire('t1', null), template: true }, wire('s1', 't1')];
		const client = testQueryClient();
		client.setQueryData(api.pagesservice.tree.queryKey(), SHALLOW);
		client.setQueryData(api.pagesservice.templates.queryKey(), templates);
		fetchStub.mockImplementation(async (url: unknown) => {
			const data = String(url).endsWith('/api/pages/templates') ? templates : SHALLOW;
			return { ok: true, status: 200, json: async () => ({ data }) } as Response;
		});
		openTitle.id = 's1';
		openTitle.title = 'Title s1';
		const view = render(Breadcrumbs, {}, { wrapper: QueryClientWrapper, wrapperProps: { client } });
		await tick();
		const nav = view.container.querySelector('nav');
		expect(nav?.textContent?.replace(/\s*\/\s*/g, ' / ').trim()).toBe('Templates / Title t1 / Title s1');
		expect(hrefs(nav as Element)).toEqual(['/p/t1']);
		const crumb = view.container.querySelector<HTMLElement>('[data-crumb-templates]');
		await fireEvent.click(crumb as HTMLElement);
		expect(templatesDialog.open).toBe(true);
		closeTemplates();
	});

	it('a row of a database reads its trail from `places`, through its database; a page of the tree asks nothing', async () => {
		// Mutation caught: a row showing no crumbs (the tree stops at its database); its trail drawn without the
		// database; `places` asked for a page the tree holds (a request more for every page), or asked twice.
		const db: Page = { ...wire('db1', null), database: true };
		const row = wire('row1', 'db1');
		const client = testQueryClient();
		client.setQueryData(api.pagesservice.tree.queryKey(), [db]);
		client.setQueryData(api.pagesservice.templates.queryKey(), []);
		const asked: unknown[] = [];
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/places')) asked.push(JSON.parse(String(init?.body)));
			const data = path.endsWith('/api/pages/places')
				? [{ page: row, standing: true, above: [db] }]
				: path.endsWith('/api/pages/templates')
					? []
					: [db];
			return { ok: true, status: 200, json: async () => ({ data }) } as Response;
		});
		openTitle.id = 'row1';
		openTitle.title = 'Title row1';
		const view = render(Breadcrumbs, {}, { wrapper: QueryClientWrapper, wrapperProps: { client } });
		await vi.waitFor(() => expect(view.container.querySelector('nav')).not.toBeNull());
		const nav = view.container.querySelector('nav');
		expect(nav?.textContent?.replace(/\s*\/\s*/g, ' / ').trim()).toBe('Title db1 / Title row1');
		expect(hrefs(nav as Element)).toEqual(['/p/db1']);
		expect(asked).toEqual([{ ids: ['row1'] }]);
		openTitle.id = 'db1';
		openTitle.title = 'Title db1';
		await tick();
		await new Promise((done) => setTimeout(done, 20));
		expect(view.container.querySelector('nav')?.textContent?.trim()).toBe('Title db1');
		expect(asked).toHaveLength(1);
	});
});
