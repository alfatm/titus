// Keeps one `Y.Doc` in step with the page's room over the co-editing wire (`wire.ts`, and the server's
// `backend/crates/collab/src/wire.rs`, which is the contract). No UI here: the page route mounts this
// through `live-page.svelte.ts` and shows its status.
//
// The rule this holds — never lose an edit — is D-013: **the doc is the truth**. Every local edit joins
// it the moment it is made, and `unacked` lists the local updates no `Stored` has covered yet, kept
// across connections. After every `Synced` the provider sends only what the room lacks: nothing when the
// room already holds everything (every clock and every deletion), else the difference as one update —
// and when that difference is over the server's 1 MiB limit (an afternoon offline), the kept updates
// go in pieces, one per `Stored`. That resend covers every close: an `Edit` that got no `Stored` may
// or may not be stored, and Yjs updates are idempotent, so sending it again is harmless (D-008). At
// most one edit is in flight at a time; the server answers `Stored` when it has written one, and only
// then does the next go.
//
// What the provider never does: throw away what is in the tab. When it cannot send — a single update
// over the limit that nothing can split, bytes it would refuse — it says so (`refused`), stops, and the
// doc keeps the edit.

import * as Y from 'yjs';

import { decodeServer, encodeEdit, encodePresence, encodeSync, MAX_PRESENCE_BYTES, MAX_UPDATE_BYTES } from './wire';
import type { ServerFrame } from './wire';

/** The origin of every update the server sent: not `LOCAL`, so the undo manager never takes one back, and
 * never sent back to the server. */
export const REMOTE: unique symbol = Symbol('titus.collab.remote');

/** What the tab shows while the provider works; every state but the last three can move on its own. */
export type CollabStatus =
	| { kind: 'connecting' } // opening, or waiting for `Synced`
	| { kind: 'synced' } // live, nothing waiting to be stored
	| { kind: 'saving' } // live, an edit in flight or queued
	| { kind: 'offline'; retryInMs: number } // between attempts
	| { kind: 'signed-out' } // stopped: sign in again
	| { kind: 'gone' } // stopped: the page is in the trash or deleted
	| { kind: 'refused'; code: number }; // stopped: the server will not take these bytes, or they are over a limit

/** What a socket must offer: the browser's `WebSocket` has it; tests pass a fake. */
export interface SocketLike {
	binaryType: string;
	readonly readyState: number;
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code: number }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
	send(data: Uint8Array): void;
	close(code?: number, reason?: string): void;
}

export interface CollabOptions {
	doc: Y.Doc;
	/** The socket's address, e.g. `wss://host/v1/collab/<page id>`. */
	url: string;
	/** Opens a socket; default `new WebSocket(url)`. */
	open?: (url: string) => SocketLike;
	/** Asked after an attempt that closed without ever opening (a refused handshake shows only as a close);
	 * the page route answers it from the page tree. Default: always `'retry'`; a `check()` that rejects
	 * is answered as `'retry'` too. */
	check?: () => Promise<'retry' | 'signed-out' | 'gone'>;
	onStatus?: (status: CollabStatus) => void;
	onPresence?: (conn: bigint, user: string, payload: Uint8Array) => void;
	onLeft?: (conn: bigint) => void;
	/** The page's comments may have changed: a member wrote one, or this connection has just joined or rejoined the
	 * room and may have missed one. Called on each `comments` frame and after each `synced`. */
	onComments?: () => void;
	/** The member's Inbox may have changed: they were told of a comment, or read it in another tab, or this connection
	 * has just joined or rejoined the room and may have missed one. Called on each `inbox` frame and after each
	 * `synced`. */
	onInbox?: () => void;
	/** Rows of the database this page is may have changed (D-052): these ids, or any when `null`. Called on each `rows`
	 * frame, and with `null` after each `synced`, since a connection just (re)joined may have missed a change. */
	onRows?: (ids: string[] | null) => void;
	/** The waits between attempts, in ms; the last repeats. Default `[500, 1000, 2000, 5000, 10000, 30000]`. */
	delays?: readonly number[];
}

/** The waits an attempt answers with; the last one repeats. */
const DEFAULT_DELAYS: readonly number[] = [500, 1000, 2000, 5000, 10000, 30000];

/** Open a browser `WebSocket` as a `SocketLike`: the runtime shape is exactly what the wire uses; the
 * DOM types only differ in handler declarations (`this`-bound), which the provider never leans on. */
