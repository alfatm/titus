/**
 * The hand-off between the Inbox and the page's view, as `block-jump.svelte.ts` is for a block: a row asks for its
 * thread, and the view of its page, once its document shows, opens the thread where it stands now. One jump at a time —
 * the last ask wins.
 */
import { JUMP_TTL_MS } from '#lib/editor/block-jump.svelte';

/** A jump to a comment thread, asked for by the Inbox. */
export interface ThreadJump {
	pageId: string;
	threadId: string;
	/** `Date.now()` when it was asked for. */
	at: number;
}

class ThreadJumpState {
	/** The jump waiting for its page's view; a new object on every request, so the same thread twice is two jumps. */
	pending: ThreadJump | null = $state(null);
}

export const threadJump: ThreadJumpState = new ThreadJumpState();

/** Ask the view of `pageId` to open thread `threadId`. */
export function requestThreadJump(pageId: string, threadId: string): void {
	threadJump.pending = { pageId, threadId, at: Date.now() };
}

/**
 * The thread to open on `pageId`, taken: the pending jump is cleared, and a second call answers null. A jump for another
 * page stays pending, untouched. One older than `JUMP_TTL_MS` has missed its page showing: it is dropped, and the answer
 * is null.
 */
export function takeThreadJump(pageId: string): string | null {
	const jump = threadJump.pending;
	if (jump === null || jump.pageId !== pageId) return null;
	threadJump.pending = null;
	if (Date.now() - jump.at > JUMP_TTL_MS) return null;
	return jump.threadId;
}
