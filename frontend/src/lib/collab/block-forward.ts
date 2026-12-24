// Where a block a move took went (D-022, D-034): the open page asks when a block it was asked to show is not in its
// document; `resolveBlocks` follows the forwards the move filed. A block moved a moment ago is followed too: the
// forward is filed with the move, while the index reads the target page seconds later (`pending` there), and the
// target's document already holds the block.

import { api } from '#lib/api';

/** The page and block that block `blockId` of page `pageId` stands as now, when a move took it (`moved`, or
 * `pending` where a move took it, the index not having read the target yet); null for every other answer — it
 * stands there, is gone or in the trash, the index has not read it yet where it was asked — and when the call
 * fails. */
export async function movedTo(pageId: string, blockId: string): Promise<{ pageId: string; blockId: string } | null> {
	let answers;
	try {
		answers = await api.pagesservice.resolveBlocks.call({ refs: [{ page_id: pageId, block_id: blockId }] });
	} catch {
		return null;
	}
	const answer = answers[0];
	if (answer === undefined) return null;
	const elsewhere = answer.current_page_id !== pageId || answer.current_block_id !== blockId;
	const followed = answer.state === 'moved' || (answer.state === 'pending' && elsewhere);
	if (!followed) return null;
	return { pageId: answer.current_page_id, blockId: answer.current_block_id };
}
