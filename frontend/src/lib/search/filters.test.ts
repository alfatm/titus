/**
 * The filter bar's pure core: the search input the controls make, whether the bar differs from
 * its rest, and which date a row shows. The expected moments are built with the same local `Date`
 * constructors the code uses, so whatever `TZ` the run carries, both sides agree. Each test names
 * in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { SearchFilters } from './filters';
import { filtersSet, NO_FILTERS, searchInput, shownMoment } from './filters';

/** A fixed local afternoon to stand at "now". */
const NOW = new Date(2026, 11, 18, 13, 45, 30);
/** One whole day, as the ranges count them. */
const DAY_MS = 86_400_000;

/** The bar at rest with these controls moved. */
const moved = (over: Partial<SearchFilters>): SearchFilters => ({ ...NO_FILTERS, ...over });

describe('searchInput', () => {
	it("takes the query's tags out of its words: worn ones as `tags`, `-#` ones as `without_tags`, each tag once", () => {
		// Mutation caught: the tokens left among the words (the server would look for `#work` in the text); `-#` read as
		// a tag to wear; one tag sent twice in two cases; a `#` with no name sent as a tag; empty lists sent.
		expect(searchInput('#Work plan -#done #work #"two words" #', NO_FILTERS, NOW)).toEqual({
			query: 'plan',
			limit: 50,
			tags: ['Work', 'two words'],
			without_tags: ['done']
		});
		expect(searchInput('# plan', NO_FILTERS, NOW)).toEqual({ query: 'plan', limit: 50 });
	});

	it('sends more than ten tags of a kind as they are, for the server to refuse by name', () => {
		// Mutation caught: the eleventh tag dropped in the browser, the search then narrowed by ten tags without a word.
		const many = Array.from({ length: 11 }, (_one, i) => `#t${i}`).join(' ');
		expect(searchInput(many, NO_FILTERS, NOW).tags).toHaveLength(11);
	});

	it('sends only the trimmed query and the limit while every control rests', () => {
		// Mutation caught: the defaults sent — a `titles_only: false`, a `sort: 'relevance'`, an
		// empty `since` — fields the server would read as filters nobody set.
		expect(searchInput('  x ', NO_FILTERS, NOW)).toEqual({ query: 'x', limit: 50 });
	});

	it('opens *Today* at the local midnight and *Last N days* N whole days back, naming the field only for *created*', () => {
		// Mutation caught: a UTC midnight instead of the member's own (the window starts hours
		// off); `date_field` sent always, saying what the server already assumes.
		expect(searchInput('x', moved({ range: 'today' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			since: new Date(2026, 11, 18).toISOString()
		});
		expect(searchInput('x', moved({ range: '7' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			since: new Date(NOW.getTime() - 7 * DAY_MS).toISOString()
		});
		expect(searchInput('x', moved({ range: '30', field: 'created' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			date_field: 'created',
			since: new Date(NOW.getTime() - 30 * DAY_MS).toISOString()
		});
	});

	it('holds a *Custom* window from the first day to after the last, and lets either end stand free', () => {
		// Mutation caught: `until` at the last day's own midnight — that whole day lost; an empty
		// field sent as a bound anyway.
		expect(searchInput('x', moved({ range: 'custom', from: '2026-12-01', to: '2026-12-03' }), NOW)).toEqual(
			{
				query: 'x',
				limit: 50,
				since: new Date(2026, 11, 1).toISOString(),
				until: new Date(2026, 11, 4).toISOString()
			}
		);
		expect(searchInput('x', moved({ range: 'custom', from: '2026-12-01' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			since: new Date(2026, 11, 1).toISOString()
		});
		expect(searchInput('x', moved({ range: 'custom', to: '2026-12-03' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			until: new Date(2026, 11, 4).toISOString()
		});
	});

	it('sends *Title only* and a sort, and nothing else for the other controls', () => {
		// Mutation caught: the scope read backwards — `titles` searching the text too; the sort
		// dropped, leaving the server ordering by *Best match*.
		expect(searchInput('x', moved({ scope: 'titles' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			titles_only: true
		});
		expect(searchInput('x', moved({ sort: 'title' }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			sort: 'title'
		});
	});

	it('sends reverse only for a sort that has a direction', () => {
		// Mutation caught: the default sent — a `reverse: false` on every search, a field the
		// server reads as nobody moved anything; relevance sent reversed — a direction it has none
		// of; `reverse` left out of `filtersSet`, so a reversed listing still shows Recent.
		expect(searchInput('x', moved({ sort: 'title', reverse: true }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			sort: 'title',
			reverse: true
		});
		expect(searchInput('x', moved({ sort: 'relevance', reverse: true }), NOW)).toEqual({
			query: 'x',
			limit: 50
		});
		expect(searchInput('x', moved({ sort: 'edited', reverse: false }), NOW)).toEqual({
			query: 'x',
			limit: 50,
			sort: 'edited'
		});
		expect(filtersSet(moved({ reverse: true }))).toBe(true);
	});
});

describe('filtersSet', () => {
	it('says no for the bar at rest and yes when any one control differs', () => {
		// Mutation caught: one control left out of the reading — with only it moved the empty
		// query still shows Recent, a list the server's window never filtered.
		expect(filtersSet(NO_FILTERS)).toBe(false);
		expect(filtersSet(moved({ scope: 'titles' }))).toBe(true);
		expect(filtersSet(moved({ field: 'created' }))).toBe(true);
		expect(filtersSet(moved({ range: 'today' }))).toBe(true);
		expect(filtersSet(moved({ from: '2026-12-01' }))).toBe(true);
		expect(filtersSet(moved({ to: '2026-12-03' }))).toBe(true);
		expect(filtersSet(moved({ sort: 'edited' }))).toBe(true);
	});
});

describe('shownMoment', () => {
	it('follows the date sorts, else the window\'s field, and shows no date at rest', () => {
		// Mutation caught: answering `edited` for every dated case — a *created* sort or window
		// then shows the row a moment it was never changed at.
		expect(shownMoment(moved({ sort: 'edited' }))).toBe('edited');
		expect(shownMoment(moved({ sort: 'created' }))).toBe('created');
		expect(shownMoment(moved({ range: '7', field: 'created' }))).toBe('created');
		expect(shownMoment(moved({ range: 'today' }))).toBe('edited');
		expect(shownMoment(NO_FILTERS)).toBeNull();
	});
});
