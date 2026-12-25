// What the editor knows of comments (D-035): the threads standing on each block, as the page hands them over, and the
// writes it may make. The editor never calls the API itself: the page (`collab/comments.svelte.ts`) reads the threads
// and runs the writes, and a read-only page hands no writes at all.

/** One comment as a block's popover shows it. */
export interface CommentView {
	id: string;
	authorId: string;
	author: string;
	body: string;
	createdAt: string;
	editedAt: string | null;
}

/** A thread standing on a block. */
export interface ThreadView {
	id: string;
	blockId: string;
	quote: string | null;
	resolved: { at: string; by: string } | null;
	comments: CommentView[];
}

/** How a comment write ended: `gone` — the page or the comment is no longer there to write to; `invalid` — the text
 * is empty or too long; `failed` — anything else. */
export type CommentResult = { ok: true } | { ok: false; reason: 'gone' | 'invalid' | 'failed' };

/** The writes a block's comments take. None rejects. */
export interface CommentOps {
	create(blockId: string, body: string): Promise<CommentResult>;
	reply(threadId: string, body: string): Promise<CommentResult>;
	setBody(commentId: string, body: string): Promise<CommentResult>;
	remove(commentId: string): Promise<CommentResult>;
	setResolved(threadId: string, resolved: boolean): Promise<CommentResult>;
}

/** What the page hands its editor. */
export interface PageComments {
	/** The threads of each block, the oldest first, resolved ones included. */
	threads: ReadonlyMap<string, readonly ThreadView[]>;
	/** The signed-in member's id: only their own comments offer *Edit* and *Delete*. */
	me: string | null;
	/** Null: the threads can be read only (the page is in the trash). */
	ops: CommentOps | null;
}

/** The badge's number: the comments in the open threads made on the block itself. A thread about a selected text
 * (`quote`) is not counted: its mark in the text shows it. */
export function openCount(threads: readonly ThreadView[] | undefined): number {
	if (threads === undefined) return 0;
	let count = 0;
	for (const thread of threads) {
		if (thread.resolved !== null || thread.quote !== null) continue;
		count += thread.comments.length;
	}
	return count;
}

/** The characters an address never ends with: they close the sentence around it. */
const TRAILING = `.,;:!?'"`;

/** The closing brackets an address keeps only when it opens them too, by their opening one. */
const CLOSERS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** How many times `ch` stands in `text`. */
function countOf(text: string, ch: string): number {
	let n = 0;
	for (const c of text) if (c === ch) n += 1;
	return n;
}

/** The address `raw` without what belongs to the text after it: trailing punctuation, and a closing bracket the
 * address does not open. */
function trimAddress(raw: string): string {
	let end = raw.length;
	while (end > 0) {
		const last = raw[end - 1];
		if (TRAILING.includes(last)) {
			end -= 1;
			continue;
		}
		const opener = CLOSERS[last];
		if (opener === undefined) break;
		const head = raw.slice(0, end);
		if (countOf(head, last) <= countOf(head, opener)) break;
		end -= 1;
	}
	return raw.slice(0, end);
}

/** `body` cut into text and its `http://` / `https://` addresses, in order; the parts joined give `body` back. A
 * trailing `.,;:!?'"` and a closing bracket the address does not open belong to the text. */
export function linkParts(body: string): { text: string; href?: string }[] {
	const parts: { text: string; href?: string }[] = [];
	const pattern = /https?:\/\/[^\s<>]+/gi;
	let at = 0;
	for (const match of body.matchAll(pattern)) {
		const start = match.index;
		const address = trimAddress(match[0]);
		// `https://` alone, or one followed only by punctuation, is no address.
		if (address.length <= match[0].indexOf('//') + 2) continue;
		if (start > at) parts.push({ text: body.slice(at, start) });
		parts.push({ text: address, href: address });
		at = start + address.length;
	}
	if (at < body.length) parts.push({ text: body.slice(at) });
	return parts;
}

/** Ctrl+Shift+M or Cmd+Shift+M, on any layout: the key is read by its place (`KeyM`) or its letter; never with
 * Alt. */
export function isCommentKey(event: KeyboardEvent): boolean {
	if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return false;
	return event.code === 'KeyM' || event.key === 'm' || event.key === 'M';
}
