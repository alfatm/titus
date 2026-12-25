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

	it('sees a scheme the URL parser sees: tabs, newlines and control spaces normalised first', () => {
		// the mutation: the old `trim()` only — `java\tscript:` survives it as a "relative" href, and the
		// DOM hands `safeHref` the decoded entity, so the tab and the U+0001 are really in the string
		expect(sanitizeInline('<a href="java&#9;script:alert(1)">x</a>')).toBe('x');
		expect(sanitizeInline('<a href="java&#10;script:alert(1)">x</a>')).toBe('x');
		expect(sanitizeInline('<a href="&#1;javascript:alert(1)">x</a>')).toBe('x');
	});

	it('refuses any href holding a backslash, and trims control spaces around a good one', () => {
		// to the URL parser `\\evil.com` is `//evil.com`, a network-path reference
		expect(sanitizeInline('<a href="\\evil.com">x</a>')).toBe('x');
		expect(sanitizeInline('<a href=" https://ok.example ">x</a>')).toBe(
			'<a href="https://ok.example">x</a>'
		);
	});

	it('compares element names case-insensitively: foreign content keeps the source case', () => {
		// the mutation: `tagName` as it stands — inside `<svg>` it is lowercase `script`, and it survives
		expect(sanitizeInline('<svg><script>alert(1)</script></svg>a')).toBe('a');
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

	it("keeps a block mention's data-page and data-block only when both match the href", () => {
		// Catches: `data-block` never kept (every chip dies on store); kept unmatched (a chip drawn for one block
		// opening another); a page mention's `data-page` left beside a `data-block` it never had.
		const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const chip = `<a href="#p/${P}/b/b1" data-page="${P}" data-block="b1">Label</a>`;
		expect(sanitizeInline(chip)).toBe(chip);
		expect(sanitizeInline(`<a href="#p/${P}/b/b1" data-page="${P}" data-block="b2">L</a>`)).toBe(
			`<a href="#p/${P}/b/b1">L</a>`
		);
		expect(sanitizeInline(`<a href="#p/${P}" data-page="${P}" data-block="b1">L</a>`)).toBe(
			`<a href="#p/${P}" data-page="${P}">L</a>`
		);
		const long = 'b'.repeat(65);
		expect(sanitizeInline(`<a href="#p/${P}/b/${long}" data-page="${P}" data-block="${long}">L</a>`)).toBe(
			`<a href="#p/${P}/b/${long}">L</a>`
		);
		for (const html of [chip, `<a href="#p/${P}/b/b1" data-page="${P}" data-block="b2">L</a>`]) {
			const once = sanitizeInline(html);
			expect(sanitizeInline(once)).toBe(once);
		}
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

	it('reads a peer\'s unclosed quote in one linear pass', () => {
		// the mutation: the old quadratic tag regex — this input makes it grind for minutes
		const evil = '<a "'.repeat(40_000);
		const t0 = performance.now();
		const text = htmlToText(evil);
		const ms = performance.now() - t0;
		expect(text).toBe('');
		expect(ms).toBeLessThan(200);
	});

	it('escapes the serializer’s set, never a quote, and turns a newline into a break', () => {
		expect(textToHtml('a&<>"b\u00a0c\nd')).toBe('a&amp;&lt;&gt;"b&nbsp;c<br>d');
	});

	it('round-trips plain text through the HTML form', () => {
		const plain = 'line 1\nline & 2\n';
		expect(htmlToText(textToHtml(plain))).toBe(plain);
	});

	it('writes exactly the canonical form sanitizeInline gives for the same text', () => {
		// what a code block stores must be the string `sanitizeInline` would have written for the same
		// text, so converting out of code never has to rewrite anything around it. `stripTags` removes
		// the formatting tags a rich input can keep and leaves the `<br>`s and entities as they stand.
		const stripTags = (html: string): string => html.replace(/<(?!\/?br\b)[^>]*>/gi, '');
		const samples = [
			'Tom & Jerry',
			'a &amp; b <c> \u00a0 "q"',
			'x > y and <b>bold & kept</b> &nbsp;\u00a0',
			'"<a href=\'https://ok.example?a=1&amp;b=2\'>l</a>"',
			'line 1<br>line 2\u00a0<br>',
			'<i>a</i>&gt;\u00a0<br><b>b</b>"c"'
		];
		for (const s of samples) {
			const canonical = sanitizeInline(s);
			expect(textToHtml(htmlToText(canonical)), `canonical form of ${JSON.stringify(s)}`).toBe(
				stripTags(canonical)
			);
		}
	});

	it('never reaches the prototype and decodes an invalid code point to U+FFFD', () => {
		// the mutations: `NAMED_ENTITIES[body] ?? whole`, where a peer's `&constructor;` finds
		// `Object.prototype` instead of no entity, and an out-of-range or reserved numeric entity kept
		// whole while the caret map counted it as one character, so the two walks disagreed
		expect(htmlToText('a&constructor;b')).toBe('a&constructor;b');
		expect(htmlToText('a&#0;b')).toBe('a\ufffdb');
		expect(htmlToText('&#xD800;&#1114112;')).toBe('\ufffd\ufffd');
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

describe('the canonical form, without a tag or entity in the input', () => {
	it('escapes what the serializer escapes and writes a line break as <br>', () => {
		// Mutation: the shortcut returning a string with a raw `>`, U+00A0 or line break — the stored form then
		// differs from `textToHtml`'s, and a conversion or two typists rewrite the span between.
		expect(sanitizeInline('a>b')).toBe('a&gt;b');
		expect(sanitizeInline('a b')).toBe('a&nbsp;b');
		expect(sanitizeInline('a\nb')).toBe('a<br>b');
		expect(sanitizeInline('<i>a\r\nb</i>')).toBe('<i>a<br>b</i>');
		for (const s of ['x > y', 'a b', 'one\ntwo']) {
			expect(textToHtml(htmlToText(sanitizeInline(s)))).toBe(sanitizeInline(s));
		}
	});

	it('reads an entity a tag splits as text, and an upper-case hex entity as its character', () => {
		// Mutation: entities decoded after the tags are gone, or `#X` never matched.
		expect(htmlToText('&am<b></b>p;')).toBe('&amp;');
		expect(htmlToText('&#X41;')).toBe('A');
		const long = `&#${'0'.repeat(40)}65;`;
		expect(htmlToText(long)).toBe(long);
	});
});

describe("a comment's mark (D-035)", () => {
	const U = '11111111-1111-4111-8111-111111111111';
	const V = '22222222-2222-4222-8222-222222222222';
	/** `x` marked for thread `t`. */
	const mk = (x: string, t = U): string => `<span data-comment="${t}">${x}</span>`;

	it("keeps a comment's mark, and nothing else on it", () => {
		// Catches: the attribute kept with a value that is no uuid; both attributes left on one span; the class the
		// editor paints, a style or a handler kept; an empty mark kept; a second pass that changes the first's output.
		const cases: Array<[string, string]> = [
			['<span data-color="red">r</span>', '<span data-color="red">r</span>'],
			[`a<span data-comment="${U}" class="commented" style="background: yellow" onclick="x()">b</span>c`, `a${mk('b')}c`],
			[`<span data-comment="${U}" data-color="red">ab</span>`, mk('<span data-color="red">ab</span>')],
			[`<span data-color="red" data-comment="${U}">ab</span>`, mk('<span data-color="red">ab</span>')],
			[`<span data-comment="${U}" data-color="nope">ab</span>`, mk('ab')],
			['<span data-comment="not-a-uuid">ab</span>', 'ab'],
			[`<span data-comment="${U.replace(/1/g, 'A')}">ab</span>`, 'ab'],
			['<span data-comment="not-a-uuid" data-color="red">ab</span>', '<span data-color="red">ab</span>'],
			[`a<span data-comment="${U}"></span>b`, 'ab'],
			[`a<span data-comment="${U}"><b></b></span>b`, 'ab']
		];
		for (const [html, want] of cases) {
			const once = sanitizeInline(html);
			expect(once, html).toBe(want);
			expect(sanitizeInline(once), `second pass of ${html}`).toBe(once);
		}
	});

	it('leaves what the server writes as it is', () => {
		// Catches: a server mark rewritten by the first keystroke, so that every member who types sends one more edit;
		// marks of two threads, or two of one, merged or reordered.
		const stored = [
			`a${mk('bc')}d`,
			`a<b>${mk('bc')}</b>${mk('d')}`,
			`x ${mk('&amp; y&nbsp;')}z`,
			`o${mk('ne')}<br>${mk('tw')}o`,
			`se${mk('e ')}${mk(`<a href="#p/${V}" data-page="${V}">Plan</a>`)}${mk(' ')}now`,
			`<a href="https://x.y">${mk('link')} text</a>`,
			`a<span data-comment="${V}">b${mk('c')}</span>${mk('d')}`,
			`<span data-color="red">${mk('ab')}</span>`
		];
		for (const html of stored) expect(sanitizeInline(html), html).toBe(html);
	});
});

describe("a person's chip", () => {
	const P = 'abcdef33-3333-4333-8333-333333333333';
	const U = '11111111-1111-4111-8111-111111111111';
	/** `x` as the chip of member `p`. */
	const chip = (x: string, p = P): string => `<span data-person="${p}">${x}</span>`;

	it("a person's span is kept, and nothing else on it", () => {
		// Catches: the attribute kept with a value that is no member's id (upper case, a cut id, an empty one); the
		// chip's text lost with a refused id; the class, title, style or contenteditable the editor draws kept; an
		// empty chip kept; a person's span not counted as a span worth keeping (unwrapped with a valid id).
		const cases: Array<[string, string]> = [
			[chip('@Ann'), chip('@Ann')],
			[
				`a<span data-person="${P}" class="mention person" title="ann@x.y" style="color: red" contenteditable="false">@Ann</span>b`,
				`a${chip('@Ann')}b`
			],
			[`<span data-person="${P.toUpperCase()}">@Ann</span>`, '@Ann'],
			[`<span data-person="${P.slice(0, 30)}">@Ann</span>`, '@Ann'],
			['<span data-person="">@Ann</span>', '@Ann'],
			[`a<span data-person="${P}"></span>b`, 'ab']
		];
		for (const [html, want] of cases) {
			const once = sanitizeInline(html);
			expect(once, html).toBe(want);
			expect(sanitizeInline(once), `second pass of ${html}`).toBe(once);
		}
	});

	it('a mark, a colour and a person on one tag are three', () => {
		// Catches: two of the three left on one span; the order other than mark, colour, person (taking the colour
		// off would take the chip with it); a second pass that changes the first's output.
		const want = `<span data-comment="${U}"><span data-color="red">${chip('@Ann')}</span></span>`;
		const cases: Array<[string, string]> = [
			[`<span data-person="${P}" data-color="red" data-comment="${U}">@Ann</span>`, want],
			[`<span data-color="red" data-person="${P}">@Ann</span>`, `<span data-color="red">${chip('@Ann')}</span>`],
			[`<span data-person="${P}" data-comment="${U}">@Ann</span>`, `<span data-comment="${U}">${chip('@Ann')}</span>`]
		];
		for (const [html, out] of cases) {
			const once = sanitizeInline(html);
			expect(once, html).toBe(out);
			expect(sanitizeInline(once), `second pass of ${html}`).toBe(once);
		}
	});
});

describe('an equation (D-040)', () => {
	const U = '11111111-1111-4111-8111-111111111111';
	const P = 'abcdef33-3333-4333-8333-333333333333';
	/** TeX `x` as Titus stores it. */
	const eq = (x: string): string => `<span data-tex="">${x}</span>`;

	it('the equation is kept as its TeX in text, nothing else on it and nothing inside it', () => {
		// Catches: the class, style, contenteditable or a value of `data-tex` kept; a tag nested inside kept (a bold
		// inside the TeX); a line break lost or turned into a space; the TeX's `<` stored unescaped; an empty equation
		// kept; a second pass that changes the first's output.
		const cases: Array<[string, string]> = [
			[eq('x^2'), eq('x^2')],
			['a<span data-tex="" class="m" style="color: red" contenteditable="false">x^2</span>b', `a${eq('x^2')}b`],
			[`<span data-tex=""><b>x</b><i>y</i></span>`, eq('xy')],
			[eq('a<br>b'), eq('a<br>b')],
			[eq('a&lt;b'), eq('a&lt;b')],
			['a<span data-tex=""></span>b', 'ab']
		];
		for (const [html, want] of cases) {
			const once = sanitizeInline(html);
			expect(once, html).toBe(want);
			expect(sanitizeInline(once), `second pass of ${html}`).toBe(once);
		}
	});

	it("offidia's `data-tex=\"X\"` becomes an equation whose text is X, its drawn content dropped", () => {
		// Catches: the attribute's TeX dropped for the drawing inside (`drawn`); the attribute kept with its value.
		expect(sanitizeInline('<span data-tex="\\frac{a}{b}"><i>drawn</i></span>')).toBe(eq('\\frac{a}{b}'));
	});

	it('a mark and a colour stand outside the equation, and a person on its span goes', () => {
		// Catches: the comment or colour kept on the equation's own span (inside the one unit); the equation unwrapped
		// for the colour; a person's id kept beside the TeX.
		const cases: Array<[string, string]> = [
			[
				`<span data-tex="" data-color="red" data-comment="${U}">x</span>`,
				`<span data-comment="${U}"><span data-color="red">${eq('x')}</span></span>`
			],
			[`<b><span data-tex="">x</span></b>`, `<b>${eq('x')}</b>`],
			[`<span data-tex="" data-person="${P}">x</span>`, eq('x')]
		];
		for (const [html, out] of cases) {
			const once = sanitizeInline(html);
			expect(once, html).toBe(out);
			expect(sanitizeInline(once), `second pass of ${html}`).toBe(once);
		}
	});

	it('the plain text of an equation is its TeX', () => {
		// Catches: the equation's text dropped from the plain-text bridge (search and the clipboard's plain text).
		expect(htmlToText(`a ${eq('x^2')} b`)).toBe('a x^2 b');
	});
});

describe('a date (D-044)', () => {
	const A = '0b5c2a1e-6b1f-4c39-9e8e-5f0a3c2d1b40';
	const remind = `data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${A}"`;
	const date = (attrs: string, text: string): string => `<span ${attrs}>${text}</span>`;

	it('keeps exactly the stored form: its attributes in their order, its text the date, nothing else', () => {
		// Mutation caught: the editor's `contenteditable` or a class kept; the attributes kept in the order they came; a
		// text a peer wrote kept in place of the date; an empty date span dropped as an empty shell.
		const stored = date(`data-date="2026-12-26T15:00" ${remind}`, '2026-12-26 15:00');
		expect(sanitizeInline(stored)).toBe(stored);
		expect(
			sanitizeInline(`<span class="x" data-for="${A}" data-at="2026-12-26T13:00Z" data-remind="1h" contenteditable="false" data-date="2026-12-26T15:00">Tomorrow</span>`)
		).toBe(stored);
		expect(sanitizeInline('a<span data-date="2026-12-26"></span>b')).toBe('a<span data-date="2026-12-26">2026-12-26</span>b');
	});

	it('takes a reminder away whole when one of its attributes is missing or wrong, the date staying', () => {
		// Mutation caught: a reminder half kept (an attribute dropped and the other two left).
		expect(sanitizeInline(date(`data-date="2026-12-26T15:00" data-remind="1h" data-for="${A}"`, 'x'))).toBe(
			date('data-date="2026-12-26T15:00"', '2026-12-26 15:00')
		);
		expect(sanitizeInline(date(`data-date="2026-12-26" ${remind}`, 'x'))).toBe(date('data-date="2026-12-26"', '2026-12-26'));
	});

	it('lets a span whose data-date is no date go, its text staying', () => {
		// Mutation caught: a wrong date kept as a date; its text lost with the span.
		expect(sanitizeInline('a <span data-date="2026-02-30">soon</span> b')).toBe('a soon b');
		expect(sanitizeInline('<span data-date="<b>">x</span>')).toBe('x');
	});

	it("reads offidia's <time data-date> as a date without its reminder", () => {
		// Mutation caught: offidia's chip lost to its text; its reminder (naming nobody) kept.
		expect(sanitizeInline('<time data-date="2026-12-25T09:30" data-remind="1h">25 декабря</time>')).toBe(
			date('data-date="2026-12-25T09:30"', '2026-12-25 09:30')
		);
		expect(sanitizeInline('<time datetime="2026-12-25">then</time>')).toBe('then');
	});

	it('stands a mark or a colour outside a date, and drops a person on its span', () => {
		// Mutation caught: a comment's mark or a colour nested inside the date (taking the colour off would rewrite the
		// date); a person's id left on the date's span.
		const T = '1c6d3b2f-7c2a-4d4a-8f9f-6a1b4d3e2c51';
		expect(sanitizeInline(`<span data-date="2026-12-26" data-person="${A}"><span data-comment="${T}"><span data-color="red">x</span></span></span>`)).toBe(
			`<span data-comment="${T}"><span data-color="red"><span data-date="2026-12-26">2026-12-26</span></span></span>`
		);
	});

	it('the plain text of a date is the date itself', () => {
		// Mutation caught: a date's text dropped from the plain-text bridge (search, the clipboard's text, an excerpt).
		expect(htmlToText(`a ${date('data-date="2026-12-26T15:00"', '2026-12-26 15:00')} b`)).toBe('a 2026-12-26 15:00 b');
	});
});
