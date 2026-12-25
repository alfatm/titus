/**
 * The jsdom project (see `vitest.config.ts`): the sidebar's Recent section against a stubbed wire, the
 * way `page-tree.svelte.test.ts` stubs its own — the real `RpcClient` over a stand-in `fetch` and
 * `$app/state`'s `page` as a Svelte proxy a test can move while a section stands mounted.
 *
 * Each test re-imports everything under a fresh module registry, so the fold reads back from the
 * `localStorage` the previous test left rather than from a module that kept its memory — test 3's
 * remount is a real read back from storage.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page, RecentPage } from '#lib/api/generated';

const fetchStub = vi.hoisted(() => vi.fn());

// Stands for `$app/state`'s `page`, the same shape as in `page-tree.svelte.test.ts`: `page.params`
// reads through to whatever the newest `live()` installed, so the proxy and the components of the
// current module set share one Svelte.
vi.mock('$app/state', () => {
	const holder: { current: { params: Record<string, string | undefined> } } = { current: { params: {} } };
	return {
		page: {
			get params(): Record<string, string | undefined> {
				return holder.current.params;
			}
		},
		/** Test-only: hand `page` a fresh proxy from the current module generation and answer with it. */
		live(): Promise<{ params: Record<string, string | undefined> }> {
			// `svelte/internal/client` ships no types; `proxy` is what the `$state` macro compiles to.
			// @ts-expect-error untyped internal module
			return import('svelte/internal/client').then(
				({ proxy }: { proxy: <T>(value: T) => T }) => {
					holder.current = proxy({ params: {} as Record<string, string | undefined> });
					return holder.current;
				}
			);
		}
	};
});

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** The stubbed `$app/state`, the very copy the components of the current module set read. */
async function appPage(): Promise<{ params: Record<string, string | undefined> }> {
	const state = (await import('$app/state')) as unknown as {
		live(): Promise<{ params: Record<string, string | undefined> }>;
	};
	return state.live();
}

function recentWire(id: string, opts: { title?: string; icon?: string } = {}): RecentPage {
	const page: Page = {
		id,
		parent_id: null,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: opts.title ?? id,
		icon: opts.icon ?? null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
	return { page, opened_at: '2026-12-17T08:00:00.000Z' };
}

/** The answer the `list` gives: seven pages, most recent first, `r3` with an icon, `r4` with a plain word a
 *  peer stored as its icon, `r5` untitled. */
const RECENT: RecentPage[] = [
	recentWire('r1'),
	recentWire('r2'),
	recentWire('r3', { icon: '📄' }),
	recentWire('r4', { icon: 'hello' }),
	recentWire('r5', { title: '' }),
	recentWire('r6'),
	recentWire('r7')
];

/** What the cleanup of the copy that rendered the current test must unmount. */
let cleanupCurrent: (() => void) | null = null;

/** Everything a test re-imports lives here, so all of it shares one copy after each `resetModules`. */
async function mountRecent() {
	const testing = await import('@testing-library/svelte');
	// The setup file the Vitest plugin installs ran on the first copy of the library only; a fresh copy
	// needs its own, or the `wrapper` option below throws.
	await testing.setup();
	const { default: RecentSection } = await import('./RecentSection.svelte');
	const { default: Wrapper, testQueryClient } = await import('#lib/test-support/QueryClientWrapper.svelte');
	const client = testQueryClient();
	cleanupCurrent = testing.cleanup;
	const view = testing.render(RecentSection, {}, { wrapper: Wrapper, wrapperProps: { client } });
	return { view, client, testing };
}

const links = (view: { container: HTMLElement }): HTMLAnchorElement[] => [
	...view.container.querySelectorAll<HTMLAnchorElement>('a.tt')
];
const hrefsOf = (view: { container: HTMLElement }): string[] =>
	links(view).map((one) => one.getAttribute('href') ?? '');
const titlesOf = (view: { container: HTMLElement }): string[] =>
	links(view).map((one) => one.textContent ?? '');
const callsFor = (path: string): unknown[][] =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith(path));

