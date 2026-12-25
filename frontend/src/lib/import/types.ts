// What reading an import answers (D-051): the pages to make, parents first, the files they show, and what was left
// out and why. Nothing here talks to the server: the runner draws the ids, uploads the files and makes the pages.

import type { NewBlock } from '#lib/editor/model/schema';

/** One file handed over: from a picker, a folder, a drop or a zip. */
export interface ImportFile {
	/** `/`-separated, as the folder or the archive names it. */
	path: string;
	size: number;
	bytes(): Promise<Uint8Array>;
}

/** One page to make. `key`s name pages before they have ids. */
export interface ImportPage {
	key: string;
	/** The key of the page it stands under; null at the top of the import. */
	parent: string | null;
	title: string;
	icon: string | null;
	tags: string[];
	/** Links to imported pages and the files of the import are placeholders `resolvePlan` replaces. */
	blocks: NewBlock[];
}

/** Why a file was left out: a kind no page is made of, bytes that could not be read, a file a page names that is not
 * among the files, past a limit, or a second file for one page. */
export type ImportSkipWhy = 'type' | 'unreadable' | 'missing' | 'too_large' | 'duplicate';

export interface ImportSkip {
	path: string;
	why: ImportSkipWhy;
}

/** What was read: pages parents first, siblings in order; the files the pages show; what was left out and why. */
export interface ImportPlan {
	pages: ImportPage[];
	/** By the path `fileRef` names it with. */
	files: Map<string, ImportFile>;
	skipped: ImportSkip[];
}
