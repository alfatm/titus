// What the editor asks of the pages around the open one. The editor itself never calls the API: `nav.ops`
// answers these (the live page answers with `collab/page-ops.ts`), and an editor given none offers no move
// between pages. The write is D-022: the target page's room stores the blocks, and the source removes its
// own copy only once the answer says so.

import type { NewDatabaseKind } from '#lib/database/create';
import type { BlockData } from './model/page';

/** A page blocks may go to. */
export interface PageTarget {
	id: string;
	/** The tree's title copy; '' while untitled. */
	title: string;
	icon: string | null;
	/** The parent's title, '' at the top level. */
	parentTitle: string;
}

/** How a write of blocks into another page ended. */
export type AppendResult =
	| { ok: true; count: number }
	| { ok: false; reason: 'gone' | 'too-large' | 'failed' };

/** A standing page as a mention shows it. */
export interface MentionPage {
	id: string;
	title: string;
	icon: string | null;
	/** The ancestors' titles joined by ' / '; '' at the top level. */
	path: string;
	/** The page is a database (D-052). */
	database?: true;
}

/** A member of the workspace as a person's chip and the `@` list show them (D-029). */
export interface MentionPerson {
	id: string;
	name: string;
	email: string | null;
}

/** Where a block reference lands, as a block chip draws it (D-034). */
export interface BlockLanding {
	/** `live`: the block stands (or a move took it, and it stands there); `missing`: gone, or in the trash; `pending`:
	 * the index has not read it yet — drawn as live, with the stored label. */
	state: 'live' | 'missing' | 'pending';
	/** The block's text where it stands (a page block: its page's title), at most 200 characters; '' unless live. */
	text: string;
}

/** What the editor asks of the pages around the open one (the live page answers; an editor without it offers no
 * move between pages). */
export interface PageOps {
	/** Every standing page but the open one, in the tree's order. Rejects when the tree cannot be read. */
	targets(): Promise<PageTarget[]>;
	/** Write `blocks` at the end of page `id` (D-022), naming it `title` while untitled. `from`: for a move, the open
	 * page's id of each block, in the order of `blocks` — the server records where each went, so links to it follow;
	 * absent for blocks written fresh. */
	append(id: string, blocks: BlockData[], title?: string, from?: readonly string[]): Promise<AppendResult>;
	/** A new untitled page under the open one, after its last child: its id, or null when it could not be made. */
	createChild(): Promise<string | null>;
	/** A new untitled database of `kind` under the open one, after its last child, in a new database's first shape
	 * (D-053): its id, or null when it could not be made. */
	createDatabase(kind: NewDatabaseKind): Promise<string | null>;
	/** Every standing page (the open one included), in the tree's order, from the tree query's cache; undefined while
	 * the cache holds no answer. `path`: the ancestors' titles joined by ' / ', '' at the top level. Synchronous. */
	pages(): MentionPage[] | undefined;
	/** Call `cb` whenever the tree query's or the member list's cached answer changes, or an answer `page` reads;
	 * answers the unsubscribe. */
	watchPages(cb: () => void): () => void;
	/** Page `pageId`'s path from the tree query's cache: its ancestors root first, then itself, each as a mention shows
	 * it; [] when the tree does not hold the page (trashed, deleted); undefined while the cache holds no answer.
	 * Synchronous; `watchPages` tells its changes. An editor given none draws a breadcrumb of the page alone. */
	trail?(pageId: string): MentionPage[] | undefined;
	/** Page `id` as a mention shows it, wherever it stands — a row of a database, a page under one, which `pages`
	 * leaves out (D-052): null once it is known not to stand (in the trash, deleted), undefined while not known yet —
	 * asking queues it. Read only where one page is looked up and `pages` lacks it (`pageNamed`); `watchPages` tells
	 * its answers. Synchronous. An editor given none reads a page `pages` lacks as gone. */
	page?(id: string): MentionPage | null | undefined;
	/** Every member, in the member list's order, from its query's cache; undefined while the cache holds no answer. An
	 * editor given none lists no people and draws every person's chip with its stored text. Synchronous. */
	people?(): MentionPerson[] | undefined;
	/** The member signed in, by id: whom a reminder set here names first (D-045); null while unknown. An editor given
	 * none sets no reminder. Synchronous. */
	me?(): string | null;
	/** A member was picked in the text of block `blockId` of the open page: tell them (D-036). Answers at once; the
	 * page's owner of this object sees the call through. Called at the pick and by nothing else. */
	tellNamed?(blockId: string, person: MentionPerson): void;
	/** Where block `blockId` of page `pageId` lands, from this page's cache of `resolveBlocks` answers; undefined
	 * before the first answer — asking queues it for the next call. Synchronous. An editor given none draws every
	 * block chip with its stored label. */
	block?(pageId: string, blockId: string): BlockLanding | undefined;
	/** Call `cb` whenever an answer `block` reads changed; answers the unsubscribe. */
	watchBlocks?(cb: () => void): () => void;
}

/** What looks one page up: `PageOps.page`. */
export type PageLookup = (id: string) => MentionPage | null | undefined;

/** `ops.page`, bound to `ops`; undefined when there is none. */
export function lookupOf(ops: PageOps | null | undefined): PageLookup | undefined {
	if (ops === null || ops === undefined || ops.page === undefined) return undefined;
	return ops.page.bind(ops);
}

/** Page `id` as a mention, a page block or a copy names it: from `pages` (the tree's) when it holds it, else from
 * `page` — null without one; undefined while `pages` is, or `page` does not know it yet. */
export function pageNamed(
	pages: readonly MentionPage[] | undefined,
	id: string,
	page: PageLookup | undefined
): MentionPage | null | undefined {
	if (pages === undefined) return undefined;
	const held = pages.find((one) => one.id === id);
	if (held !== undefined) return held;
	return page === undefined ? null : page(id);
}

/** A block of another page that links to a block of the open one, as that block's counter lists it (D-034). */
export interface BlockRefSource {
	pageId: string;
	/** The tree's title copy; '' while untitled. */
	title: string;
	icon: string | null;
	blockId: string;
	/** The block's text as the index read it; '' for one that shows none. */
	text: string;
}
