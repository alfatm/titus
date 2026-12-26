import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { openTitle } from '#lib/collab/open-title.svelte';
import QueryClientWrapper, { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { closeSearch, searchDialog } from '#lib/search/search-dialog.svelte';
import { menuState } from '#lib/ui/menu-state.svelte';
import Shell from './Shell.svelte';
import { registerNewPage } from './new-page';
import { offerPageMenu } from './page-menu.svelte';
import { showLockBadge } from './page-lock.svelte';
import { sidebar } from './sidebar.svelte';
import { panelShown } from './row-panel.svelte';
import { FakeSocket } from '#lib/test-support/fake-room';
import { theme } from '#lib/theme/theme.svelte';

// `goto` stands in as a spy: what these tests pin is *when* the shell navigates and where.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub, beforeNavigate: () => {} }));

// The star's wire: the real `RpcClient` over a stand-in `fetch`, the way `page-tree.svelte.test.ts`
// stubs its own, and `$app/state`'s `page` as a Svelte proxy a test can move — the shell reads
// `page.params.id` for the star's page.
const fetchStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});
vi.mock('$app/state', () => {
	const holder: { current: { params: Record<string, string | undefined> } } = { current: { params: {} } };
	return {
		page: {
			get params(): Record<string, string | undefined> {
				return holder.current.params;
			},
			/** The open page's address, as the route would have it; `row` stands for the side panel's query. */
			get url(): URL {
				const { id, row } = holder.current.params;
				return new URL(`https://test.example/p/${id ?? ''}${row === undefined ? '' : `?row=${row}`}`);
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

/** The stubbed `$app/state`, the very copy the components of the current module set read. */
async function appPage(): Promise<{ params: Record<string, string | undefined> }> {
	const state = (await import('$app/state')) as unknown as {
		live(): Promise<{ params: Record<string, string | undefined> }>;
	};
	return state.live();
}

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** The shell with nothing in its main area: the routes that fill it are not the point here. */
const noContent = createRawSnippet(() => ({ render: () => '<div class="no-content"></div>' }));

/** A row of the tree answer; only `id` and `parent_id` matter to the parent lookup. */
function treePage(id: string, parentId: string | null): Page {
	return {
		id,
		parent_id: parentId,
		position: `pos-${id}`,
		template: false,
		database: false,
		title: id,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** offidia's global keys: `Ctrl` is the modifier a test presses; the letter or symbol rides with it. */
function pressCombo(combo: KeyboardEventInit): void {
	const event = new KeyboardEvent('keydown', { ...combo, ctrlKey: true, cancelable: true });
	window.dispatchEvent(event);
}

describe('Shell shortcuts', () => {
	beforeEach(() => {
		localStorage.clear();
		delete document.documentElement.dataset.theme;
		if (!sidebar.open) sidebar.toggle();
		theme.set('light');
		localStorage.clear();
	});

	afterEach(() => {
		cleanup();
		openTitle.id = null;
		gotoStub.mockClear();
	});

	it('Ctrl+\\ hides the sidebar, and shows it again', async () => {
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(sidebar.open).toBe(true);
		expect(container.querySelector('.sidebar')?.classList.contains('hidden')).toBe(false);

		pressCombo({ key: '\\', code: 'Backslash' });
		await tick();

		expect(sidebar.open).toBe(false);
		expect(container.querySelector('.sidebar')?.classList.contains('hidden')).toBe(true);
		expect(localStorage.getItem('titus:sidebar')).toBe('false');

		pressCombo({ key: '\\', code: 'Backslash' });
		await tick();

		expect(sidebar.open).toBe(true);
		expect(container.querySelector('.sidebar')?.classList.contains('hidden')).toBe(false);
	});

	it('Ctrl+Alt+L switches the theme too, but not when the key types a letter of its own', async () => {
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		pressCombo({ key: 'ł', code: 'KeyL', altKey: true });
		await tick();
		expect(theme.current).toBe('light');

		pressCombo({ key: 'l', code: 'KeyL', altKey: true });
		await tick();
		expect(theme.current).toBe('dark');
	});

	it('Ctrl+L alone is the browser\'s, not a shortcut here', async () => {
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		pressCombo({ key: 'l', code: 'KeyL' });
		await tick();
		expect(theme.current).toBe('light');
	});

	it('Ctrl+Shift+L switches the theme', async () => {
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(theme.current).toBe('light');

		pressCombo({ key: 'L', code: 'KeyL', shiftKey: true });
		await tick();

		expect(theme.current).toBe('dark');
		expect(document.documentElement.dataset.theme).toBe('dark');
		expect(localStorage.getItem('titus:theme')).toBe('dark');
	});

	it('Ctrl+P opens the search dialog, and the browser\'s print stays closed', () => {
		// Mutation caught: the shortcut not wired into the shell's keydown (Ctrl+P prints instead of
		// searching); the dialog opening without preventing the print it would otherwise open.
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		const event = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, cancelable: true });
		window.dispatchEvent(event);

		expect(searchDialog.open).toBe(true);
		expect(event.defaultPrevented).toBe(true);
		closeSearch();
	});

	it('Ctrl+[ goes back and Ctrl+] goes forward in the visit history', () => {
		// Mutation caught: the two swapped (Ctrl+[ walking forward); the key not prevented, so the
		// browser fires its own binding on top.
		const backSpy = vi.spyOn(history, 'back').mockImplementation(() => {});
		const forwardSpy = vi.spyOn(history, 'forward').mockImplementation(() => {});
		try {
			render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

			const back = new KeyboardEvent('keydown', {
				key: '[',
				code: 'BracketLeft',
				ctrlKey: true,
				cancelable: true
			});
			window.dispatchEvent(back);
			expect(backSpy).toHaveBeenCalledTimes(1);
			expect(back.defaultPrevented).toBe(true);

			const forward = new KeyboardEvent('keydown', {
				key: ']',
				code: 'BracketRight',
				ctrlKey: true,
				cancelable: true
			});
			window.dispatchEvent(forward);
			expect(forwardSpy).toHaveBeenCalledTimes(1);
			expect(forward.defaultPrevented).toBe(true);
		} finally {
			backSpy.mockRestore();
			forwardSpy.mockRestore();
		}
	});

	it('Ctrl+Shift+U opens the open page\'s parent, and a top-level page leaves the key alone', () => {
		// Mutation caught: a top-level page going to `/p/null` (the parentless read as a string), or
		// the key taken (prevented) even when no parent is known.
		// The tree is fed through the cache the shell is mounted with — the answer the sidebar's own
		// query holds; the shell only reads it.
		const client = testQueryClient();
		client.setQueryData(api.pagesservice.tree.queryKey(), [
			treePage('top', null),
			treePage('kid', 'top')
		]);
		render(Shell, { props: { children: noContent } }, {
			wrapper: QueryClientWrapper,
			wrapperProps: { client }
		});

		openTitle.id = 'kid';
		const kid = new KeyboardEvent('keydown', {
			key: 'U',
			code: 'KeyU',
			ctrlKey: true,
			shiftKey: true,
			cancelable: true
		});
		window.dispatchEvent(kid);
		expect(gotoStub).toHaveBeenCalledTimes(1);
		expect(gotoStub).toHaveBeenCalledWith('/p/top');
		expect(kid.defaultPrevented).toBe(true);

		gotoStub.mockClear();
		openTitle.id = 'top'; // the very page is top-level: no parent, nothing happens
		const top = new KeyboardEvent('keydown', {
			key: 'U',
			code: 'KeyU',
			ctrlKey: true,
			shiftKey: true,
			cancelable: true
		});
		window.dispatchEvent(top);
		expect(gotoStub).not.toHaveBeenCalled();
		expect(top.defaultPrevented).toBe(false);
	});

	it('Ctrl+Shift+U, Ctrl+Shift+/ and Ctrl+Shift+L pressed mid-composition commit it first, as the other global keys do', () => {
		// Mutation caught: any of the keys acting without `commitComposition` — the IME's open text stays
		// uncommitted in the editable while the page moves away, the help opens over it or the theme flips.
		const client = testQueryClient();
		client.setQueryData(api.pagesservice.tree.queryKey(), [treePage('top', null), treePage('kid', 'top')]);
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper, wrapperProps: { client } });
		openTitle.id = 'kid';
		const editable = document.createElement('div');
		editable.contentEditable = 'true';
		editable.tabIndex = 0;
		Object.defineProperty(editable, 'isContentEditable', { value: true }); // jsdom does not compute it
		document.body.append(editable);
		const composeAndPress = (init: KeyboardEventInit): void => {
			editable.focus();
			expect(document.activeElement).toBe(editable);
			editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
			editable.dispatchEvent(
				new KeyboardEvent('keydown', { ...init, ctrlKey: true, shiftKey: true, isComposing: true, bubbles: true, cancelable: true })
			);
		};
		try {
			composeAndPress({ key: '?', code: 'Slash' });
			expect(document.activeElement).not.toBe(editable);
			composeAndPress({ key: '?', code: 'Slash' }); // the help closes again
			expect(document.activeElement).not.toBe(editable);
			composeAndPress({ key: 'U', code: 'KeyU' });
			expect(gotoStub).toHaveBeenCalledWith('/p/top');
			expect(document.activeElement).not.toBe(editable);
			composeAndPress({ key: 'L', code: 'KeyL' });
			expect(document.activeElement).not.toBe(editable);
		} finally {
			editable.remove();
		}
	});

	it('Ctrl+Alt+N starts the tree\'s new page; an AltGr letter on the same key types', async () => {
		// Mutation caught: the key unhandled; the AltGr text (Polish `ń`) eaten as a chord.
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		const make = vi.fn();
		const release = registerNewPage(make);
		try {
			const chord = new KeyboardEvent('keydown', {
				key: 'n',
				code: 'KeyN',
				ctrlKey: true,
				altKey: true,
				cancelable: true
			});
			window.dispatchEvent(chord);
			expect(make).toHaveBeenCalledTimes(1);
			expect(chord.defaultPrevented).toBe(true);

			const typed = new KeyboardEvent('keydown', {
				key: 'ń',
				code: 'KeyN',
				ctrlKey: true,
				altKey: true,
				cancelable: true
			});
			window.dispatchEvent(typed);
			expect(make).toHaveBeenCalledTimes(1);
			expect(typed.defaultPrevented).toBe(false);
		} finally {
			release();
		}
	});

	it('Ctrl+Alt+N on a narrow window puts the sidebar away, so the new page is in sight', async () => {
		// Mutation caught: the `sidebar.narrow` close dropped (on a phone-wide window the sidebar stays over the
		// page just made, its title field hidden under it).
		const wide = window.innerWidth;
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
		window.dispatchEvent(new Event('resize'));
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		const make = vi.fn();
		const release = registerNewPage(make);
		try {
			expect(sidebar.narrow).toBe(true);
			sidebar.setOpen(true);
			expect(sidebar.open).toBe(true);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true, cancelable: true }));
			expect(make).toHaveBeenCalledTimes(1);
			expect(sidebar.open).toBe(false);
		} finally {
			release();
			Object.defineProperty(window, 'innerWidth', { configurable: true, value: wide });
			window.dispatchEvent(new Event('resize'));
		}
	});

	it('Ctrl+Alt+Shift+N opens the window 32px down and right of this one, at the address without its block', async () => {
		// Mutation caught: `left` / `top` left at the screen's corner or set to this window's own place (the new
		// window covers this one exactly); the block's hash kept in the address (the new window jumps to a
		// block the member did not ask for).
		const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const screenX = Object.getOwnPropertyDescriptor(window, 'screenX');
		const screenY = Object.getOwnPropertyDescriptor(window, 'screenY');
		Object.defineProperty(window, 'screenX', { configurable: true, value: 100 });
		Object.defineProperty(window, 'screenY', { configurable: true, value: 50 });
		location.hash = '#block-1';
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		try {
			window.dispatchEvent(new KeyboardEvent('keydown', {
				key: 'N', code: 'KeyN', ctrlKey: true, altKey: true, shiftKey: true, cancelable: true
			}));
			expect(openSpy).toHaveBeenCalledTimes(1);
			const [url, , features] = openSpy.mock.calls[0];
			expect(String(url)).not.toContain('#');
			expect(url).toBe(`${location.origin}${location.pathname}`);
			const parts = String(features).split(',');
			expect(parts).toContain('left=132');
			expect(parts).toContain('top=82');
		} finally {
			openSpy.mockRestore();
			Reflect.deleteProperty(window, 'screenX');
			Reflect.deleteProperty(window, 'screenY');
			if (screenX !== undefined) Object.defineProperty(window, 'screenX', screenX);
			if (screenY !== undefined) Object.defineProperty(window, 'screenY', screenY);
			location.hash = '';
		}
	});

	it('Ctrl+Alt+Shift+N opens this page in a new window the size of this one', async () => {
		// Mutation caught: a new page made instead of a window; a tab instead of a window (no `popup`).
		const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		const make = vi.fn();
		const release = registerNewPage(make);
		try {
			const chord = new KeyboardEvent('keydown', {
				key: 'N',
				code: 'KeyN',
				ctrlKey: true,
				altKey: true,
				shiftKey: true,
				cancelable: true
			});
			window.dispatchEvent(chord);
			expect(openSpy).toHaveBeenCalledTimes(1);
			const [url, target, features] = openSpy.mock.calls[0];
			expect(url).toBe(`${location.origin}${location.pathname}`);
			expect(target).toBe('_blank');
			const parts = String(features).split(',');
			expect(parts).toContain('noopener');
			expect(parts).toContain('popup');
			expect(parts).toContain(`width=${window.innerWidth}`);
			expect(parts).toContain(`height=${window.innerHeight}`);
			expect(chord.defaultPrevented).toBe(true);
			expect(make).not.toHaveBeenCalled();
		} finally {
			release();
			openSpy.mockRestore();
		}
	});
});

