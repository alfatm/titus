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
	| 'page';

/** Every value of `BlockType`, to check a type read from a peer's data. */
export const BLOCK_TYPES: ReadonlySet<string> = new Set<BlockType>([
	'p', 'h1', 'h2', 'h3', 'bullet', 'number', 'todo', 'toggle', 'quote', 'callout', 'code', 'divider', 'image', 'file', 'page'
]);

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
export const CAPTIONED: ReadonlySet<BlockType> = new Set(['image', 'file']);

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
	icon?: string;
	color?: string;
	src?: string;
	name?: string;
	size?: number;
	width?: number;
	/** The block's side; absent means centred. */
	align?: 'left' | 'right';
	page?: string;
}

/** A block to insert, before it has a place: no id, no pos. */
export type NewBlock = Omit<BlockView, 'id' | 'pos'>;