function openWebSocket(url: string): SocketLike {
	return new WebSocket(url) as unknown as SocketLike;
}

/** The close codes that stop this client: they name bytes or a session the server will not take again —
 * every other close retries (the table of `wire.rs`). */
const REFUSED_CODES: readonly number[] = [1002, 1003, 1007, 1009];

/** One client's deletion range in a delete set. */
interface DsRange {
	clock: number;
	len: number;
}

/** A client's delete-set ranges sorted by clock, with the ones that touch or overlap merged into one. */
function sortedMerged(ranges: Iterable<DsRange>): DsRange[] {
	const byClock = [...ranges].sort((a, b) => a.clock - b.clock);
	const merged: DsRange[] = [];
	for (const range of byClock) {
		const last = merged[merged.length - 1];
		if (last !== undefined && range.clock <= last.clock + last.len) {
			last.len = Math.max(last.clock + last.len, range.clock + range.len) - last.clock;
		} else {
			merged.push({ clock: range.clock, len: range.len });
		}
	}
	return merged;
}

/** Whether the room, as its `Synced` answer describes it, already holds everything in `doc`: every
 * client's clock in the doc is within the room's state vector, and every range the doc's delete set
 * holds is covered by the room's delete set. Anything that does not decode answers false (the safe
 * side: send). */
function roomHoldsAll(doc: Y.Doc, update: Uint8Array, state: Uint8Array): boolean {
	try {
		const roomVector = Y.decodeStateVector(state);
		const docVector = Y.decodeStateVector(Y.encodeStateVector(doc));
		for (const [client, clock] of docVector) {
			const held = roomVector.get(client) ?? 0;
			if (clock > held) return false;
		}
		const roomDeletions = new Map<number, DsRange[]>();
		for (const [client, items] of Y.decodeUpdate(update).ds.clients) {
			roomDeletions.set(client, sortedMerged(items));
		}
		for (const [client, items] of Y.snapshot(doc).ds.clients) {
			const merged = roomDeletions.get(client) ?? [];
			for (const range of items) {
				const end = range.clock + range.len;
				const inside = merged.some((room) => room.clock <= range.clock && end <= room.clock + room.len);
				if (!inside) return false;
			}
		}
		return true;
	} catch {
		return false;
	}
}

export class CollabProvider {
	private readonly doc: Y.Doc;
	private readonly url: string;
	private readonly openSocket: (url: string) => SocketLike;
	private readonly check: () => Promise<'retry' | 'signed-out' | 'gone'>;
	private readonly onStatusCb: ((status: CollabStatus) => void) | undefined;
	private readonly onPresenceCb: ((conn: bigint, user: string, payload: Uint8Array) => void) | undefined;
	private readonly onLeftCb: ((conn: bigint) => void) | undefined;
	private readonly onCommentsCb: (() => void) | undefined;
	private readonly onInboxCb: (() => void) | undefined;
	private readonly onRowsCb: ((ids: string[] | null) => void) | undefined;
	private readonly delays: readonly number[];

	/** Every local update not yet covered by a `Stored`, in order. Kept across connections: the doc holds
	 * the bytes too, but this list is what lets a large rejoin go in pieces. Resending an update the room
	 * already stored is harmless: Yjs ignores it. */
	private unacked: Uint8Array[] = [];
	/** How many entries at the head of `unacked` the edit in flight covers; null when nothing is in flight. */
	private inFlight: number | null = null;
	/** The last `Synced` diff was over the limit: the next time no prefix of `unacked` fits, stop instead
	 * of syncing again. Cleared by every `Stored`. */
	private syncOverLimit = false;
	/** The current socket, and whether this connection has seen its `Synced` (only then may it send). */
	private socket: SocketLike | null = null;
	private live = false;
	/** Attempts since the last `Synced`, which picks the next wait; reset by every `Synced`. */
	private attempt = 0;
	/** A terminal stop the caller did not ask for: `signed-out`, `gone`, `refused`. No close or timer
	 * reconnects after it. */
	private stopped = false;
	/** Which stop it was: a `signed-out` or a `gone` one may be resumed; the rest stand. */
	private stoppedAs: CollabStatus['kind'] | null = null;
	private destroyed = false;
	/** Whether an answer of `check()` is on its way; `start()` waits for it like for a socket or a timer. */
	private checking = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private readonly syncedPromise: Promise<void>;
	private resolveSynced: () => void = () => {};

