/**
 * The jsdom project (see `vitest.config.ts`): the home column of `(app)` and the four answers it gives to
 * the tree query — nothing while the answer is on its way, the failure and a *Try again* when it failed,
 * *No pages yet* on an answered empty one, and the point at the sidebar once a page stands. `/` first reads
 * Recent fresh and opens its latest page in place of itself; only with none does the column answer. The wire
 * is stubbed the way the sidebar's tests stub theirs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Page, RecentPage } from '#lib/api/generated';
import { RECENT_READ } from '#lib/shell/side-sections.svelte';

const fetchStub = vi.hoisted(() => vi.fn());
const gotoStub = vi.hoisted(() => vi.fn());

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

vi.mock('$app/navigation', () => ({ goto: gotoStub }));

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** The wire: the tree and Recent each answered by the test; any other call is a call this column must not make. */
function wire(tree: () => Promise<Response>, recent: () => Promise<Response>): void {
	fetchStub.mockImplementation((input: RequestInfo | URL) => {
		const path = String(input);
		if (path.endsWith('/api/pages/tree')) return tree();
		if (path.endsWith('/api/pages/recent')) return recent();
		throw new Error(`unexpected wire call: ${path}`);
	});
}

/** One page is enough for the column to point at the tree. */
const PAGES: Page[] = [
	{
		id: 't1',
		parent_id: null,
		position: 'pos-t1',
		template: false,
		database: false,
		title: 'Top one',
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	}
];

/** A Recent entry for the page `id`. */
function recentRow(id: string): RecentPage {
	return { page: { ...PAGES[0], id, title: id }, opened_at: '2026-12-17T08:00:00.000Z' };
}

/** A promise the test settles itself, for an answer it holds back. */
function held<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

/** Whether a call to the path ending `suffix` went out on the wire. */
function called(suffix: string): boolean {
	return fetchStub.mock.calls.some(([input]) => String(input).endsWith(suffix));
}

/** What the cleanup of the copy that rendered the current test must unmount. */
let cleanupCurrent: (() => void) | null = null;

async function mountHome(client?: QueryClient) {
	const testing = await import('@testing-library/svelte');
	// The setup the Vitest plugin installs; called again as in the shell's tests, where a fresh module
	// copy needs its own — harmless for the one copy this file shares with the plugin.
	await testing.setup();
	const { default: Home } = await import('./+page.svelte');
	const { default: Wrapper, testQueryClient } = await import('#lib/test-support/QueryClientWrapper.svelte');
	const view = testing.render(Home, {}, { wrapper: Wrapper, wrapperProps: { client: client ?? testQueryClient() } });
	cleanupCurrent = testing.cleanup;
	return { view, testing };
}

