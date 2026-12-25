// A page's comment threads (D-035): one query per page, read once this tab has joined the room and again each time
// the room says they changed, and the writes over them. Each write puts the thread it answers into the cache at once,
// so a comment shows exactly when its field empties, then asks the page's threads again.

import type { QueryClient } from '@tanstack/svelte-query';

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type {
	CommentBodySetInput,
	CommentCreateInput,
	CommentDeleteInput,
	CommentReplyInput,
	CommentResolvedSetInput,
	CommentThread,
	QueryOptionsResult
} from '#lib/api/generated';
import type { CommentOps, CommentResult, ThreadView } from '#lib/editor/comments';

/** The threads query of page `id`: one per page, shared; never served stale. */
export function commentsOptions(id: string): QueryOptionsResult<CommentThread[]> & { staleTime: 0 } {
	return { ...api.commentsservice.list.queryOptions({ id }), staleTime: 0 };
}

/** The answer by block, in its order; a thread of the whole page is in no entry. */
export function threadsByBlock(answer: readonly CommentThread[] | undefined): ReadonlyMap<string, ThreadView[]> {
	const byBlock = new Map<string, ThreadView[]>();
	if (answer === undefined) return byBlock;
	for (const thread of answer) {
		const blockId = thread.block_id;
		if (blockId === undefined || blockId === null) continue;
		const resolvedAt = thread.resolved_at;
		const view: ThreadView = {
			id: thread.id,
			blockId,
			quote: thread.quote ?? null,
			resolved:
				resolvedAt === undefined || resolvedAt === null
					? null
					: { at: resolvedAt, by: thread.resolved_by?.name ?? '' },
			comments: thread.comments.map((comment) => ({
				id: comment.id,
				authorId: comment.author.id,
				author: comment.author.name,
				body: comment.body,
				createdAt: comment.created_at,
				editedAt: comment.edited_at ?? null
			}))
		};
		const list = byBlock.get(blockId);
		if (list === undefined) byBlock.set(blockId, [view]);
		else list.push(view);
	}
	return byBlock;
}

/** The page's threads once a write answered `thread`: it takes its own place, or stands last; `null` takes the thread
 * holding comment `commentId` out. */
export function threadsAfter(
	list: readonly CommentThread[],
	thread: CommentThread | null,
	commentId?: string
): CommentThread[] {
	if (thread === null) {
		return list.filter((one) => !one.comments.some((comment) => comment.id === commentId));
	}
	const at = list.findIndex((one) => one.id === thread.id);
	if (at < 0) return [...list, thread];
	const next = [...list];
	next[at] = thread;
	return next;
}

/** The five calls the writes make; a test hands its own. */
export interface CommentCalls {
	create(input: CommentCreateInput): Promise<CommentThread>;
	reply(input: CommentReplyInput): Promise<CommentThread>;
	setBody(input: CommentBodySetInput): Promise<CommentThread>;
	delete(input: CommentDeleteInput): Promise<CommentThread | null>;
	setResolved(input: CommentResolvedSetInput): Promise<CommentThread>;
}

/** The API's own calls. */
const API_CALLS: CommentCalls = {
	create: (input) => api.commentsservice.create.call(input),
	reply: (input) => api.commentsservice.reply.call(input),
	setBody: (input) => api.commentsservice.setBody.call(input),
	delete: (input) => api.commentsservice.delete.call(input),
	setResolved: (input) => api.commentsservice.setResolved.call(input)
};

/** What a write's thrown error says to the member: the page or the comment is gone (or is not theirs to change), the
 * text is refused, or anything else — warned about in the console. */
function refusal(error: unknown): CommentResult {
	if (error instanceof RpcError) {
		if (error.is('not_found') || error.is('page_trashed') || error.is('comment_not_yours')) {
			return { ok: false, reason: 'gone' };
		}
		if (error.is('comment_invalid')) return { ok: false, reason: 'invalid' };
	}
	console.warn('could not write a comment', error);
	return { ok: false, reason: 'failed' };
}

/** The writes over page `id`, their answers in `client`'s cache. */
export function commentOps(id: string, client: QueryClient, calls: CommentCalls = API_CALLS): CommentOps {
	const key = commentsOptions(id).queryKey;

	/** One call; its answer put into the cache at once, then the page's threads asked again. */
	async function write(run: () => Promise<CommentThread | null>, commentId?: string): Promise<CommentResult> {
		let answer: CommentThread | null;
		try {
			answer = await run();
		} catch (error) {
			return refusal(error);
		}
		client.setQueryData<CommentThread[]>(key, (old) =>
			old === undefined ? undefined : threadsAfter(old, answer, commentId)
		);
		void client.invalidateQueries({ queryKey: key });
		return { ok: true };
	}

	return {
		create: (blockId, body) => write(() => calls.create({ page_id: id, block_id: blockId, body })),
		reply: (threadId, body) => write(() => calls.reply({ thread_id: threadId, body })),
		setBody: (commentId, body) => write(() => calls.setBody({ comment_id: commentId, body })),
		remove: (commentId) => write(() => calls.delete({ comment_id: commentId }), commentId),
		setResolved: (threadId, resolved) => write(() => calls.setResolved({ thread_id: threadId, resolved }))
	};
}
