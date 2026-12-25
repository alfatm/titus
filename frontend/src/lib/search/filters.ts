/**
 * The search dialog's filter bar as plain functions — offidia's `st` (search.js:36) and what it
 * does: the controls' state, the search input they make, and which date a row shows. The bar
 * itself is `SearchDialog.svelte`. The member's local days become moments here, so the server
 * needs no time zone (D-018).
 */
import type { PageDateField, PageSearchInput, PageSearchSort } from '#lib/api/generated';
import { SEARCH_LIMIT } from './search';
import { tagNames, tagQuery } from './tag-query';

/** Whether to search titles alone, titles and content, or the open page's blocks in the browser
 * (`page` never reaches the server: `searchInput` is not called for it). */
export type SearchScope = 'all' | 'titles' | 'page';
/** The window of dates to keep, or none. */
export type DateRange = '' | 'today' | '7' | '30' | 'custom';

/** The bar's state (offidia's `st`, less kind and tags): the page to search under, the authors
 *  chosen, and the controls of dates and sort. `from` and `to` are `YYYY-MM-DD` or ''. */
export interface SearchFilters {
	scope: SearchScope;
	/** The page to search under, or null for everywhere. */
	under: string | null;
	/** The members whose pages to keep; empty for anyone's. */
	createdBy: string[];
	field: PageDateField;
	range: DateRange;
	from: string;
	to: string;
	sort: PageSearchSort;
	/** The sort the other way round; meaningless under `relevance`. */
	reverse: boolean;
}

/** The bar at rest: every control at its first option, as every open starts (offidia's fresh `st`). */
export const NO_FILTERS: Readonly<SearchFilters> = {
	scope: 'all',
	under: null,
	createdBy: [],
	field: 'edited',
	range: '',
	from: '',
	to: '',
	sort: 'relevance',
	reverse: false
};

/** Whether any control differs from its default. */
export function filtersSet(filters: SearchFilters): boolean {
	return (
		filters.scope !== NO_FILTERS.scope ||
		filters.under !== NO_FILTERS.under ||
		filters.createdBy.length > 0 ||
		filters.field !== NO_FILTERS.field ||
		filters.range !== NO_FILTERS.range ||
		filters.from !== NO_FILTERS.from ||
		filters.to !== NO_FILTERS.to ||
		filters.sort !== NO_FILTERS.sort ||
		filters.reverse !== NO_FILTERS.reverse
	);
}

/** The day a `YYYY-MM-DD` field names, at its own local midnight; null when the field is empty. */
function day(value: string): Date | null {
	if (value === '') return null;
	return new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
}

/** The window's first moment, or null when it has no lower bound (a *Custom* with no *From*). */
function windowSince(filters: SearchFilters, now: Date): Date | null {
	if (filters.range === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate());
	if (filters.range === '7' || filters.range === '30') {
		// A run of whole days back from `now`, as offidia's `Date.now() - n * 864e5` (search.js:159).
		return new Date(now.getTime() - Number(filters.range) * 86_400_000);
	}
	return day(filters.from);
}

/**
 * The moment the window ends at — one a page's moment must stay under — or null for no upper
 * bound. For *Custom* it is the local midnight after the last day, so the whole last day stands
 * inside the window and a daylight change holds (`new Date(y, m, d + 1)`, offidia's search.js:161).
 */
function windowUntil(filters: SearchFilters): Date | null {
	if (filters.range !== 'custom') return null;
	const last = day(filters.to);
	if (last === null) return null;
	return new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
}

/**
 * The search's input for `query` under `filters`, with `now` the moment the bar last changed —
 * read there, not on every render, so the query's key holds still. Fields at their default are
 * left out: the server reads their absence as its own default. The query's tags (`#name`, `-#name`,
 * D-047) go out of its words into `tags` and `without_tags`, each tag once; more than ten of a kind
 * are sent as they are, for the server to refuse by name.
 */
export function searchInput(query: string, filters: SearchFilters, now: Date): PageSearchInput {
	const { tags, rest } = tagQuery(query);
	const input: PageSearchInput = { query: rest, limit: SEARCH_LIMIT };
	const worn = tagNames(tags, false);
	if (worn.length > 0) input.tags = worn;
	const without = tagNames(tags, true);
	if (without.length > 0) input.without_tags = without;
	if (filters.scope === 'titles') input.titles_only = true;
	if (filters.under !== null) input.under_id = filters.under;
	if (filters.createdBy.length > 0) input.created_by = filters.createdBy;
	if (filters.range !== '') {
		// The server's own default field is `edited`; only `created` needs saying.
		if (filters.field === 'created') input.date_field = 'created';
		const since = windowSince(filters, now);
		if (since !== null) input.since = since.toISOString();
		const until = windowUntil(filters);
		if (until !== null) input.until = until.toISOString();
	}
	if (filters.sort !== 'relevance') input.sort = filters.sort;
	// The direction is a default like the rest: only a sort that has one, run the other way, says it.
	if (filters.sort !== 'relevance' && filters.reverse) input.reverse = true;
	return input;
}

/**
 * Which moment a row shows, or null for none: the sort's own moment for *Last edited* /
 * *Recently created*, else the window's field while a window is set — offidia's `dated ?
 * st.sort : st.field` (search.js:222-223).
 */
export function shownMoment(filters: SearchFilters): PageDateField | null {
	if (filters.sort === 'edited') return 'edited';
	if (filters.sort === 'created') return 'created';
	if (filters.range !== '') return filters.field;
	return null;
}
