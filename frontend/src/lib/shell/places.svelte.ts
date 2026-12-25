// Where a page outside the tree stands (D-052): the tree stops at a database, so a row and the pages under it are in
// no answer the tab keeps, and the templates answer only theirs (D-050). `places` asks the server for such a page —
// `places`, in calls of at most 100 ids, the ids first read in one tick going in one call, an id never in two calls at
// once — and keeps the answer for whoever reads it. As the block chips' cache (`collab/block-refs.ts`) does, every
// kept answer is asked again on each fresh tree answer, and one read past 30 s after its ask is asked again then; an
// answer nobody read lately is forgotten at the next tree answer instead, and asked afresh if read once more. A
// failed call keeps what was known; its ids are asked once more 10 s later, and a second failure arms no timer: the
// next tree answer, or a read past those 10 s, asks again.
//
// Nothing is asked for a page the tree or the templates hold, nor before both have answered (`whereIs`): a page
// of the tree reads as it always did, with no request more.

import { hashKey } from '@tanstack/svelte-query';
import { createSubscriber, SvelteMap } from 'svelte/reactivity';
import { api } from '#lib/api';
import type { Page, PagePlace } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';

/** Where a page stands: null once the server said there is none; undefined while nothing is known. */
export type PlaceAnswer = { page: Page; standing: boolean; above: readonly Page[] } | null | undefined;

/** How the book asks and when it asks again: `places` over the wire and the tree query's fresh answers, or a
 * test's stubs. */
export interface PlacesDeps {
	ask(ids: string[]): Promise<PagePlace[]>;
	/** Call `cb` on each fresh tree answer; answers the unsubscribe. */
	watchTree(cb: () => void): () => void;
}

/** The most ids one `places` call takes (the server refuses more). */
const CALL_MAX = 100;
/** How old an ask grows before a read asks again. */
const STALE_MS = 30_000;
/** How long after a failed call its ids wait to be asked again. */
const RETRY_MS = 10_000;
/** How long after its last read an answer counts as read lately, for a reader no effect tracks (the editor's chips,
 * which read again on each `watch` notice). */
const KEEP_MS = 5 * 60_000;

/** One id the book knows. */
interface Entry {
	/** When the last call asking it went out; 0: never. */
	askedAt: number;
	/** When it was last read. */
	readAt: number;
	/** When a call asking it last failed; 0: its last call answered. */
	failedAt: number;
	/** Whether the call now asking it is the retry after a failure: its failure arms no other. */
	retried: boolean;
	/** The effects reading it now. */
	watched: number;
	/** Ties the effect reading it to `watched`. */
	subscribe: () => void;
}

/** Whether two answers say the same, so a call that brings nothing new changes nothing on screen. */
function samePlace(a: PlaceAnswer, b: PlaceAnswer): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** The pages the tab asks the server about, and their answers. */
export class Places {
	private readonly entries = new Map<string, Entry>();
	/** The answers, by id: what `of` reads, so an effect follows the one id it read. */
	private readonly answers = new SvelteMap<string, PlaceAnswer>();
	/** The ids the next call asks, in the order asked. */
	private readonly queued = new Set<string>();
	/** The ids a call now running asks. */
	private readonly asking = new Set<string>();
	/** Ids whose copy `put` changed while a call asking them ran: that call's answer is older, and they are asked again. */
	private readonly dirty = new Set<string>();
	/** The ids a failed call asked, waiting for the retry. */
	private readonly failed = new Set<string>();
	private readonly watchers = new Set<() => void>();
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private stopTree: (() => void) | undefined;

	constructor(private readonly deps: PlacesDeps) {}

	/** Where page `id` stands, as last answered; undefined before the first answer — then asked a tick later. An
	 * answer asked more than 30 s ago is asked again, and shown meanwhile. Reactive. */
	of(id: string): PlaceAnswer {
		const now = Date.now();
		let entry = this.entries.get(id);
		if (entry === undefined) {
			entry = this.entry();
			this.entries.set(id, entry);
			if (this.stopTree === undefined) this.stopTree = this.deps.watchTree(() => this.sweep());
		}
		entry.subscribe();
		entry.readAt = now;
		const due = !this.answers.has(id) || now - entry.askedAt >= STALE_MS;
		const resting = now - entry.failedAt < RETRY_MS;
		if (due && !resting) this.ask(id);
		return this.answers.get(id);
	}

