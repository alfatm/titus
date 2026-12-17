/**
 * The sign-in page: the URL its one button sends the browser to — including which `return_to` values may ride
 * along — and the line each refusal the server can leave it with.
 *
 * Rendered straight from `src/routes/sign-in/+page.svelte` (the page is thin; the wiring lives in
 * `#lib/session/SignIn.svelte`): `page.url` comes from a mocked `$app/state`, and `window.location` from a
 * stub, since only a spy can watch a full page load.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SignInPage from '../../routes/sign-in/+page.svelte';

const state = vi.hoisted(() => ({ url: new URL('http://localhost/sign-in') }));
const assign = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({
	page: {
		get url() {
			return state.url;
		}
	}
}));

/** Stands the page at `/sign-in` with the given query, as the server's redirect would have left it. */
function open(query: string) {
	state.url = new URL(`http://localhost/sign-in${query}`);
	return render(SignInPage);
}

describe('sign-in page', () => {
	beforeEach(() => {
		assign.mockReset();
		vi.stubGlobal('location', { assign });
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('sends the browser to the sign-in start, carrying the page’s own return_to', async () => {
		// Mutation: the button stops carrying `return_to`, stops encoding it, or the start path drifts off the
		// server's — and the signed-in browser comes back somewhere else than where it started.
		const view = open('?return_to=%2Fp%2Fabc%3Fx%3D1');

		await fireEvent.click(view.getByRole('button', { name: 'Sign in' }));
		expect(assign).toHaveBeenCalledWith('/v1/auth/start?return_to=%2Fp%2Fabc%3Fx%3D1');
	});

	it.each([
		['a second slash, which starts somebody else’s host', '//evil.example'],
		['a backslash for that second slash, which a browser reads as a slash', '/\\evil.example'],
		['someone else’s whole URL', 'https://evil.example'],
		['a control character inside the path', '/p\u0007x'],
		['a backslash further along, which the server refuses anywhere', '/p/a\\b'],
		['a path one byte over the server’s 2048, in half as many characters', `/${'é'.repeat(1024)}`],
		['nothing at all', null]
	])('keeps %s out of the return_to', async (_case, value) => {
		// Mutation: the path check loosens and a parameter pointing off-origin rides into `/v1/auth/start`,
		// where the provider would deliver a signed-in browser to somebody else's host.
		const query = value === null ? '' : `?return_to=${encodeURIComponent(value)}`;
		const view = open(query);

		await fireEvent.click(view.getByRole('button', { name: 'Sign in' }));
		expect(assign).toHaveBeenCalledWith('/v1/auth/start?return_to=%2F');
	});

	it('carries a path of exactly the server’s 2048 bytes', async () => {
		// Mutation: the cap is off by one (with the case above, which pins bytes over characters).
		const path = `/${'a'.repeat(2047)}`;
		const view = open(`?return_to=${encodeURIComponent(path)}`);

		await fireEvent.click(view.getByRole('button', { name: 'Sign in' }));
		expect(assign).toHaveBeenCalledWith(`/v1/auth/start?return_to=${encodeURIComponent(path)}`);
	});

	it('names a sign-in that did not complete', () => {
		// Mutation: `error=oidc` reads as some other message, or says nothing — the person stands at the
		// button with no word about what just failed.
		const view = open('?error=oidc');
		expect(view.getByText('Sign-in did not complete. Try again.')).not.toBeNull();
	});

	it('names a provider it could not reach', () => {
		// Mutation: `error=provider` goes missing or generic — "try again" is poor advice while the provider
		// itself is the unreachable one.
		const view = open('?error=provider');
		expect(view.getByText('The sign-in service cannot be reached right now.')).not.toBeNull();
	});

	it('reads a refusal code it does not know as the generic one', () => {
		// Mutation: an unknown code renders nothing or its raw text; a code from a newer server should still
		// tell the person the sign-in did not happen.
		const view = open('?error=surprise');
		expect(view.getByText('Sign-in did not complete. Try again.')).not.toBeNull();
	});

	it('says nothing when nobody was refused', () => {
		// Mutation: a stale or empty `error=` paints a failure line on a first, unfailed visit.
		const view = open('');
		expect(view.container.querySelector('.error')).toBeNull();
	});
});
