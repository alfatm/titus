/**
 * The search dialog's core, as plain functions: where the active row goes under the arrows, the path a
 * found page hangs at, the rows its answer draws, the "n of total" line, and the keys that open the
 * dialog. offidia computes all of this inline in `js/search.js` (`pathOf` there is line 169, the arrow
 * wrap line 260, the "shows n of the total" line 241); Titus asks the server instead of scanning pages
 * in the browser (D-018), so what is left over is this — no DOM, no store, nothing to await.
 */
import type { Page, PageSearchResult, RecentPage, SnippetPart } from '#lib/api/generated';
import { ancestorIds } from '#lib/shell/page-tree';
import type { TreePage } from '#lib/shell/page-tree';

/** How long typing must pause before a search is sent. */
export const SEARCH_DEBOUNCE_MS = 150;
/** The most pages one search asks for: the server's own most. */
export const SEARCH_LIMIT = 50;

/** One row of the results. */
export interface ResultRow {
	id: string;
	icon: string | null;
	/** The title in parts; an untitled page is one unmarked part, the *Untitled* text. */
	title: SnippetPart[];
	/** The ancestors' titles, root first, joined by ' / '; '' for a top-level page or one the pages handed in lack (the
	 * tree's, with a row of a database where it stands, D-052). */
	path: string;
	/** The first hit's snippet — a block's or a comment's —, or null when only the title matched. */
	snippet: SnippetPart[] | null;
	/** The first hit's block — for a comment, the one its thread stands on —, or null. */
	blockId: string | null;
	/** The first hit's thread when it is a comment (D-035): the row opens it; null for a block. */
	threadId: string | null;
	/** The hit's last edit as the search answered it; null for a Recent row, which has none. */
	editedAt: string | null;
	/** The page's creation, as the tree holds it. */
	createdAt: string;
	/** Up to `ROW_TAGS` of the tags the page wears, by key (D-047); none for a block of the open page, or a Recent page the listing lacks. */
	tags: string[];
}

/** The most tags a row shows (offidia's four, search.js:229). */
export const ROW_TAGS = 4;

/** The row after (`delta` 1) or before (-1) `active`, wrapping; 0 when there are no rows. */
export function stepActive(active: number, delta: 1 | -1, count: number): number {
	if (count <= 0) return 0;
	return (active + delta + count) % count;
}

/** The path of `id` in `tree`: its ancestors' titles, root first, ' / ' between, an untitled one as `untitled`. */
export function pathOf(tree: readonly Page[], id: string, untitled: string): string {
	// The same mapping `PageTree.svelte` makes of the server's answer, so `ancestorIds` reads the tree
	// the way the sidebar's rows do.
	const pages: TreePage[] = tree.map((one) => ({
		id: one.id,
		parentId: one.parent_id ?? null,
		title: one.title,
		icon: one.icon ?? null
	}));
	const titles = new Map(pages.map((one) => [one.id, one.title]));
	// `ancestorIds` answers nearest first; the path reads root first.
	return ancestorIds(pages, id)
		.reverse()
		.map((ancestor) => titles.get(ancestor) || untitled)
		.join(' / ');
}

/** The rows of a search answer, in its order. */
export function resultRows(answer: PageSearchResult, tree: readonly Page[], untitled: string): ResultRow[] {
	return answer.pages.map((hit) => {
		// offidia shows one block per row (search.js:228): the first found is the one with the most words, a block or a
		// comment.
		const first = hit.blocks[0];
		const title: SnippetPart[] =
			hit.title_parts.length > 0 ? hit.title_parts : [{ text: untitled, hit: false }];
		return {
			id: hit.page.id,
			icon: hit.page.icon ?? null,
			title,
			path: pathOf(tree, hit.page.id, untitled),
			snippet: first ? first.snippet : null,
			blockId: first?.block_id ?? null,
			threadId: first?.thread_id ?? null,
			editedAt: hit.edited_at,
			createdAt: hit.page.created_at,
			tags: hit.tags.slice(0, ROW_TAGS)
		};
	});
}

/** The rows of the empty query: the member's Recent pages, then the listed pages not among them. */
export interface EmptyQueryRows {
	rows: ResultRow[];
	/** How many of `rows`, from the first, are Recent pages. */
	recentCount: number;
	/** "Showing n of total" against the listing's total, or null when every page is shown. */
	more: { n: number; total: number } | null;
}

/**
 * The empty query's rows (offidia search.js:232-235): the member's Recent pages in the server's
 * order — D-015 keeps them — then the listing's rows with every Recent page left out. "Showing n of
 * total" counts every row shown against the listing's total: Recent pages stand among the standing
 * pages it counts.
 */
export function emptyQueryRows(
	recent: readonly RecentPage[],
	listed: PageSearchResult,
	tree: readonly Page[],
	untitled: string
): EmptyQueryRows {
	const recentIds = new Set(recent.map((one) => one.page.id));
	// A Recent page the listing holds too shows the tags the listing found on it.
	const listedTags = new Map(listed.pages.map((hit) => [hit.page.id, hit.tags]));
	const rows: ResultRow[] = recent.map((one) => ({
		id: one.page.id,
		icon: one.page.icon ?? null,
		title: [{ text: one.page.title === '' ? untitled : one.page.title, hit: false }],
		path: pathOf(tree, one.page.id, untitled),
		snippet: null,
		blockId: null,
		threadId: null,
		editedAt: null,
		createdAt: one.page.created_at,
		tags: (listedTags.get(one.page.id) ?? []).slice(0, ROW_TAGS)
	}));
	const rest = resultRows(listed, tree, untitled).filter((row) => !recentIds.has(row.id));
	const all = [...rows, ...rest];
	return {
		rows: all,
		recentCount: rows.length,
		more: all.length < listed.total ? { n: all.length, total: listed.total } : null
	};
}

/** "Showing n of total": the counts when the answer was cut by the limit, else null. */
export function moreCount(answer: PageSearchResult): { n: number; total: number } | null {
	return answer.pages.length < answer.total ? { n: answer.pages.length, total: answer.total } : null;
}

/** The keys of a keydown that opens the dialog (see "Decided"). */
export type ShortcutKeys = Pick<
	KeyboardEvent,
	'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'
>;

/**
 * Whether the keydown is Ctrl/Cmd+P, or Ctrl/Cmd+K nobody took (offidia's events.js:54 takes K only
 * while no editor claimed it). The letter is read off `key` or off the physical key, so a Russian
 * layout opens it too; Alt or Shift held means no — those are the browser's, or typing.
 */
export function isSearchShortcut(event: ShortcutKeys): boolean {
	if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
	const key = event.key.toLowerCase();
	if (key === 'p' || event.code === 'KeyP') return true;
	if (key === 'k' || event.code === 'KeyK') return !event.defaultPrevented;
	return false;
}
