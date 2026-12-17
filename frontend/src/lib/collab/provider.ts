// Keeps one `Y.Doc` in step with the page's room over the co-editing wire (`wire.ts`, and the server's
// `backend/crates/collab/src/wire.rs`, which is the contract). No UI here: the page route of the next
// lane mounts this and shows its status.
//
// The rule this holds — never lose an edit — is D-013: **the doc is the queue**. Edits are not kept in a
// resend list that could miss an update merged into one; they live in the doc, and after every `Synced`
// the provider sends everything the room's state vector says it lacks, as one diff. That resend covers
// every close: an `Edit` that got no `Stored` may or may not be stored, and Yjs updates are idempotent,
// so sending it again is harmless (D-008). At most one edit is in flight at a time; the server answers
// `Stored` when it has written one, and only then does the next go.
//
// What the provider never does: throw away what is in the tab. When it cannot send — a single update
// over the server's 1 MiB limit, bytes it would refuse — it says so (`refused`), stops, and the doc
// keeps the edit.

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
	/** Asked after an attempt that closed without ever opening (a refused handshake shows only as a close):
	 * the next lane answers it from the session and page APIs. Default: always `'retry'`. */
	check?: () => Promise<'retry' | 'signed-out' | 'gone'>;
	onStatus?: (status: CollabStatus) => void;
	onPresence?: (conn: bigint, user: string, payload: Uint8Array) => void;
	onLeft?: (conn: bigint) => void;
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

export class CollabProvider {
	private readonly doc: Y.Doc;
	private readonly url: string;
	private readonly openSocket: (url: string) => SocketLike;
	private readonly check: () => Promise<'retry' | 'signed-out' | 'gone'>;
	private readonly onStatusCb: ((status: CollabStatus) => void) | undefined;
	private readonly onPresenceCb: ((conn: bigint, user: string, payload: Uint8Array) => void) | undefined;
	private readonly onLeftCb: ((conn: bigint) => void) | undefined;
	private readonly delays: readonly number[];