describe('RecentSection', () => {
	// Compiling the component and the test wrapper is most of the first test's cost; a hook pays it
	// once, with its own roomier budget, instead of the first test racing the compile against the 5s default.
	beforeAll(async () => {
		const testing = await import('@testing-library/svelte');
		await testing.setup();
		await import('./RecentSection.svelte');
		await import('#lib/test-support/QueryClientWrapper.svelte');
	}, 60_000); // a cold compile, @lucide/svelte with it, outlasts the default 10s hook budget

	beforeEach(async () => {
		localStorage.clear();
		vi.resetModules();
		fetchStub.mockReset();
		await appPage(); // the fresh module set's live route state, standing at no page
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/recent')) return envelope({ data: RECENT });
			throw new Error(`unexpected wire call: ${path}`);
		});
	});

	afterEach(async () => {
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
	});

	it('lists five recent pages, the open one left out, most recent first', async () => {
		// Mutation: the open page kept among the rows — the page you are reading stands twice in the
		// sidebar; the cap of five dropped — six rows where offidia shows five. Each row is a link to
		// its page, in the server's order, and an untitled one says *Untitled* rather than printing
		// blank.
		const state = await appPage();
		state.params = { id: 'r2' };
		const { view, testing } = await mountRecent();

		await testing.waitFor(() =>
			expect(hrefsOf(view)).toEqual(['/p/r1', '/p/r3', '/p/r4', '/p/r5', '/p/r6'])
		);
		expect(titlesOf(view)).toEqual(['r1', 'r3', 'r4', 'Untitled', 'r6']);
		// The page the list carries an icon for shows it, as the tree's row does.
		const row = view.container.querySelectorAll('.tnode')[1];
		expect(row?.querySelector('.ti')?.textContent).toBe('📄');
		// Mutation: the row's test back to "any icon at all" (`{#if row.icon}`), or IconMark drawing a
		// stored word as text — `hello` would stand in the sidebar for `r4`, where a page with no icon
		// shows the default page mark.
		const plain = view.container.querySelectorAll('.tnode')[2];
		expect(plain?.querySelector('.ti.default-icon svg')).not.toBeNull();
		expect(plain?.textContent).not.toContain('hello');
	});

	it('shows nothing when the answer is empty or failed', async () => {
		// Mutation: the head rendered over no rows — a *Recent* with a fold and nothing to fold, first
		// for the member who has opened no page and for one the server refused; or the same head
		// promising rows for a request that failed.
		fetchStub.mockImplementation(async () => envelope({ data: [] }));
		const first = await mountRecent();
		await first.testing.waitFor(() => expect(callsFor('/api/pages/recent')).toHaveLength(1));
		await first.testing.waitFor(() => expect(first.client.isFetching()).toBe(0));
		expect(first.view.container.querySelector('.side-label')).toBeNull();
		expect(first.view.container.textContent).toBe('');
		first.testing.cleanup();
		cleanupCurrent = null;
		vi.resetModules();
		await appPage();
		fetchStub.mockClear(); // only the second mount's calls count from here
		fetchStub.mockRejectedValue(new Error('the server is down'));
		const second = await mountRecent();
		await second.testing.waitFor(() => expect(callsFor('/api/pages/recent')).toHaveLength(1));
		await second.testing.waitFor(() => expect(second.client.isFetching()).toBe(0));
		await new Promise((resolve) => setTimeout(resolve, 50)); // a refusal retried once would still be fetching
		expect(second.view.container.querySelector('.side-label')).toBeNull();
		expect(second.view.container.textContent).toBe('');
	});

	it('the head folds the rows and the fold outlives a remount', async () => {
		// Mutation: the fold not stored — the click folds for this visit and the next opens the section
		// again; the fold stored but never read at mount — the same one-visit fold through the other
		// door; and `aria-expanded` not following the fold, which tells a screen reader the rows are
		// there when none are.
		// The head says on hover what a click does, as the tree's fold does: no title leaves a mouse reader
		// no hint that the head folds; one that does not turn with the fold promises the wrong move.
		const first = await mountRecent();
		await first.testing.waitFor(() => expect(links(first.view)).toHaveLength(5));

		const foldOf = (view: { container: HTMLElement }): HTMLButtonElement =>
			first.testing.getByRole(view.container, 'button', { name: 'Recent' });
		expect(foldOf(first.view).getAttribute('aria-expanded')).toBe('true');
		expect(foldOf(first.view).title).toBe('Collapse');

		await first.testing.fireEvent.click(foldOf(first.view));
		await first.testing.waitFor(() => {
			expect(links(first.view)).toHaveLength(0);
			expect(foldOf(first.view).getAttribute('aria-expanded')).toBe('false');
			expect(foldOf(first.view).title).toBe('Expand');
			expect(localStorage.getItem('titus:side-fold-recent')).toBe('1');
		});

		// A real remount: a fresh module set reading the fold back from storage.
		first.testing.cleanup();
		cleanupCurrent = null;
		vi.resetModules();
		await appPage();
		fetchStub.mockClear(); // only the remount's calls count from here
		const second = await mountRecent();
		await second.testing.waitFor(() => expect(callsFor('/api/pages/recent')).toHaveLength(1));
		await second.testing.waitFor(() => expect(second.client.isFetching()).toBe(0));
		expect(links(second.view)).toHaveLength(0);
		expect(second.testing.getByRole(second.view.container, 'button', { name: 'Recent' }).getAttribute('aria-expanded')).toBe('false');

		await second.testing.fireEvent.click(
			second.testing.getByRole(second.view.container, 'button', { name: 'Recent' })
		);
		await second.testing.waitFor(() => {
			expect(links(second.view)).toHaveLength(5);
			expect(localStorage.getItem('titus:side-fold-recent')).toBeNull();
		});
	});
});
