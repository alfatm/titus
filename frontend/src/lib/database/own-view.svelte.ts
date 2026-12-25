/**
 * A member's own filter and sorts of a database's views (D-054): what they set acts for them alone until they press *Save
 * for everyone*, kept in this browser under their id, the database's and the view's
 * (`titus:db-view:<member>:<database>:<view>`), so another member signed in on the same browser never reads it. Set back
 * to what the view holds, it is no longer the member's own: the key goes, and the view's filter saved by someone later
 * shows to them at once. What is kept is read through the shape's own cleaning (`cleanFilter`, `cleanSorts`), a value of
 * no known shape reading as none.
 *
 * A `localStorage` that throws or is full keeps nothing: the member's own lives in memory, for this tab while it stands.
 * Another tab of the same member that changes or resets one is heard (the `storage` event) and read again here.
 */

import { SvelteMap } from 'svelte/reactivity';

import { cleanFilter, cleanSorts } from './filter';
import { fieldMap } from './types';
import type { Database, Filter, Sort, View } from './types';

const STORAGE_PREFIX = 'titus:db-view:';

/** A member's own filter and sorts of one view. */
export interface Own {
	filter: Filter | null;
	sorts: Sort[];
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** A kept value as the shape allows it; undefined for one of no known shape. */
function readKept(raw: string): Own | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
	const o = parsed as Record<string, unknown>;
	return { filter: cleanFilter(o.filter, null), sorts: cleanSorts(o.sorts, null) };
}

/** Whether `own` is what `view` holds. */
function sameAs(own: Own, view: View): boolean {
	return sameJson(own.filter, view.filter) && sameJson(own.sorts, view.sorts);
}

/** The own filters and sorts of one member in one database, reactive. */
export class OwnView {
	readonly #prefix: string;
	/** The member's own by view id. */
	readonly #own = new SvelteMap<string, Own>();
	#closed = false;

	constructor(member: string, database: string) {
		this.#prefix = `${STORAGE_PREFIX}${member}:${database}:`;
		try {
			for (let at = 0; at < localStorage.length; at += 1) {
				const key = localStorage.key(at);
				if (key === null || !key.startsWith(this.#prefix)) continue;
				const raw = localStorage.getItem(key);
				const own = raw === null ? undefined : readKept(raw);
				if (own !== undefined) this.#own.set(key.slice(this.#prefix.length), own);
			}
		} catch {
			/* A storage that throws holds nothing: the member's own starts empty. */
		}
		window.addEventListener('storage', this.#hear);
	}

	/** Stop hearing the other tabs. */
	close(): void {
		this.#closed = true;
		window.removeEventListener('storage', this.#hear);
	}

	/** Another tab of the member changed or reset one of this database's views. A storage cleared as a whole there is
	 * heard as every view reset. */
	readonly #hear = (event: StorageEvent): void => {
		if (this.#closed) return;
		if (event.key === null) {
			this.#own.clear();
			return;
		}
		if (!event.key.startsWith(this.#prefix)) return;
		const view = event.key.slice(this.#prefix.length);
		const own = event.newValue === null ? undefined : readKept(event.newValue);
		if (own === undefined) this.#own.delete(view);
		else this.#own.set(view, own);
	};

	/** The filter and sorts `view` shows to the member: their own, else the view's. With `database`, conditions and sorts
	 * on what is gone from it are left out, as the view's own are when read. */
	effective(view: View, database?: Database): Own {
		const own = this.#own.get(view.id);
		if (own === undefined) return { filter: view.filter, sorts: view.sorts };
		if (database === undefined) return own;
		const fields = fieldMap(database);
		return { filter: cleanFilter(own.filter, fields), sorts: cleanSorts(own.sorts, fields) };
	}

	/** Whether the member's own filter or sorts of `view` stand, differing from the view's. */
	differs(view: View): boolean {
		const own = this.#own.get(view.id);
		return own !== undefined && !sameAs(own, view);
	}

	/** The member's own filter and sorts of `view`, kept; what the view holds itself is no longer theirs. */
	set(view: View, filter: Filter | null, sorts: readonly Sort[]): void {
		const own: Own = { filter: cleanFilter(filter, null), sorts: cleanSorts(sorts, null) };
		if (sameAs(own, view)) {
			this.reset(view);
			return;
		}
		this.#own.set(view.id, own);
		try {
			localStorage.setItem(this.#prefix + view.id, JSON.stringify(own));
		} catch {
			/* A full or blocked storage leaves it to this tab alone. */
		}
	}

	/** Back to the view's own filter and sorts. */
	reset(view: View): void {
		this.#own.delete(view.id);
		try {
			localStorage.removeItem(this.#prefix + view.id);
		} catch {
			/* Nothing to take back from a storage that throws. */
		}
	}
}