describe('the home column', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		gotoStub.mockReset();
	});

	afterEach(() => {
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
	});

	it('says nothing while the tree is on its way', async () => {
		// Mutation: the column guesses *No pages yet* before the answer lands — the flash of a lie on
		// every cold load, and the same guess about an answer that never came.
		wire(
			() => new Promise<Response>(() => {}),
			() => new Promise<Response>(() => {})
		);
		const { view } = await mountHome();

		expect(view.container.textContent).not.toContain('No pages yet');
		expect(view.container.textContent).not.toContain('Pick a page');
		expect(view.container.querySelector('button')).toBeNull();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('a failed answer says so, with a way to try again', async () => {
		// Mutation: the column reads a failed answer as an empty one — *No pages yet* where the server
		// actually failed, sending the member to make new pages beside the real ones.
		wire(
			() => Promise.reject(new Error('the server is down')),
			async () => envelope({ data: [] })
		);
		const { view, testing } = await mountHome();

		await testing.waitFor(() =>
			expect(view.container.textContent).toContain('Could not load the pages.')
		);
		expect(testing.getByRole(view.container, 'button', { name: 'Try again' })).toBeDefined();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('an answered empty tree says No pages yet', async () => {
		// Mutation: the empty line goes missing now that a failure has one of its own.
		wire(
			async () => envelope({ data: [] }),
			async () => envelope({ data: [] })
		);
		const { view, testing } = await mountHome();

		await testing.waitFor(() => expect(view.container.textContent).toContain('No pages yet'));
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('with pages it points at the tree', async () => {
		// Mutation: the point at the sidebar shows only once the tree answered an empty list — reading
		// the answer backwards empties the workspace in front of the member.
		wire(
			async () => envelope({ data: PAGES }),
			async () => envelope({ data: [] })
		);
		const { view, testing } = await mountHome();

		await testing.waitFor(() =>
			expect(view.container.textContent).toContain('Pick a page in the sidebar, or make a new one.')
		);
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('opens the latest Recent page in its own place', async () => {
		// Mutation: a push in place of a replace (Back returns to `/` and is sent on again); the last entry
		// opened for the first; the column painted under the redirect.
		wire(
			async () => envelope({ data: PAGES }),
			async () => envelope({ data: [recentRow('b'), recentRow('a')] })
		);
		const { view, testing } = await mountHome();

		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalled());
		expect(gotoStub).toHaveBeenCalledTimes(1);
		expect(gotoStub).toHaveBeenCalledWith('/p/b', { replaceState: true });
		expect(view.container.textContent).not.toContain('Pick a page');
		expect(view.container.textContent).not.toContain('No pages yet');
	});

	it('shows nothing while Recent is on its way, then the column when it has no page', async () => {
		// Mutation: the column painted as soon as the tree answers (the flash before the page); a redirect
		// to `/p/undefined` on an empty Recent.
		const recent = held<Response>();
		wire(
			async () => envelope({ data: PAGES }),
			() => recent.promise
		);
		const { view, testing } = await mountHome();
		const { tick } = await import('svelte');

		await testing.waitFor(() => expect(called('/api/pages/tree')).toBe(true));
		await tick();
		await tick();
		expect(view.container.textContent).not.toContain('Pick a page');

		recent.resolve(envelope({ data: [] }));
		await testing.waitFor(() =>
			expect(view.container.textContent).toContain('Pick a page in the sidebar, or make a new one.')
		);
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('a failed Recent read leaves the column', async () => {
		// Mutation: `/` blank for good when Recent fails.
		wire(
			async () => envelope({ data: PAGES }),
			() => Promise.reject(new Error('the server is down'))
		);
		const { view, testing } = await mountHome();

		await testing.waitFor(() =>
			expect(view.container.textContent).toContain('Pick a page in the sidebar, or make a new one.')
		);
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('reads Recent fresh, not the cached answer', async () => {
		// Mutation: the cached answer trusted — the tree's trash of the open page goes to `/`, which would
		// reopen the page just trashed.
		const { api } = await import('#lib/api');
		const { testQueryClient } = await import('#lib/test-support/QueryClientWrapper.svelte');
		const client = testQueryClient();
		// The app's cache serves an answer as fresh for 30 s; the test cache must too, or a read that trusts
		// the cache would refetch here anyway and the mutation would go unseen.
		client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 30_000 } });
		client.setQueryData(api.recentservice.list.queryKey({ limit: RECENT_READ }), [
			recentRow('trashed'),
			recentRow('b')
		]);
		wire(
			async () => envelope({ data: PAGES }),
			async () => envelope({ data: [recentRow('b')] })
		);
		const { testing } = await mountHome(client);

		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalled());
		expect(gotoStub).toHaveBeenCalledWith('/p/b', { replaceState: true });
		expect(gotoStub).not.toHaveBeenCalledWith('/p/trashed', expect.anything());
	});

	it('leaving before Recent answers opens nothing', async () => {
		// Mutation: a late answer pulling the member away from the page they chose meanwhile.
		const recent = held<Response>();
		wire(
			async () => envelope({ data: PAGES }),
			() => recent.promise
		);
		const { testing } = await mountHome();

		await testing.waitFor(() => expect(called('/api/pages/recent')).toBe(true));
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
		recent.resolve(envelope({ data: [recentRow('b')] }));
		await new Promise((settle) => setTimeout(settle, 0));

		expect(gotoStub).not.toHaveBeenCalled();
	});
});
