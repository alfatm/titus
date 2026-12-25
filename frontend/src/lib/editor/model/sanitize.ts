// The inline sanitiser, a port of offidia's `sanitizeInline`/`cleanTree` (core-sanitize.js:27-72).
// A comment's mark (D-035) keeps its `data-comment` and nothing else, the class the editor paints included. A
// person's chip keeps its `data-person` — a member's id, a lower-case hyphenated uuid — and nothing else: the class,
// the title and the `contenteditable` the editor draws it with go. A span never carries more than one of the three: a
// span carrying several is written as nested spans, the mark outside, then the colour, then the person, so that taking
// the colour off never takes the comment or the person with it; a person's span with no text is an empty shell and
// goes, as any other. An equation (D-040) is a span carrying only `data-tex=""`, its TeX the span's text: whatever is
// nested in it is flattened to that text, a mark or a colour found inside standing outside it as around a person's
// chip, and offidia's `data-tex="TeX"` becomes that text; an equation with no TeX goes as any empty shell, and a
// person's id on the same span goes, its text staying the TeX. A block mention keeps its `data-page` and `data-block`
// as offidia keeps them (`blockLinkAttrs`, ui-block-menu.js): only while both match its href. A date (D-044) keeps
// exactly its stored form (`model/date.ts`): a span with `data-date` and, all three or none, its reminder's attributes,
// in their order, its text the date itself; offidia's `<time data-date>` becomes one without its reminder, which names
// nobody; a span whose `data-date` is no date goes, its text staying. A mark or a colour stands outside a date as around
// an equation, and a person's id on its span goes. It is the only file of
// the model that touches the DOM, and it needs a browser or jsdom at call time; `htmlToText` and `textToHtml` stay
// DOM-free on purpose.

import { blockMentionRef } from './block-ref';
import { tagEnd } from './caret-map';
import { serverId } from './comment-marks';
import { dateText, readDate } from './date';
import type { InlineDate } from './date';
import { validColor } from './schema';

/** offidia's `INLINE_OK` (core-sanitize.js:9). */
const INLINE_OK = new Set(['B', 'I', 'U', 'S', 'CODE', 'A', 'MARK', 'BR', 'SPAN']);

/** offidia's `RENAME` (core-sanitize.js:10). */
const RENAME: Readonly<Record<string, string>> = { STRONG: 'B', EM: 'I', STRIKE: 'S', DEL: 'S', INS: 'U' };

/** offidia's `DROP` (core-sanitize.js:11-12): these go away with their whole subtree. */
const DROP = new Set([
	'SCRIPT',
	'STYLE',
	'IFRAME',
	'OBJECT',
	'EMBED',
	'TEMPLATE',
	'NOSCRIPT',
	'META',
	'LINK',
	'TITLE',
	'HEAD',
	'SVG',
	'MATH',
	'CANVAS',
	'VIDEO',
	'AUDIO',
	'IMG',
	'PICTURE',
	'INPUT',
	'TEXTAREA',
	'SELECT',
	'BUTTON',
	'FORM'
]);

/** offidia's `safeHref` (core-sanitize.js:13-20): keep web/mail/tel/fragment URLs, block `javascript:` and
 * friends, upgrade a bare `example.com/…` to https, keep relative paths. The value is first normalised the
 * way the URL parser reads it (tabs and newlines out, surrounding control characters off), because a scheme
 * can hide them: `java&#9;script:` is `javascript:` to the parser. A backslash anywhere is a slash to the
 * parser (`\\evil.com` reaches the net), so it is refused outright. */
