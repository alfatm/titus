/**
 * The jsdom project (see `vitest.config.ts`): the sidebar's Favorites section against a stubbed wire, the
 * way `recent-section.svelte.test.ts` stubs its own — the real `RpcClient` over a stand-in `fetch`. The
 * section mounts on the app's one `queryClient` singleton: the writes in `favorites.svelte.ts` answer into
 * that cache, and the test's rows must read the same one to see them.
 *
 * Each test re-imports everything under a fresh module registry, so the fold reads back from the
 * `localStorage` the previous test left, and the singleton starts with no cached list.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '#lib/api/generated';

const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function favWire(id: string, opts: { title?: string; icon?: string; parent?: string } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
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
}

/** The answers of the two queries the section reads. */
let FAVS: Page[] = [];
let TREE: Page[] = [];

/** The order the `setPlace` answer gives; the tests move it before they drag. */
let PLACED: Page[] = [];

/** What the cleanup of the copy that rendered the current test must unmount. */
let cleanupCurrent: (() => void) | null = null;

/** Everything a test re-imports lives here, so all of it shares one copy after each `resetModules`. */
async function mountFavorites() {
	const testing = await import('@testing-library/svelte');
	// The setup file the Vitest plugin installs ran on the first copy of the library only; a fresh copy
	// needs its own, or the `wrapper` option below throws.
	await testing.setup();
	const { default: FavoritesSection } = await import('./FavoritesSection.svelte');
	const { default: Wrapper } = await import('#lib/test-support/QueryClientWrapper.svelte');
	const { queryClient } = await import('#lib/api/query-client');
	cleanupCurrent = testing.cleanup;
	const view = testing.render(FavoritesSection, {}, { wrapper: Wrapper, wrapperProps: { client: queryClient } });
	return { view, testing };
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
const bodiesFor = (path: string): Array<Record<string, unknown>> =>
	callsFor(path).map(
		([, init]) => JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>
	);

/** Give the drawn rows the 30px-tall boxes jsdom's zeros would otherwise stand in for, so a drag's `k`
 * reads off the pointer's height like it does in a browser. */
function giveRowsBoxes(view: { container: HTMLElement }): void {
	[...view.container.querySelectorAll<HTMLElement>('[data-fav]')].forEach((row, index) => {
		const top = index * 30;
		row.getBoundingClientRect = () =>
			({ top, bottom: top + 30, left: 0, right: 200, width: 200, height: 30, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
	});
}

describe('FavoritesSection', () => {
	// Compiling the component and the test wrapper is most of the first test's cost; a hook pays it
	// once, with its own roomier budget, instead of the first test racing the compile against the 5s default.
	beforeAll(async () => {
		const testing = await import('@testing-library/svelte');
		await testing.setup();
		await import('./FavoritesSection.svelte');
		await import('#lib/test-support/QueryClientWrapper.svelte');
	}, 60_000); // a cold compile, @lucide/svelte with it, outlasts the default 10s hook budget

	beforeEach(() => {
		localStorage.clear();
		vi.resetModules();
		fetchStub.mockReset();
		FAVS = [];
		TREE = [];
		PLACED = [];
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: FAVS });
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/favorite/place/set')) return envelope({ data: PLACED });
			throw new Error(`unexpected wire call: ${path}`);
		});
	});

	afterEach(async () => {
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
	});

	it('shows every favourite in the answer’s order, and nothing when the list is empty', async () => {
		// Mutation: a row filtered out — the open page left as `RecentSection` leaves it (the section would
		// stand one row short of the list the member marked) or the list cut at some count; the empty list
		// answered with a head and a fold over no rows, or with the last visit's rows still drawn.
		FAVS = [favWire('f1', { title: 'One' }), favWire('f2', { title: 'Two' }), favWire('f3', { title: 'Three' })];
		const first = await mountFavorites();
		await first.testing.waitFor(() =>
			expect(hrefsOf(first.view)).toEqual(['/p/f1', '/p/f2', '/p/f3'])
		);
		expect(titlesOf(first.view)).toEqual(['One', 'Two', 'Three']);
		first.testing.cleanup();
		cleanupCurrent = null;

		// A fresh module set with an empty list: no rows, no head, no fold.
		vi.resetModules();
		fetchStub.mockClear();
		FAVS = [];
		const second = await mountFavorites();
		await second.testing.waitFor(() => expect(callsFor('/api/pages/favorites')).toHaveLength(1));
		expect(second.view.container.querySelector('.side-label')).toBeNull();
		expect(second.view.container.textContent).toBe('');
	});

	it('takes the title from the tree’s answer when the tree holds the page', async () => {
		// Mutation: the row reading the favourites answer's own title even when the tree holds a newer one —
		// a rename would wait for the favourites list to be re-answered; the fallback for a page the tree
		// does not hold dropped (an empty title printed blank instead of *Untitled*).
		FAVS = [favWire('f1', { title: 'Old name' }), favWire('gone', { title: '' })];
		TREE = [favWire('f1', { title: 'New name' }), favWire('other')];
		const { view, testing } = await mountFavorites();
		await testing.waitFor(() => expect(links(view)).toHaveLength(2));
		expect(titlesOf(view)).toEqual(['New name', 'Untitled']);
	});

	it('the head folds the rows and the fold outlives a remount', async () => {
		// Mutation: the fold not stored — the click folds for this visit and the next opens the section
		// again; the fold stored but never read at mount — the same one-visit fold through the other door;
		// and `aria-expanded` not following the fold, which tells a screen reader the rows are there when
		// none are.
		// The head says on hover what a click does, as the tree's fold does: no title leaves a mouse reader
		// no hint that the head folds; one that does not turn with the fold promises the wrong move.
		FAVS = [favWire('f1'), favWire('f2'), favWire('f3')];
		const first = await mountFavorites();
		await first.testing.waitFor(() => expect(links(first.view)).toHaveLength(3));

		const foldOf = (view: { container: HTMLElement }): HTMLButtonElement =>
			first.testing.getByRole(view.container, 'button', { name: 'Favorites' });
		expect(foldOf(first.view).getAttribute('aria-expanded')).toBe('true');
		expect(foldOf(first.view).title).toBe('Collapse');

		await first.testing.fireEvent.click(foldOf(first.view));
		await first.testing.waitFor(() => {
			expect(links(first.view)).toHaveLength(0);
			expect(foldOf(first.view).getAttribute('aria-expanded')).toBe('false');
			expect(foldOf(first.view).title).toBe('Expand');
			expect(localStorage.getItem('titus:side-fold-favorites')).toBe('1');
		});

		// A real remount: a fresh module set reading the fold back from storage.
		first.testing.cleanup();
		cleanupCurrent = null;
		vi.resetModules();
		fetchStub.mockClear();
		const second = await mountFavorites();
		await second.testing.waitFor(() => expect(callsFor('/api/pages/favorites')).toHaveLength(1));
		expect(links(second.view)).toHaveLength(0);
		expect(
			second.testing.getByRole(second.view.container, 'button', { name: 'Favorites' }).getAttribute('aria-expanded')
		).toBe('false');

		await second.testing.fireEvent.click(
			second.testing.getByRole(second.view.container, 'button', { name: 'Favorites' })
		);
		await second.testing.waitFor(() => {
			expect(links(second.view)).toHaveLength(3);
			expect(localStorage.getItem('titus:side-fold-favorites')).toBeNull();
		});
	});

	it('a drag below the second row sends `setPlace` and the rows show the answer; a press that never moved sends nothing', async () => {
		// Mutation: `k` read off the wrong edge of a row (the drop lands a row off); the 5px threshold
		// dropped (an ordinary click's press sends a move); `dropAfter`'s stand-still answers ignored (a
		// drop onto the row's own slot sends `setPlace` anyway); the line and the body's tone left behind
		// after the drop; the answer's order not shown (the cache write lost, the rows keep the old order).
		FAVS = [favWire('f1'), favWire('f2'), favWire('f3')];
		PLACED = [favWire('f2'), favWire('f1'), favWire('f3')];
		const { view, testing } = await mountFavorites();
		await testing.waitFor(() => expect(hrefsOf(view)).toEqual(['/p/f1', '/p/f2', '/p/f3']));
		giveRowsBoxes(view);

		const rowOf = (id: string): HTMLElement => {
			const row = view.container.querySelector<HTMLElement>(`[data-fav][data-id="${id}"]`);
			if (row === null) throw new Error(`no row for ${id}`);
			return row;
		};

		// The first row, dragged below the second: the pointer at 50 stands under the second row's middle
		// (45) and above the third's (75), so the drop lands between the second and the third.
		await testing.fireEvent(rowOf('f1'), new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 5 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 12, clientY: 50 }));
		await testing.waitFor(() => expect(document.querySelector('.drop-line')).not.toBeNull());
		window.dispatchEvent(new PointerEvent('pointerup', { clientX: 12, clientY: 50 }));

		await testing.waitFor(() => expect(bodiesFor('/api/pages/favorite/place/set')).toEqual([{ page_id: 'f1', after_id: 'f2' }]));
		await testing.waitFor(() => expect(hrefsOf(view)).toEqual(['/p/f2', '/p/f1', '/p/f3']));
		expect(document.querySelector('.drop-line')).toBeNull();
		expect(document.body.classList.contains('block-dragging')).toBe(false);

		// A press that travels under 5px is the link's ordinary click: no drag, no `setPlace`.
		await testing.fireEvent(rowOf('f2'), new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 40 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 11, clientY: 43 }));
		window.dispatchEvent(new PointerEvent('pointerup', { clientX: 11, clientY: 43 }));
		expect(bodiesFor('/api/pages/favorite/place/set')).toHaveLength(1);
	});

	it('a drag cancelled by Escape or by `pointercancel` sends nothing and leaves no line', async () => {
		// Mutation: either cancel ending the drag as a drop (`done(true)`: a cancelled press moves the
		// favourite), or leaving the drop line and the body's dragging tone behind.
		FAVS = [favWire('f1'), favWire('f2'), favWire('f3')];
		PLACED = [favWire('f2'), favWire('f1'), favWire('f3')];
		const { view, testing } = await mountFavorites();
		await testing.waitFor(() => expect(hrefsOf(view)).toEqual(['/p/f1', '/p/f2', '/p/f3']));
		giveRowsBoxes(view);
		const row = view.container.querySelector<HTMLElement>('[data-fav][data-id="f1"]');
		if (row === null) throw new Error('no row for f1');

		for (const cancel of ['escape', 'pointercancel']) {
			await testing.fireEvent(row, new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 5 }));
			window.dispatchEvent(new PointerEvent('pointermove', { clientX: 12, clientY: 50 }));
			await testing.waitFor(() => expect(document.querySelector('.drop-line')).not.toBeNull());
			if (cancel === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
			else window.dispatchEvent(new PointerEvent('pointercancel', { clientX: 12, clientY: 50 }));
			expect(document.querySelector('.drop-line')).toBeNull();
			expect(document.body.classList.contains('block-dragging')).toBe(false);
			window.dispatchEvent(new PointerEvent('pointerup', { clientX: 12, clientY: 50 }));
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(bodiesFor('/api/pages/favorite/place/set')).toEqual([]);
		expect(hrefsOf(view)).toEqual(['/p/f1', '/p/f2', '/p/f3']);
	});
});