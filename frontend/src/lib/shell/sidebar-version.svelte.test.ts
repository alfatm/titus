// The jsdom project (see `vitest.config.ts`): the Sidebar renders and reads its version through the real client.
import { render, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import QueryClientWrapper from '#lib/test-support/QueryClientWrapper.svelte';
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

function renderSidebar() {
	return render(Sidebar, {}, { wrapper: QueryClientWrapper });
}

describe('Sidebar version title', () => {
	beforeEach(() => {
		fetchStub.mockReset();
	});

	it('names the server version once the query answers', async () => {
		fetchStub.mockImplementation(async () => envelope({ data: { version: '0.1.0' } }));
		const view = renderSidebar();

		await waitFor(() => expect(view.container.querySelector('.ws-name')?.getAttribute('title')).toBe('Titus 0.1.0'));
		expect(fetchStub).toHaveBeenCalledWith('/v1/api/instance/info', expect.anything());
	});

	it('carries no title while the answer is a failure, and the shell still stands', async () => {
		fetchStub.mockRejectedValue(new TypeError('Failed to fetch'));
		const view = renderSidebar();

		// A failure that broke the corner would take the name with it; a title of `undefined` would say it outright.
		await waitFor(() => expect(view.container.querySelector('.ws-name')?.textContent).toBe('Workspace'));
		expect(view.container.querySelector('.ws-name')?.hasAttribute('title')).toBe(false);
	});
});