	/** `page` as another call just answered it (renamed, moved, made): its copy here, and in every answer it stands
	 * above, is that one. A page whose parent changed is asked again, with every answer it stands above. */
	put(page: Page): void {
		const moved: string[] = [];
		let changed = false;
		for (const [id, answer] of [...this.answers]) {
			if (answer === undefined || answer === null) continue;
			let next = answer;
			if (answer.page.id === page.id) {
				if ((answer.page.parent_id ?? null) !== (page.parent_id ?? null)) moved.push(id);
				next = { ...answer, page };
			} else {
				const at = answer.above.findIndex((one) => one.id === page.id);
				if (at < 0) continue;
				if ((answer.above[at].parent_id ?? null) !== (page.parent_id ?? null)) moved.push(id);
				next = { ...answer, above: answer.above.map((one, i) => (i === at ? page : one)) };
			}
			if (samePlace(answer, next)) continue;
			this.answers.set(id, next);
			if (this.asking.has(id)) this.dirty.add(id);
			changed = true;
		}
		if (moved.length > 0) this.refresh(moved);
		if (changed) this.tell();
	}

	/** Ask again `ids` — every kept one when absent — a tick later; an id the book does not keep is not asked. */
	refresh(ids?: readonly string[]): void {
		for (const id of ids ?? [...this.entries.keys()]) if (this.entries.has(id)) this.ask(id);
	}

	/** Call `cb` after each change of an answer `of` reads; answers the unsubscribe. For readers no effect tracks. */
	watch(cb: () => void): () => void {
		const own = (): void => cb(); // one subscription per call, even for the same `cb`
		this.watchers.add(own);
		return () => {
			this.watchers.delete(own);
		};
	}

	/** A fresh entry, its `watched` counted by the effects that read it. */
	private entry(): Entry {
		const entry: Entry = {
			askedAt: 0,
			readAt: 0,
			failedAt: 0,
			retried: false,
			watched: 0,
			subscribe: () => {}
		};
		entry.subscribe = createSubscriber(() => {
			entry.watched++;
			return () => {
				entry.watched--;
			};
		});
		return entry;
	}

	/** Whether `entry` was read lately: an effect reads it now, or anything did within `KEEP_MS`. */
	private kept(entry: Entry, now: number): boolean {
		return entry.watched > 0 || now - entry.readAt < KEEP_MS;
	}

	/** A fresh tree answer: every answer read lately asked again, the others forgotten. The last one forgotten lets
	 * the tree go. */
	private sweep(): void {
		const now = Date.now();
		for (const [id, entry] of [...this.entries]) {
			if (this.kept(entry, now)) {
				this.ask(id);
				continue;
			}
			this.entries.delete(id);
			this.answers.delete(id);
			this.queued.delete(id);
			this.dirty.delete(id);
			this.failed.delete(id);
		}
		if (this.entries.size > 0) return;
		this.stopTree?.();
		this.stopTree = undefined;
	}

	/** Queue `id` for the next call, unless it is queued or a running call asks it already. */
	private ask(id: string): void {
		if (this.queued.has(id) || this.asking.has(id)) return;
		this.queued.add(id);
		if (this.flushTimer === undefined) this.flushTimer = setTimeout(() => this.flush(), 0);
	}

	/** The queued ids out, in calls of at most `CALL_MAX`, in the order asked. */
	private flush(): void {
		this.flushTimer = undefined;
		const ids = [...this.queued];
		this.queued.clear();
		for (let at = 0; at < ids.length; at += CALL_MAX) void this.call(ids.slice(at, at + CALL_MAX));
	}

	/** One call over `ids`: each answer held — an id the server left out never was, null; the watchers told once when
	 * any answer changed. A failed call keeps what was held and arms the retry, unless it was the retry. */
	private async call(ids: string[]): Promise<void> {
		const at = Date.now();
		for (const id of ids) {
			this.asking.add(id);
			const entry = this.entries.get(id);
			if (entry !== undefined) entry.askedAt = at;
		}
		let answered: PagePlace[];
		try {
			answered = await this.deps.ask(ids);
		} catch {
			this.fail(ids);
			return;
		} finally {
			for (const id of ids) this.asking.delete(id);
		}
		const byId = new Map(answered.map((one) => [one.page.id, one] as const));
		let changed = false;
		for (const id of ids) {
			const entry = this.entries.get(id);
			// forgotten while the call ran: nobody reads it
			if (entry === undefined) continue;
			entry.failedAt = 0;
			entry.retried = false;
			if (this.dirty.delete(id)) {
				this.ask(id);
				continue;
			}
			const one = byId.get(id);
			const next: PlaceAnswer = one === undefined ? null : { page: one.page, standing: one.standing, above: one.above };
			if (this.answers.has(id) && samePlace(this.answers.get(id), next)) continue;
			this.answers.set(id, next);
			changed = true;
		}
		if (changed) this.tell();
	}

