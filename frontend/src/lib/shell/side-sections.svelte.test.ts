/**
 * The jsdom project (see `vitest.config.ts`): the sidebar sections' settings in this browser. The store is
 * read once, when its module loads, so each test seeds `localStorage` first and imports the module afresh
 * under a clean registry. Every test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'titus:side-secs';

// The menu's icons are values the store hands on, never drawn here; the whole icon set is a heavy load for
// each fresh import of the module.
vi.mock('@lucide/svelte', () => ({ ArrowDown: {}, ArrowUp: {}, ArrowUpDown: {}, EyeOff: {}, List: {} }));

/** The store as a fresh load of its module reads it from the storage as it stands now. */
async function load(): Promise<typeof import('./side-sections.svelte')> {
	vi.resetModules();
	return import('./side-sections.svelte');
}

describe('the sidebar sections’ settings', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('with nothing stored every section shows, in the default order, with the default counts', async () => {
		// Mutation: a default order other than Favorites, Recent, Pages; a section hidden by default;
		// Recent's 5 or Pages' "all" changed; the Pages sort starting at *Recently edited*.
		const { sideSections, SHOW_DEFAULT } = await load();
		expect(sideSections.order).toEqual(['favorites', 'recent', 'pages']);
		expect(['favorites', 'recent', 'pages'].map((key) => sideSections.hidden(key as 'pages'))).toEqual([
			false,
			false,
			false
		]);
		expect(SHOW_DEFAULT).toEqual({ favorites: 0, recent: 5, pages: 0 });
		expect(sideSections.show('recent')).toBe(5);
		expect(sideSections.show('pages')).toBe(0);
		expect(sideSections.pagesSort).toBe('manual');
	});

	it('a value that does not parse, or parts that are not what they should be, read as the defaults', async () => {
		// Mutation: a `JSON.parse` failure thrown out of the load; an order taken as stored with an unknown
		// or repeated key, or with a missing key left out; `hide` read by truthiness ('yes' hides); a show
		// count off the choices or not a number kept; any sort but 'edited' read as 'edited'.
		localStorage.setItem(KEY, '{not json');
		const broken = await load();
		expect(broken.sideSections.order).toEqual(['favorites', 'recent', 'pages']);
		expect(broken.sideSections.show('recent')).toBe(5);

		localStorage.setItem(
			KEY,
			JSON.stringify({
				order: ['pages', 'bogus', 'pages', 7],
				hide: { recent: 'yes', favorites: true },
				show: { recent: 7, pages: '10', favorites: 15 },
				sort: { pages: 'alphabet' }
			})
		);
		const odd = await load();
		expect(odd.sideSections.order).toEqual(['pages', 'favorites', 'recent']);
		expect(odd.sideSections.hidden('recent')).toBe(false);
		expect(odd.sideSections.hidden('favorites')).toBe(true);
		expect(odd.sideSections.show('recent')).toBe(5);
		expect(odd.sideSections.show('pages')).toBe(0);
		expect(odd.sideSections.show('favorites')).toBe(15);
		expect(odd.sideSections.pagesSort).toBe('manual');

		localStorage.setItem(KEY, JSON.stringify(['favorites']));
		const array = await load();
		expect(array.sideSections.order).toEqual(['favorites', 'recent', 'pages']);
	});

	it('only what differs from the defaults is written, and all defaults remove the key', async () => {
		// Mutation: the defaults written beside the changes (`show.recent: 5`, `hide.pages: false`, the
		// default order); a value set back to its default kept in the stored text; the key left holding
		// `{}` once everything is back to the defaults.
		const { sideSections } = await load();
		sideSections.setShow('pages', 10);
		sideSections.setHidden('recent', true);
		sideSections.setPagesSort('edited');
		expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({
			hide: { recent: true },
			show: { pages: 10 },
			sort: { pages: 'edited' }
		});
		sideSections.setShow('pages', 0);
		sideSections.setHidden('recent', false);
		expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({ sort: { pages: 'edited' } });
		sideSections.setPagesSort('manual');
		expect(localStorage.getItem(KEY)).toBeNull();

		sideSections.move('favorites', 1, ['favorites', 'recent', 'pages']);
		expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({ order: ['recent', 'favorites', 'pages'] });
		sideSections.move('favorites', -1, ['recent', 'favorites', 'pages']);
		expect(localStorage.getItem(KEY)).toBeNull();
	});

	it('move steps among the shown sections only, past a hidden one, and not off either end', async () => {
		// Mutation: `move` stepping through the stored order (Favorites would land after the hidden
		// Recent, before Pages) rather than among `shownKeys`; the key placed before its neighbour going
		// down; a move off the end of the shown list reordering anything.
		const { sideSections } = await load();
		sideSections.setHidden('recent', true);
		sideSections.move('favorites', 1, ['favorites', 'pages']);
		expect(sideSections.order).toEqual(['recent', 'pages', 'favorites']);
		sideSections.move('favorites', 1, ['pages', 'favorites']);
		expect(sideSections.order).toEqual(['recent', 'pages', 'favorites']);
		sideSections.move('favorites', -1, ['pages', 'favorites']);
		expect(sideSections.order).toEqual(['recent', 'favorites', 'pages']);
		sideSections.move('pages', -1, ['favorites', 'pages']);
		expect(sideSections.order).toEqual(['recent', 'pages', 'favorites']);
	});

	it('a storage that throws keeps the settings for this tab', async () => {
		// Mutation: the read's or the write's throw left to escape (the sidebar breaks), or a refused
		// write dropping the change from memory as well.
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('denied');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('denied');
		});
		vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
			throw new Error('denied');
		});
		const { sideSections } = await load();
		expect(sideSections.order).toEqual(['favorites', 'recent', 'pages']);
		sideSections.setShow('recent', 20);
		sideSections.setHidden('pages', true);
		expect(sideSections.show('recent')).toBe(20);
		expect(sideSections.hidden('pages')).toBe(true);
		sideSections.setHidden('pages', false);
		expect(sideSections.hidden('pages')).toBe(false);
	});
});
