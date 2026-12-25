// What the editor knows of comments (D-035): the threads standing on each block, as the page hands them over, and the
// writes it may make. The editor never calls the API itself: the page (`collab/comments.svelte.ts`) reads the threads
// and runs the writes, and a read-only page hands no writes at all.

import type { Mentioned } from './comment-mentions';
import { marksOf } from './model/comment-marks';
import type { MarkFilter } from './model/comment-marks';
import type { PageModel } from './model/page';
import type { BlockView } from './model/schema';
import type { MentionPerson } from './page-ops';

/** One comment as a block's popover shows it. */
export interface CommentView {
	id: string;
	authorId: string;
	author: string;
	body: string;
	/** The members `body` names, by the name they have now. */
	mentions: readonly Mentioned[];
	createdAt: string;
	editedAt: string | null;
}

/** A thread standing on a block, or on the page as a whole. */
export interface ThreadView {
	id: string;
	/** null: the page as a whole. */
	blockId: string | null;
	quote: string | null;
	resolved: { at: string; by: string } | null;
	comments: CommentView[];
}

/** How a comment write ended: `gone` — the page or the comment is no longer there to write to; `invalid` — the text
 * is empty or too long; `offline` — it failed while this tab could not reach the server; `failed` — anything else. */
export type CommentResult = { ok: true } | { ok: false; reason: 'gone' | 'invalid' | 'offline' | 'failed' };

/** `CommentRangeInput`, as the editor hands it over. */
export interface CommentRange {
	row?: string;
	col?: string;
	start: number;
	end: number;
	text: string;
}

/** `changed`: the words no longer read as they did; `failed` too when this tab's edits could not be stored first, or
 * `offline` when that is because this tab cannot reach the server. */
export type TextCommentResult =
	| { ok: true; thread: string }
	| { ok: false; reason: 'gone' | 'invalid' | 'offline' | 'failed' | 'changed' };

/** The writes a page's comments take, none of which rejects, and the members a comment may name. */
export interface CommentOps {
	/** A thread on block `blockId`; null: on the page as a whole. */
	create(blockId: string | null, body: string): Promise<CommentResult>;
	/** A thread on a text of block `blockId`. `range` is asked once this tab's own edits are stored, for a peer may have
	 * moved the words meanwhile; null from it is `changed`, and nothing is sent. */
	createOnText(blockId: string, body: string, range: () => CommentRange | null): Promise<TextCommentResult>;
	reply(threadId: string, body: string): Promise<CommentResult>;
	setBody(commentId: string, body: string): Promise<CommentResult>;
	remove(commentId: string): Promise<CommentResult>;
	setResolved(threadId: string, resolved: boolean): Promise<CommentResult>;
	/** Every member; it may reject. */
	people(): Promise<readonly MentionPerson[]>;
}

