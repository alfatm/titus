/**
 * The Chromium project (see `vitest.config.ts`): which characters a comment on selected text is about (D-035),
 * counted as the server counts them — the stored text, a chip by its stored label — the way back to the DOM, and the
 * words followed through other people's edits. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { domRange, followRange, storedRange, storedText } from './comment-range';
import type { StoredRange } from './comment-range';

const V = '22222222-2222-4222-8222-222222222222';

const made: HTMLElement[] = [];

/** An editable showing `shown` (the DOM), as a block's would. */
function editable(shown: string): HTMLElement {
	const el = document.createElement('div');
	el.className = 'txt';
	el.contentEditable = 'true';
	el.innerHTML = shown;
	document.body.append(el);
	made.push(el);
	return el;
}

/** The range over the characters `from..to` of `el`'s DOM text (its text nodes, as the browser counts them). */
function chars(el: HTMLElement, from: number, to: number): Range {
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	const range = document.createRange();
	let seen = 0;
	let started = false;
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const length = node.textContent?.length ?? 0;
		if (!started && from <= seen + length) {
			range.setStart(node, from - seen);
			started = true;
		}
		if (started && to <= seen + length) {
			range.setEnd(node, to - seen);
			break;
		}
		seen += length;
	}
	return range;
}

afterEach(() => {
	while (made.length > 0) made.pop()?.remove();
});

/** Each case: the stored HTML, the DOM shown for it, the DOM characters selected, and what the server counts. */
const CASES: Array<{ html: string; shown?: string; from: number; to: number; want: StoredRange }> = [
	{ html: 'abcd', from: 1, to: 3, want: { start: 1, end: 3, text: 'bc' } },
	{ html: 'a<b>bc</b>d', from: 0, to: 2, want: { start: 0, end: 2, text: 'ab' } },
	{ html: 'x &amp; y&nbsp;z', from: 2, to: 6, want: { start: 2, end: 6, text: '& y ' } },
	{ html: 'one<br>two', from: 1, to: 5, want: { start: 1, end: 5, text: 'netw' } },
	{ html: 'go 😀 on', from: 3, to: 5, want: { start: 3, end: 5, text: '😀' } },
	{ html: 'abcd', shown: 'a​bcd', from: 2, to: 4, want: { start: 1, end: 3, text: 'bc' } }
];

