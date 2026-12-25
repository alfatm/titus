/**
 * The caret map between an HTML string and offidia's plain-text offsets (`<br>` counts 0, an entity counts its
 * decoded text, `caretOffset` in core-caret.js:13-24). The mutations these catch: counting `<br>` as one
 * character, counting the raw `&amp;` instead of the single character it decodes to, or a boundary rule that
 * jumps over a tag instead of resting the caret at the end of the text run.
 */

import { describe, expect, it } from 'vitest';

import { applyDelta, htmlIndexOfTextOffset, mapIndex, pieceAround, repeated, textOffsetOfHtmlIndex } from './caret-map';

describe('caret map round trips', () => {
	for (const html of [
		'plain',
		'a<b>bc</b>d',
		'a<br>b',
		'<i><b>x</b></i><br><br>y',
		'one &amp; two &lt;three&gt;',
		'&quot;a&quot;<b> &amp;&nbsp;</b>b',
		'text&#39;quote<br>next'
	]) {
		it(`maps every text offset of ${JSON.stringify(html)} back to the same offset`, () => {
			const total = textOffsetOfHtmlIndex(html, html.length);
			expect(total).toBeGreaterThan(0);
			for (let offset = 0; offset <= total; offset++) {
				const index = htmlIndexOfTextOffset(html, offset);
				expect(index, `offset ${offset} of ${html}`).toBeGreaterThanOrEqual(0);
				expect(index, `offset ${offset} of ${html}`).toBeLessThanOrEqual(html.length);
				expect(textOffsetOfHtmlIndex(html, index), `round trip of offset ${offset} in ${html}`).toBe(
					offset
				);
			}
		});
	}

	it('counts a <br> as nothing, resting the caret before it', () => {
		// text 'abc': the break is between 'a' and 'b' and counts nothing
		expect(textOffsetOfHtmlIndex('a<br>bc', 2)).toBe(1); // after 'a', before the '<br>' tag
		expect(htmlIndexOfTextOffset('a<br>bc', 1)).toBe(1); // the caret rests at the end of the run, before the tag
		expect(textOffsetOfHtmlIndex('a<br>bc', 3)).toBe(1); // anywhere inside the tag: still one
		expect(htmlIndexOfTextOffset('a<br>bc', 2)).toBe(6); // offset 2 is the end of 'b'
		expect(htmlIndexOfTextOffset('a<br>bc', 3)).toBe(7); // and 3 the end of 'c'
	});

	it('counts one character for each entity, never the ampersand code', () => {
		expect(textOffsetOfHtmlIndex('&amp;', 5)).toBe(1);
		expect(htmlIndexOfTextOffset('&amp;x', 1)).toBe(5); // the end of the decoded '&', at 'x'
		expect(textOffsetOfHtmlIndex('&amp;x', 5)).toBe(1);
		expect(textOffsetOfHtmlIndex('&amp;x', 6)).toBe(2);
	});

	it('keeps the caret in the text run at a boundary, the way pointAt does', () => {
		// offset 1 after 'a': the caret sits before the tag, where the browser leaves it (core-caret.js:25-29)
		expect(htmlIndexOfTextOffset('a<b>b</b>', 1)).toBe(1);
	});

	it('maps an offset past the text to the end of the string', () => {
		expect(htmlIndexOfTextOffset('ab', 9)).toBe(2);
	});
});

describe('caret map at fixed points', () => {
	it('counts an entity in the middle of the text as one character', () => {
		const html = 'ab&amp;cd';
		expect(htmlIndexOfTextOffset(html, 2)).toBe(2);
		expect(htmlIndexOfTextOffset(html, 3)).toBe(7);
		expect(htmlIndexOfTextOffset(html, 4)).toBe(8);
		expect(textOffsetOfHtmlIndex(html, 7)).toBe(3);
		expect(textOffsetOfHtmlIndex(html, 9)).toBe(5);
	});

	it('walks past a bare `&` as one character of text', () => {
		const html = 'a & b<b>c</b>';
		expect(htmlIndexOfTextOffset(html, 3)).toBe(3);
		expect(htmlIndexOfTextOffset(html, 6)).toBe(9);
		expect(textOffsetOfHtmlIndex(html, html.length)).toBe(6);
	});

	it('counts an entity with an unknown name as its five literal characters', () => {
		// `htmlToText('a&foo;b')` decodes nothing and keeps all seven characters; the map reads it the same
		const html = 'a&foo;b';
		expect(textOffsetOfHtmlIndex(html, html.length)).toBe(7);
		expect(htmlIndexOfTextOffset(html, 1)).toBe(1);
		expect(htmlIndexOfTextOffset(html, 2)).toBe(2); // an offset inside it is plain text, not a decoded 1
		expect(htmlIndexOfTextOffset(html, 6)).toBe(6);
		expect(textOffsetOfHtmlIndex(html, 2)).toBe(2);
	});

	it('does not end a tag at a `>` inside a quoted attribute', () => {
		const html = '<a href="x>y">ab</a>c';
		expect(htmlIndexOfTextOffset(html, 1)).toBe(15);
		expect(textOffsetOfHtmlIndex(html, html.length)).toBe(3);
	});

	it('counts an invalid code point as the one U+FFFD htmlToText decodes', () => {
		// the mutation: an out-of-range or reserved numeric entity kept as literal text here while
		// htmlToText decodes it to one U+FFFD — the two walks disagree on every offset behind it
		const html = 'a&#0;b';
		expect(textOffsetOfHtmlIndex(html, html.length)).toBe(3);
		expect(textOffsetOfHtmlIndex(html, 6)).toBe(3);
		expect(htmlIndexOfTextOffset(html, 3)).toBe(6);
	});

	it('counts a known name from the table and never reaches the prototype', () => {
		// the mutation: `NAMED_ENTITY_LENGTHS[body] ?? 0`, where `&constructor;` finds the constructor
		// on the prototype where the table holds no entity
		const html = 'a&constructor;b';
		expect(textOffsetOfHtmlIndex(html, html.length)).toBe(15);
		expect(htmlIndexOfTextOffset(html, 7)).toBe(7); // every character is literal text: offset equals index
	});

	it('searches for the `;` of an entity in a bounded window', () => {
		// the mutation: `html.indexOf(';', i)` to the end of the string — 200 000 bare `&` make that
		// walk quadratic and grind for minutes
		const html = '&'.repeat(200_000);
		const t0 = performance.now();
		expect(textOffsetOfHtmlIndex(html, html.length)).toBe(200_000);
		expect(htmlIndexOfTextOffset(html, 200_000)).toBe(200_000);
		expect(performance.now() - t0).toBeLessThan(200);
	});
});

