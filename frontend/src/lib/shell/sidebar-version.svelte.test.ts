// The jsdom project (see `vitest.config.ts`): the Sidebar renders and reads its version through the real client;
// the corner's version stands as a hover tip, not a `title`.
import { render, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '#lib/api';
import QueryClientWrapper, { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import Sidebar from './Sidebar.svelte';

/** The transport under the mocked `#lib/api`: each test says what the one call answers. */
const fetchStub = vi.hoisted(() => vi.fn());

// The real `RpcClient` with a stubbed `fetch`, as `index.test.ts` wires it: the paths, the envelope and the
// `RpcError` all stay real; only the wire stands in.
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return {
		api: generated.createApi(new generated.RpcClient({ fetch: fetchStub }))
	};
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function renderSidebar(client = testQueryClient()) {
	return render(Sidebar, {}, { wrapper: QueryClientWrapper, wrapperProps: { client } });
}

describe('Sidebar version title', () => {
	beforeEach(() => {
		fetchStub.mockReset();
	});

	it('shows the server version in a hover tip once the query answers', async () => {
		// The sidebar's lists (the tree, Favorites, Recent) ride the same stub: the info path answers the
		// version, every other an empty list.
		fetchStub.mockImplementation(async (url: unknown) =>
			String(url).endsWith('/v1/api/instance/info')
				? envelope({ data: { version: '0.1.0' } })
				: String(url).endsWith('/v1/api/pages/inbox')
					? envelope({ data: { unread: 0, entries: [] } })
					: envelope({ data: [] })
		);
		const view = renderSidebar();

		// The tip's content is in the page from the start, hidden; it carries the version's words,
		// and the name itself wears no `title` any more.
		await waitFor(() =>
			expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('Titus 0.1.0')
		);
		expect(view.container.querySelector('.ws-name')?.hasAttribute('title')).toBe(false);
		expect(fetchStub).toHaveBeenCalledWith('/v1/api/instance/info', expect.anything());
	});

	it('carries no tip while the answer is a failure, and the shell still stands', async () => {
		fetchStub.mockRejectedValue(new TypeError('Failed to fetch'));
		const client = testQueryClient();
		const view = renderSidebar(client);

		// Only once the version query has failed does the corner show what a failure looks like. (The page
		// tree in the same sidebar asks the dead wire too; its own failure is not this test's.)
		const versionKey = api.instanceservice.info.queryOptions().queryKey;
		await waitFor(() => expect(client.getQueryState(versionKey)?.status).toBe('error'));
		expect(view.container.querySelector('.ws-name')?.textContent).toBe('Workspace');
		expect(view.container.querySelector('.ws-name')?.hasAttribute('title')).toBe(false);
		expect(document.querySelector('[role="tooltip"]')).toBeNull();
	});
});
