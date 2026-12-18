// What the editor asks of the pages around the open one. The editor itself never calls the API: `nav.ops`
// answers these (the live page answers with `collab/page-ops.ts`), and an editor given none offers no move
// between pages. The write is D-022: the target page's room stores the blocks, and the source removes its
// own copy only once the answer says so.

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

/** What the editor asks of the pages around the open one (the live page answers; an editor without it offers no
 * move between pages). */
export interface PageOps {
	/** Every standing page but the open one, in the tree's order. Rejects when the tree cannot be read. */
	targets(): Promise<PageTarget[]>;
	/** Write `blocks` at the end of page `id` (D-022), naming it `title` while untitled. */
	append(id: string, blocks: BlockData[], title?: string): Promise<AppendResult>;
	/** A new untitled page under the open one, after its last child: its id, or null when it could not be made. */
	createChild(): Promise<string | null>;
}
