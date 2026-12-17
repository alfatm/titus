/**
 * Which pages of the sidebar tree stand unfolded, kept in this browser under `titus:expanded` so the next
 * visit opens the tree the way this one left it. offidia keeps the same array under
 * `offidia:expanded:<docId>`; here the array is of page ids, one workspace per server, so no doc id in the key.
 *
 * The ids live as one array written whole, never added to in place: runes only notice a value they can
 * proxy from the inside when it is a plain object or array, so the honest way to tell every reader that the
 * folds changed is to hand them a new array.
 *
 * A `localStorage` that throws is an empty one that will not write: the tree still folds and unfolds, for
 * this page.
 */

const STORAGE_KEY = 'titus:expanded';

/** What this browser was last told; a missing, unreadable or shapeless value leaves every page folded. */
function readStoredExpanded(): string[] {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored === null) return [];
		const parsed: unknown = JSON.parse(stored);
		if (!Array.isArray(parsed)) return [];
		return [...new Set(parsed.filter((id): id is string => typeof id === 'string'))];
	} catch {
		return [];
	}
}

function storeExpanded(ids: string[]): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
	} catch {
		/* A storage that will not take it leaves the folds to this page alone. */
	}
}

class FoldStore {
	#ids = $state<string[]>(readStoredExpanded());

	isOpen(id: string): boolean {
		return this.#ids.includes(id);
	}

	/** Folds an unfolded page and unfolds a folded one, keeping the choice. */
	toggle(id: string): void {
		const open = this.#ids.includes(id);
		this.#ids = open ? this.#ids.filter((one) => one !== id) : [...this.#ids, id];
		storeExpanded(this.#ids);
	}

	/** Unfolds every page of `ids` that stands folded, and stores the choice — offidia's `expandAncestors`. */
	openAll(ids: string[]): void {
		const missing = ids.filter((one) => !this.#ids.includes(one));
		if (missing.length === 0) return;
		this.#ids = [...this.#ids, ...missing];
		storeExpanded(this.#ids);
	}
}

export const folds: FoldStore = new FoldStore();