describe('the characters of a comment on a text', () => {
	it('counts the characters the server counts', () => {
		// Mutation caught: a break or an entity miscounted.
		for (const one of CASES) {
			const el = editable(one.shown ?? one.html);
			expect(storedRange(el, chars(el, one.from, one.to), one.html), one.html).toEqual(one.want);
		}
		expect(storedText('one<br>two')).toBe('onetwo');

		const el = editable('ab <br> cd');
		expect(storedRange(el, chars(el, 2, 3), 'ab <br> cd')).toBeNull(); // blank
		expect(storedRange(el, chars(el, 1, 1), 'ab <br> cd')).toBeNull(); // collapsed
		const other = editable('elsewhere');
		const out = document.createRange();
		out.setStart(el.firstChild as Node, 1);
		out.setEnd(other.firstChild as Node, 2);
		expect(storedRange(el, out, 'ab <br> cd')).toBeNull(); // reaching out of the editable
	});

	it("a renamed page's chip counts by its stored label", () => {
		// Mutations caught: offsets taken from the DOM; a chip cut.
		const html = `see <a href="#p/${V}" data-page="${V}">Plan</a> now`;
		const el = editable(`see <a href="#p/${V}" data-page="${V}" class="mention" contenteditable="false">Roadmap 2027</a> now`);
		const text = el.textContent ?? '';
		const now = text.indexOf('now');
		expect(storedRange(el, chars(el, now, now + 3), html)).toEqual({ start: 9, end: 12, text: 'now' });
		const into = storedRange(el, chars(el, 2, text.indexOf('map')), html); // ends inside the chip
		expect(into).toEqual({ start: 2, end: 8, text: 'e Plan' });
		const from = storedRange(el, chars(el, text.indexOf('map'), now + 1), html); // starts inside it
		expect(from).toEqual({ start: 4, end: 10, text: 'Plan n' });

		const typed = editable(`see <a href="#p/${V}" data-page="${V}">Plan</a> nowX`); // a DOM ahead of the page
		expect(storedRange(typed, chars(typed, 1, 3), html)).toBeNull();
		const otherPage = editable(`see <a href="#p/x" data-page="x">Plan</a> now`);
		expect(storedRange(otherPage, chars(otherPage, 1, 3), html)).toBeNull();
	});

	it("a renamed person's chip counts by its stored label", () => {
		// Mutations caught: a person's chip not a chip (its shown name counted character by character, the offsets taken
		// from the DOM); a chip cut; a person and a page of the same id taken for one chip.
		const html = `ask <span data-person="${V}">@Ann</span> now`;
		const el = editable(
			`ask <span data-person="${V}" class="mention person" contenteditable="false">@Ann Lee-Smith</span> now`
		);
		const text = el.textContent ?? '';
		const now = text.indexOf('now');
		expect(storedRange(el, chars(el, now, now + 3), html)).toEqual({ start: 9, end: 12, text: 'now' });
		const into = storedRange(el, chars(el, 2, text.indexOf('Lee')), html); // ends inside the chip
		expect(into).toEqual({ start: 2, end: 8, text: 'k @Ann' });
		const from = storedRange(el, chars(el, text.indexOf('Lee'), now + 1), html); // starts inside it
		expect(from).toEqual({ start: 4, end: 10, text: '@Ann n' });
		const back = domRange(el, html, { start: 4, end: 8, text: '@Ann' });
		expect(back?.toString()).toBe('@Ann Lee-Smith');

		const asPage = editable(`ask <a href="#p/${V}" data-page="${V}">@Ann</a> now`);
		expect(storedRange(asPage, chars(asPage, 1, 3), html)).toBeNull();
		const otherPerson = editable(`ask <span data-person="${V.replace(/2/g, '3')}">@Ann</span> now`);
		expect(storedRange(otherPerson, chars(otherPerson, 1, 3), html)).toBeNull();
	});

	it('an equation is a chip: a comment takes it whole, by its TeX', () => {
		// Mutations caught: an equation not a chip (a comment ending inside its TeX cutting it); an equation and a text
		// of the same characters taken for one another.
		const html = 'see <span data-tex="">x^2</span> now';
		const el = editable('see <span data-tex="" contenteditable="false">x^2</span> now');
		expect(storedRange(el, chars(el, 2, 6), html)).toEqual({ start: 2, end: 7, text: 'e x^2' }); // ends inside it
		expect(domRange(el, html, { start: 4, end: 7, text: 'x^2' })?.toString()).toBe('x^2');
		const asText = editable('see x^2 now');
		expect(storedRange(asText, chars(asText, 1, 3), html)).toBeNull();
	});

	it('a date is a chip: a comment takes it whole, by its stored date, whatever it shows', () => {
		// Mutations caught: a date not a chip (a comment ending inside its stored text cutting it); its drawn words
		// counted in place of the stored text; two dates of other days taken for one another.
		const html = 'by <span data-date="2026-12-26">2026-12-26</span> ok';
		const el = editable('by <span data-date="2026-12-26" contenteditable="false">2026-12-26</span> ok');
		expect(storedRange(el, chars(el, 1, 6), html)).toEqual({ start: 1, end: 13, text: 'y 2026-12-26' }); // ends inside it
		const other = editable('by <span data-date="2026-12-27" contenteditable="false">2026-12-26</span> ok');
		expect(storedRange(other, chars(other, 1, 6), html)).toBeNull();
	});

	it('goes back to the same characters', () => {
		// Mutation caught: the ends swapped at a chip.
		for (const one of CASES) {
			const el = editable(one.shown ?? one.html);
			const picked = chars(el, one.from, one.to);
			const at = storedRange(el, picked, one.html) as StoredRange;
			expect(domRange(el, one.html, at)?.toString(), one.html).toBe(picked.toString());
		}
		const html = `see <a href="#p/${V}" data-page="${V}">Plan</a> now`;
		const el = editable(`see <a href="#p/${V}" data-page="${V}" contenteditable="false">Roadmap 2027</a> now`);
		expect(domRange(el, html, { start: 2, end: 8, text: 'e Plan' })?.toString()).toBe('e Roadmap 2027');
		expect(domRange(el, html, { start: 6, end: 10, text: 'an n' })?.toString()).toBe('Roadmap 2027 n'); // the chip whole
		expect(domRange(el, html, { start: 9, end: 12, text: 'now' })?.toString()).toBe('now');
		expect(domRange(editable('other'), html, { start: 9, end: 12, text: 'now' })).toBeNull();
	});

	it("follows the words through other people's edits", () => {
		// Mutations caught: the old offsets kept; the wrong copy taken.
		const at: StoredRange = { start: 1, end: 3, text: 'bc' };
		expect(followRange('abcd', 'abcdXY', at)).toEqual(at); // after them
		expect(followRange('abcd', 'XYabcd', at)).toEqual({ start: 3, end: 5, text: 'bc' }); // before them
		expect(followRange('abcd', 'abXcd', at)).toBeNull(); // inside them: they read otherwise
		expect(followRange('abcd', 'ad', at)).toBeNull(); // gone
		expect(followRange('abcd', 'a bc and d', { start: 1, end: 3, text: 'bc' })).toEqual({ start: 2, end: 4, text: 'bc' });
		// rewritten in one change, two copies, neither where the words were: the change keeps the words' own characters
		// in the first
		expect(followRange('abcd', 'aXd, bc or bc', at)).toEqual({ start: 5, end: 7, text: 'bc' });
		expect(followRange('abcd', 'bc or bc', at)).toEqual({ start: 0, end: 2, text: 'bc' });
		expect(followRange('xxbcxx', 'yyyyyyyyy bc', { start: 2, end: 4, text: 'bc' })).toEqual({ start: 10, end: 12, text: 'bc' }); // the only copy
	});

	it('the same words put in front of the commented ones do not take the comment', () => {
		// Mutations caught: the old offsets tried first (the comment moved onto the new copy standing there); the start
		// mapped as a caret (an insertion right at the start left in front of it, the range on the new copy).
		expect(followRange('abab', 'ababab', { start: 0, end: 2, text: 'ab' })).toEqual({ start: 2, end: 4, text: 'ab' });
		expect(followRange('xbc', 'xbcbc', { start: 1, end: 3, text: 'bc' })).toEqual({ start: 3, end: 5, text: 'bc' });
		expect(followRange('xbc!', 'Ybc xbc!', { start: 1, end: 3, text: 'bc' })).toEqual({ start: 5, end: 7, text: 'bc' });
		// words deleted in front of the commented ones: the range follows them back
		expect(followRange('bcbc', 'bc', { start: 2, end: 4, text: 'bc' })).toEqual({ start: 0, end: 2, text: 'bc' });
	});
});
