// What reading an import answers (D-051): the pages to make, parents first, the files they show, and what was left
// out and why. Nothing here talks to the server: the runner draws the ids, uploads the files and makes the pages.

import type { Property, Value } from '#lib/database/types';
import type { NewBlock } from '#lib/editor/model/schema';

/** One file handed over: from a picker, a folder, a drop or a zip. */
export interface ImportFile {
	/** `/`-separated, as the folder or the archive names it. */
	path: string;
	size: number;
	bytes(): Promise<Uint8Array>;
}

/** One row of an imported table. */
export interface ImportRow {
	/** The key of the import's page that is this row (its text, its sub-pages); null: a row with no page of its own. */
	page: string | null;
	title: string;
	values: ReadonlyMap<string, Value>;
}

/** What a table of the import becomes: a database's properties and its rows in the file's order. */
export interface ImportDatabase {
	/** The name of the title's column, which the server takes no word for: the outcome's words alone name it. */
	titleName: string;
	properties: Property[];
	/** Every row: those of the file, then the pages under the table that are no row of it. */
	rows: ImportRow[];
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
	/** Set: the page is a database, `blocks` empty. */
	database?: ImportDatabase;
}

/** Why a file was left out: a kind no page is made of, bytes that could not be read, a file a page names that is not
 * among the files, past a limit, or a second file for one page. Of a table: rows past a database's limit, a column
 * past its properties' limit, cells that are no value of their column's type or name options past its limit, a
 * column's name or texts cut to their limit. */
export type ImportSkipWhy =
	| 'type'
	| 'unreadable'
	| 'missing'
	| 'too_large'
	| 'duplicate'
	| 'rows_over'
	| 'column_over'
	| 'cells_unreadable'
	| 'cells_options'
	| 'column_name_cut'
	| 'cells_cut';

export interface ImportSkip {
	path: string;
	why: ImportSkipWhy;
	/** The column of a table it tells of, by its name. */
	column?: string;
	/** How many rows or cells. */
	count?: number;
}

/** What was read: pages parents first, siblings in order; the files the pages show; what was left out and why. */
export interface ImportPlan {
	pages: ImportPage[];
	/** By the path `fileRef` names it with. */
	files: Map<string, ImportFile>;
	skipped: ImportSkip[];
}
