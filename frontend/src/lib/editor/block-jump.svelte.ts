/**
 * The hand-off between the search dialog and the page's view: a hit naming a block asks for a jump,
 * and the page that shows reveals it (offidia calls `revealBlock` right in `choose`; Titus may first
 * have to go to another page, whose view must find the jump waiting). One jump at a time — the last
 * ask wins, and its page's view takes it once the document shows.
 */

/** How long a jump waits for its page to show: the socket's join budget. */
export const JUMP_TTL_MS = 30_000;

/** A jump to a block, asked for by search (later by block links). */
export interface BlockJump {
	pageId: string;
	blockId: string;
	/** `Date.now()` when it was asked for. */
	at: number;
}

class BlockJumpState {
	/** The jump waiting for its page's view; a new object on every request, so the same block twice is two jumps. */
	pending: BlockJump | null = $state(null);
}

export const blockJump: BlockJumpState = new BlockJumpState();

/** Ask the view of `pageId` to show block `blockId`. */
export function requestBlockJump(pageId: string, blockId: string): void {
	blockJump.pending = { pageId, blockId, at: Date.now() };
}

/**
 * The block to jump to on `pageId`, taken: the pending jump is cleared, and a second call answers
 * null. A jump for another page stays pending, untouched. One older than `JUMP_TTL_MS` has missed
 * its page showing: it is dropped, and the answer is null.
 */
export function takeBlockJump(pageId: string): string | null {
	const jump = blockJump.pending;
	if (jump === null || jump.pageId !== pageId) return null;
	blockJump.pending = null;
	if (Date.now() - jump.at > JUMP_TTL_MS) return null;
	return jump.blockId;
}
