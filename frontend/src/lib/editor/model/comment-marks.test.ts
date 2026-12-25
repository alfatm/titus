/**
 * A comment's mark in the text (D-035), read past wherever no comment belongs. Plain strings, no DOM (the server
 * project). Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { filterBlock, filterMarks, marksOf, serverId } from './comment-marks';

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
/** `x` marked for thread `t`. */
const mk = (x: string, t = U): string => `<span data-comment="${t}">${x}</span>`;

describe('filterMarks', () => {
	it('takes the marks out and leaves the text and its formatting', () => {
		// Catches: the wrong `</span>` dropped (the colour's instead of the mark's); a colour lost with the mark; a `>`
		// in an href read as the tag's end; the string rebuilt when it holds no mark.
		expect(filterMarks(`a${mk('b<b>c</b>')}d`)).toBe('ab<b>c</b>d');
		expect(filterMarks(mk('<span data-color="red">x</span>y'))).toBe('<span data-color="red">x</span>y');
		expect(filterMarks(`<span data-color="red">a${mk('b')}c</span>`)).toBe('<span data-color="red">abc</span>');
		const nested = `a${mk(`b${mk('c', V)}d`)}e`;
		expect(filterMarks(nested)).toBe('abcde');
		expect(filterMarks(nested, (t) => t !== U)).toBe(`ab${mk('c', V)}de`);
		expect(filterMarks(nested, (t) => t !== V)).toBe(`a${mk('bcd')}e`);
		expect(filterMarks(nested, () => true)).toBe(nested);
		expect(filterMarks(mk('<a href="https://x.y/?a>b">l</a>'))).toBe('<a href="https://x.y/?a>b">l</a>');
		const plain = 'a<b>b</b><span data-color="red">c</span>';
		expect(filterMarks(plain)).toBe(plain);
	});

	it('a malformed text loses no character', () => {
		// Catches: an exception on an unclosed mark, or the tail cut after a stray `</span>`.
		expect(filterMarks(`a<span data-comment="${U}">b`)).toBe('ab');
		expect(filterMarks(`a</span>b${mk('c')}d`)).toBe('a</span>bcd');
		expect(filterMarks(`${mk('a')}</span>b<span data-comment="${U}`)).toBe('a</span>b');
	});
});

describe('marksOf and serverId', () => {
	it('names each thread once, and nothing that is no thread', () => {
		// Catches: text read as an attribute; an id that is not a lower-case uuid taken for one; a thread listed twice.
		expect(marksOf(`${mk('x')}y${mk('z')}`)).toEqual([U]);
		expect(marksOf(`${mk('x', V)}${mk('y')}${mk('z', V)}`)).toEqual([V, U]);
		expect(marksOf('<span data-comment="x">a</span>')).toEqual([]);
		const W = 'abcdef01-2345-4678-89ab-cdef01234567';
		expect(marksOf(mk('a', W))).toEqual([W]);
		expect(marksOf(`<span data-comment="${W.toUpperCase()}">a</span>`)).toEqual([]);
		expect(marksOf(`the words data-comment="${U}" in a text`)).toEqual([]);
		expect(marksOf(`<span title='data-comment="${U}"'>a</span>`)).toEqual([]);
		expect(marksOf(`<b data-comment="${U}">a</b>`)).toEqual([]);
		expect(serverId(U)).toBe(U);
		expect(serverId(` ${U}`)).toBeUndefined();
		expect(serverId(null)).toBeUndefined();
	});
});

describe('filterBlock', () => {
	it('filters the text and every cell, and hands back the same object when nothing changes', () => {
		// Catches: a write into the block handed in; a cell left marked; a fresh object for an untouched block.
		const block = {
			html: `a${mk('b')}`,
			table: { rows: [{ cells: [{ html: mk('c') }, { html: 'd' }] }] }
		};
		const out = filterBlock(block);
		expect(out.html).toBe('ab');
		expect(out.table.rows[0].cells.map((c) => c.html)).toEqual(['c', 'd']);
		expect(block.html).toBe(`a${mk('b')}`);
		expect(block.table.rows[0].cells[0].html).toBe(mk('c'));
		expect(out.table.rows[0].cells[1]).toBe(block.table.rows[0].cells[1]);
		const clean = { html: 'a', table: { rows: [{ cells: [{ html: 'b' }] }] } };
		expect(filterBlock(clean)).toBe(clean);
		expect(filterBlock(block, () => true)).toBe(block);
	});
});
