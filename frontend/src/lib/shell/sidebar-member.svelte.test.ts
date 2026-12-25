/**
 * The member row at the sidebar's foot: whose face and name sit beside the workspace name, and what the
 * sign-out button does to the session, the cache and the address.
 *
 * `#lib/api` keeps the shape `sidebar-version.svelte.test.ts` gives it — the real client over a stubbed `fetch`
 * — for the version query, while the global `fetch` is watched on its own: sign-out is a bare `fetch`, not a
 * generated call, and "who is signed in" is the gate's business, so the tests stand in for the gate with the
 * wrapper's `member`.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QueryClientWrapper, {
	member,
	memberWithoutPicture,
	testQueryClient
} from '#lib/test-support/QueryClientWrapper.svelte';
import type { Member } from '#lib/api/generated';
import { closeSearch, searchDialog } from '#lib/search/search-dialog.svelte';
import { holdUnsaved } from '#lib/session/unsaved';
import { tasksView } from '#lib/tasks/tasks.svelte';
import { tick } from 'svelte';
import Sidebar from './Sidebar.svelte';

const gotoStub = vi.hoisted(() => vi.fn());
const infoFetch = vi.hoisted(() => vi.fn());
const signOutFetch = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: infoFetch })) };
});

function renderSidebar(client = testQueryClient(), rowMember: Member = member) {
	return render(Sidebar, {}, { wrapper: QueryClientWrapper, wrapperProps: { client, member: rowMember } });
}

// The sign-out guard reads the real `#lib/session/unsaved` registry; a test registers a page through
// `holdUnsaved` and lets go in `afterEach`, so the module state does not leak to the tests after it.
const release: Array<() => void> = [];

describe('Sidebar member row', () => {
	beforeEach(() => {
		infoFetch.mockReset();
		// The sections' queries ride the same stub: the instance's path answers the version, every other an empty list.
		infoFetch.mockImplementation((url: unknown) =>
			String(url).endsWith('/v1/api/instance/info')
				? ({ ok: true, status: 200, json: async () => ({ data: { version: '0.1.0' } }) } as Response)
				: String(url).endsWith('/v1/api/pages/inbox')
					? ({ ok: true, status: 200, json: async () => ({ data: { unread: 0, entries: [] } }) } as Response)
					: ({ ok: true, status: 200, json: async () => ({ data: [] }) } as Response)
		);
		signOutFetch.mockReset();
		gotoStub.mockReset();
		vi.stubGlobal('fetch', signOutFetch);
	});

	afterEach(() => {
		for (const off of release.splice(0)) off();
		cleanup();
		vi.unstubAllGlobals();
	});

	it('stands the member beside the workspace name, in their own picture', () => {
		// Mutation: the avatar loses its `referrerpolicy="no-referrer"` — every workspace this member opens
		// would be reported to the identity provider that hosts the picture — or the name is not theirs.
		const view = renderSidebar();

		const avatar = view.container.querySelector<HTMLImageElement>('.avatar');
		expect(avatar?.getAttribute('src')).toBe('https://ids.example/a.png');
		expect(avatar?.getAttribute('referrerpolicy')).toBe('no-referrer');
		expect(view.container.querySelector('.member-name')?.textContent).toBe('Ada Lovelace');
	});

	it('falls back to a plain initial when the provider sent no picture', () => {
		// Mutation: a member without `picture_url` paints a broken image, an empty circle, or no row at all.
		const view = renderSidebar(testQueryClient(), memberWithoutPicture);

		expect(view.container.querySelector('img')).toBeNull();
		expect(view.container.querySelector('.initial')?.textContent).toBe('G');
		expect(view.container.querySelector('.member-name')?.textContent).toBe('Grace Hopper');
	});

	it('gives way to the initial when the picture fails to load', async () => {
		// Mutation: a dead picture address paints a broken image in the member's place.
		const view = renderSidebar();
		const avatar = view.container.querySelector<HTMLImageElement>('img.avatar');
		await fireEvent.error(avatar as HTMLImageElement);

		expect(view.container.querySelector('img')).toBeNull();
		expect(view.container.querySelector('.initial')?.textContent).toBe('A');
	});

	it('takes a whole emoji for the initial, and a mark for a blank name', () => {
		// Mutation: the initial is the first UTF-16 unit — half an emoji, a broken glyph — or a blank name
		// leaves an empty circle.
		const emoji = renderSidebar(testQueryClient(), { id: 'm3', name: '🦊 Fox' });
		expect(emoji.container.querySelector('.initial')?.textContent).toBe('🦊');
		cleanup();
		const blank = renderSidebar(testQueryClient(), { id: 'm4', name: '  ' });
		expect(blank.container.querySelector('.initial')?.textContent).toBe('?');
	});

	it('signs out once, forgets every answer, and stands at the sign-in page', async () => {
		// Mutation: sign-out navigates without clearing the cache (whose next visitor inherits this one's
		// answers), clears without navigating, or fires its POST at a path that is not the server's.
		signOutFetch.mockResolvedValue({ ok: true, status: 204 } as Response);
		const client = testQueryClient();
		client.setQueryData(['an answer'], 1);
		const view = renderSidebar(client);

		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));

		expect(signOutFetch).toHaveBeenCalledTimes(1);
		expect(signOutFetch).toHaveBeenCalledWith('/v1/auth/sign-out', { method: 'POST' });
		await waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/sign-in'));
		await waitFor(() => expect(client.getQueryData(['an answer'])).toBeUndefined());
	});

	it('a failed sign-out changes nothing, and the member can simply try again', async () => {
		// Mutation: a refused or lost sign-out POST is treated as success — the browser goes to the sign-in
		// page still signed in, or the cache goes while the session stays — instead of the silent stay with
		// the button still there for another go.
		signOutFetch.mockRejectedValue(new TypeError('Failed to fetch'));
		const client = testQueryClient();
		client.setQueryData(['an answer'], 1);
		const view = renderSidebar(client);

		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));
		await waitFor(() => expect(signOutFetch).toHaveBeenCalledTimes(1));
		expect(gotoStub).not.toHaveBeenCalled();
		expect(client.getQueryData(['an answer'])).toBeDefined();

		signOutFetch.mockResolvedValue({ ok: true, status: 204 } as Response);
		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));
		await waitFor(() => expect(signOutFetch).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/sign-in'));
	});

	it('a refused sign-out keeps the member where they are', async () => {
		// Mutation: any answer at all is read as signed-out — a cross-site 403 would clear the cache and
		// navigate while the session is alive, logging nobody out.
		signOutFetch.mockResolvedValue({ ok: false, status: 403 } as Response);
		const view = renderSidebar();

		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));
		await waitFor(() => expect(signOutFetch).toHaveBeenCalledTimes(1));
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('asks before signing out a page with unsaved edits, and stays when the answer is no', async () => {
		// Mutation: the unsaved guard dropped — sign-out tears the tab down over an edit it was never
		// asked about; a "no" that still signs out throws the edit away over the one answer meant to
		// keep it; a POST fired before the question would reach the server regardless.
		const confirmStub = vi.fn(() => false);
		vi.stubGlobal('confirm', confirmStub);
		signOutFetch.mockResolvedValue({ ok: true, status: 204 } as Response);
		const client = testQueryClient();
		client.setQueryData(['an answer'], 1);
		release.push(holdUnsaved(() => true));
		const view = renderSidebar(client);

		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));

		expect(confirmStub).toHaveBeenCalledTimes(1);
		expect(signOutFetch).not.toHaveBeenCalled();
		expect(client.getQueryData(['an answer'])).toBe(1);
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('signs out when the page with unsaved edits says yes', async () => {
		// Mutation: a "yes" that does not go on to sign out — the guard asks and then ignores the answer,
		// leaving the member signed in against their own word.
		const confirmStub = vi.fn(() => true);
		vi.stubGlobal('confirm', confirmStub);
		signOutFetch.mockResolvedValue({ ok: true, status: 204 } as Response);
		const client = testQueryClient();
		client.setQueryData(['an answer'], 1);
		release.push(holdUnsaved(() => true));
		const view = renderSidebar(client);

		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));

		expect(confirmStub).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(signOutFetch).toHaveBeenCalledWith('/v1/auth/sign-out', { method: 'POST' }));
		await waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/sign-in'));
		await waitFor(() => expect(client.getQueryData(['an answer'])).toBeUndefined());
	});

	it('does not ask on a tab that holds nothing unsaved', async () => {
		// Mutation: the confirm asked on a quiet tab too — signing out from a page with nothing to lose is
		// stopped by a question about edits that are not there.
		const confirmStub = vi.fn(() => false);
		vi.stubGlobal('confirm', confirmStub);
		signOutFetch.mockResolvedValue({ ok: true, status: 204 } as Response);
		const view = renderSidebar();

		await fireEvent.click(view.getByRole('button', { name: 'Sign out' }));

		expect(confirmStub).not.toHaveBeenCalled();
		await waitFor(() => expect(signOutFetch).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/sign-in'));
	});

	it('opens the search dialog from the Search item under the head row', async () => {
		// Mutation: the item missing or its click not opening the dialog — the member loses the visible
		// way to search; the key hint lost, so the dialog has no announced shortcut.
		const view = renderSidebar();
		const item = view.container.querySelector<HTMLButtonElement>('.side-btn');
		expect(item?.textContent).toContain('Search');
		expect(item?.textContent).toContain('Ctrl+P');

		await fireEvent.click(item as HTMLButtonElement);
		expect(searchDialog.open).toBe(true);
		closeSearch();
	});

	it('leads to the Tasks page from the item under Library, marked while that page stands', async () => {
		// Mutation: the item missing, out of its place under Library, a button a middle click cannot open in a new tab,
		// or not marked as the page that stands.
		const view = renderSidebar();
		const items = [...view.container.querySelectorAll<HTMLElement>('.side-btn')];
		expect(items.map((one) => one.querySelector('.sl')?.textContent)).toEqual(['Search', 'Library', 'Tasks']);
		const tasks = items[2];
		expect(tasks?.tagName).toBe('A');
		expect(tasks?.getAttribute('href')).toBe('/tasks');
		expect(tasks?.hasAttribute('aria-current')).toBe(false);
		tasksView.shown = true;
		await tick();
		expect(tasks?.getAttribute('aria-current')).toBe('page');
		tasksView.shown = false;
	});
});
