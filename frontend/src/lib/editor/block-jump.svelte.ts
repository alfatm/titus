/**
 * The hand-off between the search dialog and the page's view: a hit naming a block asks for a jump,
 * and the page that shows reveals it (offidia calls `revealBlock` right in `choose`; Titus may first
 * have to go to another page, whose view must find the jump waiting). One jump at a time — the last
 * ask wins, and its page's view takes it once the document shows. A view that stands holds the jump asked for its page
 * however long the document takes; a view left first drops it, so opening the page later by hand jumps nowhere.
 */

/** How long a jump waits for a view of its page to take it up: the socket's join budget. */
export const JUMP_TTL_MS = 30_000;

/** A jump to a block, asked for by search, a block link or the Inbox. */
export interface BlockJump {
	pageId: string;
	blockId: string;
	/** The Inbox led here: the member's entry about the block is read once the block shows (D-036). */
	told: boolean;
	/** `Date.now()` when it was asked for. */
	at: number;
	/** A view of its page stands and holds it: no longer bound by `JUMP_TTL_MS`. */
	held: boolean;
}

class BlockJumpState {
	/** The jump waiting for its page's view; a new object on every request, so the same block twice is two jumps. */
	pending: BlockJump | null = $state(null);
}

export const blockJump: BlockJumpState = new BlockJumpState();

/** Ask the view of `pageId` to show block `blockId`; `told` when the Inbox asks. Asked again for the very block that
 * is pending, a `told` that stands is kept: the address's hash asks for the block after the Inbox did. */
export function requestBlockJump(pageId: string, blockId: string, told = false): void {
	const was = blockJump.pending;
	const same = was !== null && was.pageId === pageId && was.blockId === blockId;
	blockJump.pending = { pageId, blockId, told: told || (same && was.told), at: Date.now(), held: false };
}

/** The view of `pageId` stands: it holds the pending jump for its page, which then waits for the document however long
 * it takes. A jump already past `JUMP_TTL_MS`, or one for another page, is left as it is. */
export function holdBlockJump(pageId: string): void {
	const jump = blockJump.pending;
	if (jump === null || jump.pageId !== pageId || jump.held || Date.now() - jump.at > JUMP_TTL_MS) return;
	blockJump.pending = { ...jump, held: true };
}

/** The view of `pageId` is left: the jump pending for its page goes with it. One for another page stays. */
export function dropBlockJump(pageId: string): void {
	if (blockJump.pending?.pageId === pageId) blockJump.pending = null;
}

/**
 * The jump to make on `pageId`, taken: the pending jump is cleared, and a second call answers
 * null. A jump for another page stays pending, untouched. One older than `JUMP_TTL_MS` that no view held has missed
 * its page showing: it is dropped, and the answer is null.
 */
export function takeBlockJump(pageId: string): BlockJump | null {
	const jump = blockJump.pending;
	if (jump === null || jump.pageId !== pageId) return null;
	blockJump.pending = null;
	if (!jump.held && Date.now() - jump.at > JUMP_TTL_MS) return null;
	return jump;
}
