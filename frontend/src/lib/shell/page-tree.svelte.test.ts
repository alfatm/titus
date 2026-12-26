/**
 * The jsdom project (see `vitest.config.ts`): the sidebar's page tree against a stubbed wire, the way the
 * sidebar's own tests stub theirs — the real `RpcClient` over a stand-in `fetch`, `$app/navigation`'s `goto`,
 * and `$app/state`'s `page` as a Svelte proxy: a test can move the route while a tree stands mounted, the
 * way the real one changes under the router.
 *
 * Each test re-imports everything under a fresh module registry, so the fold store and the open-title
 * singletons start from the cleared `localStorage`: no fold leaks from one test into the next, and test 4's
 * remount is a real read back from storage rather than the same module keeping its memory.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Page } from '#lib/api/generated';
import { isRow, isSection } from '#lib/ui/menu';
import type { MenuEntry } from '#lib/ui/menu';

const gotoStub = vi.hoisted(() => vi.fn());
const fetchStub = vi.hoisted(() => vi.fn());
// The toast queue and the clipboard are other lanes' code: what these tests pin is *when* PageTree
// calls them, with what message, and what the action does — so both stand in as spies.
const toastStub = vi.hoisted(() => vi.fn());
const copyTextStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));
vi.mock('#lib/ui/clipboard', () => ({ copyText: copyTextStub }));
// Stands for `$app/state`'s `page`. The route's state must be a real Svelte proxy for a test to move the
// route while a tree stands mounted — but a mock's factory runs once per file while `vi.resetModules()`
// hands each test's copy of Svelte its own internals, so a proxy made there would track nothing later on.
// Hence the indirection: `page.params` reads through to whatever the newest `live()` installed, and every
// test calls `live()` after its reset, so the proxy and the components under it share one Svelte.
vi.mock('$app/state', () => {
	const holder: { current: { params: Record<string, string | undefined> } } = { current: { params: {} } };
	return {
		page: {
			get params(): Record<string, string | undefined> {
				return holder.current.params;
			}
		},
		/** Test-only: hand `page` a fresh proxy from the current module generation and answer with it. */
		live(): Promise<{ params: Record<string, string | undefined> }> {
			// `svelte/internal/client` ships no types; `proxy` is what the `$state` macro compiles to.
			// @ts-expect-error untyped internal module
			return import('svelte/internal/client').then(
				({ proxy }: { proxy: <T>(value: T) => T }) => {
					holder.current = proxy({ params: {} as Record<string, string | undefined> });
					return holder.current;
				}
			);
		}
	};
});

// The same indirection as `$app/state`'s: the client is built from the module generation `rebuild()` runs
// in, so the `RpcError` it throws is the very class PageTree's own import checks against — a client built
// once, by the first generation, throws a stranger `instanceof` never matches.
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	type Api = ReturnType<typeof generated.createApi>;
	const holder: { current: Api } = {
		current: generated.createApi(new generated.RpcClient({ fetch: fetchStub }))
	};
	return {
		get api(): Api {
			return holder.current;
		},
		/** Test-only: build the client again from the current module generation. */
		async rebuild(): Promise<void> {
			const fresh = await import('#lib/api/generated');
			holder.current = fresh.createApi(new fresh.RpcClient({ fetch: fetchStub }));
		}
	};
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** The stubbed `$app/state`, the very copy the components of the current module set read; the answer is
 * `page`'s live state, freshly made for that module set. */
async function appPage(): Promise<{ params: Record<string, string | undefined> }> {
	const state = (await import('$app/state')) as unknown as {
		live(): Promise<{ params: Record<string, string | undefined> }>;
	};
	return state.live();
}

function wire(id: string, opts: { parent?: string; title?: string; icon?: string } = {}): Page {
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

/** The answer the `tree` gives: `t1` (📄, two children, one of them untitled, one of those deep) and `t2`. */
const TREE: Page[] = [
	wire('t1', { title: 'Top one', icon: '📄' }),
	wire('k1', { parent: 't1', title: '' }),
	wire('g1', { parent: 'k1', title: 'Deep down' }),
	wire('k2', { parent: 't1', title: 'Second child' }),
	wire('t2', { title: 'Top two' })
];
const CREATED: Page = wire('fresh', { title: 'Fresh' });
/** The answer `createCopy` gives: the copy of `t1`, standing after it. */
const COPIED: Page = wire('copied', { title: 'Top one (copy)' });
/** The favourites list the tree's row menu reads by default: empty, so every row offers *Add to favorites*. */
let FAVS: Page[] = [];

/** What the cleanup of the copy that rendered the current test must unmount. */
let cleanupCurrent: (() => void) | null = null;

/** Everything a test re-imports lives here, so all of it shares one copy after each `resetModules`. */
async function mountTree() {
	const testing = await import('@testing-library/svelte');
	// The setup file the Vitest plugin installs ran on the first copy of the library only; a fresh copy
	// needs its own, or the `wrapper` option below throws.
	await testing.setup();
	const { default: PageTree } = await import('./PageTree.svelte');
	const { default: Wrapper, testQueryClient } = await import('#lib/test-support/QueryClientWrapper.svelte');
	const client = testQueryClient();
	cleanupCurrent = testing.cleanup;
	const view = testing.render(PageTree, {}, { wrapper: Wrapper, wrapperProps: { client } });
	return { view, client, testing };
}

const rowIds = (view: { container: HTMLElement }): string[] =>
	[...view.container.querySelectorAll('.tnode')].map((row) => row.getAttribute('data-id') ?? '');
const titlesOf = (view: { container: HTMLElement }): string[] =>
	[...view.container.querySelectorAll('.tnode .tt')].map((title) => title.textContent ?? '');
const rowById = (view: { container: HTMLElement }, id: string): HTMLElement => {
	const row = view.container.querySelector<HTMLElement>(`.tnode[data-id="${id}"]`);
	if (!row) throw new Error(`no row for ${id}`);
	return row;
};
const callsFor = (path: string): unknown[][] =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith(path));
const bodiesFor = (path: string): Array<Record<string, unknown>> =>
	callsFor(path).map(
		([, init]) => JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>
	);
