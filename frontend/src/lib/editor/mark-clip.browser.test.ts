/**
 * The Chromium project (see `vitest.config.ts`): which copies of commented words the editor writes itself, what it
 * writes, and what a paste holding a mark types (D-035). Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { markedEditable, markedPaste, rangeHtml, wholeChips } from './mark-clip';

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const mk = (x: string, t = U): string => `<span data-comment="${t}">${x}</span>`;

const made: HTMLElement[] = [];

afterEach(() => {
	while (made.length > 0) made.pop()?.remove();
});

/** An editable text holding `html`, as a block's or a cell's stands. */
function editable(html: string, key = 'b1'): HTMLElement {
	const el = document.createElement('div');
	el.className = 'txt';
	el.setAttribute('data-edit', key);
	el.contentEditable = 'true';
	el.innerHTML = html;
	document.body.append(el);
	made.push(el);
	return el;
}

/** A range over the characters `from..to` of `el`'s text, or from `el` into `other`'s text at `to`. */
function chars(el: HTMLElement, from: number, to: number, other: HTMLElement = el): Range {
	const range = document.createRange();
	const point = (root: HTMLElement, at: number, set: (node: Node, offset: number) => void): void => {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let seen = 0;
		for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
			const length = node.textContent?.length ?? 0;
			if (at <= seen + length) {
				set(node, at - seen);
				return;
			}
			seen += length;
		}
	};
	point(el, from, (node, offset) => range.setStart(node, offset));
	point(other, to, (node, offset) => range.setEnd(node, offset));
	return range;
}

describe('commented words on the clipboard', () => {
	it('takes the copies of commented words inside one editable, and leaves the others to the browser', () => {
		// Mutations caught: a copy across editables or of plain words taken; one inside a mark missed.
		const el = editable(`ab ${mk('cd')} ef`);
		expect(markedEditable(chars(el, 3, 5))).toBe(el); // the marked words exactly
		expect(markedEditable(chars(el, 4, 5))).toBe(el); // inside the mark
		expect(markedEditable(chars(el, 0, 8))).toBe(el); // around it
		expect(markedEditable(chars(el, 0, 2))).toBeNull(); // plain words
		expect(markedEditable(chars(el, 4, 4))).toBeNull(); // collapsed
		const other = editable('gh', 'b2');
		expect(markedEditable(chars(el, 4, 1, other))).toBeNull(); // across two editables
	});

	it('writes the words with their mark and formatting, and nothing of their look', () => {
		// Mutations caught: the ancestors not wrapped (the mark lost); the light or a style written.
		const el = editable(
			`a<a href="https://x.y"><b>${mk('bcd')}</b></a> <span data-color="red">${mk('e')}</span>`
		);
		const mark = el.querySelector('span[data-comment]') as HTMLElement;
		mark.className = 'commented';
		mark.style.background = 'yellow';
		expect(rangeHtml(el, chars(el, 2, 3))).toBe(`<a href="https://x.y"><b>${mk('c')}</b></a>`);
		expect(rangeHtml(el, chars(el, 1, 4))).toBe(`<a href="https://x.y"><b>${mk('bcd')}</b></a>`);
		expect(rangeHtml(el, chars(el, 0, 6))).toBe(
			`a<a href="https://x.y"><b>${mk('bcd')}</b></a> <span data-color="red">${mk('e')}</span>`
		);
	});

	it('types a pasted mark only when the page lets it stay', () => {
		// Mutations caught: a mark typed unfiltered; the text or its bold dropped with the mark.
		const html = `<meta charset="utf-8"><span style="white-space: pre-wrap; background: yellow">${mk('<b>x</b>y')}${mk('z', V)}</span>`;
		expect(markedPaste(html, undefined)).toBe('<b>x</b>yz');
		expect(markedPaste(html, (t) => t === U)).toBe(`${mk('<b>x</b>y')}z`);
	});
});

describe('an equation on the clipboard (D-040)', () => {
	const eq = (tex: string): string => `<span data-tex="">${tex}</span>`;

	it('a copy touching an equation is the editor\'s, and takes the equation whole or not at all', () => {
		// Mutations caught: a copy over an equation left to the browser (its drawn look written, not the stored span);
		// a range ending inside the equation's TeX not grown to take it whole (half a TeX on the clipboard); a range
		// beside it grown.
		const el = editable(`ab ${eq('xyz')} cd`);
		el.querySelector('span[data-tex]')?.setAttribute('contenteditable', 'false');
		expect(markedEditable(chars(el, 0, 8))).toBe(el);
		expect(markedEditable(chars(el, 0, 2))).toBeNull();
		const half = chars(el, 1, 4); // `b xy|z`: the end inside the TeX
		const whole = wholeChips(half);
		expect(rangeHtml(el, whole)).toBe(`b ${eq('xyz')}`);
		const beside = chars(el, 0, 2);
		expect(wholeChips(beside)).toBe(beside);
	});

	it('writes the stored span, nothing of how the editor draws it', () => {
		// Mutations caught: the `contenteditable` or a class the editor puts on the equation written to the clipboard.
		const el = editable(`a<b>${eq('x<br>y')}</b>`);
		const chip = el.querySelector('span[data-tex]') as HTMLElement;
		chip.setAttribute('contenteditable', 'false');
		chip.className = 'drawn';
		const range = document.createRange();
		range.selectNodeContents(el);
		expect(rangeHtml(el, range)).toBe(`a<b>${eq('x<br>y')}</b>`);
	});
});


describe('a date on the clipboard (D-044)', () => {
	const date = `<span data-date="2026-12-26T15:00" data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${U}">2026-12-26 15:00</span>`;

	it("a copy touching a date is the editor's, takes it whole, and writes its stored span, its reminder too", () => {
		// Mutations caught: a copy over a date left to the browser (its drawn words written, its reminder lost); a range
		// ending inside its text not grown to take it whole; the `contenteditable` the editor puts on it written.
		const el = editable(`ab ${date} cd`);
		el.querySelector('span[data-date]')?.setAttribute('contenteditable', 'false');
		expect(markedEditable(chars(el, 0, 8))).toBe(el);
		const whole = wholeChips(chars(el, 1, 7)); // `b 202|6-…`: the end inside the date
		expect(rangeHtml(el, whole)).toBe(`b ${date}`);
		expect(whole.toString()).toBe('b 2026-12-26 15:00');
	});
});
