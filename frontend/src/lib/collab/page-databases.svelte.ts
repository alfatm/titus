// The databases a page shows in its blocks (D-056), kept by the page and not by its editor: a lock remakes the editor
// and its blocks with it, and what was typed in a cell must not go with them. Each database is joined once a page,
// however many blocks show it: its document beside the page's, and its rows. A block joins it as it comes near the
// window and leaves it as it goes; a database no block shows is left a moment later, so an editor made afresh finds it
// still joined, and one holding what is not stored stays joined, unseen, until it is stored or the page closes. What is
// not stored in any of them holds the page as its own edits do.

import { RelatedDatabases } from '#lib/database/related.svelte';
import { PageRows } from '#lib/database/ui/DatabaseView.svelte';
import { LivePage } from './live-page.svelte';
import type { LivePageDeps } from './live-page.svelte';

/** How long a database no block shows stays joined: an editor made afresh for a lock shows it again meanwhile. */
const LINGER_MS = 5000;

/** What a view of a database shown here answers the page: what an open editor of a cell holds. */
export interface ShownView {
	/** What stands in an open editor is written now; false: it is no value, and the editor stays open on it. */
	settle(): boolean;
	/** Whether an editor of a cell is open. */
	editing(): boolean;
}

/** One database joined for the blocks of a page: its live document, its rows, and the databases its relations name. */
export class ShownDatabase {
	readonly id: string;
	readonly live: LivePage;
	readonly rows: PageRows;
	/** Read beside it once a view of it stands (D-055). */
	readonly related: RelatedDatabases;
	/** The views drawn of it now, one a block. */
	readonly views = new Set<ShownView>();
	/** The blocks showing it now. */
	users = 0;
	/** The height its blocks last stood at, kept for the next one drawn so the page does not jump; 0 before any. */
	height = 0;

	constructor(id: string, deps?: LivePageDeps, rows?: PageRows) {
		this.id = id;
		this.live = new LivePage(id, deps);
		this.rows = rows ?? new PageRows(id);
		this.live.onRows = (ids) => this.rows.store.ask(ids);
		this.rows.store.ask(null);
		this.related = new RelatedDatabases(id, {
			page: (target) => new LivePage(target, deps),
			rows: (target) => new PageRows(target),
			own: { page: this.live, rows: this.rows }
		});
	}

	/** Its edits or its rows hold what is not stored, or an open editor of a cell does. */
	unsaved(): boolean {
		return this.live.unsaved() || this.rows.unsaved() || this.related.unsaved() || [...this.views].some((view) => view.editing());
	}

	/** Every open editor of a cell written; false when one holds what is no value. */
	settle(): boolean {
		let all = true;
		for (const view of this.views) {
			const written = view.settle();
			if (!written) all = false;
		}
		return all;
	}

	destroy(): void {
		this.live.onRows = null;
		this.related.destroy();
		this.rows.destroy();
		this.live.destroy();
	}
}

/** The databases the blocks of one page show, joined once each. */
export class PageDatabases {
	/** The page the blocks stand in. */
	readonly host: string;
	/** The page is shown in the side panel beside its database: a row opened here takes the panel's place. */
	readonly panel: boolean;
	readonly #deps: LivePageDeps | undefined;
	readonly #make: (id: string) => ShownDatabase;
	readonly #joined = new Map<string, ShownDatabase>();
	readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
	#closed = false;

	constructor(host: string, options: { panel?: boolean; deps?: LivePageDeps; make?: (id: string) => ShownDatabase } = {}) {
		this.host = host;
		this.panel = options.panel === true;
		this.#deps = options.deps;
		this.#make = options.make ?? ((id) => new ShownDatabase(id, this.#deps));
	}

	/** Whether `id` is joined now: a block drawn again shows it at once, without waiting to come near the window. */
	has(id: string): boolean {
		return this.#joined.has(id);
	}

	/** Join database `id` for one more block; the answer is the one joined for every block of the page. */
	join(id: string): ShownDatabase {
		const timer = this.#timers.get(id);
		if (timer !== undefined) clearTimeout(timer);
		this.#timers.delete(id);
		let one = this.#joined.get(id);
		if (one === undefined) {
			one = this.#make(id);
			this.#joined.set(id, one);
		}
		one.users += 1;
		return one;
	}

	/** A block showing `id` goes: once no block shows it, it is left a moment later, unless it holds what is not stored. */
	leave(id: string): void {
		const one = this.#joined.get(id);
		if (one === undefined) return;
		one.users = Math.max(0, one.users - 1);
		if (one.users > 0 || this.#closed) return;
		this.#timers.set(id, setTimeout(() => this.#drop(id), LINGER_MS));
	}

	#drop(id: string): void {
		this.#timers.delete(id);
		const one = this.#joined.get(id);
		if (one === undefined || one.users > 0) return;
		// what is not stored keeps it joined, unseen: looked at again a moment later
		if (one.unsaved()) {
			this.#timers.set(id, setTimeout(() => this.#drop(id), LINGER_MS));
			return;
		}
		this.#joined.delete(id);
		one.destroy();
	}

	/** Anything typed in a database shown here and not stored. */
	unsaved(): boolean {
		return [...this.#joined.values()].some((one) => one.unsaved());
	}

	/** Every open editor of a cell written; false when one holds what is no value. */
	settle(): boolean {
		let all = true;
		for (const one of this.#joined.values()) {
			const written = one.settle();
			if (!written) all = false;
		}
		return all;
	}

	/** Whether a cell of a database shown here is on its way to the server. */
	saving(): boolean {
		return [...this.#joined.values()].some((one) => one.related.saving ||
			[...one.rows.store.unstored.values()].some((cells) => [...cells.values()].some((cell) => cell.fault === null))
		);
	}

	/** Every database's edits stored, or `ms` gone by. */
	async saved(ms: number): Promise<void> {
		await Promise.all([...this.#joined.values()].map((one) => one.live.saved(ms)));
	}

	/** The member is signed in again: every database's edits and rows go again. */
	reconnect(): void {
		for (const one of this.#joined.values()) {
			one.live.reconnect();
			one.rows.store.resend();
			one.related.resend();
		}
	}

	/** The page closes: every database is left. */
	destroy(): void {
		this.#closed = true;
		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#timers.clear();
		for (const one of this.#joined.values()) one.destroy();
		this.#joined.clear();
	}
}