describe('caret map against htmlToText on a peer\'s odd entities', () => {
	it('counts an upper-case hex entity as its character and an over-long one as text', () => {
		// Mutation: `#X` unmatched, or a window that disagrees with the decoder's.
		expect(textOffsetOfHtmlIndex('&#X41;', 6)).toBe(1);
		const long = `&#${'0'.repeat(40)}65;`;
		expect(textOffsetOfHtmlIndex(long, long.length)).toBe(long.length);
	});
});

describe('a change as Yjs reports it', () => {
	it('applies to the text it was made to, and refuses one it does not fit', () => {
		// Mutation caught: a retain or delete past the end read as the rest of the text, or an embed read as nothing —
		// the caller would then follow a change made to another text than the one the DOM shows.
		expect(applyDelta('hello', [{ retain: 1 }, { delete: 2 }, { insert: 'EY' }])).toBe('hEYlo');
		expect(applyDelta('hi', [{ retain: 3 }])).toBeUndefined();
		expect(applyDelta('hi', [{ delete: 3 }])).toBeUndefined();
		expect(applyDelta('hi', [{ insert: { image: 'x' } }])).toBeUndefined();
	});

	it('maps an index after the same character, before text put in right there', () => {
		// Mutation caught: an insertion at the index moving it past the new text (`hello|` with a peer's `o` typed at
		// the end would put the caret after the new `o`), or an index past the change left unshifted.
		expect(mapIndex([{ retain: 5 }, { insert: 'o' }], 5)).toBe(5);
		expect(mapIndex([{ insert: 'P' }], 2)).toBe(3);
		expect(mapIndex([{ retain: 1 }, { delete: 1 }], 4)).toBe(3);
		expect(mapIndex([{ retain: 1 }, { insert: 'ab' }], 1)).toBe(1);
		// the start of a selection stays before the character it was before
		expect(mapIndex([{ retain: 1 }, { insert: 'ab' }], 1, true)).toBe(3);
		expect(mapIndex([{ retain: 2 }, { insert: 'ab' }], 1, true)).toBe(1);
	});

	it('answers nothing when a character next to the index was deleted', () => {
		// Mutation caught: a rewrite of the markup around the caret (deleted and put back) dropping the caret to the
		// deletion's start instead of leaving it to the comparison of the two texts.
		expect(mapIndex([{ delete: 5 }, { insert: '<b>hello</b>' }], 3)).toBeUndefined();
		expect(mapIndex([{ retain: 2 }, { delete: 1 }], 2)).toBeUndefined();
		expect(mapIndex([{ retain: 1 }, { delete: 1 }], 2)).toBeUndefined();
		expect(mapIndex([{ retain: 3 }, { delete: 1 }], 2)).toBe(2);
	});
});

describe('a stretch rewritten in place', () => {
	const all = (html: string) => ({ html, from: 0, to: html.length });

	it('keeps the words a tag was put around or taken from, and counts the tag as new', () => {
		// Mutation caught: the tags compared as text (`<b>` against `b日` matches nothing, or the tag's own `b`), or the
		// words after a changed one not found from the end.
		expect(repeated(all('b日'), all('<b>b日</b>'))).toEqual([-1, -1, -1, 0, 1, -1, -1, -1, -1]);
		expect(repeated(all('<b>ab</b>'), all('ab'))).toEqual([3, 4]);
		expect(repeated(all('abc'), all('aXc'))).toEqual([0, -1, 2]);
	});

	it('reads a stretch cut inside a tag by the whole text', () => {
		// `<b>x</b>` → `<i>x</i>` reaches the text as `b>x</b` → `i>x</i`.
		// Mutation caught: the stretch read alone, where `b>` is two letters of text.
		const was = { html: '<b>x</b>', from: 1, to: 7 };
		expect(repeated(was, { html: '<i>x</i>', from: 1, to: 7 })).toEqual([-1, -1, 3, -1, -1, -1]);
	});

	it('finds the tag or entity an index stands inside', () => {
		// Mutation caught: an index at a piece's own edge taken for inside it, or a bare `&` for an entity.
		expect(pieceAround('x&lt;y', 2)).toEqual([1, 5]);
		expect(pieceAround('x&lt;y', 1)).toEqual([1, 1]);
		expect(pieceAround('x&lt;y', 5)).toEqual([5, 5]);
		expect(pieceAround('a & b', 3)).toEqual([3, 3]);
		expect(pieceAround('<b>x', 1)).toEqual([0, 3]);
	});
});