describe('Shell hosts', () => {
	afterEach(() => {
		cleanup();
	});

	it('holds the app\'s toast region', () => {
		// Mutation caught: the toast host imported but not rendered — every toast (Copy link, the
		// trash's Undo) would be queued and never seen. (jsdom cannot run the SDK's toast motion, so
		// the region standing is what is pinned here; the toast itself is ToastHost's browser test.)
		render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(document.querySelector('.toast-region')).not.toBeNull();
	});

	it('shows ⋯ only while a page offers entries, and builds them at the click', async () => {
		// Mutation caught: the entries built at offer time (they would read the page as it stood then,
		// not as it is at the click); the button shown without an offer.
		// jsdom has no `scrollIntoView`, which the SDK's popup calls when it focuses the first row of the
		// menu the shell's own MenuHost opens here.
		Element.prototype.scrollIntoView = () => {};
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(container.querySelector('[data-page-more]')).toBeNull();

		const builder = vi.fn(() => [{ label: 'Version history' }]);
		const release = offerPageMenu(builder, 20);
		try {
			await tick();
			const more = container.querySelector<HTMLElement>('[data-page-more]');
			expect(more).not.toBeNull();
			expect(more?.getAttribute('aria-label')).toBe('More');
			expect(builder).not.toHaveBeenCalled();

			more?.click();
			await tick();
			expect(builder).toHaveBeenCalledTimes(1);
			expect(menuState.entries).toEqual([{ label: 'Version history' }]);
			expect(menuState.anchor).toBe(more);
		} finally {
			// The test's own cleanup: no other test may see the offer.
			release();
			await tick();
		}
		expect(container.querySelector('[data-page-more]')).toBeNull();
	});
});

