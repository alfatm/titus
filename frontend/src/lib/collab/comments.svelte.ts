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
import type { CommentOps, CommentRange, CommentResult, TextCommentResult, ThreadView } from '#lib/editor/comments';
import type { MentionPerson } from '#lib/editor/page-ops';

/** The threads query of page `id`: one per page, shared; never served stale. */
export function commentsOptions(id: string): QueryOptionsResult<CommentThread[]> & { staleTime: 0 } {
	return { ...api.commentsservice.list.queryOptions({ id }), staleTime: 0 };
}

/** A thread of the answer as the editor shows it. */
export function viewOf(thread: CommentThread): ThreadView {
	const resolvedAt = thread.resolved_at;
	return {
		id: thread.id,
		blockId: thread.block_id ?? null,
		quote: thread.quote ?? null,
		resolved:
			resolvedAt === undefined || resolvedAt === null ? null : { at: resolvedAt, by: thread.resolved_by?.name ?? '' },
		comments: thread.comments.map((comment) => ({
			id: comment.id,
			authorId: comment.author.id,
			author: comment.author.name,
			body: comment.body,
			mentions: comment.mentions.map((one) => ({ id: one.id, name: one.name })),
			createdAt: comment.created_at,
			editedAt: comment.edited_at ?? null
		}))
	};
}

/** The answer by block, in its order; a thread of the whole page is in no entry. */
export function threadsByBlock(answer: readonly CommentThread[] | undefined): ReadonlyMap<string, ThreadView[]> {
	const byBlock = new Map<string, ThreadView[]>();
	if (answer === undefined) return byBlock;
	for (const thread of answer) {
		const blockId = thread.block_id;
		if (blockId === undefined || blockId === null) continue;
		const view = viewOf(thread);
		const list = byBlock.get(blockId);
		if (list === undefined) byBlock.set(blockId, [view]);
		else list.push(view);
	}
	return byBlock;
}

/** The threads of the page as a whole, in the answer's order. */
export function pageThreads(answer: readonly CommentThread[] | undefined): ThreadView[] {
	if (answer === undefined) return [];
	const own: ThreadView[] = [];
	for (const thread of answer) {
		if (thread.block_id === undefined || thread.block_id === null) own.push(viewOf(thread));
	}
	return own;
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

/** A comment on a text refused: the words reading otherwise by now, or as any other write is refused. */
function textRefusal(error: unknown): TextCommentResult {
	if (error instanceof RpcError && error.is('comment_text_changed')) return { ok: false, reason: 'changed' };
	const result = refusal(error);
	return result.ok ? { ok: false, reason: 'failed' } : result;
}

/** The writes over page `id`, their answers in `client`'s cache, and the members from it. `settled` answers once this tab's own edits are
 * stored (true) or could not be (false); a comment on a text waits for it, for the server reads the words it holds.
 * `offline` answers whether this tab cannot reach the server now: a write that fails meanwhile says so (`offline`). */
export function commentOps(
	id: string,
	client: QueryClient,
	calls: CommentCalls = API_CALLS,
	settled: () => Promise<boolean> = async () => true,
	offline: () => boolean = () => false
): CommentOps {
	const key = commentsOptions(id).queryKey;

	/** A write that failed while this tab cannot reach the server, said as that; any other answer as it is. */
	function said<R extends CommentResult | TextCommentResult>(result: R): R {
		if (result.ok || result.reason !== 'failed' || !offline()) return result;
		return { ok: false, reason: 'offline' } as R;
	}

	/** A write's answer put into the cache at once, then the page's threads asked again. */
	function take(answer: CommentThread | null, commentId?: string): void {
		client.setQueryData<CommentThread[]>(key, (old) =>
			old === undefined ? undefined : threadsAfter(old, answer, commentId)
		);
		void client.invalidateQueries({ queryKey: key });
	}

	/** One call, its answer taken in. */
	async function write(run: () => Promise<CommentThread | null>, commentId?: string): Promise<CommentResult> {
		let answer: CommentThread | null;
		try {
			answer = await run();
		} catch (error) {
			return said(refusal(error));
		}
		take(answer, commentId);
		return { ok: true };
	}

	/** A thread on a text: once this tab's edits are stored, the words asked where they stand now, then sent. */
	async function createOnText(
		blockId: string,
		body: string,
		range: () => CommentRange | null
	): Promise<TextCommentResult> {
		let stored: boolean;
		try {
			stored = await settled();
		} catch {
			stored = false;
		}
		if (!stored) return said<TextCommentResult>({ ok: false, reason: 'failed' });
		const at = range();
		if (at === null) return { ok: false, reason: 'changed' };
		let answer: CommentThread;
		try {
			answer = await calls.create({ page_id: id, block_id: blockId, body, range: at });
		} catch (error) {
			return said(textRefusal(error));
		}
		take(answer);
		return { ok: true, thread: answer.id };
	}

	return {
		create: (blockId, body) =>
			write(() => calls.create(blockId === null ? { page_id: id, body } : { page_id: id, block_id: blockId, body })),
		createOnText,
		reply: (threadId, body) => write(() => calls.reply({ thread_id: threadId, body })),
		setBody: (commentId, body) => write(() => calls.setBody({ comment_id: commentId, body })),
		remove: (commentId) => write(() => calls.delete({ comment_id: commentId }), commentId),
		setResolved: (threadId, resolved) => write(() => calls.setResolved({ thread_id: threadId, resolved })),
		people: () => membersOf(client)
	};
}

/** The member list's answer is asked again once older than this. */
const PEOPLE_FRESH_MS = 30_000;

/** Every member as a comment's field lists them: the shared member list's cache, served while 30 s fresh. */
async function membersOf(client: QueryClient): Promise<MentionPerson[]> {
	const members = await client.fetchQuery({ ...api.membersservice.list.queryOptions(), staleTime: PEOPLE_FRESH_MS });
	return members.map((member) => ({ id: member.id, name: member.name, email: member.email ?? null }));
}
