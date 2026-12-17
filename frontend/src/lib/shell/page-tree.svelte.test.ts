/**
 * The jsdom project (see `vitest.config.ts`): the sidebar's page tree against a stubbed wire, the way the
 * sidebar's own tests stub theirs — the real `RpcClient` over a stand-in `fetch`, `$app/navigation`'s `goto`
 * and `$app/state`'s `page` (its `params`, as the route hands them).
 *
 * Each test re-imports everything under a fresh module registry, so the fold store and the open-title
 * singletons start from the cleared `localStorage`: no fold leaks from one test into the next, and test 4's
 * remount is a real read back from storage rather than the same module keeping its memory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '#lib/api/generated';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());
/** Stands for `$app/state`'s `page`; each test names the open page through it before it renders. */
const pageStub = vi.hoisted(() => ({ params: {} as Record<string, string | undefined> }));

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: pageStub }));

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string; title?: string; icon?: string } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z'
	};
}

/** The answer the `tree` gives: `t1` (📄, two children, one of them untitled, one of those deep) and `t2`. */
const TREE: Page[] = [
	wire('t1', { title: 'Top one', icon: '📄' }),
	wire('k1', { parent: 't1', title: '' }),
	wire('g1', { parent: 'k1', title: 'Deep down' }),
	wire('k2', { parent: 't1', title: 'Second child' }),
	wire('t2', { title: 'Top two' })
];
const CREATED: Page = wire('fresh', { title: 'Fresh' });

/** What the cleanup of the copy that rendered the current test must unmount. */
let cleanupCurrent: (() => void) | null = null;

/** Everything a test re-imports lives here, so all of it shares one copy after each `resetModules`. */
async function mountTree() {
	const testing = await import('@testing-library/svelte');
	// The setup file the Vitest plugin installs ran on the first copy of the library only; a fresh copy
	// needs its own, or the `wrapper` option below throws.
	await testing.setup();
	const { default: PageTree } = await import('./PageTree.svelte');
	const { default: Wrapper, testQueryClient } = await import('#lib/test-support/QueryClientWrapper.svelte');
	const client = testQueryClient();
	cleanupCurrent = testing.cleanup;
	const view = testing.render(PageTree, {}, { wrapper: Wrapper, wrapperProps: { client } });
	return { view, client, testing };
}

const rowIds = (view: { container: HTMLElement }): string[] =>
	[...view.container.querySelectorAll('.tnode')].map((row) => row.getAttribute('data-id') ?? '');
const titlesOf = (view: { container: HTMLElement }): string[] =>
	[...view.container.querySelectorAll('.tnode .tt')].map((title) => title.textContent ?? '');
const rowById = (view: { container: HTMLElement }, id: string): HTMLElement => {
	const row = view.container.querySelector<HTMLElement>(`.tnode[data-id="${id}"]`);
	if (!row) throw new Error(`no row for ${id}`);
	return row;
};
const callsFor = (path: string): unknown[][] =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith(path));
const bodiesFor = (path: string): Array<Record<string, unknown>> =>
	callsFor(path).map(
		([, init]) => JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>
	);
const stored = (): string[] => JSON.parse(localStorage.getItem('titus:expanded') ?? '[]');