describe('Shell topbar star', () => {
	beforeEach(() => {
		// jsdom has no `getAnimations`, which the SDK's toast motion calls when a toast binds — and the
		// star's click fires the app's one toast (the motion itself is ToastHost's browser test's).
		Element.prototype.getAnimations = () => [];
	});

	afterEach(() => {
		cleanup();
		gotoStub.mockClear();
	});

	it('on `/p/<id>` the star shows pressed for a favourite, and a click sends `set` with `favorite: false`', async () => {
		// Mutation: the star standing while no page is open (a favourite of no page to name); the pressed
		// state read off the wrong side (an unfavourited page's star saying `aria-pressed="true"` and its
		// click unmarking what was never marked); the fill missing on the marked star; the click sending
		// `favorite: true` (a favourite marked again, the star never going away).
		const state = await appPage();
		state.params = { id: 'p1' };
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: [treePage('p1', null), treePage('p2', null)] });
			if (path.endsWith('/page/favorite/set')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });

		const star = await waitFor(() => {
			const found = container.querySelector<HTMLElement>('[data-page-favorite]');
			if (found === null) throw new Error('no star yet');
			return found;
		});
		expect(star.getAttribute('aria-pressed')).toBe('true');
		expect(star.getAttribute('aria-label')).toBe('Remove from favorites');
		expect(star.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');

		await fireEvent.click(star);
		await waitFor(() => {
			const sets = fetchStub.mock.calls.filter(([url]) => String(url).endsWith('/page/favorite/set'));
			expect(sets).toHaveLength(1);
		});
		const [, init] = fetchStub.mock.calls.find(([url]) => String(url).endsWith('/page/favorite/set')) as [
			unknown,
			{ body: string }
		];
		expect(JSON.parse(init.body)).toEqual({ page_id: 'p1', favorite: false });
	});

	it('the star stands disabled until the favourites answer, so a click before it sends nothing', async () => {
		// Mutation: `disabled` dropped from the star (a click before the list answered reads the page as no
		// favourite and marks a page that may already be one, or unmarks nothing).
		const state = await appPage();
		state.params = { id: 'p1' };
		let answer: (() => void) | undefined;
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) {
				await new Promise<void>((resolve) => { answer = resolve; });
				return envelope({ data: [treePage('p1', null)] });
			}
			if (path.endsWith('/page/favorite/set')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		const star = await waitFor(() => {
			const found = container.querySelector<HTMLButtonElement>('[data-page-favorite]');
			if (found === null) throw new Error('no star yet');
			return found;
		});
		await waitFor(() => expect(answer).toBeDefined());
		expect(star.disabled).toBe(true);
		await fireEvent.click(star);
		expect(fetchStub.mock.calls.some(([url]) => String(url).endsWith('/page/favorite/set'))).toBe(false);
		answer?.();
		await waitFor(() => expect(star.disabled).toBe(false));
		expect(star.getAttribute('aria-pressed')).toBe('true');
	});

	it('the lock badge stands left of the star while a page puts it up, its words and click the page\'s', async () => {
		// Mutation: the badge never drawn, drawn right of the star, its click not handed to the page, or "Lock again" not
		// worded once the page was unlocked from it.
		const state = await appPage();
		state.params = { id: 'p1' };
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		expect(container.querySelector('[data-lock-badge]')).toBeNull();
		const click = vi.fn();
		let release = showLockBadge({ relock: false, click });
		try {
			await tick();
			const badge = container.querySelector<HTMLButtonElement>('[data-lock-badge]') as HTMLButtonElement;
			expect(badge.textContent?.trim()).toBe('Locked');
			expect(badge.title).toBe('Click to unlock');
			const star = container.querySelector('[data-page-favorite]') as Element;
			expect(badge.compareDocumentPosition(star) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
			await fireEvent.click(badge);
			expect(click).toHaveBeenCalledTimes(1);
			release();
			release = showLockBadge({ relock: true, click });
			await tick();
			expect(container.querySelector('[data-lock-badge]')?.textContent?.trim()).toBe('Lock again');
		} finally {
			release();
			await tick();
		}
		expect(container.querySelector('[data-lock-badge]')).toBeNull();
	});

	it('with no page open there is no star', async () => {
		// Mutation: the star standing on a route with no page — an empty favourite state to mark, a click
		// naming no page's id (the sidebar's own favourites query fetches all the same; the star is what
		// stands for the open page).
		const state = await appPage();
		state.params = {};
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await waitFor(() => expect(fetchStub.mock.calls.some(([url]) => String(url).endsWith('/api/pages/favorites'))).toBe(true));
		expect(container.querySelector('[data-page-favorite]')).toBeNull();
	});

	it('a template\'s page has no star, once the templates say it is one', async () => {
		// Mutation: the star kept on a template's page (a favourite no list of favourites would ever show).
		const state = await appPage();
		state.params = { id: 't1' };
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/templates')) return envelope({ data: [{ ...treePage('t1', null), template: true }] });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await waitFor(() => expect(fetchStub.mock.calls.some(([url]) => String(url).endsWith('/api/pages/templates'))).toBe(true));
		await waitFor(() => expect(container.querySelector('[data-page-favorite]')).toBeNull());
	});
});