export function safeHref(href: string): string | undefined {
	const v = href.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
	if (!v) return undefined;
	if (v.includes('\\')) return undefined;
	if (/^(https?:|mailto:|tel:|#)/i.test(v)) return v;
	if (/^[a-z][\w+.-]*:/i.test(v)) return undefined;
	if (/^[\w-]+(\.[\w-]+)+(\/|$)/i.test(v)) return 'https://' + v;
	return v;
}

function cleanTree(parent: Node): void {
	for (const child of Array.from(parent.childNodes)) {
		if (child.nodeType === 3) continue;
		if (child.nodeType !== 1) {
			child.remove();
			continue;
		}
		const node = child as Element; // the nodeType checks above leave elements only
		// compared upper-cased: an element inside foreign content (`<svg><script>`) keeps the source's case
		const name = node.nodeName.toUpperCase();
		if (DROP.has(name)) {
			node.remove();
			continue;
		}
		cleanTree(node);
		const named = RENAME[name] ?? name;
		// An equation's TeX: offidia's attribute when it holds one, else the span's own text, a `<br>` a line break.
		const tex = named === 'SPAN' && node.hasAttribute('data-tex') ? texText(node) : undefined;
		// A date (D-044): Titus's span, or offidia's `<time data-date>` without its reminder.
		const date = tex === undefined ? dateOf(node, named) : undefined;
		const tag = date === undefined ? named : 'SPAN';
		const whole = tex !== undefined || date !== undefined;
		const href = tag === 'A' ? safeHref(node.getAttribute('href') ?? '') : undefined;
		// A comment's mark (D-035): the thread's id, checked; the class the editor paints goes with the rest.
		// A mark or a colour inside an equation stands outside it: the first of each found there.
		const comment =
			tag === 'SPAN'
				? (serverId(node.getAttribute('data-comment')) ?? (whole ? innerAttr(node, 'data-comment') : undefined))
				: undefined;
		const color =
			tag === 'SPAN'
				? (validColor(node.getAttribute('data-color')) ?? (whole ? innerAttr(node, 'data-color') : undefined))
				: undefined;
		// A person's chip: the member's id, checked as a thread's is (both are the server's lower-case uuids).
		const person = tag === 'SPAN' && !whole ? serverId(node.getAttribute('data-person')) : undefined;
		// A page mention (`#p/<id>`) keeps `data-page` only when it matches the href (core-sanitize.js:48).
		const page =
			href !== undefined && href.startsWith('#p/') && node.getAttribute('data-page') === href.slice(3)
				? href.slice(3)
				: undefined;
		// A block mention (`#p/<page>/b/<block>`) keeps `data-page` and `data-block` only when both match the href
		// (offidia's `blockLinkAttrs`, ui-block-menu.js:93-96; D-034).
		const ref = href !== undefined && page === undefined ? blockMentionRef(href) : null;
		const block =
			ref !== null && node.getAttribute('data-page') === ref.pageId && node.getAttribute('data-block') === ref.blockId
				? ref
				: null;
		if (
			!INLINE_OK.has(tag) ||
			(tag === 'A' && href === undefined) ||
			(tag === 'SPAN' && color === undefined && comment === undefined && person === undefined && !whole)
		) {
			node.replaceWith(...node.childNodes);
			continue;
		}
		if (tex === '') {
			node.remove(); // an equation with no TeX: an empty shell
			continue;
		}
		// Empty shells left by splitting a block (`<b></b>`) are dropped (core-sanitize.js:53); a date's text is its own.
		if (tag !== 'BR' && date === undefined && !node.textContent && !node.querySelector('br')) {
			node.remove();
			continue;
		}
		// Rebuild the element from nothing but the allowed tag and attributes: everything else is gone. Built in
		// the node's own (inert) document, never the live page's.
		const own = node.ownerDocument ?? document;
		const fresh = own.createElement(tag);
		if (href !== undefined) fresh.setAttribute('href', href);
		if (page !== undefined) fresh.setAttribute('data-page', page);
		if (block !== null) {
			fresh.setAttribute('data-page', block.pageId);
			fresh.setAttribute('data-block', block.blockId);
		}
		// A span's attributes, outermost first: each a span of its own, the next inside it; a date's all on its one.
		const layers: Array<ReadonlyArray<readonly [string, string]>> = [];
		if (comment !== undefined) layers.push([['data-comment', comment]]);
		if (color !== undefined) layers.push([['data-color', color]]);
		if (person !== undefined) layers.push([['data-person', person]]);
		if (tex !== undefined) layers.push([['data-tex', '']]);
		if (date !== undefined) layers.push(dateAttrs(date));
		let inner: Element = fresh;
		layers.forEach((attrs, i) => {
			if (i > 0) {
				const span = own.createElement('span');
				inner.append(span);
				inner = span;
			}
			for (const [name, value] of attrs) inner.setAttribute(name, value);
		});
		// an equation holds its TeX as text alone, a date the date; an equation's line breaks become `<br>` with the
		// rest of the text's below
		if (tex !== undefined) inner.textContent = tex;
		else if (date !== undefined) inner.textContent = dateText(date.date);
		else inner.append(...node.childNodes);
		node.replaceWith(fresh);
	}
}

/** The date `node` holds (D-044): a span's with its reminder, offidia's `<time>`'s without it; undefined for none. */
function dateOf(node: Element, tag: string): InlineDate | undefined {
	if ((tag !== 'SPAN' && tag !== 'TIME') || !node.hasAttribute('data-date')) return undefined;
	const date = readDate(node);
	if (date === undefined || tag === 'SPAN') return date;
	return { date: date.date };
}

/** A date's attributes in the order they are stored in. */
function dateAttrs(date: InlineDate): Array<readonly [string, string]> {
	const out: Array<readonly [string, string]> = [['data-date', date.date]];
	if (date.remind !== undefined) {
		out.push(['data-remind', date.remind.before], ['data-at', date.remind.at], ['data-for', date.remind.for.join(' ')]);
	}
	return out;
}

/** An equation's TeX (D-040): offidia's `data-tex="TeX"` when the attribute holds more than blanks, trimmed as offidia
 * trims it; else the span's text, each `<br>` in it a line break, whatever else is nested read as its text. */
function texText(span: Element): string {
	const attr = (span.getAttribute('data-tex') ?? '').trim();
	if (attr !== '') return attr;
	let out = '';
	const walk = (parent: Node): void => {
		for (const child of Array.from(parent.childNodes)) {
			if (child.nodeType === 3) out += (child as Text).data;
			else if (child.nodeName === 'BR') out += '\n';
			else walk(child);
		}
	};
	walk(span);
	return out;
}

/** The first valid `name` (a comment's thread, a colour) on an element nested in `span`, already cleaned. */
function innerAttr(span: Element, name: 'data-comment' | 'data-color'): string | undefined {
	for (const one of Array.from(span.querySelectorAll(`[${name}]`))) {
		const value = name === 'data-comment' ? serverId(one.getAttribute(name)) : validColor(one.getAttribute(name));
		if (value !== undefined) return value;
	}
	return undefined;
}

/** The one inert document the parses happen in, made on first use (never the live page's). */
let inert: Document | undefined;

/**
 * The canonical inline form of `html` (offidia's `sanitizeInline`, core-sanitize.js:64-72): zero-width spaces
 * stripped, tags unwrapped, renamed or dropped, links, colours, comment marks and person chips filtered, empty shells
 * removed, a lone `<br>` collapsed to the empty string. Sanitising its own output again changes nothing.
 */
export function sanitizeInline(html: string): string {
	const src = html.replace(/\u200b/g, '');
	// The shortcut only where the parse would give the string back unchanged: no tag, no entity, nothing the
	// serializer escapes (`>`, U+00A0) and no line break (written as `<br>` below).
	if (!/[<&>\u00a0\r\n]/.test(src)) return src;
	// Parsed into an inert document, never the live page: in the page, `<img src=x onerror=…>` would load and
	// run its handler during the parse, before `cleanTree` ever saw it (offidia parses inertly for the same
	// reason, core-sanitize.js:2).
	if (inert === undefined) inert = document.implementation.createHTMLDocument('');
	const root = inert.createElement('div');
	root.innerHTML = src;
	cleanTree(root);
	// A raw line break in a text node shows as one (the blocks are `white-space: pre-wrap`, as offidia's); the
	// canonical form writes it as `<br>`, the form `textToHtml` gives. Attributes hold none: `safeHref` strips
	// them and the other two attributes are checked names.
	const out = root.innerHTML.replace(/\r\n?|\n/g, '<br>');
	return out === '<br>' ? '' : out;
}

/** Entities the canonical output of `sanitizeInline` can carry (the HTML serializer escapes `& < > \u{a0}` in
 * text and `& < "` in attributes); offidia decodes with `textContent`, this decodes the same set by hand so the
 * function works outside a DOM. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: '\u00a0'
};

/** A numeric character reference decoded the way the HTML spec decodes one: 0, a surrogate and anything
 * past U+10FFFF (a digit run too long to be a number included) become U+FFFD. The caret map counts the
 * same value as the one character U+FFFD is, so both walks read a peer's string the same way. */
function fromCodePoint(cp: number): string {
	return cp >= 1 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
}

function decodeEntities(s: string): string {
	// A body of at most 31 characters, the window the caret map looks in, so the two walks read alike.
	return s.replace(/&(#[xX][0-9a-fA-F]{1,29}|#\d{1,30}|[a-zA-Z][a-zA-Z0-9]{0,30});/g, (whole, body: string) => {
		if (body.startsWith('#x') || body.startsWith('#X')) {
			return fromCodePoint(Number.parseInt(body.slice(2), 16));
		}
		if (body.startsWith('#')) {
			return fromCodePoint(Number.parseInt(body.slice(1), 10));
		}
		// `Object.hasOwn`: a peer's `&constructor;` names no entity, and the lookup must not find one
		// on `Object.prototype`
		return Object.hasOwn(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : whole;
	});
}

/** The plain text of an HTML fragment (offidia's `htmlToText`, core-sanitize.js:73-77): `<br>` becomes `\n`,
 * tags go away, entities decode. One linear scan — a peer's unclosed tag or quote must not make it quadratic
 * (the tag scan is `tagEnd`'s, shared with the caret map). */
export function htmlToText(html: string): string {
	let out = '';
	let i = 0;
	while (i < html.length) {
		if (html[i] === '<') {
			const end = tagEnd(html, i);
			if (/^<br[\s/>]/i.test(html.slice(i, end))) out += '\n';
			i = end;
			continue;
		}
		// the text run up to the next tag, its entities decoded within it: an entity a tag splits
		// (`&am<b></b>p;`) is no entity, as the browser reads it
		let run = i;
		while (run < html.length && html[run] !== '<') run++;
		out += decodeEntities(html.slice(i, run));
		i = run;
	}
	return out;
}

/** What the HTML serializer escapes in a text node: `& < >` and U+00A0, and not `"`. */
const HTML_ESCAPES: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'\u00a0': '&nbsp;'
};

/**
 * The HTML of a plain string: the exact form `sanitizeInline` gives for the same text — the serializer's
 * escapes, and each newline standing as the break the editor writes for one (`\n` → `<br>`). A code
 * block stores its text here, tagless, so a conversion between code and a rich type only has to add or
 * remove the formatting tags around it and never rewrite the text itself.
 */
export function textToHtml(text: string): string {
	return text
		.replace(/[&<>\u00a0]/g, (c) => HTML_ESCAPES[c] ?? c)
		.replace(/\n/g, '<br>');
}
