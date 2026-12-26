import { afterEach, describe, expect, it, vi } from 'vitest';
import { JUMP_TTL_MS } from '#lib/editor/block-jump.svelte';

// The navigation `openWithTitleSelect` makes; `location` is stubbed per test as the route it ends at.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

import { openWithTitleSelect, requestTitleSelect, takeTitleSelect } from './title-select';

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	gotoStub.mockReset();
	takeTitleSelect('a'); // nothing a test left over reaches the next
});

describe('title-select', () => {
	it('a request is taken once, by its own page only', () => {
		// Mutations caught: a request taken twice (the title selected again on a later visit to the page);
		// another page taking it (or spending it, so its own page never gets it).
		requestTitleSelect('a');
		expect(takeTitleSelect('b')).toBe(false);
		expect(takeTitleSelect('a')).toBe(true);
		expect(takeTitleSelect('a')).toBe(false);
	});

	it('a request past the budget is dropped', () => {
		// Mutation caught: the age never checked, so a page that landed but never showed has its title selected
		// on the next visit, however much later.
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now);
		requestTitleSelect('a');
		vi.spyOn(Date, 'now').mockReturnValue(now + JUMP_TTL_MS + 1);
		expect(takeTitleSelect('a')).toBe(false);
	});

	it('a navigation that ends elsewhere drops its request at once; one that lands keeps it', async () => {
		// Mutations caught: the request kept after the leave confirm was declined (the route still on the old
		// page) or after the navigation failed — the page opened by hand later has its title selected; the
		// request dropped on landing, or while the navigation still runs.
		vi.stubGlobal('location', { pathname: '/p/old' });
		gotoStub.mockResolvedValueOnce(undefined); // SvelteKit's `goto` resolves when a `beforeNavigate` cancels it
		await openWithTitleSelect('a');
		expect(gotoStub).toHaveBeenCalledWith('/p/a');
		expect(takeTitleSelect('a')).toBe(false);

		gotoStub.mockRejectedValueOnce(new Error('navigation aborted'));
		await openWithTitleSelect('a');
		expect(takeTitleSelect('a')).toBe(false);

		gotoStub.mockImplementationOnce(() => new Promise(() => {}));
		void openWithTitleSelect('a');
		await Promise.resolve();
		expect(takeTitleSelect('a')).toBe(true);

		vi.stubGlobal('location', { pathname: '/p/a' });
		gotoStub.mockResolvedValueOnce(undefined);
		await openWithTitleSelect('a');
		expect(takeTitleSelect('a')).toBe(true);
	});

	it("the side panel's request lands where the address names the row beside its database", async () => {
		// Mutation caught: a request for the panel dropped because the path is the database's, not the row's (a card just
		// made opens with its title unfocused), or kept when the panel ended on another row.
		const href = 'https://test.example/p/db?row=a';
		vi.stubGlobal('location', { pathname: '/p/db', search: '?row=a', href });
		gotoStub.mockResolvedValueOnce(undefined);
		await openWithTitleSelect('a', href, { replace: false, reset: false });
		expect(gotoStub).toHaveBeenCalledWith(href, { replace: false, reset: false });
		expect(takeTitleSelect('a')).toBe(true);

		vi.stubGlobal('location', { pathname: '/p/db', search: '?row=b', href: 'https://test.example/p/db?row=b' });
		gotoStub.mockResolvedValueOnce(undefined);
		await openWithTitleSelect('a', href, { replace: false, reset: false });
		expect(takeTitleSelect('a')).toBe(false);
	});

	it('a later request is not dropped by an earlier navigation that ends elsewhere', async () => {
		// Mutation caught: the drop not checking the request is still its own — a second page made while the
		// first navigation was being cancelled loses its selected title.
		vi.stubGlobal('location', { pathname: '/p/old' });
		let settle: () => void = () => {};
		gotoStub.mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)));
		const first = openWithTitleSelect('b');
		requestTitleSelect('a');
		settle();
		await first;
		expect(takeTitleSelect('a')).toBe(true);
	});
});