/** What the page hands its editor. */
export interface PageComments {
	/** The threads of each block, the oldest first, resolved ones included. */
	threads: ReadonlyMap<string, readonly ThreadView[]>;
	/** The signed-in member's id: only their own comments offer *Edit* and *Delete*. */
	me: string | null;
	/** Null: the threads can be read only (the page is in the trash). */
	ops: CommentOps | null;
	/** What was typed in a comment field and not sent, by field: the member's, kept in this browser beyond the page.
	 * Reactive: the same thread shown in two places has one unsent reply. */
	drafts: Map<string, string>;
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

/** The open threads about a selected text: the ones whose marks are lit. */
export function openTexts(threads: PageComments['threads']): ReadonlySet<string> {
	const open = new Set<string>();
	for (const list of threads.values()) {
		for (const thread of list) if (thread.quote !== null && thread.resolved === null) open.add(thread.id);
	}
	return open;
}

/** The thread `id`, wherever it was made; undefined when the page has none. */
export function threadOf(threads: PageComments['threads'], id: string): ThreadView | undefined {
	for (const list of threads.values()) {
		const found = list.find((thread) => thread.id === id);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** The threads a block's own popover shows: those made on the block itself, and the resolved ones about its text,
 * which no mark leads to any more. An open one about its text stands at its mark. */
export function blockThreads(threads: readonly ThreadView[] | undefined): ThreadView[] {
	if (threads === undefined) return [];
	return threads.filter((thread) => thread.quote === null || thread.resolved !== null);
}

/** A thread and where it stands now: on the page as a whole, on a block, or nowhere — its block, or every mark of its
 * text, is gone. */
export interface PlacedThread {
	thread: ThreadView;
	at: { kind: 'page' } | { kind: 'block'; blockId: string } | { kind: 'gone' };
}

/** `threads` with their places among the live `blocks`, in the page's order: the page's own first, then by block, those
 * without a place last; within one place as they came. A thread about a text stands at the first block whose text, or
 * a cell of whose table, holds its mark, whatever block it was made on: a split, a merge and a move within the page
 * carry the mark along. A block that shows no text has no `html`, so a text turned into such a block reads as gone. */
export function placeThreads(blocks: readonly BlockView[], threads: readonly ThreadView[]): PlacedThread[] {
	const indexOf = new Map<string, number>();
	const markedAt = new Map<string, number>();
	const mark = (html: string, at: number): void => {
		for (const thread of marksOf(html)) if (!markedAt.has(thread)) markedAt.set(thread, at);
	};
	blocks.forEach((block, at) => {
		indexOf.set(block.id, at);
		mark(block.html ?? '', at);
		for (const row of block.table?.rows ?? []) for (const cell of row.cells) mark(cell.html, at);
	});
	const ranked = threads.map((thread) => {
		if (thread.blockId === null) return { thread, at: -1 };
		const at = thread.quote === null ? indexOf.get(thread.blockId) : markedAt.get(thread.id);
		return { thread, at };
	});
	// The sort is stable: within one place the threads keep the order they came in.
	ranked.sort((a, b) => (a.at ?? Number.POSITIVE_INFINITY) - (b.at ?? Number.POSITIVE_INFINITY));
	return ranked.map(({ thread, at }): PlacedThread => {
		if (at === -1) return { thread, at: { kind: 'page' } };
		if (at === undefined) return { thread, at: { kind: 'gone' } };
		return { thread, at: { kind: 'block', blockId: blocks[at].id } };
	});
}

/** The words a paste is about to replace: the selection inside one editable, block `id`'s text or its cell `cell`
 * (row, column), and the threads whose marks keep characters in that editable outside the selection. */
export interface Replacing {
	id: string;
	cell?: readonly [row: string, col: string];
	outside: ReadonlySet<string>;
}

/** What a paste now replaces: the document's one non-collapsed selection, inside one editable of `root`
 * (`[data-edit]`, a cell's carrying `data-table`, `data-row`, `data-col`); null for a caret, a selection across
 * editables or none. A mark counts as outside when any character of it is. */
export function replacedWords(root: HTMLElement): Replacing | null {
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount !== 1) return null;
	const range = sel.getRangeAt(0);
	if (range.collapsed) return null;
	const at = range.commonAncestorContainer;
	const el = (at instanceof Element ? at : at.parentElement)?.closest<HTMLElement>('[data-edit]') ?? null;
	if (el === null || !root.contains(el) || !el.isContentEditable) return null;
	const outside = new Set<string>();
	for (const mark of el.querySelectorAll<HTMLElement>('[data-comment]')) {
		const thread = mark.getAttribute('data-comment') ?? '';
		const walker = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
			const length = node.textContent?.length ?? 0;
			if (length === 0) continue;
			const inside = range.comparePoint(node, 0) === 0 && range.comparePoint(node, length) === 0;
			if (!inside) {
				outside.add(thread);
				break;
			}
		}
	}
	const table = el.getAttribute('data-table');
	const row = el.getAttribute('data-row');
	const col = el.getAttribute('data-col');
	if (table !== null && row !== null && col !== null) return { id: table, cell: [row, col], outside };
	return { id: el.getAttribute('data-edit') ?? '', outside };
}

/** The threads whose marks this tab's last cut took off a page, and that page: what a paste may keep before the
 * page's comments are read, or when that read failed. */
let lastCut: { page: string; threads: ReadonlySet<string> } | null = null;

/** Note what a cut on page `page` took: the threads of the marks it put on the clipboard, none for a cut of plain
 * words. Each cut replaces the last. */
export function rememberCut(page: string, threads: Iterable<string>): void {
	lastCut = { page, threads: new Set(threads) };
}

/** The threads whose marks this tab's last cut took off page `page`; none when that cut was on another page. */
export function cutThreads(page: string): ReadonlySet<string> {
	return lastCut !== null && lastCut.page === page ? lastCut.threads : new Set();
}

/** What a paste into this page may keep of its marks: a thread of this page, or one whose marks this tab's last cut
 * on it took (`cut`, `cutThreads`), no mark of which stands in `model` now (its text was cut), or whose marks all
 * stand inside the words the paste replaces (`replacing`): they leave as the paste comes in, so its copy may keep
 * them. A mark never stands in two places after a paste. Counted once, when called: the marks of one paste stand or
 * fall together. */
export function pasteMarks(
	model: PageModel,
	threads: PageComments['threads'],
	replacing: Replacing | null = null,
	cut: ReadonlySet<string> = new Set()
): MarkFilter {
	const standing = new Set<string>();
	/** The marks of `html`, unless it is the replaced editable's: there only those with words outside the selection. */
	const stand = (html: string, here: boolean): void => {
		for (const thread of marksOf(html)) if (!here || replacing?.outside.has(thread) === true) standing.add(thread);
	};
	for (const block of model.blocks()) {
		const mine = replacing !== null && replacing.id === block.id;
		stand(block.html ?? '', mine && replacing.cell === undefined);
		for (const row of block.table?.rows ?? []) {
			for (const cell of row.cells) {
				const here = mine && replacing.cell?.[0] === row.id && replacing.cell[1] === cell.col;
				stand(cell.html, here);
			}
		}
	}
	const free = new Set<string>();
	for (const list of threads.values()) {
		for (const thread of list) if (!standing.has(thread.id)) free.add(thread.id);
	}
	for (const thread of cut) if (!standing.has(thread)) free.add(thread);
	return (thread) => free.has(thread);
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
