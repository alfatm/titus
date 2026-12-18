/**
 * The server project (see `vitest.config.ts`): `dropAfter`, the favourites section's drop arithmetic —
 * offidia's `reorderFav` (favorites.js:15-21) turned into the `after` id `setPlace` takes. Pure, no wire,
 * no DOM: the list is plain ids and the answer is the id the moved row stands after.
 */
import { describe, expect, it } from 'vitest';
import { dropAfter } from './favorites.svelte';

/** The list the drops run against: `a` first, `c` last. */
const IDS = ['a', 'b', 'c'];

describe('dropAfter', () => {
	it('answers undefined onto itself and just below itself', () => {
		// Mutation: the `k === from || k === from + 1` stand-still check dropped — a drop onto the row's own
		// slot or the one below sends `setPlace` for a move that changes nothing, and a drop one row down
		// reads as a real move with the wrong `after`.
		expect(dropAfter(IDS, 1, 1)).toBeUndefined();
		expect(dropAfter(IDS, 1, 2)).toBeUndefined();
		expect(dropAfter(IDS, 0, 0)).toBeUndefined();
		expect(dropAfter(IDS, 0, 1)).toBeUndefined();
	});

	it('answers null for the head', () => {
		// Mutation: the head's answer read as `ids[k - 1]` anyway — `ids[-1]`, `undefined` where the contract
		// says `null`, and the section would send no move (or a malformed one) for the drop to the head.
		expect(dropAfter(IDS, 2, 0)).toBeNull();
		expect(dropAfter(IDS, 1, 0)).toBeNull();
	});

	it('answers the last id past the end', () => {
		// Mutation: the drop past the last row anchored at `ids[k]` (`undefined` past the end, nothing sent)
		// or at the row the dragged one leaves (the last id, not the one that stands last after it).
		expect(dropAfter(IDS, 0, 3)).toBe('c');
		expect(dropAfter(IDS, 1, 3)).toBe('c');
	});

	it('downwards, answers the row the drop jumped over', () => {
		// Mutation: the splice's downward shift (`k > from ? k - 1 : k`) forgotten — the answer read as
		// `ids[k]`, the row below the slot instead of the one above it, landing the drop one row too far.
		expect(dropAfter(IDS, 0, 2)).toBe('b');
		expect(dropAfter(IDS, 0, 3)).toBe('c');
	});

	it('upwards, answers the row above the slot', () => {
		// Mutation: the upward branch shifting by one as the downward one does — `ids[k - 2]` or `ids[k]`
		// instead of `ids[k - 1]`, an upward drop landing beside the wrong neighbour.
		expect(dropAfter(IDS, 2, 1)).toBe('a');
		expect(dropAfter(IDS, 2, 0)).toBeNull();
	});
});