/**
 * The characters a version changed, drawn into a read-only block: `markText`'s `<ins>`/`<del>` and `plainText`.
 * Built on hand in a `div` from `document.createElement` (the client project, jsdom). Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { markText, plainText } from './text-marks';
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

	it("reads a picture's and a file's caption as a rich block's text", () => {
		// Catches: a caption read as no text — *Show changes* would mark a captioned picture changed with nothing
		// marked inside its caption.
		const image: BlockView = { id: 'i', type: 'image', pos: '0', indent: 0, src: 'asset:x', html: 'a<b>b</b>' };
		expect(plainText(image)).toBe('ab');
		const file: BlockView = { id: 'f', type: 'file', pos: '0', indent: 0, html: 'notes' };
		expect(plainText(file)).toBe('notes');
	});
});