const stored = (): string[] => JSON.parse(localStorage.getItem('titus:expanded') ?? '[]');
const entryLabels = (entries: MenuEntry[]): string[] =>
	entries.map((one) => (isSection(one) ? one.section : isRow(one) ? one.label : one.note));

describe('PageTree', () => {
	// Compiling `PageTree` and the test wrapper is most of the first test's cost; a hook pays it once, with
	// its own roomier budget (below), instead of the first test racing the compile against the default 5s.
	beforeAll(async () => {
		const testing = await import('@testing-library/svelte');
		await testing.setup();
		await import('./PageTree.svelte');
		await import('#lib/test-support/QueryClientWrapper.svelte');
	}, 60_000); // a cold compile, @lucide/svelte with it, outlasts the default 10s hook budget

	beforeEach(async () => {
		localStorage.clear();
		vi.resetModules();
		gotoStub.mockReset();
		fetchStub.mockReset();
		toastStub.mockReset();
		copyTextStub.mockReset();
		FAVS = [];
		await appPage(); // the fresh module set's live route state, standing at no page
		await ((await import('#lib/api')) as unknown as { rebuild(): Promise<void> }).rebuild();
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: FAVS });
			if (path.endsWith('/page/create')) return envelope({ data: CREATED });
			if (path.endsWith('/page/delete')) return envelope({ data: TREE[0] });
			if (path.endsWith('/page/restore')) return envelope({ data: TREE[0] });
			if (path.endsWith('/page/favorite/set')) return envelope({ data: [] });
			if (path.endsWith('/page/copy/create')) return envelope({ data: COPIED });
			throw new Error(`unexpected wire call: ${path}`);
		});
	});

	afterEach(async () => {
		const cleanup = cleanupCurrent;
		cleanupCurrent = null;
		cleanup?.();
	});

	it('says nothing under the head while the tree is on its way', async () => {
		// Mutation: the empty line answers for a tree still loading — *No pages yet* before the server
		// has had its turn, and a column of nothing where an answer is on its way.
		fetchStub.mockImplementation(() => new Promise<Response>(() => {}));
		const { view } = await mountTree();

		expect(view.container.textContent).toContain('Pages'); // the head stands
		expect(view.container.querySelector('.side-empty')).toBeNull();
		expect(rowIds(view)).toEqual([]);
	});

	it('a failed tree names itself, and its button fetches the answer again', async () => {
		// Mutation: a failure paints the empty line — *No pages yet* where the server actually failed,
		// sending the member to make new pages beside the real ones; or the news stands without a way
		// to try again.
		fetchStub.mockRejectedValue(new Error('the server is down'));
		const { view, testing } = await mountTree();

		await testing.waitFor(() =>
			expect(view.container.querySelector('.side-empty')?.textContent).toBe('Could not load the pages.')
		);
		expect(rowIds(view)).toEqual([]);
		await testing.fireEvent.click(testing.getByRole(view.container, 'button', { name: 'Try again' }));
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThanOrEqual(2));
	});

	it('draws the server’s answer: titles, Untitled, and the open page’s row lit', async () => {
		// Mutation: an empty title prints blank instead of *Untitled*; the `.on` class misses the open
		// row (or lights every row), and the page you are reading is not the page the tree points at;
		// the icon text or the plain `FileText` mark drops out.
		localStorage.setItem('titus:expanded', JSON.stringify(['t1']));
		const state = await appPage();
		state.params = { id: 't2' };
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'k2', 't2']));
		expect(titlesOf(view)).toEqual(['Top one', 'Untitled', 'Second child', 'Top two']);
		expect(rowById(view, 't2').classList.contains('on')).toBe(true);
		expect(rowById(view, 't1').classList.contains('on')).toBe(false);
		expect(rowById(view, 't1').querySelector('.ti')?.textContent).toBe('📄');
		expect(rowById(view, 't2').querySelector('.ti.default-icon svg')).not.toBeNull();
	});

	it('hands each row to a link: the href, the open row’s aria-current, a fold that names itself', async () => {
		// Mutation: the title stops being a link — no Enter, no new tab, no plain address in the status
		// line; the open row’s link forgets `aria-current`, so a screen reader cannot tell where you
		// are; the fold’s `aria-expanded` does not follow the fold, or the button stands without a name.
		localStorage.setItem('titus:expanded', JSON.stringify(['t1']));
		const state = await appPage();
		state.params = { id: 't2' };
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'k2', 't2']));

		const title = testing.getByRole(rowById(view, 't1'), 'link', { name: 'Top one' });
		expect(title.getAttribute('href')).toBe('/p/t1');
		expect(title.getAttribute('aria-current')).toBeNull();
		expect(
			testing.getByRole(rowById(view, 't2'), 'link', { name: 'Top two' }).getAttribute('aria-current')
		).toBe('page');

		expect(testing.getByRole(rowById(view, 't1'), 'button', { name: 'Collapse' }).getAttribute('aria-expanded')).toBe('true');
		await testing.fireEvent.click(testing.getByRole(rowById(view, 't1'), 'button', { name: 'Collapse' }));
		await testing.waitFor(() =>
			expect(testing.getByRole(rowById(view, 't1'), 'button', { name: 'Expand' }).getAttribute('aria-expanded')).toBe('false')
		);
	});

	it('folds and unfolds on the toggle, and the choice survives a remount', async () => {
		// Mutation: the toggle click opens the page (or does nothing) instead of folding; the choice is
		// never stored, so a remount forgets every fold; the toggle stands on childless rows too —
		// `t2`'s slot must be a bare span, not a button.
		const first = await mountTree();
		await first.testing.waitFor(() => expect(rowIds(first.view)).toEqual(['t1', 't2']));

		const fold = () => first.view.container.querySelector<HTMLButtonElement>('.tnode[data-id="t1"] .tw');
		expect(rowById(first.view, 't2').querySelector('.tw')?.tagName).toBe('SPAN');

		await first.testing.fireEvent.click(fold() as HTMLButtonElement);
		expect(rowIds(first.view)).toEqual(['t1', 'k1', 'k2', 't2']);
		await first.testing.fireEvent.click(fold() as HTMLButtonElement);
		expect(rowIds(first.view)).toEqual(['t1', 't2']);
		await first.testing.fireEvent.click(fold() as HTMLButtonElement);
		expect(stored()).toEqual(['t1']);

		first.testing.cleanup();
		vi.resetModules();
		const second = await mountTree();
		await second.testing.waitFor(() => expect(rowIds(second.view)).toEqual(['t1', 'k1', 'k2', 't2']));
	});

	it('opens a page deep in the tree with its ancestors unfolded', async () => {
		// Mutation: `expandAncestors` drops — the row of the page you are reading stays hidden inside a
		// folded parent, and the sidebar shows no lit row while a page is open; unfolding forgets to
		// store, and the next visit folds it away again.
		const state = await appPage();
		state.params = { id: 'g1' };
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'g1', 'k2', 't2']));
		expect(rowById(view, 'g1').classList.contains('on')).toBe(true);
		expect([...stored()].sort()).toEqual(['k1', 't1']);
	});

	it('unfolds the ancestors again on the way Back to a page', async () => {
		// Mutation: a page’s ancestors unfold once per id for ever — fold a parent by hand, leave, and
		// Back puts you back into a closed parent: the page you are reading has no visible row and no
		// lit one.
		const state = await appPage();
		state.params = { id: 'g1' };
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'g1', 'k2', 't2']));

		await testing.fireEvent.click(rowById(view, 't1').querySelector('.tw') as HTMLButtonElement);
		expect(rowIds(view)).toEqual(['t1', 't2']); // folded by hand, and it holds while you stay

		state.params = {}; // home …
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		state.params = { id: 'g1' }; // … and Back: the open page’s row stands open again
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'g1', 'k2', 't2']));
		expect(rowById(view, 'g1').classList.contains('on')).toBe(true);
	});

	it('makes a new page at the top level, after the last one, and opens it', async () => {
		// Mutation: the create names a parent (the page lands inside something), stands first instead of
		// after the last top-level page, or the browser never follows the new id; without the invalidation
		// the tree would answer once and never show the page that now stands in it.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await testing.fireEvent.click(testing.getByRole(view.container, 'button', { name: 'New page' }));

		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		const created = bodiesFor('/page/create');
		expect(created).toHaveLength(1);
		expect('parent_id' in created[0]).toBe(false);
		expect(created[0]).toEqual({ after_id: 't2' });
		expect(callsFor('/v1/api/pages/page/create')).toHaveLength(1);
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThanOrEqual(2));
	});

	it('Ctrl+Alt+N\'s hand-off makes a top-level page after the last one and opens it', async () => {
		// Mutation: the tree registering nothing (the key answers false); a maker other than the head's `+`
		// (a page made inside something, or first instead of after the last top-level page).
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		const { newPageFromKeys } = await import('./new-page');
		expect(newPageFromKeys()).toBe(true);

		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		const created = bodiesFor('/page/create');
		expect(created).toHaveLength(1);
		expect(created[0]).toEqual({ after_id: 't2' });
	});

	it('Ctrl+Alt+N held while a create is on its way makes one page, as the disabled `+` does', async () => {
		// Mutation: the hand-off calling `newPage` past the pending create — a held key makes a page per repeat.
		const createGate: { settle: ((value: Response) => void) | null } = { settle: null };
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/page/create')) {
				return new Promise<Response>((resolve) => {
					createGate.settle = resolve;
				});
			}
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const plus = testing.getByRole(view.container, 'button', { name: 'New page' }) as HTMLButtonElement;

		const { newPageFromKeys } = await import('./new-page');
		expect(newPageFromKeys()).toBe(true);
		await testing.waitFor(() => expect(plus.disabled).toBe(true));
		expect(newPageFromKeys()).toBe(true);
		expect(callsFor('/page/create')).toHaveLength(1);

		createGate.settle?.(envelope({ data: CREATED }));
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
	});

	it('keeps one create standing while the first is on its way', async () => {
		// Mutation: the `+` buttons stay enabled while a create is pending — a double click makes two
		// pages out of one thought, both after the same neighbour the not-yet-refetched tree still shows.
		const createGate: { settle: ((value: Response) => void) | null } = { settle: null };
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/page/create')) {
				return new Promise<Response>((resolve) => {
					createGate.settle = resolve;
				});
			}
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		const plus = testing.getByRole(view.container, 'button', { name: 'New page' }) as HTMLButtonElement;
		plus.click(); // the native `click()`, which a disabled button sheds like a real click
		await testing.waitFor(() => expect(plus.disabled).toBe(true));
		plus.click();
		expect(callsFor('/page/create')).toHaveLength(1);

		createGate.settle?.(envelope({ data: CREATED }));
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		expect(callsFor('/page/create')).toHaveLength(1);
	});

	it('makes a page inside a row, after its last child, and unfolds the parent for it', async () => {
		// Mutation: `after_id` names the first child (the new page lands before its siblings), a page
		// without children sends some stranger’s id as its `after_id`, or the parent stays folded and
		// the new page you are taken to has no visible row to light.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Add a page inside' })
		);
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		let created = bodiesFor('/page/create');
		expect(created[0]).toEqual({ parent_id: 't1', after_id: 'k2' });
		expect(stored()).toContain('t1');

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't2'), 'button', { name: 'Add a page inside' })
		);
		await testing.waitFor(() => expect(callsFor('/page/create').length).toBe(2));
		created = bodiesFor('/page/create');
		expect(created[1]).toEqual({ parent_id: 't2' });
	});

	it('a page made by the head\'s + or a row\'s + asks to open with its title selected', async () => {
		// Mutation: `newPage` or `addInside` navigates without `openWithTitleSelect`, so the new page opens
		// with nothing focused and typing names nothing.
		gotoStub.mockImplementation(() => new Promise(() => {})); // the navigations still run: the requests stand
		const { view, testing } = await mountTree();
		const { takeTitleSelect } = await import('#lib/collab/title-select');
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await testing.fireEvent.click(testing.getByRole(view.container, 'button', { name: 'New page' }));
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		expect(takeTitleSelect('fresh')).toBe(true);

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Add a page inside' })
		);
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledTimes(2));
		expect(takeTitleSelect('fresh')).toBe(true);
	});

	it('opens the page menu at the row’s ⋯: every entry in offidia’s order, with their actions', async () => {
		// Mutation: the entries reordered (the menu lies about what each row will do), the `danger`
		// flag on the wrong row (a red *Open in new tab* hiding the real risk elsewhere), a wrong URL
		// (the new tab opens someone else’s page), the first entry’s create naming the wrong parent
		// or neighbour.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		// The store this module generation's PageTree writes, not the one the first copy made.
		const { menuState } = await import('#lib/ui/menu-state.svelte');

		const opener = testing.getByRole(rowById(view, 't1'), 'button', { name: 'Page menu' });
		await testing.fireEvent.click(opener);
		expect(menuState.anchor).toBe(opener);
		expect(entryLabels(menuState.entries)).toEqual([
			'Add a page inside',
			'New database',
			'New page from template…',
			'Duplicate',
			'Save as template',
			'Move up',
			'Move down',
			'Rename',
			'Move to…',
			'Add to favorites',
			'Copy link',
			'Open in new tab',
			'Export…',
			'Move to trash'
		]);
		const dangers = menuState.entries.filter((one) => isRow(one) && one.danger);
		expect(entryLabels(dangers)).toEqual(['Move to trash']);

		const addInside = menuState.entries[0];
		if (addInside === undefined || !isRow(addInside)) throw new Error('the first entry is no row');
		addInside.action?.();
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/fresh'));
		expect(bodiesFor('/page/create')).toEqual([{ parent_id: 't1', after_id: 'k2' }]);

		const openTab = menuState.entries[11];
		if (openTab === undefined || !isRow(openTab)) throw new Error('the twelfth entry is no row');
		const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		openTab.action?.();
		expect(openSpy).toHaveBeenCalledWith('/p/t1', '_blank', 'noopener');
		openSpy.mockRestore();
	});

	it('a right-click on a row opens the same menu at the pointer, and keeps the browser’s away', async () => {
		// Mutation: no `preventDefault` (the browser’s own menu opens over the page); the anchor taken
		// from the row instead of the pointer (the menu lands away from where you clicked); the
		// right-click opening nothing at all; the delegation finding no row when the press lands on a
		// child of it (the title link answers nothing); `preventDefault` called outside any row
		// (the browser’s menu is stolen from blank tree space).
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const { menuState } = await import('#lib/ui/menu-state.svelte');

		// The row's handler must take the browser's own menu away: `defaultPrevented` says it did.
		const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 });
		await testing.fireEvent(rowById(view, 't2'), event);
		expect(event.defaultPrevented).toBe(true);
		expect(menuState.anchor).toEqual({ x: 40, y: 50 });
		expect(entryLabels(menuState.entries)).toEqual([
			'Add a page inside',
			'New database',
			'New page from template…',
			'Duplicate',
			'Save as template',
			'Move up',
			'Move down',
			'Rename',
			'Move to…',
			'Add to favorites',
			'Copy link',
			'Open in new tab',
			'Export…',
			'Move to trash'
		]);

		// The one delegated handler finds the row from its children too: the title link answers.
		const onTitle = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 });
		await testing.fireEvent(testing.getByRole(rowById(view, 't1'), 'link', { name: 'Top one' }), onTitle);
		expect(onTitle.defaultPrevented).toBe(true);
		expect(menuState.anchor).toEqual({ x: 10, y: 20 });
		expect(entryLabels(menuState.entries)).toEqual([
			'Add a page inside',
			'New database',
			'New page from template…',
			'Duplicate',
			'Save as template',
			'Move up',
			'Move down',
			'Rename',
			'Move to…',
			'Add to favorites',
			'Copy link',
			'Open in new tab',
			'Export…',
			'Move to trash'
		]);

		// Beside any row, the tree answers nothing and leaves the browser's menu its own.
		const outside = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
		await testing.fireEvent(view.container.querySelector('.tree') as HTMLElement, outside);
		expect(outside.defaultPrevented).toBe(false);
		expect(menuState.anchor).toEqual({ x: 10, y: 20 }); // still t1's — nothing opened over it
	});

	it('Copy link copies this install’s address for the page and says so', async () => {
		// Mutation: a wrong URL (a root-relative copy loses the install's origin; a `#p/` hash is
		// offidia's address, not Titus's route); the entry out of offidia's order (here: the label
		// list, seventh of nine); no word said once it is on the clipboard.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const { menuState } = await import('#lib/ui/menu-state.svelte');

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Page menu' })
		);
		expect(entryLabels(menuState.entries)).toEqual([
			'Add a page inside',
			'New database',
			'New page from template…',
			'Duplicate',
			'Save as template',
			'Move up',
			'Move down',
			'Rename',
			'Move to…',
			'Add to favorites',
			'Copy link',
			'Open in new tab',
			'Export…',
			'Move to trash'
		]);

		const copy = menuState.entries[10];
		if (copy === undefined || !isRow(copy)) throw new Error('the eleventh entry is no row');
		copy.action?.();
		expect(copyTextStub).toHaveBeenCalledTimes(1);
		expect(copyTextStub).toHaveBeenCalledWith(`${location.origin}/p/t1`, 'Copied link to page.');
	});

	/** The row `id`'s menu, opened at its `⋯`, and its fourth entry — *Duplicate* — taken. */
	async function duplicateRow(
		view: { container: HTMLElement },
		testing: typeof import('@testing-library/svelte'),
		id: string
	): Promise<void> {
		const { menuState } = await import('#lib/ui/menu-state.svelte');
		await testing.fireEvent.click(testing.getByRole(rowById(view, id), 'button', { name: 'Page menu' }));
		const duplicate = menuState.entries[3];
		if (duplicate === undefined || !isRow(duplicate)) throw new Error('the third entry is no row');
		expect(duplicate.label).toBe('Duplicate');
		duplicate.action?.();
	}

	it('Duplicate copies the page with the title “(copy)”, refetches the tree and opens the copy', async () => {
		// Mutation: the wrong page sent; the title not localised or without the suffix; no refetch (the
		// copy stands on the server, missing from the sidebar); the copy not opened.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const treesBefore = callsFor('/api/pages/tree').length;

		await duplicateRow(view, testing, 't1');

		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/p/copied'));
		expect(bodiesFor('/page/copy/create')).toEqual([{ id: 't1', title: 'Top one (copy)' }]);
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThan(treesBefore));
		expect(toastStub).not.toHaveBeenCalled();
	});

	it('an untitled page is duplicated as “Untitled (copy)”', async () => {
		// Mutation: the raw empty title sent, as ` (copy)` — a copy named by its suffix alone.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		await testing.fireEvent.click(rowById(view, 't1').querySelector('.tw') as HTMLButtonElement);
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 'k1', 'k2', 't2']));

		await duplicateRow(view, testing, 'k1');

		await testing.waitFor(() => expect(bodiesFor('/page/copy/create')).toEqual([{ id: 'k1', title: 'Untitled (copy)' }]));
	});

	it('a copy past the limits says so and opens nothing', async () => {
		// Mutation: the refusal swallowed silently (the member clicks and nothing happens); the copy
		// opened after a refusal (a navigation to a page that does not exist).
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: FAVS });
			if (path.endsWith('/page/copy/create')) {
				return envelope({ errors: [{ code: 'copy_too_large', message: 'too much to copy' }] });
			}
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		await duplicateRow(view, testing, 't1');

		await testing.waitFor(() => expect(toastStub).toHaveBeenCalledTimes(1));
		expect(toastStub).toHaveBeenCalledWith('Too much to duplicate at once: at most 200 pages and 64 MB.');
		expect(callsFor('/page/copy/create')).toHaveLength(1);
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('the trash toast names the page, and its Undo restores and refetches', async () => {
		// Mutation: `n` counting the page itself (*and 4 more* for three children); the toast shown
		// before the delete succeeds (a refusal would say *moved* about a page still in the tree);
		// the restore sent without the tree invalidated (the page is back on the server, missing
		// from the sidebar); Recent not read again after the trash or the Undo (it keeps naming a
		// trashed page, or misses a restored one); a refused delete saying nothing.
		const gate: { settle: (() => void) | null } = { settle: null };
		let deletes = 0;
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/page/delete')) {
				deletes += 1;
				if (deletes === 1) {
					return new Promise<Response>((resolve) => {
						gate.settle = () => resolve(envelope({ data: TREE[0] }));
					});
				}
				if (deletes === 3) throw new Error('the server is down');
				return envelope({ data: TREE[0] });
			}
			if (path.endsWith('/page/restore')) return envelope({ data: TREE[0] });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing, client } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		// A Recent answer in the cache, as the sidebar's section holds one: the trash must mark it stale.
		const recentKey = ['recentservice', 'list', { limit: 50 }];
		const recentStale = (): boolean | undefined => client.getQueryState(recentKey)?.isInvalidated;
		client.setQueryData(recentKey, []);
		const { menuState } = await import('#lib/ui/menu-state.svelte');
		const trashOf = async (id: string): Promise<void> => {
			await testing.fireEvent.click(
				testing.getByRole(rowById(view, id), 'button', { name: 'Page menu' })
			);
			const trash = menuState.entries[menuState.entries.length - 1];
			if (trash === undefined || !isRow(trash)) throw new Error('the last entry is no row');
			trash.action?.();
		};

		// t1, with three pages under it: no word while the delete is still on its way…
		await trashOf('t1');
		await testing.waitFor(() => expect(callsFor('/page/delete')).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(toastStub).not.toHaveBeenCalled();
		// …and the naming toast once it stands in the trash.
		gate.settle?.();
		await testing.waitFor(() => expect(toastStub).toHaveBeenCalledTimes(1));
		const trashed = toastStub.mock.calls[0] as unknown as [
			string,
			{ action: { label: string; run: () => void } }
		];
		expect(trashed[0]).toBe('Moved “Top one” and 3 more to trash');
		expect(trashed[1].action.label).toBe('Undo');
		expect(recentStale()).toBe(true);
		client.setQueryData(recentKey, []); // fresh again, so the Undo has to mark it once more
		expect(recentStale()).toBe(false);

		// The Undo: `restore` for that page, and the tree asked again after it.
		const treesBefore = callsFor('/api/pages/tree').length;
		trashed[1].action.run();
		await testing.waitFor(() => expect(bodiesFor('/page/restore')).toEqual([{ id: 't1' }]));
		await testing.waitFor(() =>
			expect(callsFor('/api/pages/tree').length).toBeGreaterThan(treesBefore)
		);
		expect(recentStale()).toBe(true);

		// t2, nothing under it: the plain one-page line.
		toastStub.mockClear();
		await trashOf('t2');
		await testing.waitFor(() => expect(toastStub).toHaveBeenCalledTimes(1));
		expect(toastStub.mock.calls[0]?.[0]).toBe('Moved “Top two” to trash');

		// A refused delete says so in its own words.
		toastStub.mockClear();
		await trashOf('t1');
		await testing.waitFor(() => expect(callsFor('/page/delete')).toHaveLength(3));
		await testing.waitFor(() => expect(toastStub).toHaveBeenCalledTimes(1));
		expect(toastStub.mock.calls[0]?.[0]).toBe('Could not move the page to the trash.');
	});

	it('a locked page asks before it goes to the trash, in offidia\'s words; Cancel keeps it', async () => {
		// Mutation: the lock not read before the trash (a locked page trashed without a word); the question asked of a
		// page that is not locked; Cancel trashing all the same; the confirm not trashing; the page's name left out.
		// The kit's dialog waits for its animations to close, which this DOM cannot list: it has none.
		const proto = Element.prototype as { getAnimations?: () => Animation[] };
		const hadAnimations = proto.getAnimations !== undefined;
		if (!hadAnimations) proto.getAnimations = () => [];
		onTestFinished(() => {
			if (!hadAnimations) delete proto.getAnimations;
		});
		const Y = await import('yjs');
		const { PageModel } = await import('#lib/editor/model/page');
		const doc = new Y.Doc();
		new PageModel(doc).setLocked(true);
		const update = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
		doc.destroy();
		const version = { seq: 4, firstSeq: 1, startedAt: '2026-12-20T10:00:00.000Z', endedAt: '2026-12-20T10:00:00.000Z', authors: [] };
		fetchStub.mockImplementation(async (url: unknown, init?: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/page/version/list')) {
				const id = (JSON.parse(String(init?.body)) as { id: string }).id;
				return envelope({ data: { versions: id === 't1' ? [version] : [] } });
			}
			if (path.endsWith('/page/version/get')) return envelope({ data: { seq: 4, update } });
			if (path.endsWith('/page/delete')) return envelope({ data: TREE[0] });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const { menuState } = await import('#lib/ui/menu-state.svelte');
		const trashOf = async (id: string): Promise<void> => {
			await testing.fireEvent.click(testing.getByRole(rowById(view, id), 'button', { name: 'Page menu' }));
			const trash = menuState.entries[menuState.entries.length - 1];
			if (trash === undefined || !isRow(trash)) throw new Error('the last entry is no row');
			trash.action?.();
		};
		const ask = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-locked-trash]');
		const press = (name: string): void => {
			const button = [...(ask()?.querySelectorAll('button') ?? [])].find((one) => one.textContent?.trim() === name);
			if (button === undefined) throw new Error(`no ${name} in the question`);
			button.click();
		};

		await trashOf('t2');
		await testing.waitFor(() => expect(bodiesFor('/page/delete')).toEqual([{ id: 't2' }]));
		expect(ask()).toBeNull();

		await trashOf('t1');
		await testing.waitFor(() => expect(ask()).not.toBeNull());
		expect(ask()?.textContent).toContain('Delete locked page');
		expect(ask()?.textContent).toContain(
			'“Top one” is a locked page. Move it to the trash? If you restore it from the trash, it will still be locked.'
		);
		press('Cancel');
		await testing.waitFor(() => expect(ask()).toBeNull());
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(callsFor('/page/delete')).toHaveLength(1);

		await trashOf('t1');
		await testing.waitFor(() => expect(ask()).not.toBeNull());
		press('Move to trash');
		await testing.waitFor(() => expect(bodiesFor('/page/delete')).toEqual([{ id: 't2' }, { id: 't1' }]));
	});

	it('a refused create, Duplicate or Undo says so in its own words; a page gone says that and reads the tree again', async () => {
		// Mutation: a refusal back to a silent console trace (the member clicks and nothing happens); one
		// shared wording for every call; `not_found` / `page_trashed` told as the general words, or the tree
		// not read again after them; a failed Undo saying nothing.
		const answers: Record<string, string> = {};
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: FAVS });
			if (path.endsWith('/page/delete')) return envelope({ data: TREE[0] });
			for (const [end, code] of Object.entries(answers)) {
				if (path.endsWith(end)) return envelope({ errors: [{ code, message: code }] });
			}
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const said = (): unknown[] => toastStub.mock.calls.map((call) => call[0]);

		answers['/page/create'] = 'internal_error';
		await testing.fireEvent.click(testing.getByRole(view.container, 'button', { name: 'New page' }));
		await testing.waitFor(() => expect(said()).toEqual(['Could not create the page.']));
		expect(gotoStub).not.toHaveBeenCalled();

		toastStub.mockClear();
		answers['/page/copy/create'] = 'internal_error';
		await duplicateRow(view, testing, 't1');
		await testing.waitFor(() => expect(said()).toEqual(['Could not duplicate the page.']));

		// The parent trashed by another member meanwhile: the page is gone, and the tree is asked again.
		toastStub.mockClear();
		answers['/page/create'] = 'page_trashed';
		const trees = callsFor('/api/pages/tree').length;
		await testing.fireEvent.click(testing.getByRole(rowById(view, 't2'), 'button', { name: 'Add a page inside' }));
		await testing.waitFor(() => expect(said()).toEqual(['The page is no longer there.']));
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThan(trees));

		// The trash toast's Undo refused.
		toastStub.mockClear();
		answers['/page/restore'] = 'internal_error';
		const { menuState } = await import('#lib/ui/menu-state.svelte');
		await testing.fireEvent.click(testing.getByRole(rowById(view, 't2'), 'button', { name: 'Page menu' }));
		const trash = menuState.entries[menuState.entries.length - 1];
		if (trash === undefined || !isRow(trash)) throw new Error('the last entry is no row');
		trash.action?.();
		await testing.waitFor(() => expect(toastStub).toHaveBeenCalledTimes(1));
		const undo = (toastStub.mock.calls[0] as unknown as [string, { action: { run: () => void } }])[1];
		undo.action.run();
		await testing.waitFor(() => expect(said().at(-1)).toBe('Could not restore the page'));
	});

	it('an ended session refusing a create adds no toast: the session gate answers it', async () => {
		// Mutation: `unauthorized` told as *Could not create the page.* on top of the gate's own banner or
		// redirect — two answers to one ended session.
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE });
			if (path.endsWith('/page/create')) return envelope({ errors: [{ code: 'unauthorized', message: 'no' }] });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		await testing.fireEvent.click(testing.getByRole(view.container, 'button', { name: 'New page' }));
		await testing.waitFor(() => expect(callsFor('/page/create')).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(toastStub).not.toHaveBeenCalled();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('the page menu closes when its page leaves the tree', async () => {
		// Mutation: the effect gone — the menu of a page another member trashed stays open and its
		// entries act on a page that is gone; or an effect that closes on any refetch — every refresh
		// would kill an open menu whose page still stands.
		const { view, client, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const { menuState } = await import('#lib/ui/menu-state.svelte');
		const { api } = await import('#lib/api');
		const refetch = async (): Promise<void> => {
			const before = callsFor('/api/pages/tree').length;
			await client.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
			await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThan(before));
			await new Promise((resolve) => setTimeout(resolve, 50)); // let the refetched rows settle
		};

		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't2'), 'button', { name: 'Page menu' })
		);
		const closesAtOpen = menuState.closes;

		// Another member trashes t2: the next answer has no t2, and the open menu goes with its row.
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.filter((one) => one.id !== 't2') });
			throw new Error(`unexpected wire call: ${path}`);
		});
		await refetch();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1']));
		await testing.waitFor(() => expect(menuState.closes).toBe(closesAtOpen + 1));

		// A refetch while the menu's own page stands closes nothing.
		await testing.fireEvent.click(
			testing.getByRole(rowById(view, 't1'), 'button', { name: 'Page menu' })
		);
		const closesForT1 = menuState.closes;
		await refetch();
		expect(menuState.closes).toBe(closesForT1);
	});

	it('the row’s ⋯ says it is expanded while its menu is open', async () => {
		// Mutation: `menuRowId` ignoring `menuState.open` — the `⋯` keeps saying expanded after the
		// menu closed; ignoring the anchor — every row’s `⋯` says expanded while one menu stands; or
		// the attribute never following `menuRowId` at all.
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		// jsdom mounts no host — the same module copy PageTree reads reports the open state directly.
		const { menuState, menuOpenChanged } = await import('#lib/ui/menu-state.svelte');
		const openerOf = (id: string): HTMLElement =>
			testing.getByRole(rowById(view, id), 'button', { name: 'Page menu' });

		await testing.fireEvent.click(openerOf('t1'));
		expect(menuState.anchor).toBe(openerOf('t1'));
		menuOpenChanged(true); // the host would say it so
		await testing.waitFor(() => {
			expect(openerOf('t1').getAttribute('aria-expanded')).toBe('true');
			expect(openerOf('t2').getAttribute('aria-expanded')).toBe('false');
		});

		menuOpenChanged(false); // the menu closed — no row claims an open menu now
		await testing.waitFor(() => {
			expect(openerOf('t1').getAttribute('aria-expanded')).toBe('false');
			expect(openerOf('t2').getAttribute('aria-expanded')).toBe('false');
		});
	});

	it('trashing an ancestor of the open page ends at home', async () => {
		// Mutation: the trashed page’s subtree is consulted wrongly — trashing `t1` while `g1` is open
		// leaves the editor on a page the tree just swallowed — or the delete call names the wrong id,
		// or no delete happens at all. The row's own trash button is gone: the way in is the `⋯` menu.
		const state = await appPage();
		state.params = { id: 'g1' };
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(rowIds(view)).toContain('g1'));

		const { menuState } = await import('#lib/ui/menu-state.svelte');
		await testing.fireEvent.click(testing.getByRole(rowById(view, 't1'), 'button', { name: 'Page menu' }));
		const trash = menuState.entries[menuState.entries.length - 1];
		if (trash === undefined || !isRow(trash)) throw new Error('the last entry is no row');
		trash.action?.();

		await testing.waitFor(() => expect(bodiesFor('/page/delete')).toEqual([{ id: 't1' }]));
		await testing.waitFor(() => expect(gotoStub).toHaveBeenCalledWith('/'));
	});

	it('trashing another page leaves the open page where it is', async () => {
		// Mutation: every trash click navigates home, even one about a page unrelated to the open one —
		// reading a page while tidying the tree would throw you out. The row's own trash button is
		// gone: the way in is the `⋯` menu.
		const state = await appPage();
		state.params = { id: 't2' };
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));

		const { menuState } = await import('#lib/ui/menu-state.svelte');
		await testing.fireEvent.click(testing.getByRole(rowById(view, 't1'), 'button', { name: 'Page menu' }));
		const trash = menuState.entries[menuState.entries.length - 1];
		if (trash === undefined || !isRow(trash)) throw new Error('the last entry is no row');
		trash.action?.();

		await testing.waitFor(() => expect(bodiesFor('/page/delete')).toEqual([{ id: 't1' }]));
		// The refetch the invalidation asked for proves the mutation ran its whole course; no navigation
		// happened on that path.
		await testing.waitFor(() => expect(callsFor('/api/pages/tree').length).toBeGreaterThanOrEqual(2));
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('shows the open page’s title as typed, and the server’s everywhere else', async () => {
		// Mutation: the row ignores `openTitle` and the typed title arrives only when the server’s copy
		// does; the check forgets the id and every row prints the open page’s live title; or the row
		// reads `openTitle` once, outside a tracking context — retyping never reaches the sidebar.
		const collab = await import('#lib/collab/open-title.svelte');
		collab.openTitle.id = 't1';
		collab.openTitle.title = 'Typed heading';
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(titlesOf(view)).toEqual(['Typed heading', 'Top two']));

		collab.openTitle.title = 'Retyped';
		await testing.waitFor(() => expect(titlesOf(view)).toEqual(['Retyped', 'Top two']));

		// A fresh module set, with the claim standing on a page that is not in the tree at all.
		testing.cleanup();
		cleanupCurrent = null;
		vi.resetModules();
		const fresh = await import('#lib/collab/open-title.svelte');
		fresh.openTitle.id = 'someone-else';
		fresh.openTitle.title = 'Ghost';
		const second = await mountTree();
		await second.testing.waitFor(() => expect(titlesOf(second.view)).toEqual(['Top one', 'Top two']));
	});

	it('says the quiet line under the head when no page stands', async () => {
		// Mutation: with no pages the tree renders nothing at all — not even the head — or the empty
		// line vanishes now that a tree can stand above it.
		fetchStub.mockImplementation(async () => envelope({ data: [] }));
		const { view, testing } = await mountTree();

		await testing.waitFor(() => expect(view.container.querySelector('.side-empty')?.textContent).toBe('No pages yet'));
		expect(view.container.textContent).toContain('Pages');
	});

	it('the row menu favours the page: *Add to favorites* outside the list, *Remove from favorites* in it', async () => {
		// Mutation: the row's label and icon read off the wrong side (a favourite offered *Add*, an
		// unmarked one *Remove*); the entry standing before *Move to…* instead of after it; the row
		// enabled with the answer still on its way (a click that names a state the list never answered);
		// the `set` sent with the state it already holds (`favorite: true` for a removal).
		FAVS = [wire('t2')];
		const { view, testing } = await mountTree();
		await testing.waitFor(() => expect(rowIds(view)).toEqual(['t1', 't2']));
		const { menuState } = await import('#lib/ui/menu-state.svelte');

		const favEntry = async (id: string, label: string) => {
			await testing.fireEvent.click(
				testing.getByRole(rowById(view, id), 'button', { name: 'Page menu' })
			);
			const entry = menuState.entries.find((one) => isRow(one) && one.label === label);
			if (entry === undefined || !isRow(entry)) throw new Error(`no ${label} entry`);
			return entry;
		};

		// t1 is no favourite: the menu offers *Add to favorites*, and taking it marks the page.
		const add = await favEntry('t1', 'Add to favorites');
		expect(add.disabled).toBe(false);
		add.action?.();
		await testing.waitFor(() => expect(bodiesFor('/page/favorite/set')).toEqual([{ page_id: 't1', favorite: true }]));

		// t2 is one: the menu offers *Remove from favorites*, and taking it unmarks it.
		const remove = await favEntry('t2', 'Remove from favorites');
		remove.action?.();
		await testing.waitFor(() =>
			expect(bodiesFor('/page/favorite/set')).toEqual([
				{ page_id: 't1', favorite: true },
				{ page_id: 't2', favorite: false }
			])
		);
	});
});
