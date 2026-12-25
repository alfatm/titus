/**
 * The collab fake room: a `FakeSocket` a test drives as the server, and the frame builders for the
 * wire of `#lib/collab/wire`. Moved whole out of `provider.test.ts` so the live-page tests mount the
 * same fake; the provider tests import everything from here.
 */

import * as Y from 'yjs';

import type { SocketLike } from '#lib/collab/provider';

export class FakeSocket implements SocketLike {
	binaryType = 'blob';
	readonly readyState = 1;
	onopen: ((ev: unknown) => void) | null = null;
	onmessage: ((ev: { data: unknown }) => void) | null = null;
	onclose: ((ev: { code: number }) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	/** Everything the provider sent, as messages arrived. */
	readonly sent: Uint8Array[] = [];
	closeCode: number | null = null;

	send(data: Uint8Array): void {
		this.sent.push(data);
	}

	close(code?: number): void {
		this.closeCode = code ?? 1005;
		this.onclose?.({ code: this.closeCode });
	}

	// The room's side, called by the tests:
	serverOpen(): void {
		this.onopen?.({});
	}
	serverSend(frame: Uint8Array): void {
		// A fresh buffer, as a received message is one: the provider reads `data` as an `ArrayBuffer`.
		const copy = new Uint8Array(frame.length);
		copy.set(frame);
		this.onmessage?.({ data: copy.buffer });
	}
	serverClose(code: number): void {
		this.onclose?.({ code });
	}
}

export function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** The server's `Synced` as exact bytes: tag, u32 LE length, update, state to the end. */
export function syncedBytes(update: Uint8Array, state: Uint8Array): Uint8Array {
	const out = new Uint8Array(5 + update.length + state.length);
	out[0] = 0x00;
	new DataView(out.buffer).setUint32(1, update.length, true);
	out.set(update, 5);
	out.set(state, 5 + update.length);
	return out;
}

/** The room's `Synced` to the client's state vector: what it lacks, then the room's own vector. */
export function syncedFrame(room: Y.Doc, clientStateVector: Uint8Array): Uint8Array {
	return syncedBytes(Y.encodeStateAsUpdate(room, clientStateVector), Y.encodeStateVector(room));
}

export function editFrame(update: Uint8Array): Uint8Array {
	return new Uint8Array([0x01, ...update]);
}

export function presenceFrame(conn: bigint, user: Uint8Array, payload: Uint8Array): Uint8Array {
	const head = new Uint8Array(9);
	head[0] = 0x02;
	new DataView(head.buffer).setBigUint64(1, conn, true);
	return concat(head, user, payload);
}

export function leftFrame(conn: bigint): Uint8Array {
	const out = new Uint8Array(9);
	out[0] = 0x03;
	new DataView(out.buffer).setBigUint64(1, conn, true);
	return out;
}

export const STORED = new Uint8Array([0x04]);

export const COMMENTS = new Uint8Array([0x05]);

export const INBOX = new Uint8Array([0x06]);

/** A client message as the room reads it: the tag and the body. */
export function clientFrame(message: Uint8Array): { tag: number; body: Uint8Array } {
	return { tag: message[0], body: message.subarray(1) };
}
