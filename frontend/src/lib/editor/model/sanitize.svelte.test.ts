/**
 * The inline sanitiser's canonical form (offidia's core-sanitize.js). The mutations these catch are the ones a
 * hand-rolled or edited port gets wrong: forgetting a rename, letting a dangerous href through, deleting an
 * unknown tag's children along with it, keeping a link's junk attributes, or a form that is not idempotent.
 */

import { describe, expect, it, vi } from 'vitest';

import { htmlToText, safeHref, sanitizeInline, textToHtml } from './sanitize';

describe('sanitizeInline', () => {
	it('renames the formatting tags offidia maps onto its own set', () => {
		const html = '<strong>a</strong><em>b</em><strike>c</strike><del>d</del><ins>e</ins>';
		expect(sanitizeInline(html)).toBe('<b>a</b><i>b</i><s>c</s><s>d</s><u>e</u>');
	});

	it('drops dangerous and non-text tags with their content', () => {
		const html =
			'keep<script>alert(1)</script><style>p{color:red}</style><iframe src="x"></iframe>' +
			'<img src="x" alt="i"><form><input name="q"></form>too';
		expect(sanitizeInline(html)).toBe('keeptoo');
	});

	it('unwraps unknown tags but keeps their children', () => {
		expect(sanitizeInline('<blink>a<b>bold</b></blink>')).toBe('a<b>bold</b>');
	});

	it('strips every attribute except the few it knows', () => {
		expect(sanitizeInline('<b class="x" onclick="evil()">t</b>')).toBe('<b>t</b>');
	});

	it('keeps A only with a safe href, dropping the tag but keeping the text otherwise', () => {
		expect(sanitizeInline('<a href="https://ok.com/p?q=1&amp;a=2">ok</a>')).toBe(
			'<a href="https://ok.com/p?q=1&amp;a=2">ok</a>'
		);
		expect(sanitizeInline('<a href="mailto:a@b.c">m</a><a href="tel:+1">t</a><a href="#frag">f</a>')).toBe(
			'<a href="mailto:a@b.c">m</a><a href="tel:+1">t</a><a href="#frag">f</a>'
		);
		expect(sanitizeInline('<a href="javascript:alert(1)">j</a>')).toBe('j');
		expect(sanitizeInline('<a href="data:text/html,<b>x</b>">d</a>')).toBe('d');
		expect(sanitizeInline('<a>hrefless</a>')).toBe('hrefless');
	});

	it('upgrades a bare domain to https and keeps relative paths', () => {
		expect(sanitizeInline('<a href="example.com/x">g</a>')).toBe('<a href="https://example.com/x">g</a>');
		expect(sanitizeInline('<a href="img/photo.png">r</a>')).toBe('<a href="img/photo.png">r</a>');
	});

	it('keeps data-page on a page mention only when it matches the href', () => {
		expect(sanitizeInline('<a href="#p/pg7" data-page="pg7">T</a>')).toBe(
			'<a href="#p/pg7" data-page="pg7">T</a>'
		);
		expect(sanitizeInline('<a href="#p/pg7" data-page="other">T</a>')).toBe('<a href="#p/pg7">T</a>');
	});

	it('keeps SPAN only with a valid colour name, text or background', () => {
		expect(sanitizeInline('<span data-color="red">r</span>')).toBe('<span data-color="red">r</span>');
		expect(sanitizeInline('<span data-color="green_bg">g</span>')).toBe(
			'<span data-color="green_bg">g</span>'
		);
		expect(sanitizeInline('<span data-color="nope">n</span>')).toBe('n');
		expect(sanitizeInline('<span style="color:red">s</span>')).toBe('s');
	});

	it('removes empty shells but keeps a break inside a wrapper', () => {
		expect(sanitizeInline('a<b></b><i><br></i>b')).toBe('a<i><br></i>b');
		expect(sanitizeInline('<mark></mark>only')).toBe('only');
	});

	it('strips zero-width spaces', () => {
		expect(sanitizeInline('a\u200b<b>b\u200bc</b>')).toBe('a<b>bc</b>');
	});

	it('collapses a lone break to the empty string', () => {
		expect(sanitizeInline('<br>')).toBe('');
		expect(sanitizeInline('<br>a')).toBe('<br>a');
	});

	it('escapes bare ampersands the way the DOM serialiser does', () => {
		expect(sanitizeInline('Tom & Jerry')).toBe('Tom &amp; Jerry');
		expect(sanitizeInline('plain words stay plain')).toBe('plain words stay plain');
	});

	it('is idempotent on its own output', () => {
		const samples = [
			'<STRONG class="x">a</STRONG><blink><em>b</em></blink>',
			'<a href="javascript:x">j</a><a href="example.com">e</a><a href="#p/p1" data-page="p1">m</a>',
			'<span data-color="pink_bg">p</span><span data-color="bad">q</span><b></b><br>',
			'Tom &amp;&nbsp;Jerry<b>a<br><del>b</del></b>',
			'<div><p>blocks</p></div><code>c</code><mark>h</mark>'
		];
		for (const sample of samples) {
			const once = sanitizeInline(sample);
			expect(sanitizeInline(once), `second sanitising of ${sample}`).toBe(once);
		}
	});
});

describe('safeHref', () => {
	it('answers undefined for the empty and dangerous forms', () => {
		expect(safeHref('')).toBeUndefined();
		expect(safeHref('   ')).toBeUndefined();
		expect(safeHref('JAVASCRIPT:alert(1)')).toBeUndefined();
		expect(safeHref('vbscript:x')).toBeUndefined();
		expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
	});
});

describe('htmlToText and textToHtml', () => {
	it('turns a break into a newline and decodes entities', () => {
		expect(htmlToText('<b>a</b><br>b &amp;&nbsp;&quot;c&#39;')).toBe('a\nb &\u00a0"c\'');
		expect(htmlToText('')).toBe('');
	});

	it('escapes and turns a newline into a break', () => {
		expect(textToHtml('a&<>"b\nc')).toBe('a&amp;&lt;&gt;&quot;b<br>c');
	});

	it('round-trips plain text through the HTML form', () => {
		const plain = 'line 1\nline & 2\n';
		expect(htmlToText(textToHtml(plain))).toBe(plain);
	});
});

describe('sanitising a peer\'s HTML', () => {
	it('parses outside the live page, where an onerror cannot run', () => {
		// an element of the live document would fetch `x` and fire the handler while still being parsed
		const create = vi.spyOn(document, 'createElement');
		try {
			expect(sanitizeInline('<img src="x" onerror="alert(1)">a<b onclick="alert(2)">b</b>')).toBe(
				'a<b>b</b>'
			);
			expect(create).not.toHaveBeenCalled();
		} finally {
			create.mockRestore();
		}
	});

	it('strips a tag whose quoted attribute holds a `>` whole, in the plain-text bridge', () => {
		expect(htmlToText('<a href="x>y">link</a> after')).toBe('link after');
	});
});
