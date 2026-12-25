/**
 * The characters a version changed, drawn into a read-only block: `markText`'s `<ins>`/`<del>` and `plainText`.
 * Built on hand in a `div` from `document.createElement` (the client project, jsdom). Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { markText, plainText, unitText } from './text-marks';
import type { BlockView } from './model/schema';

describe('markText', () => {
	it('wraps the inserted characters and puts the deleted ones back inside the formatting that holds them', () => {
		// Catches: offsets counted in HTML (`&amp;` as five); a `<br>` not counted; a deletion at the end
		// lost; an `ins` wrapped across a tag (an element cut in half).
		const cases: Array<[string, string, string]> = [
			['one <b>two</b> three', 'one 2 three', 'one <b><del class="d-del">2</del><ins class="d-ins">two</ins></b> three'],
			['a<br>b', 'a\nc', 'a<br><del class="d-del">c</del><ins class="d-ins">b</ins>'],
			['ab', 'abc', 'ab<del class="d-del">c</del>'],
			['a &amp; b', 'a & c', 'a &amp; <del class="d-del">c</del><ins class="d-ins">b</ins>'],
			['new <a href="#">link</a>', '', '<ins class="d-ins">new </ins><a href="#"><ins class="d-ins">link</ins></a>'],
			['same', 'same', 'same']
		];
		for (const [html, before, after] of cases) {
			const root = document.createElement('div');
			root.innerHTML = html;
			markText(root, before);
			expect(root.innerHTML, `from ${JSON.stringify(html)} with before ${JSON.stringify(before)}`).toBe(after);
		}
	});

	it('puts a run deleted from an emptied block back as text, never parsed as HTML', () => {
		// Catches: deleted text parsed as HTML.
		const root = document.createElement('div');
		markText(root, '<b>x</b>');
		const del = root.querySelector('del.d-del');
		expect(root.querySelectorAll('b')).toHaveLength(0);
		expect(del?.textContent).toBe('<b>x</b>');
		expect(del?.innerHTML).toBe('&lt;b&gt;x&lt;/b&gt;');
	});
});

describe('plainText', () => {
	it('reads a rich block as text, a code block as its text, and nothing for the other kinds', () => {
		// Catches: code read from `html`; a `<br>` not read as `\n`; a non-text kind given text.
		const rich: BlockView = { id: 'r', type: 'p', pos: '0', indent: 0, html: 'x<b>y</b>&amp;<br>z' };
		expect(plainText(rich)).toBe('xy&\nz');
		const code: BlockView = { id: 'c', type: 'code', pos: '0', indent: 0, html: '<b>ignored</b>', text: 'a\nb' };
		expect(plainText(code)).toBe('a\nb');
		const divider: BlockView = { id: 'd', type: 'divider', pos: '0', indent: 0 };
		expect(plainText(divider)).toBe('');
	});

	it("reads an equation block as its TeX, its `text`", () => {
		// Catches: an equation block read as nothing (a changed one would show no mark), or read from its `html`.
		const eq: BlockView = { id: 'e', type: 'equation', pos: '0', indent: 0, html: '<b>no</b>', text: 'x^2\n+1' };
		expect(plainText(eq)).toBe('x^2\n+1');
	});

	it("reads a picture's and a file's caption as a rich block's text", () => {
		// Catches: a caption read as no text — *Show changes* would mark a captioned picture changed with nothing
		// marked inside its caption.
		const image: BlockView = { id: 'i', type: 'image', pos: '0', indent: 0, src: 'asset:x', html: 'a<b>b</b>' };
		expect(plainText(image)).toBe('ab');
		const file: BlockView = { id: 'f', type: 'file', pos: '0', indent: 0, html: 'notes' };
		expect(plainText(file)).toBe('notes');
	});
});

describe('an equation in the marks (D-040)', () => {
	/** TeX `x` as Titus stores it. */
	const eq = (x: string): string => `<span data-tex="">${x}</span>`;
	/** `html` drawn as a read-only block, marked against the version before holding `was`. */
	function marked(html: string, was: string): string {
		const root = document.createElement('div');
		root.innerHTML = html;
		markText(root, unitText(was));
		return root.innerHTML;
	}

	it('a changed equation is one unit: the old one struck whole, the new one marked whole', () => {
		// Catches: the TeX diffed character by character (`x^<del>2</del><ins>3</ins>` cutting into the equation); the
		// old equation put back as its bare TeX instead of an equation; the new one left unmarked.
		expect(marked(`a ${eq('x^3')} b`, `a ${eq('x^2')} b`)).toBe(
			`a <del class="d-del">${eq('x^2')}</del><ins class="d-ins">${eq('x^3')}</ins> b`
		);
	});

	it('an equation that stayed is left as it is, the text around it marked as before', () => {
		// Catches: an unchanged equation marked; the offsets after an equation counted by its TeX's length (the
		// insertion marked one character off).
		expect(marked(`a ${eq('xyz')} bc`, `a ${eq('xyz')} b`)).toBe(`a ${eq('xyz')} b<ins class="d-ins">c</ins>`);
		expect(marked('ab', `a${eq('q')}b`)).toBe(`a<del class="d-del">${eq('q')}</del>b`);
	});

	it("an equation's text is its TeX between two markers, which the text itself is stripped of", () => {
		// Catches: an equation read as bare text (its change then diffed inside it); a marker typed into the text
		// taken for an equation's edge.
		expect(unitText(`a ${eq('x')}\ue000`)).toBe('a \ue000x\ue001');
	});
});


describe('a date in the marks (D-044)', () => {
	const date = (d: string): string => `<span data-date="${d}">${d.replace('T', ' ')}</span>`;
	function marked(html: string, was: string): string {
		const root = document.createElement('div');
		root.innerHTML = html;
		markText(root, unitText(was));
		return root.innerHTML;
	}

	it('a changed date is one unit: the old one struck whole, the new one marked whole', () => {
		// Mutation caught: a date diffed digit by digit (`2026-12-2<del>6</del><ins>7</ins>`); the old one put back as bare
		// text; a reminder's change not seen as a change.
		expect(marked(`a ${date('2026-12-27')} b`, `a ${date('2026-12-26')} b`)).toBe(
			`a <del class="d-del">${date('2026-12-26')}</del><ins class="d-ins">${date('2026-12-27')}</ins> b`
		);
		expect(marked(`a ${date('2026-12-26')} bc`, `a ${date('2026-12-26')} b`)).toBe(`a ${date('2026-12-26')} b<ins class="d-ins">c</ins>`);
	});
});
