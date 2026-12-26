// The block vocabulary of the page model, as offidia knows it: flat blocks with an `indent` instead of children
// arrays (core-state.js:17-25), the type sets of core-model.js:2-6, the colour names of core-sanitize.js:4-8, and
// the plain snapshot (`BlockView`) the editor renders.

/** Every block type Titus v1 speaks. */
export type BlockType =
	| 'p'
	| 'h1'
	| 'h2'
	| 'h3'
	| 'bullet'
	| 'number'
	| 'todo'
	| 'toggle'
	| 'quote'
	| 'callout'
	| 'code'
	| 'divider'
	| 'image'
	| 'file'
	| 'page'
	| 'database'
	| 'table'
	| 'toc'
	| 'breadcrumb'
	| 'equation'
	| 'video'
	| 'audio'
	| 'pdf'
	| 'bookmark'
	| 'embed';

/** Every value of `BlockType`, to check a type read from a peer's data. */
export const BLOCK_TYPES: ReadonlySet<string> = new Set<BlockType>([
	'p', 'h1', 'h2', 'h3', 'bullet', 'number', 'todo', 'toggle', 'quote', 'callout', 'code', 'divider', 'image', 'file', 'page', 'database', 'table', 'toc', 'breadcrumb',
	'equation', 'video', 'audio', 'pdf', 'bookmark', 'embed'
]);

/** Types whose text is plain, stored as the sanitiser's tagless form with `<br>` for a line break and read as `text`:
 * a code block's and an equation's TeX. What the model asks about how a text is stored; a code block's own behaviour
 * (its language, its highlighting, its Tab) asks for `code` alone. */
export const PLAIN_TYPES: ReadonlySet<BlockType> = new Set(['code', 'equation']);

/** Types whose text is inline HTML (offidia's TEXT_TYPES, core-model.js:2). */
export const TEXT_TYPES: ReadonlySet<BlockType> = new Set([
	'p',
	'h1',
	'h2',
	'h3',
	'bullet',
	'number',
	'todo',
	'toggle',
	'quote',
	'callout'
]);

/** Types that show their shared text as a caption under what they draw (D-026). */
export const CAPTIONED: ReadonlySet<BlockType> = new Set(['image', 'file', 'video', 'audio', 'pdf', 'bookmark', 'embed']);

/** Types that Backspace at the start of the block after, or Delete at the end of the block before, selects instead of
 * deleting (offidia's registered kinds, edit-keys.js:209-213, 234): a second key deletes them. */
export const SELECTED_FIRST: ReadonlySet<BlockType> = new Set([
	'table',
	'database',
	'toc',
	'breadcrumb',
	'equation',
	'video',
	'audio',
	'pdf',
	'bookmark',
	'embed'
]);

/** How a Mermaid diagram's code block is shown (D-048): its code alone, the code with the diagram under it, or the diagram
 * alone. */
export type DiagramView = 'code' | 'split' | 'preview';

/** A stored `mview` as the editor reads it: one of the three views, anything else absent. */
export function mviewOf(value: unknown): DiagramView | undefined {
	return value === 'code' || value === 'split' || value === 'preview' ? value : undefined;
}

/** A database block's place among its database's views (D-056): an id's shape, as a view's own id; anything else
 * absent, and the block shows the database's own views. */
export function viewSetOf(value: unknown): string | undefined {
	return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

/** The colour names of offidia's core-sanitize.js:4. `x` is a text colour, `x_bg` a background one. */
export const COLOR_NAMES: readonly string[] = [
	'gray',
	'brown',
	'orange',
	'yellow',
	'green',
	'blue',
	'purple',
	'pink',
	'red'
];

/** offidia's `validColor` (core-sanitize.js:5-8): the name (or `name_bg`) as it stands, else undefined. */
export function validColor(c: unknown): string | undefined {
	const s = typeof c === 'string' ? c : '';
	const base = s.endsWith('_bg') ? s.slice(0, -3) : s;
	return COLOR_NAMES.includes(base) ? s : undefined;
}

/** The deepest indent a block may have (offidia's clamp of `setIndent`, core-state.js:18). */
export const MAX_INDENT = 8;

/** The most columns and rows a table holds. */
export const TABLE_MAX_COLS = 60;
export const TABLE_MAX_ROWS = 1000;
/** A column's width in px. */
export const TABLE_MIN_WIDTH = 60;
export const TABLE_MAX_WIDTH = 1200;

/** The height in px a PDF or an embed is shown at, a whole number. */
export const BLOCK_MIN_HEIGHT = 120;
export const BLOCK_MAX_HEIGHT = 2000;
/** The longest description a bookmark keeps, in characters. */
export const BLOCK_DESC_MAX = 2000;

/** A table's column as the editor reads it. */
export interface TableColumnView {
	id: string;
	width?: number;
	color?: string;
}

/** One cell and its stored inline HTML and colour. */
export interface TableCellView {
	col: string;
	html: string;
	color?: string;
}

/** A table's row, with one cell per live column. */
export interface TableRowView {
	id: string;
	color?: string;
	cells: TableCellView[];
}

/** A table block's live grid. */
export interface TableView {
	hrow?: boolean;
	hcol?: boolean;
	cols: TableColumnView[];
	rows: TableRowView[];
}

/** A grid without ids, for creation and copying across pages. */
export interface TableData {
	hrow?: boolean;
	hcol?: boolean;
	cols: Array<{ width?: number; color?: string }>;
	rows: Array<{ color?: string; cells: Array<{ html: string; color?: string }> }>;
}

/**
 * What the editor reads: a plain snapshot of one block, its text as strings. Absent fields mean the default;
 * `html` is the stored string and the editor sanitises it before putting it into the DOM.
 */
export interface BlockView {
	id: string;
	type: BlockType;
	/** The fractional position the page order is sorted by (ascending `(pos, id)`). */
	pos: string;
	indent: number;
	html?: string;
	text?: string;
	checked?: boolean;
	open?: boolean;
	toggle?: boolean;
	lang?: string;
	wrap?: boolean;
	/** How a Mermaid diagram's block is shown, once chosen; on a block of another language it means nothing and is kept. */
	mview?: DiagramView;
	icon?: string;
	color?: string;
	src?: string;
	name?: string;
	size?: number;
	width?: number;
	/** The block's side; absent means centred. */
	align?: 'left' | 'right';
	page?: string;
	/** A database block's place among the database's views (D-056): it shows the views whose `set` is this; absent, the
	 * database's own. */
	set?: string;
	/** A PDF's or an embed's height in px, `BLOCK_MIN_HEIGHT` to `BLOCK_MAX_HEIGHT`; absent means the default. */
	height?: number;
	/** A bookmark's description of the page it names. */
	desc?: string;
	/** A bookmark's picture: an uploaded file's `asset:` address. */
	thumb?: string;
	table?: TableView;
	/** The column the block stands in (D-049), `<row>/<column>`; read only by `columnsOf`, and only at depth 0. Absent:
	 * the page's full width. */
	col?: string;
	/** Its column's share of the width, 0.1 to 10; absent is 1. */
	colw?: number;
}

/** A block to insert, before it has a place: no id, no pos. */
export type NewBlock = Omit<BlockView, 'id' | 'pos' | 'table'> & { table?: TableData };
