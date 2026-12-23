/**
 * The jsdom project (see `vitest.config.ts`): the home column of `(app)` and the four answers it gives to
 * the tree query — nothing while the answer is on its way, the failure and a *Try again* when it failed,
 * *No pages yet* on an answered empty one, and the point at the sidebar once a page stands. The wire is
 * stubbed the way the sidebar's tests stub theirs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '#lib/api/generated';

const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** One page is enough for the column to point at the tree. */
const PAGES: Page[] = [
	{
		id: 't1',
		parent_id: null,
		position: 'pos-t1',
		title: 'Top one',
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	}
];

/** What the cleanup of the copy that rendered the current test must unmount. */
let cleanupCurrent: (() => void) | null = null;

async function mountHome() {
	const testing = await import('@testing-library/svelte');
	// The setup the Vitest plugin installs; called again as in the shell's tests, where a fresh module
	// copy needs its own — harmless for the one copy this file shares with the plugin.
	await testing.setup();
	const { default: Home } = await import('./+page.svelte');
	const { default: Wrapper, testQueryClient } = await import('#lib/test-support/QueryClientWrapper.svelte');
	const view = testing.render(Home, {}, { wrapper: Wrapper, wrapperProps: { client: testQueryClient() } });
	cleanupCurrent = testing.cleanup;
	return { view, testing };
}

describe('the home column', () => {
	beforeEach(() => {
		fetchStub.mockReset();
	});

	afterEach(() => {
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
	});

	it('says nothing while the tree is on its way', async () => {
		// Mutation: the column guesses *No pages yet* before the answer lands — the flash of a lie on
		// every cold load, and the same guess about an answer that never came.
		fetchStub.mockImplementation(() => new Promise<Response>(() => {}));
		const { view } = await mountHome();

		expect(view.container.textContent).not.toContain('No pages yet');
		expect(view.container.textContent).not.toContain('Pick a page');
		expect(view.container.querySelector('button')).toBeNull();
	});

	it('a failed answer says so, with a way to try again', async () => {
		// Mutation: the column reads a failed answer as an empty one — *No pages yet* where the server
		// actually failed, sending the member to make new pages beside the real ones.
		fetchStub.mockRejectedValue(new Error('the server is down'));
		const { view, testing } = await mountHome();

		await testing.waitFor(() =>
			expect(view.container.textContent).toContain('Could not load the pages.')
		);
		expect(testing.getByRole(view.container, 'button', { name: 'Try again' })).toBeDefined();
	});

	it('an answered empty tree says No pages yet', async () => {
		// Mutation: the empty line goes missing now that a failure has one of its own.
		fetchStub.mockResolvedValue(envelope({ data: [] }));
		const { view, testing } = await mountHome();

		await testing.waitFor(() => expect(view.container.textContent).toContain('No pages yet'));
	});

	it('with pages it points at the tree', async () => {
		// Mutation: the point at the sidebar shows only once the tree answered an empty list — reading
		// the answer backwards empties the workspace in front of the member.
		fetchStub.mockResolvedValue(envelope({ data: PAGES }));
		const { view, testing } = await mountHome();

		await testing.waitFor(() =>
			expect(view.container.textContent).toContain('Pick a page in the sidebar, or make a new one.')
		);
	});
});
