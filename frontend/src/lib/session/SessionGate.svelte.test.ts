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
import { api } from '#lib/api';
import QueryClientWrapper, { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import SessionGateProbe from '#lib/test-support/SessionGateProbe.svelte';
import { askAgain, holdUnsaved, onSignedInAgain } from '#lib/session/unsaved';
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

// The `#lib/session/unsaved` module stays real here: a page registers through `holdUnsaved` and `onSignedInAgain`
// exactly as the live view does. `release` records each so the `afterEach` lets go of everything a test
// registered — the registry is module state, and a leftover entry would hold a later test's gate.
const release: Array<() => void> = [];

function holdPage(unsaved: boolean): void {
	release.push(holdUnsaved(() => unsaved));
}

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

function renderGate(client = testQueryClient()) {
	return render(SessionGate, { props: { children: gated } }, { wrapper: QueryClientWrapper, wrapperProps: { client } });
}

/** The gate, signed in as Ada, with the cache it answered into. */
async function signedIn() {
	answerWith({ id: 'm1', name: 'Ada Lovelace' });
	const client = testQueryClient();
	const view = render(SessionGateProbe, {}, { wrapper: QueryClientWrapper, wrapperProps: { client } });
	await waitFor(() => expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace'));
	return { client, view };
}

describe('SessionGate', () => {
	beforeEach(() => {
		fetchStub.mockReset();
		gotoStub.mockReset();
	});

	afterEach(() => {
		for (const off of release.splice(0)) off();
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

	it('keeps the page up when a later refetch fails for any reason but the session', async () => {
		// Mutation: the children hang on `status === 'success'` — a reconnect refetch that meets a 503 takes
		// down the page, and whatever was open in it, over a blip.
		const { client, view } = await signedIn();
		refuseWith(503, 'internal_error');
		await client.refetchQueries();

		await waitFor(() => expect(client.getQueryState(api.sessionservice.whoami.queryOptions().queryKey)?.status).toBe('error'));
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');
		expect(view.container.querySelector('.line')).toBeNull();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('follows a refetched member', async () => {
		// Mutation: the member is read once at mount — a renamed member keeps the old name until a reload.
		const { client, view } = await signedIn();
		answerWith({ id: 'm1', name: 'Ada King' });
		await client.refetchQueries();

		await waitFor(() => expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada King'));
	});

	it('sends the browser to sign in when a later refetch finds the session gone', async () => {
		// Mutation: kept data outranks an `unauthorized` answer — the page stays up for a stranger.
		const { client, view } = await signedIn();
		refuseWith(401, 'unauthorized');
		await client.refetchQueries();

		await waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/sign-in?return_to=%2Fp%2Fabc%3Fx%3D1', { replaceState: true }));
		expect(view.container.querySelector('.member-probe')).toBeNull();
	});

	it('holds a page that waits on an unsaved edit, banner over it instead of a redirect', async () => {
		// Mutation: holding dropped — the children unmount and the unsaved edit in them is gone; holding
		// decided in an effect after the render — the children are already down for a tick, which is the
		// same loss; the sign-in link loses `target="_blank"` — signing in replaces the page it must keep.
		const { client, view } = await signedIn();
		holdPage(true);
		refuseWith(401, 'unauthorized');
		// Every node taken out of the gate while the refusal lands: the children must not be among them,
		// not even for a tick.
		const removed: Node[] = [];
		const watch = new MutationObserver((records) => records.forEach((r) => removed.push(...r.removedNodes)));
		watch.observe(view.container, { childList: true, subtree: true });
		await client.refetchQueries();
		await waitFor(() => expect(view.container.querySelector('.held')).not.toBeNull());
		watch.disconnect();
		const probeRemoved = removed.filter(
			(node) => node instanceof Element && (node.matches('.member-probe') || node.querySelector('.member-probe') !== null)
		);
		expect(probeRemoved).toHaveLength(0);
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');
		expect(view.container.querySelector('.held')?.getAttribute('role')).toBe('alert');
		const link = view.container.querySelector('.held a');
		expect(link?.getAttribute('href')).toBe('/sign-in?return_to=%2Fp%2Fabc%3Fx%3D1');
		expect(link?.getAttribute('target')).toBe('_blank');
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('keeps holding through another refusal, and the sign-in answer sends the held page again', async () => {
		// Mutation: the second refusal navigates — the page dies while the person is still signing in in
		// the new tab; the banner's button refetches nothing — the hold can never lift; `signedInAgain`
		// not called, or called on every member answer — a page that reconnects once per `whoami`.
		const { client, view } = await signedIn();
		holdPage(true);
		let again = 0;
		release.push(onSignedInAgain(() => (again += 1)));
		refuseWith(401, 'unauthorized');
		await client.refetchQueries();

		const button = await waitFor(() => view.getByRole('button', { name: 'I have signed in' }));
		await fireEvent.click(button);
		// The sign-in in the other tab has not happened yet: the same answer, and the hold stays.
		await waitFor(() => expect(fetchStub).toHaveBeenCalledTimes(3));
		expect(gotoStub).not.toHaveBeenCalled();
		expect(view.container.querySelector('.held')).not.toBeNull();
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');

		answerWith({ id: 'm1', name: 'Ada Lovelace' });
		await fireEvent.click(button);
		await waitFor(() => expect(view.container.querySelector('.held')).toBeNull());
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');
		await waitFor(() => expect(again).toBe(1));

		// A later, changed member answer (a rename) calls the callback no further time: the hold was lifted
		// once and for all.
		answerWith({ id: 'm1', name: 'Ada King' });
		await client.refetchQueries();
		await waitFor(() => expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada King'));
		expect(again).toBe(1);
	});

	it("another member's answer keeps holding, names the held member, and sends nothing", async () => {
		// Mutation: the id comparison in the resolve effect dropped — Bob answers and Ada's held edits go out
		// under Bob's name; `provideMember` reading `whoami.data` alone — the held page is told Bob is its
		// member while it waits for Ada.
		const { client, view } = await signedIn();
		holdPage(true);
		let again = 0;
		release.push(onSignedInAgain(() => (again += 1)));
		refuseWith(401, 'unauthorized');
		await client.refetchQueries();

		answerWith({ id: 'm2', name: 'Bob' });
		const button = await waitFor(() => view.getByRole('button', { name: 'I have signed in' }));
		await fireEvent.click(button);

		await waitFor(() => expect(view.container.querySelector('.held')?.textContent).toContain('Ada Lovelace'));
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');
		expect(again).toBe(0);
		expect(gotoStub).not.toHaveBeenCalled();

		answerWith({ id: 'm1', name: 'Ada Lovelace' });
		await fireEvent.click(button);
		await waitFor(() => expect(view.container.querySelector('.held')).toBeNull());
		await waitFor(() => expect(again).toBe(1));
	});

	it("another member's answer with nothing unsaved lifts the hold", async () => {
		// Mutation: `anyUnsaved()` left out of the resolve effect — Bob answers over a tab with nothing left to
		// protect, and the gate keeps Ada's stranger-hold forever instead of following Bob.
		const { client, view } = await signedIn();
		let unsaved = true;
		release.push(holdUnsaved(() => unsaved));
		let again = 0;
		release.push(onSignedInAgain(() => (again += 1)));
		refuseWith(401, 'unauthorized');
		await client.refetchQueries();
		await waitFor(() => expect(view.container.querySelector('.held')).not.toBeNull());

		unsaved = false;
		answerWith({ id: 'm2', name: 'Bob' });
		const button = await waitFor(() => view.getByRole('button', { name: 'I have signed in' }));
		await fireEvent.click(button);

		await waitFor(() => expect(view.container.querySelector('.held')).toBeNull());
		await waitFor(() => expect(view.container.querySelector('.member-probe')?.textContent).toBe('Bob'));
		await waitFor(() => expect(again).toBe(1));
	});

	it("a page's Reconnect asks the gate, which resends only to the same member", async () => {
		// Mutation: `askAgain` calling `signedInAgain` itself — Ada's held edits go out straight under Bob's
		// cookie; the gate not registering `onAskAgain` — Reconnect asks nothing and the counter stays 0 even
		// once Ada answers; `ask` deciding on the cached member instead of the fresh answer — the stale Ada in
		// the cache hides the swap to Bob and the hold never starts.
		const { view } = await signedIn();
		holdPage(true);
		let again = 0;
		release.push(onSignedInAgain(() => (again += 1)));

		answerWith({ id: 'm2', name: 'Bob' });
		askAgain();

		await waitFor(() => expect(view.container.querySelector('.held')).not.toBeNull());
		expect(again).toBe(0);
		expect(view.container.querySelector('.held')?.textContent).toContain('Ada Lovelace');
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');

		const button = await waitFor(() => view.getByRole('button', { name: 'I have signed in' }));
		answerWith({ id: 'm1', name: 'Ada Lovelace' });
		await fireEvent.click(button);
		await waitFor(() => expect(view.container.querySelector('.held')).toBeNull());
		await waitFor(() => expect(again).toBe(1));
	});

	it('two pages asking at once share one question and one decision', async () => {
		// Mutation: no ask on its way joined — the second Reconnect asks again and decides on an answer of its own
		// (here Bob's, starting a hold while the first answer, Ada's, told the pages to send), or the pages are told
		// to send twice.
		const { view } = await signedIn();
		holdPage(true);
		let again = 0;
		release.push(onSignedInAgain(() => (again += 1)));
		const before = fetchStub.mock.calls.length;
		answerWith({ id: 'm2', name: 'Bob' }); // what any further question would hear
		let answer: (r: Response) => void = () => {};
		fetchStub.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));

		askAgain();
		askAgain();
		await waitFor(() => expect(fetchStub.mock.calls.length).toBe(before + 1));
		answer({ ok: true, status: 200, json: async () => ({ data: { id: 'm1', name: 'Ada Lovelace' } }) } as Response);

		await waitFor(() => expect(again).toBe(1));
		await tick();
		expect(fetchStub.mock.calls.length).toBe(before + 1);
		expect(again).toBe(1);
		expect(view.container.querySelector('.held')).toBeNull();
		expect(view.container.querySelector('.member-probe')?.textContent).toBe('Ada Lovelace');
	});

	it("a page's Reconnect with nothing unsaved follows whoever answers", async () => {
		// Mutation: `anyUnsaved()` dropped from `ask` — Bob answers a clean tab and the gate starts a hold for
		// Ada, keeping Bob out of a page that holds nothing of Ada's.
		const { view } = await signedIn();
		holdPage(false);
		let again = 0;
		release.push(onSignedInAgain(() => (again += 1)));

		answerWith({ id: 'm2', name: 'Bob' });
		askAgain();

		await waitFor(() => expect(again).toBe(1));
		await waitFor(() => expect(view.container.querySelector('.member-probe')?.textContent).toBe('Bob'));
		expect(view.container.querySelector('.held')).toBeNull();
	});

	it('asks whoami again when another call answers unauthorized', async () => {
		// Mutation: only whoami's own answer is read — a session that expired mid-use leaves the page up while
		// every other call fails.
		const { client } = await signedIn();
		refuseWith(401, 'unauthorized');
		await client.fetchQuery(api.instanceservice.info.queryOptions()).catch(() => undefined);

		await waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/sign-in?return_to=%2Fp%2Fabc%3Fx%3D1', { replaceState: true }));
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