describe('Shell scroll box', () => {
	afterEach(() => {
		cleanup();
	});

	it('opening another page puts the scroll box back at its top', async () => {
		// Mutations caught: the reset missing (a page opened from far down a long one opens half way down);
		// the reset run on the first mount only, or on every change of the route's state, not of the page.
		const state = await appPage();
		state.params = { id: 'a' };
		fetchStub.mockImplementation(async (url: unknown) => {
			const path = String(url);
			if (path.endsWith('/api/pages/favorites')) return envelope({ data: [] });
			if (path.endsWith('/api/pages/inbox')) return envelope({ data: { unread: 0, entries: [] } });
			throw new Error(`unexpected wire call: ${path}`);
		});
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		const scroller = container.querySelector<HTMLElement>('.scroller');
		if (scroller === null) throw new Error('no scroll box');
		// jsdom keeps no scroll position: a setter of the element's own records what the shell writes.
		const spy = vi.fn();
		Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => 300, set: spy });

		state.params = { id: 'b' };
		await tick();
		expect(spy).toHaveBeenCalledWith(0);

		spy.mockClear();
		state.params = { id: 'b' };
		await tick();
		expect(spy).not.toHaveBeenCalled();
	});
});

describe('Shell side panel', () => {
	beforeEach(() => {
		vi.stubGlobal('WebSocket', function FakeWebSocket(): FakeSocket {
			return new FakeSocket();
		} as unknown as typeof WebSocket);
		fetchStub.mockImplementation(async (url: unknown) =>
			envelope({ data: String(url).endsWith('/api/pages/inbox') ? { unread: 0, entries: [] } : [] })
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
		gotoStub.mockClear();
	});

	it('an address naming a row shows the panel beside the page, and closes it when the row leaves the address', async () => {
		// Mutation caught: the row in the address read nowhere (a reload or a copied address loses the panel), the panel
		// standing on after the address dropped its row, or the views not told which row stands there.
		const state = await appPage();
		state.params = { id: 'db', row: 'r1' };
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		expect(container.querySelector('.split [data-row-panel]')).not.toBeNull();
		expect({ ...panelShown }).toEqual({ database: 'db', row: 'r1' });
		state.params = { id: 'db' };
		await tick();
		expect(container.querySelector('[data-row-panel]')).toBeNull();
		expect({ ...panelShown }).toEqual({ database: null, row: null });
	});

	it('a window made narrow keeps the panel it shows', async () => {
		// Mutation caught: the panel taken down by a resize: no guard is asked, so what is typed and not stored goes.
		const state = await appPage();
		state.params = { id: 'db', row: 'r1' };
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		Object.defineProperty(window, 'innerWidth', { value: 700, configurable: true });
		window.dispatchEvent(new Event('resize'));
		await tick();
		expect(container.querySelector('[data-row-panel]')).not.toBeNull();
		expect(gotoStub).not.toHaveBeenCalled();
	});

	it('an address naming a row met in a window with no room for the panel goes to the row\'s page, in its place', async () => {
		// Mutation caught: the panel squeezed into a narrow window, or the row's page pushed as a new step (Back would
		// bounce to the address that sent it there).
		Object.defineProperty(window, 'innerWidth', { value: 700, configurable: true });
		const state = await appPage();
		state.params = { id: 'db', row: 'r1' };
		const { container } = render(Shell, { props: { children: noContent } }, { wrapper: QueryClientWrapper });
		await tick();
		expect(container.querySelector('[data-row-panel]')).toBeNull();
		expect(gotoStub).toHaveBeenCalledWith('/p/r1', { replace: true });
	});
});
