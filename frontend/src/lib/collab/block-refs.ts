// The block chips' answers for one open page (D-034): `resolveBlocks` asked in calls of at most 100 references, the
// references first asked in one tick going in one call; every known reference asked again on a fresh tree answer and
// every 30 s while a chip watches, and 5 s after an answer said `pending` (the index's lag); a reference whose chip
// no longer stands is forgotten then, not asked again, until a chip draws it once more. A failed call keeps the
// answers held. Nothing runs while nobody watches.

import type { BlockRef } from '#lib/editor/model/block-ref';
import type { BlockLanding } from '#lib/editor/page-ops';

/** How the cache asks: `resolveBlocks` over the wire, or a test's stub. */
export type Resolve = (refs: BlockRef[]) => Promise<Array<{ state: string; text: string }>>;

/** The most references one `resolveBlocks` call takes (the server refuses more). */
const CALL_MAX = 100;
/** How often every known reference is asked again while a chip watches. */
const REFRESH_MS = 30_000;
/** How soon a reference answered `pending` is asked again. */
const PENDING_MS = 5_000;

/** A `resolveBlocks` state as a chip draws it: `gone` and `trashed` → missing, `pending` → pending, anything else
 * (`live`, and `moved`: where a move took it) → live. */
export function landingOf(state: string, text: string): BlockLanding {
	if (state === 'gone' || state === 'trashed') return { state: 'missing', text: '' };
	if (state === 'pending') return { state: 'pending', text: '' };
	return { state: 'live', text };
}

/** The cache's key of a reference: neither a page id nor a block id holds `/`. */
const keyOf = (pageId: string, blockId: string): string => `${pageId}/${blockId}`;

export class BlockRefs {
	/** Every reference ever asked, by key, in the order first asked. */
	private readonly known = new Map<string, BlockRef>();
	/** The last answer of each reference answered. */
	private readonly answers = new Map<string, BlockLanding>();
	/** The references the next call asks, in the order asked. */
	private readonly queued = new Map<string, BlockRef>();
	/** The references a call now running asks. */
	private readonly asking = new Set<string>();
	private readonly watchers = new Set<() => void>();
	/** The tick the queued references go out at, while one is set. */
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	private refreshTimer: ReturnType<typeof setInterval> | undefined;
	private pendingTimer: ReturnType<typeof setTimeout> | undefined;
	private stopTree: (() => void) | undefined;

	constructor(
		private readonly resolve: Resolve,
		private readonly watchTree: (cb: () => void) => () => void,
		/** Whether a chip naming the reference still stands; absent: every one does. */
		private readonly shown: (ref: BlockRef) => boolean = () => true
	) {}

	/** The landing of `pageId`/`blockId` as last answered, or undefined — then queued for a call a tick later. */
	get(pageId: string, blockId: string): BlockLanding | undefined {
		const key = keyOf(pageId, blockId);
		const held = this.answers.get(key);
		if (held !== undefined) return held;
		if (!this.known.has(key)) this.known.set(key, { pageId, blockId });
		this.ask(key);
		return undefined;
	}

	/** Call `cb` after each answer that changed a landing. The first watcher starts the tree subscription and the
	 * 30 s timer; the last one's unsubscribe stops both. */
	watch(cb: () => void): () => void {
		const own = (): void => cb(); // one subscription per call, even for the same `cb`
		this.watchers.add(own);
		if (this.watchers.size === 1) {
			this.stopTree = this.watchTree(() => this.askAll());
			this.refreshTimer = setInterval(() => this.askAll(), REFRESH_MS);
		}
		return () => {
			if (!this.watchers.delete(own) || this.watchers.size > 0) return;
			this.stopTree?.();
			this.stopTree = undefined;
			clearInterval(this.refreshTimer);
			this.refreshTimer = undefined;
			clearTimeout(this.pendingTimer);
			this.pendingTimer = undefined;
		};
	}

	/** Queue `key` for the next call, unless it is queued or a running call asks it already. */
	private ask(key: string): void {
		const ref = this.known.get(key);
		if (ref === undefined || this.queued.has(key) || this.asking.has(key)) return;
		this.queued.set(key, ref);
		if (this.flushTimer === undefined) this.flushTimer = setTimeout(() => this.flush(), 0);
	}

	/** Every known reference asked again, but for those whose chip no longer stands, which are forgotten. */
	private askAll(): void {
		for (const [key, ref] of this.known) {
			if (this.shown(ref)) {
				this.ask(key);
				continue;
			}
			this.known.delete(key);
			this.answers.delete(key);
			this.queued.delete(key);
		}
	}

	/** The queued references out, in calls of at most `CALL_MAX`, in the order asked. */
	private flush(): void {
		this.flushTimer = undefined;
		const keys = [...this.queued.keys()];
		this.queued.clear();
		for (let at = 0; at < keys.length; at += CALL_MAX) void this.call(keys.slice(at, at + CALL_MAX));
	}

	/** One call over `keys`: each answer held; the watchers told once when any landing changed. A failed call keeps
	 * what was held. */
	private async call(keys: string[]): Promise<void> {
		for (const key of keys) this.asking.add(key);
		const refs = keys.map((key) => this.known.get(key) as BlockRef);
		let answered: Array<{ state: string; text: string }>;
		try {
			answered = await this.resolve(refs);
		} catch {
			return;
		} finally {
			for (const key of keys) this.asking.delete(key);
		}
		let changed = false;
		let pending = false;
		keys.forEach((key, i) => {
			const one = answered[i];
			// forgotten while the call ran: its chip is gone
			if (one === undefined || !this.known.has(key)) return;
			const next = landingOf(one.state, one.text);
			const held = this.answers.get(key);
			if (held === undefined || held.state !== next.state || held.text !== next.text) changed = true;
			this.answers.set(key, next);
			if (next.state === 'pending') pending = true;
		});
		if (pending) this.askPendingLater();
		if (changed) for (const cb of [...this.watchers]) cb();
	}

	/** The references answered `pending` asked again in 5 s, while a chip watches. */
	private askPendingLater(): void {
		if (this.watchers.size === 0 || this.pendingTimer !== undefined) return;
		this.pendingTimer = setTimeout(() => {
			this.pendingTimer = undefined;
			for (const [key, landing] of this.answers) if (landing.state === 'pending') this.ask(key);
		}, PENDING_MS);
	}
}
