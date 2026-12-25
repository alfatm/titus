/**
 * The hand-off between the Inbox and the page's view, as `block-jump.svelte.ts` is for a block: a row asks for its
 * thread, and the view of its page, once its document shows, opens the thread where it stands now. One jump at a time —
 * the last ask wins. A view that stands holds the jump asked for its page however long the document takes; a view left
 * first drops it.
 */
import { JUMP_TTL_MS } from '#lib/editor/block-jump.svelte';

/** A jump to a comment thread, asked for by the Inbox. */
export interface ThreadJump {
	pageId: string;
	threadId: string;
	/** `Date.now()` when it was asked for. */
	at: number;
	/** A view of its page stands and holds it: no longer bound by `JUMP_TTL_MS`. */
	held: boolean;
}

class ThreadJumpState {
	/** The jump waiting for its page's view; a new object on every request, so the same thread twice is two jumps. */
	pending: ThreadJump | null = $state(null);
}

export const threadJump: ThreadJumpState = new ThreadJumpState();

/** Ask the view of `pageId` to open thread `threadId`. */
export function requestThreadJump(pageId: string, threadId: string): void {
	threadJump.pending = { pageId, threadId, at: Date.now(), held: false };
}

/** The view of `pageId` stands: it holds the pending jump for its page, as `holdBlockJump` does. */
export function holdThreadJump(pageId: string): void {
	const jump = threadJump.pending;
	if (jump === null || jump.pageId !== pageId || jump.held || Date.now() - jump.at > JUMP_TTL_MS) return;
	threadJump.pending = { ...jump, held: true };
}

/** The view of `pageId` is left: the jump pending for its page goes with it. One for another page stays. */
export function dropThreadJump(pageId: string): void {
	if (threadJump.pending?.pageId === pageId) threadJump.pending = null;
}

/**
 * The thread to open on `pageId`, taken: the pending jump is cleared, and a second call answers null. A jump for another
 * page stays pending, untouched. One older than `JUMP_TTL_MS` that no view held has missed its page showing: it is
 * dropped, and the answer is null.
 */
export function takeThreadJump(pageId: string): string | null {
	const jump = threadJump.pending;
	if (jump === null || jump.pageId !== pageId) return null;
	threadJump.pending = null;
	if (!jump.held && Date.now() - jump.at > JUMP_TTL_MS) return null;
	return jump.threadId;
}