	constructor(options: CollabOptions) {
		this.doc = options.doc;
		this.url = options.url;
		this.openSocket = options.open ?? openWebSocket;
		this.check = options.check ?? (async () => 'retry' as const);
		this.onStatusCb = options.onStatus;
		this.onPresenceCb = options.onPresence;
		this.onLeftCb = options.onLeft;
		this.onCommentsCb = options.onComments;
		this.onInboxCb = options.onInbox;
		this.onRowsCb = options.onRows;
		this.delays = options.delays ?? DEFAULT_DELAYS;
		this.syncedPromise = new Promise<void>((resolve) => {
			this.resolveSynced = resolve;
		});
		this.doc.on('update', this.onDocUpdate);
	}

	/** Open the first connection. */
	start(): void {
		if (this.destroyed || this.stopped || this.socket !== null || this.timer !== null || this.checking) return;
		this.connect();
	}

	/** After a `signed-out` or a `gone` stop, once the member has signed in again or a restored page
	 * has come back: connect anew, every kept edit kept (exactly as the `signed-out` path). If the
	 * page is still gone, the next `check()` answers `gone` again and the provider stops again —
	 * nothing is lost either way. Does nothing after `refused`, while running, or once destroyed. */
	resume(): void {
		if (this.destroyed || (this.stoppedAs !== 'signed-out' && this.stoppedAs !== 'gone')) return;
		this.stopped = false;
		this.stoppedAs = null;
		this.attempt = 0;
		this.connect();
	}

	/** Resolves once the first `Synced` has been applied. It never settles if the provider stops or is
	 * destroyed before that: a caller waiting on the connection watches `onStatus`, not this. */
	synced(): Promise<void> {
		return this.syncedPromise;
	}

	/** Send a presence payload while connected and synced; dropped otherwise, and dropped when over
	 * `MAX_PRESENCE_BYTES`. Presence is a hint, never stored, so dropping it loses nothing. */
	sendPresence(payload: Uint8Array): void {
		if (!this.live || payload.length > MAX_PRESENCE_BYTES) return;
		const socket = this.socket;
		if (socket !== null) socket.send(encodePresence(payload));
	}

