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
		// No common prefix or suffix and a caret inside the replaced run: the fallback answers the end of
		// the common prefix, 0 — not a diff (which the bound forbids here).
		const before = 'a'.repeat(2500);
		const after = 'b'.repeat(2500);
		expect(mapCaretOffset(before, after, 1000)).toBe(0);
		expect(mapCaretOffset(before, after, 0)).toBe(0);
	});

	it('clamps an offset past the end, then follows the rules from there', () => {
		// Clamped to the end (after the `c`), the deleted `c` is the character just before the caret:
		// the caret lands at the deleted run's start, before the inserted `d`.
		expect(mapCaretOffset('abc', 'abd', 10)).toBe(2);
	});
});
