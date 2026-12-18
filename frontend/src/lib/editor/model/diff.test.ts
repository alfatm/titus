/**
 * What a version changed against the version before it, block by block, by id — offidia's compare read
 * the other way round. `BlockView`s built by hand: no document, no DOM (the server project). Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { blockSig, diffBlocks } from './diff';
import type { BlockView } from './schema';

/** A paragraph block: `html` defaults to the id's upper case, so two blocks share content unless told. */
function block(id: string, pos: string, extra: Partial<BlockView> = {}): BlockView {
	return { id, type: 'p', pos, indent: 0, html: id.toUpperCase(), ...extra };
}

describe('diffBlocks', () => {
	it('marks the later page against the earlier one, with the removed blocks slotted where they stood', () => {
		// Catches: removed blocks appended at the end; `chg` taken from one side instead of compared;
		// the arguments read the other way round (`x` would be `del`).
		const after = [block('a', '1'), block('x', '2'), block('b', '3', { html: 'B2' }), block('d', '4')];
		const before = [block('a', '1'), block('z', '2'), block('b', '3'), block('d', '4'), block('y', '5')];
		const rows = diffBlocks(after, before);
		expect(rows.map((row) => [row.block.id, row.mark])).toEqual([
			['a', null],
			['x', 'add'],
			['z', 'del'],
			['b', 'chg'],
			['d', null],
			['y', 'del']
		]);
	});

	it('marks a move nothing, and the signature reads only the content', () => {
		// Catches: `pos` or `open` in the signature.
		const after = [block('a', '2'), block('b', '3')];
		const before = [block('b', '1'), block('a', '3')]; // only the order differs; `pos` moved with it
		expect(diffBlocks(after, before).map((row) => [row.block.id, row.mark])).toEqual([
			['a', null],
			['b', null]
		]);
		expect(blockSig(block('t', '1'))).toBe(blockSig(block('t', '9'))); // a move: `pos` alone
		expect(blockSig(block('t', '1', { open: true }))).toBe(blockSig(block('t', '1', { open: false }))); // folding
		expect(blockSig(block('t', '1', { color: 'red' }))).not.toBe(blockSig(block('t', '1')));
		expect(blockSig(block('t', '1', { checked: true }))).not.toBe(blockSig(block('t', '1')));
	});

	it('marks every block add against an empty base', () => {
		// Catches: an empty base taken as "nothing to compare".
		const rows = diffBlocks([block('a', '1'), block('b', '2')], []);
		expect(rows.map((row) => [row.block.id, row.mark])).toEqual([
			['a', 'add'],
			['b', 'add']
		]);
	});
});