	/** Close the socket (`1000`), stop every retry, stop listening to the doc. Idempotent. */
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		this.doc.off('update', this.onDocUpdate);
		const socket = this.socket;
		this.socket = null;
		this.live = false;
		if (socket !== null) socket.close(1000);
	}

	// ---- the connection ---------------------------------------------------------------------

	/** One attempt: open, and wait for the handshake. A socket this replaces is closed and forgotten,
	 * its handlers detached first, so no ghost keeps a room slot. */
	private connect(): void {
		this.setStatus({ kind: 'connecting' });
		const replaced = this.socket;
		this.socket = null;
		if (replaced !== null) {
			replaced.onopen = null;
			replaced.onmessage = null;
			replaced.onclose = null;
			replaced.onerror = null;
			replaced.close(1000);
		}
		let socket: SocketLike;
		try {
			socket = this.openSocket(this.url);
		} catch {
			// An `open` that threw is an attempt that never opened: let `check()` decide.
			this.afterClose(false, 1006);
			return;
		}
		this.socket = socket;
		let opened = false;
		socket.binaryType = 'arraybuffer';
		socket.onopen = () => {
			if (this.socket !== socket || this.destroyed || this.stopped) return;
			opened = true;
			// The only thing sent before `Synced`: the room answers with what this doc lacks.
			socket.send(encodeSync(Y.encodeStateVector(this.doc)));
		};
		socket.onmessage = (ev) => {
			if (this.socket !== socket || this.destroyed || this.stopped) return;
			this.receive(socket, ev.data);
		};
		socket.onclose = (ev) => {
			if (this.socket !== socket || this.destroyed || this.stopped) return;
			this.socket = null;
			this.live = false;
			// The edit in flight is unacknowledged again. `unacked` is kept: the doc holds every byte
			// and this list the order, and the next `Synced` resends whatever the room lacks (D-013).
			this.inFlight = null;
			this.afterClose(opened, ev.code);
		};
		// `onerror` always runs before the `close` that follows it, which decides what happens next.
		socket.onerror = () => {};
	}

	/** Whether a local edit is waiting for a `Stored`: kept, queued or in flight. */
	hasUnsaved(): boolean {
		return this.unacked.length > 0 || this.inFlight !== null;
	}

	/** What an ended attempt means: stop with a named status, or schedule the next attempt. */
	private afterClose(opened: boolean, code: number): void {
		if (!opened) {
			// A handshake the server refused never shows a code: ask what it refused. An answer that
			// never arrives, because `check()` itself rejected, is a failure to reach the server —
			// which is exactly `'retry'`.
			this.checking = true;
			const answer = (outcome: 'retry' | 'signed-out' | 'gone'): void => {
				this.checking = false;
				if (this.destroyed || this.stopped) return;
				if (outcome === 'retry') this.retry();
				else this.stopWith(outcome === 'gone' ? { kind: 'gone' } : { kind: 'signed-out' });
			};
			void this.check().then(answer, () => answer('retry'));
			return;
		}
		if (code === 4401) {
			this.stopWith({ kind: 'signed-out' });
			return;
		}
		if (code === 4404) {
			this.stopWith({ kind: 'gone' });
			return;
		}
		if (REFUSED_CODES.includes(code)) {
			this.stopWith({ kind: 'refused', code });
			return;
		}
		this.retry();
	}

	/** Wait this attempt's delay, then open again; the waits grow and the last one repeats. */
	private retry(): void {
		const wait = this.delays[Math.min(this.attempt, this.delays.length - 1)];
		this.attempt += 1;
		this.setStatus({ kind: 'offline', retryInMs: wait });
		this.timer = setTimeout(() => {
			this.timer = null;
			if (this.destroyed || this.stopped) return;
			this.connect();
		}, wait);
	}

	/** A status nothing recovers from on its own. */
	private stopWith(status: CollabStatus): void {
		this.stopped = true;
		this.stoppedAs = status.kind;
		this.setStatus(status);
	}

	/** One message from the server. */
	private receive(socket: SocketLike, data: unknown): void {
		// The socket speaks binary only: a text message, or bytes that are no frame, is a server broken
		// for this connection. Close and let the close decide — `1000` retries.
		if (!(data instanceof ArrayBuffer)) {
			socket.close(1000);
			return;
		}
		const answer = decodeServer(new Uint8Array(data));
		if (!answer.ok) {
			socket.close(1000);
			return;
		}
		this.handle(socket, answer.frame);
	}

	private handle(socket: SocketLike, frame: ServerFrame): void {
		switch (frame.kind) {
			case 'synced': {
				// An update the doc cannot take is a server broken for this connection, exactly like a
				// frame that does not decode: close `1000`, which retries.
				try {
					Y.applyUpdate(this.doc, frame.update, REMOTE);
				} catch {
					socket.close(1000);
					return;
				}
				this.onSynced(frame.update, frame.state);
				// A connection just (re)joined may have missed a change of comments, of the Inbox or of the rows: ask once
				// more.
				if (this.onCommentsCb !== undefined) this.onCommentsCb();
				if (this.onInboxCb !== undefined) this.onInboxCb();
				if (this.onRowsCb !== undefined) this.onRowsCb(null);
				return;
			}
			case 'edit': {
				try {
					Y.applyUpdate(this.doc, frame.update, REMOTE);
				} catch {
					socket.close(1000);
					return;
				}
				return;
			}
			case 'presence':
				if (this.onPresenceCb !== undefined) this.onPresenceCb(frame.conn, frame.user, frame.payload);
				return;
			case 'left':
				if (this.onLeftCb !== undefined) this.onLeftCb(frame.conn);
				return;
			case 'comments':
				// Only a hint to ask the API again: no status, no `unacked`, no `inFlight` moves.
				if (this.onCommentsCb !== undefined) this.onCommentsCb();
				return;
			case 'inbox':
				// As `comments`: only a hint to ask the API for the Inbox; nothing of this connection moves.
				if (this.onInboxCb !== undefined) this.onInboxCb();
				return;
			case 'rows':
				// As `comments`: only a hint to ask the API for the rows; none named means all of them.
				if (this.onRowsCb !== undefined) this.onRowsCb(frame.ids.length === 0 ? null : frame.ids);
				return;
			case 'stored': {
				// The server has written the edit: the entries it covers are in the room now.
				const covered = this.inFlight ?? 0;
				this.unacked.splice(0, covered);
				this.inFlight = null;
				this.syncOverLimit = false;
				if (this.unacked.length > 0) this.flush();
				else this.setStatus({ kind: 'synced' });
				return;
			}
		}
	}

	/** The room's answer to `Sync`, already applied to the doc: send only what the room lacks (D-013). */
	private onSynced(update: Uint8Array, state: Uint8Array): void {
		this.live = true;
		this.attempt = 0;
		this.resolveSynced();
		this.syncOverLimit = false;
		const holdsAll = roomHoldsAll(this.doc, update, state);
		if (holdsAll) {
			// Every clock and every deletion of this doc is the room's already — including any edit the
			// room stored without ever getting to answer `Stored`. There is nothing to send.
			this.unacked = [];
			this.setStatus({ kind: 'synced' });
			return;
		}
		const diff = Y.encodeStateAsUpdate(this.doc, state);
		if (diff.length <= MAX_UPDATE_BYTES) {
			// One update replaces every kept edit: they are all in the doc, so it covers them all. It is
			// kept itself until its `Stored` — also when no edit of this tab's own was kept (a room that
			// lost what it once stored): a close before the answer must not leave the tab reading as saved.
			this.unacked = [diff];
			this.sendEdit(diff, 1);
			return;
		}
		if (this.unacked.length === 0) {
			// Over the limit with nothing of this tab's own to send in pieces: the room lacks what it once
			// stored (a restored backup). Say so rather than wait in `connecting` for nothing.
			this.stopWith({ kind: 'refused', code: 1009 });
			this.live = false;
			const socket = this.socket;
			if (socket !== null) socket.close(1000);
			return;
		}
		// The whole difference is over the limit — an afternoon offline. Every edit in it is small, so
		// the kept updates go in runs that fit instead; only if even the head cannot fit does `flush` stop.
		this.syncOverLimit = true;
		this.flush();
	}

	// ---- sending ---------------------------------------------------------------------

	/** A local edit: into the doc (which is the truth) and into `unacked` (which is the order). */
	private readonly onDocUpdate = (update: Uint8Array, origin: unknown): void => {
		if (this.destroyed || origin === REMOTE) return;
		this.unacked.push(update);
		this.flush();
	};

	/** Send what is waiting, if this connection may: after `Synced`, and with nothing in flight. */
	private flush(): void {
		if (!this.live || this.inFlight !== null || this.unacked.length === 0) return;
		const merged = Y.mergeUpdates(this.unacked);
		if (merged.length <= MAX_UPDATE_BYTES) {
			this.sendEdit(merged, this.unacked.length);
			return;
		}
		const run = this.longestFittingRun();
		if (run !== null) {
			// The whole merge is too big: the longest run from the head that fits goes, the rest wait their
			// turn — one keystroke per `Edit` would leave a long offline stretch saving for minutes.
			this.sendEdit(run.merged, run.count);
			return;
		}
		if (!this.syncOverLimit) {
			// One update over the limit sits at the head. The difference the room would answer may be
			// small — an over-limit paste that was undone again is not in it — so ask for it: another
			// `Sync` on the live socket, and this connection waits for the next `Synced` to send.
			const socket = this.socket;
			if (socket !== null) socket.send(encodeSync(Y.encodeStateVector(this.doc)));
			this.live = false;
			this.setStatus({ kind: 'connecting' });
			return;
		}
		// Even the room's answer could not make these bytes fit: no server will ever take them.
		// Stopped, `refused`, socket closed — and the doc keeps the edit.
		this.stopWith({ kind: 'refused', code: 1009 });
		this.live = false;
		const socket = this.socket;
		if (socket !== null) socket.close(1000);
	}

	/** The longest run from the head of `unacked` whose merge fits, found by halving: merging is the
	 * costly part, so thousands of kept keystrokes cost a dozen merges. Null when even the head alone is
	 * over the limit. Called only when the whole list does not fit. */
	private longestFittingRun(): { merged: Uint8Array; count: number } | null {
		let fits: { merged: Uint8Array; count: number } | null = null;
		let lo = 0;
		let hi = this.unacked.length - 1;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			const merged = Y.mergeUpdates(this.unacked.slice(0, mid));
			if (merged.length <= MAX_UPDATE_BYTES) {
				lo = mid;
				fits = { merged, count: mid };
			} else {
				hi = mid - 1;
			}
		}
		return fits;
	}

	/** Send one `Edit`, in flight until the `Stored` that covers `covers` entries of `unacked` arrives. */
	private sendEdit(update: Uint8Array, covers: number): void {
		const socket = this.socket;
		if (socket !== null) socket.send(encodeEdit(update));
		this.inFlight = covers;
		this.setStatus({ kind: 'saving' });
	}

	private setStatus(status: CollabStatus): void {
		if (this.onStatusCb !== undefined) this.onStatusCb(status);
	}
}
