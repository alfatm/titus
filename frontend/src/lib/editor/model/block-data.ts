// The comparison *Move to* and *Turn into page* share (D-022): once the target's room answers `ok`, the
// sender compares the blocks it sent with what the page holds now, and touches the source only while they
// still stand equal, including a table's grid. A block edited meanwhile, grown or shed a child, or gone is left as it is.

import type { BlockData } from './page';

/** The fields `dataOf` copies beyond `type`, `indent` and `html`; the values are primitives, so `===`
 * over each answers whether the block changed while the call ran. */
const DATA_FIELDS = [
	'checked',
	'open',
	'toggle',
	'wrap',
	'mview',
	'icon',
	'src',
	'name',
	'align',
	'page',
	'set',
	'size',
	'width',
	'color',
	'lang',
	'height',
	'desc',
	'thumb',
	'col',
	'colw'
] as const;

function sameBlock(a: BlockData, b: BlockData): boolean {
	if (a.type !== b.type || a.indent !== b.indent || a.html !== b.html) return false;
	return DATA_FIELDS.every((key) => a[key] === b[key]) && JSON.stringify(a.table) === JSON.stringify(b.table);
}

/** Deep equality over two `blockData` arrays: what was sent against what the page holds now. */
export function sameBlocks(a: readonly BlockData[], b: readonly BlockData[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((block, i) => sameBlock(block, b[i]));
}
