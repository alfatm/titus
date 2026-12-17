/**
 * The session gate, over a real TanStack cache and a stubbed wire: the `whoami` answer decides what renders,
 * and an absent session decides where the browser goes.
 *
 * The wire stands in the way `sidebar-version.svelte.test.ts` stands it in: the real `RpcClient` with a stubbed
 * `fetch`, so the envelope, the key and the `RpcError` the gate branches on all stay real.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QueryClientWrapper from '#lib/test-support/QueryClientWrapper.svelte';
import SessionGateProbe from '#lib/test-support/SessionGateProbe.svelte';
import SessionGate from './SessionGate.svelte';

const fetchStub = vi.hoisted(() => vi.fn());
const gotoStub = vi.hoisted(() => vi.fn());

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

vi.mock('$app/navigation', () => ({ goto: gotoStub }));

// The address the gate stands on, so the `return_to` it hands the sign-in page is `/p/abc?x=1`.
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/p/abc?x=1') } }));

/** What the gate's children look like to this test: a line, present or absent. */
const gated = createRawSnippet(() => ({ render: () => '<p class="gated">behind the gate</p>' }));

function answerWith(member: Record<string, unknown>): void {
	fetchStub.mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: member }) } as Response);
}

function refuseWith(status: number, code: string): void {
	fetchStub.mockResolvedValue({
		ok: false,
		status,
		json: async () => ({ errors: [{ code, message: code }] })
	} as Response);
}

function renderGate() {
	return render(SessionGate, { props: { children: gated } }, { wrapper: QueryClientWrapper });
}

describe('SessionGate', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		gotoStub.mockReset();
	});

	afterEach(() => {
		cleanup();
	});

	it('renders its children to the member the answer named', async () => {
		// Mutation: the gate renders children without handing the member down, hands down the wrong one, or
		// never renders them at all — the probe line under it is what both halves show up as.
		answerWith({ id: 'm1', name: 'Ada Lovelace' });
		const view = render(SessionGateProbe, {}, { wrapper: QueryClientWrapper });

		await waitFor(() =>
			expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace')
		);
		expect(fetchStub).toHaveBeenCalledWith('/v1/api/session/whoami', expect.anything());
	});

	it('sends a browser without a session to the sign-in page, keeping this address for the way back', async () => {
		// Mutation: the redirect loses its `return_to` encoding or its `replaceState`, or it fires for a failure
		// that is not `unauthorized` — any of those lands the person somewhere they did not come from.
		refuseWith(401, 'unauthorized');
		const view = renderGate();

		await waitFor(() =>
			expect(gotoStub).toHaveBeenCalledWith('/sign-in?return_to=%2Fp%2Fabc%3Fx%3D1', { replaceState: true })
		);
		expect(view.container.querySelector('.gated')).toBeNull();
	});

	it('says the server could not be reached when the answer is any other failure, and sends nobody anywhere', async () => {
		// Mutation: every failure is read as a sign-out (redirect instead of a line), or the line appears for
		// `unauthorized` too — the one failure the sign-in page could actually fix.
		refuseWith(503, 'internal_error');
		const view = renderGate();

		await waitFor(() =>
			expect(view.container.querySelector('.line')?.textContent).toBe('Could not reach the server.')
		);
		expect(view.container.querySelector('.gated')).toBeNull();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('asks the question again when the button says so', async () => {
		// Mutation: "Try again" renders a dead button, refetches nothing, or leaves the line up after the
		// server came back — the person would have no way out of the failure branch.
		refuseWith(500, 'internal_error');
		const view = renderGate();
		const button = await waitFor(() => view.getByRole('button', { name: 'Try again' }));

		fetchStub.mockReset();
		answerWith({ id: 'm1', name: 'Ada Lovelace' });
		await fireEvent.click(button);

		await waitFor(() => expect(fetchStub).toHaveBeenCalledWith('/v1/api/session/whoami', expect.anything()));
		await waitFor(() => expect(view.container.querySelector('.gated')).not.toBeNull());
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('renders nothing while the answer is still on its way', async () => {
		// Mutation: the shell, the line, or anything else paints before the answer — the flash of the shell in
		// front of a stranger the gate exists to prevent.
		fetchStub.mockReturnValue(new Promise(() => {}));
		const view = renderGate();

		await tick();
		await tick();
		expect(view.container.querySelectorAll('*')).toHaveLength(0);
	});

	it('renders nothing while a refused browser travels to the sign-in page', async () => {
		// Mutation: the failure branch shows for `unauthorized` as the browser is being redirected — a line
		// about an unreachable server, when the server answered perfectly well.
		refuseWith(401, 'unauthorized');
		const view = renderGate();

		await waitFor(() => expect(gotoStub).toHaveBeenCalled());
		expect(view.container.querySelectorAll('*')).toHaveLength(0);
	});
});
