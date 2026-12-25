/**
 * The `server` project (see `vitest.config.ts`): `sameBlocks`, the comparison *Move to* and *Turn into
 * page* run on the answer (D-022) — equal arrays stand, any difference in any field does not. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { sameBlocks } from './block-data';
import type { BlockData } from './page';

const block = (over: Partial<BlockData> & Pick<BlockData, 'type' | 'html'>): BlockData => ({
	indent: 0,
	...over
});

describe('sameBlocks', () => {
	it('stands for equal arrays, fields and all', () => {
		const a = [
			block({ type: 'todo', html: 'A', checked: true, color: 'red' }),
			block({ type: 'code', html: 'x', indent: 1, lang: 'ts', wrap: true })
		];
		const b = [
			block({ type: 'todo', html: 'A', checked: true, color: 'red' }),
			block({ type: 'code', html: 'x', indent: 1, lang: 'ts', wrap: true })
		];
		expect(sameBlocks(a, b)).toBe(true);
		expect(sameBlocks([], [])).toBe(true);
	});

	it('falls for a changed html', () => {
		// Mutations caught: the html left out of the comparison.
		expect(sameBlocks([block({ type: 'p', html: 'A' })], [block({ type: 'p', html: 'typed' })])).toBe(
			false
		);
	});

	it('falls for one changed field, a to-do’s `checked`', () => {
		// Mutations caught: a field left out of the comparison (the edited block is removed with it).
		expect(
			sameBlocks(
				[block({ type: 'todo', html: 'A', checked: false })],
				[block({ type: 'todo', html: 'A', checked: true })]
			)
		).toBe(false);
		expect(sameBlocks([block({ type: 'todo', html: 'A' })], [block({ type: 'todo', html: 'A', checked: true })])).toBe(false);
	});

	it('falls for a changed height, description or picture', () => {
		// Mutations caught: `height`, `desc` or `thumb` left out of the comparison (a bookmark or an embed edited
		// while *Move to* ran is removed with its edit).
		const thumb = `asset:${'a'.repeat(64)}`;
		const sent = block({ type: 'bookmark', html: '', desc: 'A', thumb, height: 300 });
		expect(sameBlocks([sent], [block({ type: 'bookmark', html: '', desc: 'A', thumb, height: 300 })])).toBe(true);
		expect(sameBlocks([sent], [{ ...sent, desc: 'B' }])).toBe(false);
		expect(sameBlocks([sent], [{ ...sent, thumb: `asset:${'b'.repeat(64)}` }])).toBe(false);
		expect(sameBlocks([sent], [{ ...sent, height: 400 }])).toBe(false);
	});

	it('falls for a changed column or share', () => {
		// Mutations caught: `col` or `colw` left out of the comparison (a block a peer moved into another column while
		// *Move to* ran is removed, and the target holds it in the column it left).
		const sent = block({ type: 'p', html: 'A', col: 'r/a', colw: 2 });
		expect(sameBlocks([sent], [{ ...sent }])).toBe(true);
		expect(sameBlocks([sent], [{ ...sent, col: 'r/b' }])).toBe(false);
		expect(sameBlocks([sent], [{ ...sent, colw: 3 }])).toBe(false);
	});

	it('falls for a different length — a child added or gone', () => {
		// Mutations caught: the length check dropped (an added child is removed unseen).
		const one = [block({ type: 'p', html: 'A' })];
		const two = [block({ type: 'p', html: 'A' }), block({ type: 'p', html: 'B', indent: 1 })];
		expect(sameBlocks(one, two)).toBe(false);
		expect(sameBlocks(two, one)).toBe(false);
	});
});
