/**
 * `toggleAllPlan` — the pure plan behind Ctrl+Alt+T: which folds of the page flip, and to what `open`.
 * Plain functions over `BlockView` fixtures, no editor and no DOM.
 */
import { describe, expect, it } from 'vitest';

import type { BlockView } from './model/schema';
import { toggleAllPlan } from './toggle-all';

/** A fold-shaped fixture; only `id`, `type`, `toggle` and `open` matter to the plan. */
function block(over: Pick<BlockView, 'id' | 'type'> & Partial<BlockView>): BlockView {
	return { pos: `pos-${over.id}`, indent: 0, ...over };
}

describe('toggleAllPlan', () => {
	it('opens exactly the closed folds, a toggle heading counted and a plain heading not', () => {
		// Mutation caught: `folds` ignoring toggle headings (the closed `h2` carrying `toggle` would be
		// left shut); the ids including already-open folds (opening what stands open is a wasted write).
		const plan = toggleAllPlan([
			block({ id: 't1', type: 'toggle', open: true }),
			block({ id: 'h', type: 'h2', toggle: true }), // a closed toggle heading
			block({ id: 'note', type: 'p' }), // not a fold at all
			block({ id: 'head', type: 'h2' }), // a plain heading: not a fold
			block({ id: 't2', type: 'toggle', open: true })
		]);
		expect(plan).toEqual({ open: true, ids: ['h'] });
	});

	it('closes every fold when all are open, and answers null when the page has no fold', () => {
		// Mutation caught: `some` ↔ `every` swapped — with all folds open `every` also says "close",
		// but in the mixed page of the test above it says "close" where the plan must say "open".
		const allOpen = [
			block({ id: 't', type: 'toggle', open: true }),
			block({ id: 'h', type: 'h1', toggle: true, open: true }),
			block({ id: 'note', type: 'p' })
		];
		expect(toggleAllPlan(allOpen)).toEqual({ open: false, ids: ['t', 'h'] });

		expect(toggleAllPlan([block({ id: 'note', type: 'p' })])).toBeNull();
	});
});