	/** The edits waiting to go. The doc holds them too — this only orders the sends, and every close or
	 * `Synced` drops it, because the next `Synced` diff resends whatever the room lacks. */
	private queue: Uint8Array[] = [];
	/** Whether one `Edit` sits between here and the server's `Stored`. */
	private inFlight = false;
	/** The current socket, and whether this connection has seen its `Synced` (only then may it send). */
	private socket: SocketLike | null = null;
	private live = false;
	/** Attempts since the last `Synced`, which picks the next wait; reset by every `Synced`. */
	private attempt = 0;
	/** A terminal stop the caller did not ask for: `signed-out`, `gone`, `refused`. No close or timer
	 * reconnects after it. */
	private stopped = false;
	private destroyed = false;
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
		this.delays = options.delays ?? DEFAULT_DELAYS;
		this.syncedPromise = new Promise<void>((resolve) => {
			this.resolveSynced = resolve;
		});
		this.doc.on('update', this.onDocUpdate);
	}

	/** Open the first connection. */
	start(): void {
		if (this.destroyed || this.stopped || this.socket !== null || this.timer !== null) return;
		this.connect();
	}

	/** Resolves once the first `Synced` has been applied. */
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

	/** One attempt: open, and wait for the handshake. */
	private connect(): void {
		this.setStatus({ kind: 'connecting' });
		const socket = this.openSocket(this.url);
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
			// Drop the queue and the in-flight flag: the doc holds every byte, and the next `Synced`
			// diff resends whatever the room lacks (D-013).
			this.queue = [];
			this.inFlight = false;
			this.afterClose(opened, ev.code);
		};
		// `onerror` always runs before the `close` that follows it, which decides what happens next.
		socket.onerror = () => {};
	}

	/** What an ended attempt means: stop with a named status, or schedule the next attempt. */
	private afterClose(opened: boolean, code: number): void {
		if (!opened) {
			// A handshake the server refused never shows a code: ask what it refused.
			void this.check().then((answer) => {
				if (this.destroyed || this.stopped) return;
				if (answer === 'retry') this.retry();
				else this.stopWith(answer === 'gone' ? { kind: 'gone' } : { kind: 'signed-out' });
			});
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
			case 'synced':
				this.onSynced(frame.update, frame.state);
				return;
			case 'edit':
				Y.applyUpdate(this.doc, frame.update, REMOTE);
				return;
			case 'presence':
				if (this.onPresenceCb !== undefined) this.onPresenceCb(frame.conn, frame.user, frame.payload);
				return;
			case 'left':
				if (this.onLeftCb !== undefined) this.onLeftCb(frame.conn);
				return;
			case 'stored': {
				// The server has written the edit. It is in the room; the doc already held it.
				this.inFlight = false;
				if (this.queue.length > 0) this.flush();
				else this.setStatus({ kind: 'synced' });
				return;
			}
		}
	}

	/** The room's answer to `Sync`: catch the doc up, then send everything the room lacks — the one diff
	 * that replaces every queued and in-flight edit, whoever made them and when (D-013). */
	private onSynced(update: Uint8Array, state: Uint8Array): void {
		Y.applyUpdate(this.doc, update, REMOTE);
		const diff = Y.encodeStateAsUpdate(this.doc, state);
		this.queue = [];
		this.live = true;
		this.attempt = 0;
		this.resolveSynced();
		if (isEmptyUpdate(diff)) {
			this.inFlight = false;
			this.setStatus({ kind: 'synced' });
			return;
		}
		if (!this.sendUpdate(diff)) return; // over the limit: `refused`, and the doc keeps it
		this.setStatus({ kind: 'saving' });
	}

	// ---- sending ---------------------------------------------------------------------

	/** A local edit: into the doc (which is the truth) and into the queue (which is only the order). */
	private readonly onDocUpdate = (update: Uint8Array, origin: unknown): void => {
		if (this.destroyed || origin === REMOTE) return;
		this.queue.push(update);
		this.flush();
	};

	/** Send what is waiting, if this connection may: after `Synced`, and with nothing in flight. */
	private flush(): void {
		if (!this.live || this.inFlight || this.queue.length === 0) return;
		const merged = Y.mergeUpdates(this.queue);
		if (merged.length <= MAX_UPDATE_BYTES) {
			this.queue = [];
			this.sendUpdate(merged);
			return;
		}
		const first = this.queue[0];
		if (first.length <= MAX_UPDATE_BYTES) {
			// The merge is too big but this one fits: it goes, the rest wait their turn.
			this.queue = this.queue.slice(1);
			this.sendUpdate(first);
			return;
		}
		// A single update over the limit: no server will ever take these bytes. `sendUpdate` refuses it —
		// stopped, `refused`, socket closed — and the doc keeps the edit.
		this.sendUpdate(first);
	}

	/** One `Edit` in flight. Returns whether it went; `false` means these bytes are over the limit and
	 * the provider stopped, refused. */
	private sendUpdate(update: Uint8Array): boolean {
		if (update.length > MAX_UPDATE_BYTES) {
			this.stopWith({ kind: 'refused', code: 1009 });
			this.live = false;
			if (this.socket !== null) this.socket.close(1000);
			return false;
		}
		this.inFlight = true;
		if (this.socket !== null) this.socket.send(encodeEdit(update));
		this.setStatus({ kind: 'saving' });
		return true;
	}

	private setStatus(status: CollabStatus): void {
		if (this.onStatusCb !== undefined) this.onStatusCb(status);
	}
}

/** Whether this is an update carrying nothing: v1 encodes an empty update as exactly no structs and no
 * deletions — `[0, 0]`, pinned in the tests against `Y.encodeStateAsUpdate(new Y.Doc())`. */
function isEmptyUpdate(update: Uint8Array): boolean {
	return update.length === 2 && update[0] === 0 && update[1] === 0;
}