describe('PageTree', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.resetModules();
		gotoStub.mockReset();
		fetchStub.mockReset();
		pageStub.params = {};
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/page/create')) return envelope({ data: CREATED });
			if (path.endsWith('/page/delete')) return envelope({ data: TREE[0] });
			throw new Error(`unexpected wire call: ${path}`);
		});
	});

	afterEach(async () => {
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
	});

	it('draws the server’s answer: titles, Untitled, and the open page’s row lit', async () => {
		// Mutation: an empty title prints blank instead of *Untitled*; the `.on` class misses the open
		// row (or lights every row), and the page you are reading is not the page the tree points at;
		// the icon text or the plain `FileText` mark drops out.
		localStorage.setItem('titus:expanded', JSON.stringify(['t1']));
		pageStub.params = { id: 't2' };
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'k2', 't2']));
		expect(titlesOf(view)).toEqual(['Top one', 'Untitled', 'Second child', 'Top two']);
		expect(rowById(view, 't2').classList.contains('on')).toBe(true);
		expect(rowById(view, 't1').classList.contains('on')).toBe(false);
		expect(rowById(view, 't1').querySelector('.ti')?.textContent).toBe('📄');
		expect(rowById(view, 't2').querySelector('.ti.default-icon svg')).not.toBeNull();
	});

	it('folds and unfolds on the toggle, and the choice survives a remount', async () => {
		// Mutation: the toggle click opens the page (or does nothing) instead of folding; the choice is
		// never stored, so a remount forgets every fold; the toggle stands on childless rows too —
		// `t2`'s slot must be a bare span, not a button.
		const first = await mountTree();
		await first.testing.waitFor(() => expect(rowIds(first.view)).toEqual(['t1', 't2']));

		const fold = () => first.view.container.querySelector<HTMLButtonElement>('.tnode[data-id="t1"] .tw');
		expect(rowById(first.view, 't2').querySelector('.tw')?.tagName).toBe('SPAN');

		await first.testing.fireEvent.click(fold() as HTMLButtonElement);
		expect(rowIds(first.view)).toEqual(['t1', 'k1', 'k2', 't2']);
		await first.testing.fireEvent.click(fold() as HTMLButtonElement);
		expect(rowIds(first.view)).toEqual(['t1', 't2']);
		await first.testing.fireEvent.click(fold() as HTMLButtonElement);
		expect(stored()).toEqual(['t1']);

		first.testing.cleanup();
		vi.resetModules();
		const second = await mountTree();
		await second.testing.waitFor(() => expect(rowIds(second.view)).toEqual(['t1', 'k1', 'k2', 't2']));
	});

	it('opens a page deep in the tree with its ancestors unfolded', async () => {
		// Mutation: `expandAncestors` drops — the row of the page you are reading stays hidden inside a
		// folded parent, and the sidebar shows no lit row while a page is open; unfolding forgets to
		// store, and the next visit folds it away again.
		pageStub.params = { id: 'g1' };
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'g1', 'k2', 't2']));
		expect(rowById(view, 'g1').classList.contains('on')).toBe(true);
		expect([...stored()].sort()).toEqual(['k1', 't1']);
	});

	it('makes a new page at the top level, after the last one, and opens it', async () => {
		// Mutation: the create names a parent (the page lands inside something), stands first instead of
		// after the last top-level page, or the browser never follows the new id; without the invalidation
		// the tree would answer once and never show the page that now stands in it.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await testing.fireEvent.click(testing.getByRole(view.container, 'button', { name: 'New page' }));

		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		const created = bodiesFor('/page/create');
		expect(created).toHaveLength(1);
		expect('parent_id' in created[0]).toBe(false);
		expect(created[0]).toEqual({ after_id: 't2' });
		expect(callsFor('/v1/api/pages/page/create')).toHaveLength(1);
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThanOrEqual(2));
	});

	it('makes a page inside a row, after its last child, and unfolds the parent for it', async () => {
		// Mutation: `after_id` names the first child (the new page lands before its siblings), a page
		// without children sends some stranger’s id as its `after_id`, or the parent stays folded and
		// the new page you are taken to has no visible row to light.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Add a page inside' })
		);
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		let created = bodiesFor('/page/create');
		expect(created[0]).toEqual({ parent_id: 't1', after_id: 'k2' });
		expect(stored()).toContain('t1');

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't2'), 'button', { name: 'Add a page inside' })
		);
		await testing.waitFor(() => expect(callsFor('/page/create').length).toBe(2));
		created = bodiesFor('/page/create');
		expect(created[1]).toEqual({ parent_id: 't2' });
	});

	it('trashing an ancestor of the open page ends at home', async () => {
		// Mutation: the trashed page’s subtree is consulted wrongly — trashing `t1` while `g1` is open
		// leaves the editor on a page the tree just swallowed — or the delete call names the wrong id,
		// or no delete happens at all.
		pageStub.params = { id: 'g1' };
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toContain('g1'));

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Move to trash' })
		);

		await testing.waitFor(() => expect(bodiesFor('/page/delete')).toEqual([{ id: 't1' }]));
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/'));
	});

	it('trashing another page leaves the open page where it is', async () => {
		// Mutation: every trash click navigates home, even one about a page unrelated to the open one —
		// reading a page while tidying the tree would throw you out.
		pageStub.params = { id: 't2' };
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Move to trash' })
		);
		await testing.waitFor(() => expect(bodiesFor('/page/delete')).toEqual([{ id: 't1' }]));
		// The refetch the invalidation asked for proves the mutation ran its whole course; no navigation
		// happened on that path.
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThanOrEqual(2));
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('shows the open page’s title as typed, and the server’s everywhere else', async () => {
		// Mutation: the row ignores `openTitle` and the typed title arrives only when the server’s copy
		// does; or the check forgets the id and every row prints the open page’s live title.
		const collab = await import('#lib/collab/open-title.svelte');
		collab.openTitle.id = 't1';
		collab.openTitle.title = 'Typed heading';
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(titlesOf(view)).toEqual(['Typed heading', 'Top two']));

		// A fresh module set, with the claim standing on a page that is not in the tree at all.
		testing.cleanup();
		cleanupCurrent = null;
		vi.resetModules();
		const fresh = await import('#lib/collab/open-title.svelte');
		fresh.openTitle.id = 'someone-else';
		fresh.openTitle.title = 'Ghost';
		const second = await mountTree();
		await second.testing.waitFor(() => expect(titlesOf(second.view)).toEqual(['Top one', 'Top two']));
	});

	it('says the quiet line under the head when no page stands', async () => {
		// Mutation: with no pages the tree renders nothing at all — not even the head — or the empty
		// line vanishes now that a tree can stand above it.
		fetchStub.mockImplementation(async () => envelope({ data: [] }));
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(view.container.querySelector('.side-empty')?.textContent).toBe('No pages yet'));
		expect(view.container.textContent).toContain('Pages');
	});
});