	/** A failed call over `ids`: each waits `RETRY_MS`; those not failing a retry are asked once more then. */
	private fail(ids: readonly string[]): void {
		const now = Date.now();
		for (const id of ids) {
			const entry = this.entries.get(id);
			if (entry === undefined) continue;
			entry.failedAt = now;
			if (entry.retried) entry.retried = false;
			else this.failed.add(id);
		}
		if (this.failed.size === 0 || this.retryTimer !== undefined) return;
		this.retryTimer = setTimeout(() => {
			this.retryTimer = undefined;
			const now = Date.now();
			for (const id of [...this.failed]) {
				this.failed.delete(id);
				const entry = this.entries.get(id);
				if (entry === undefined || !this.kept(entry, now)) continue;
				entry.retried = true;
				this.ask(id);
			}
		}, RETRY_MS);
	}

	private tell(): void {
		for (const cb of [...this.watchers]) cb();
	}
}

const TREE_KEY = hashKey(api.pagesservice.tree.queryKey());

/** The tab's one book: `places` over the wire, asked again on each fresh answer of the tree query. */
export const places: Places = new Places({
	ask: (ids) => api.pagesservice.places.call({ ids }),
	watchTree: (cb) =>
		queryClient.getQueryCache().subscribe((event) => {
			if (event.type !== 'updated' || event.action.type !== 'success') return;
			if (hashKey(event.query.queryKey) === TREE_KEY) cb();
		})
});

/** Each answer's pages by id, made once per answer. */
const indexes = new WeakMap<readonly Page[], Map<string, Page>>();

function indexOf(pages: readonly Page[]): Map<string, Page> {
	let index = indexes.get(pages);
	if (index === undefined) {
		index = new Map(pages.map((one) => [one.id, one] as const));
		indexes.set(pages, index);
	}
	return index;
}

/** Page `id` with the pages above it from the top, as the answer `pages` (the tree's, or the templates') holds them;
 * null when it does not hold the page. */
function placeIn(pages: readonly Page[], id: string): PlaceAnswer {
	const index = indexOf(pages);
	const page = index.get(id);
	if (page === undefined) return null;
	const above: Page[] = [];
	const seen = new Set([id]);
	let parentId = page.parent_id ?? null;
	while (parentId !== null && !seen.has(parentId)) {
		seen.add(parentId);
		const parent = index.get(parentId);
		if (parent === undefined) break;
		above.unshift(parent);
		parentId = parent.parent_id ?? null;
	}
	return { page, standing: true, above };
}

/** Page `id` as `book` answers it, only when neither the tree nor the templates hold it (a row, a page under one, a
 * page in the trash); undefined while either has not answered, and for a page one of them holds. */
export function placeOutside(
	id: string,
	tree: readonly Page[] | undefined,
	templates: readonly Page[] | undefined,
	book: Places = places
): PlaceAnswer {
	if (tree === undefined || templates === undefined) return undefined;
	if (indexOf(tree).has(id) || indexOf(templates).has(id)) return undefined;
	return book.of(id);
}

/** The page and what stands above it, wherever it stands: from the tree, the templates, else `places`. */
export function whereIs(
	id: string,
	tree: readonly Page[] | undefined,
	templates: readonly Page[] | undefined,
	book: Places = places
): PlaceAnswer {
	if (tree === undefined || templates === undefined) return undefined;
	return placeIn(tree, id) ?? placeIn(templates, id) ?? book.of(id);
}

/** The tree's pages with, for each of `ids` that stands outside it and outside the templates, the page and the pages
 * above it as `book` answers them: what a path or a parent is read from, so a row's names its database. A page of
 * the tree or of a template adds nothing and asks nothing; no tree answer yet is no pages. */
export function withPlaces(
	tree: readonly Page[] | undefined,
	templates: readonly Page[] | undefined,
	ids: Iterable<string>,
	book: Places = places
): Page[] {
	if (tree === undefined) return [];
	const out = [...tree];
	const seen = new Set(tree.map((one) => one.id));
	for (const id of ids) {
		const place = placeOutside(id, tree, templates, book);
		if (place === undefined || place === null || !place.standing) continue;
		for (const one of [...place.above, place.page]) {
			if (seen.has(one.id)) continue;
			seen.add(one.id);
			out.push(one);
		}
	}
	return out;
}
