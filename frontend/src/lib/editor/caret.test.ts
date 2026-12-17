// The caret mapping over a remote change, under plain node: it is pure string work. Each test names what
// it pins; the editor's own behaviour with the mapped caret is the browser file's.

import { describe, expect, it } from 'vitest';

import { mapCaretOffset } from './caret';

describe('mapCaretOffset', () => {
	it('a peer editing both sides of the caret in one update keeps it after its character', () => {
		// `abc|def` with X at the front and Y at the back: the old prefix/suffix split stranded this
		// caret at 0; the diff keeps it after the `c` it was after.
		expect(mapCaretOffset('abcdef', 'XabcdefY', 3)).toBe(4);
	});

	it('an insertion after the caret leaves it where it is', () => {
		expect(mapCaretOffset('abc', 'abcd', 3)).toBe(3);
		expect(mapCaretOffset('abc def', 'abc dXeYf', 3)).toBe(3);
	});

	it('an insertion before the caret shifts it right', () => {
		expect(mapCaretOffset('bc', 'abc', 1)).toBe(2);
		expect(mapCaretOffset('hello', 'Xhello', 2)).toBe(3);
	});

	it('an insertion exactly at the caret leaves the caret before it', () => {
		expect(mapCaretOffset('abcd', 'abcXd', 3)).toBe(3);
	});

	it('a deletion of the character just before the caret puts the caret at the run start', () => {
		expect(mapCaretOffset('abcd', 'acd', 2)).toBe(1); // the `b` before the caret went away
		expect(mapCaretOffset('abcdef', 'abef', 4)).toBe(2); // the run `cd` contained the `d`
	});

	it('a deletion run containing the character before the caret leaves it at the run start', () => {
		// `cdef` all went and the `e` just before the caret is inside the run: the caret sits at the
		// start of what was deleted, not after what remains.
		expect(mapCaretOffset('abcdef', 'ab', 5)).toBe(2);
	});

	it('identical strings keep the offset', () => {
		expect(mapCaretOffset('hello', 'hello', 2)).toBe(2);
		expect(mapCaretOffset('', '', 0)).toBe(0);
	});

	it('an empty before answers 0, whatever the offset claimed', () => {
		expect(mapCaretOffset('', 'abc', 0)).toBe(0);
		expect(mapCaretOffset('ab', '', 5)).toBe(0); // clamped: nothing is left to sit at
	});

	it('past the bound of 2000 edit steps it answers the prefix/suffix fallback', () => {
		// Mutation caught: the bound removed or raised. 4201 edits, on both sides of the caret: the diff
		// would see the `X` deleted before it and answer 3; past the bound the fallback finds no common
		// prefix or suffix and answers the end of the common prefix, 0.
		const before = 'X' + 'abcdef' + 'p'.repeat(2100);
		const after = 'abcdef' + 'q'.repeat(2100);
		expect(mapCaretOffset(before, after, 4)).toBe(0);
		// Within the bound the same shape is diffed: the `X` deleted before the caret moves it left.
		expect(mapCaretOffset('Xabcdefppp', 'abcdefqqq', 4)).toBe(3);
	});

	it('clamps an offset past the end, then follows the rules from there', () => {
		// Clamped to the end (after the `c`), the deleted `c` is the character just before the caret:
		// the caret lands at the deleted run's start, before the inserted `d`.
		expect(mapCaretOffset('abc', 'abd', 10)).toBe(2);
	});
});
