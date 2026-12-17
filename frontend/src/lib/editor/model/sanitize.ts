// The inline sanitiser, a port of offidia's `sanitizeInline`/`cleanTree` (core-sanitize.js:27-72) minus math spans,
// date and person chips, comment marks and block-link mentions (the last lives in offidia's ui-block-menu.js, not
// in the files this lane ports). It is the only file of the model that touches the DOM, and it needs a browser or
// jsdom at call time; `htmlToText` and `textToHtml` stay DOM-free on purpose.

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
 * friends, upgrade a bare `example.com/…` to https, keep relative paths. */
export function safeHref(href: string): string | undefined {
	const v = href.trim();
	if (!v) return undefined;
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
		if (DROP.has(node.tagName)) {
			node.remove();
			continue;
		}
		cleanTree(node);
		const tag = RENAME[node.tagName] ?? node.tagName;
		const href = tag === 'A' ? safeHref(node.getAttribute('href') ?? '') : undefined;
		const color = tag === 'SPAN' ? validColor(node.getAttribute('data-color')) : undefined;
		// A page mention (`#p/<id>`) keeps `data-page` only when it matches the href (core-sanitize.js:48).
		const page =
			href !== undefined && href.startsWith('#p/') && node.getAttribute('data-page') === href.slice(3)
				? href.slice(3)
				: undefined;
		if (!INLINE_OK.has(tag) || (tag === 'A' && href === undefined) || (tag === 'SPAN' && color === undefined)) {
			node.replaceWith(...node.childNodes);
			continue;
		}
		// Empty shells left by splitting a block (`<b></b>`) are dropped (core-sanitize.js:53).
		if (tag !== 'BR' && !node.textContent && !node.querySelector('br')) {
			node.remove();
			continue;
		}
		// Rebuild the element from nothing but the allowed tag and attributes: everything else is gone. Built in
		// the node's own (inert) document, never the live page's.
		const fresh = (node.ownerDocument ?? document).createElement(tag);
		if (href !== undefined) fresh.setAttribute('href', href);
		if (color !== undefined) fresh.setAttribute('data-color', color);
		if (page !== undefined) fresh.setAttribute('data-page', page);
		fresh.append(...node.childNodes);
		node.replaceWith(fresh);
	}
}

/**
 * The canonical inline form of `html` (offidia's `sanitizeInline`, core-sanitize.js:64-72): zero-width spaces
 * stripped, tags unwrapped, renamed or dropped, links and colours filtered, empty shells removed, a lone `<br>`
 * collapsed to the empty string. Sanitising its own output again changes nothing.
 */
export function sanitizeInline(html: string): string {
	const src = html.replace(/\u200b/g, '');
	if (!/[<&]/.test(src)) return src;
	// Parsed into an inert document, never the live page: in the page, `<img src=x onerror=…>` would load and
	// run its handler during the parse, before `cleanTree` ever saw it (offidia parses inertly for the same
	// reason, core-sanitize.js:2).
	const root = document.implementation.createHTMLDocument('').createElement('div');
	root.innerHTML = src;
	cleanTree(root);
	const out = root.innerHTML;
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

function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
		if (body.startsWith('#x') || body.startsWith('#X')) {
			const cp = Number.parseInt(body.slice(2), 16);
			return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
		}
		if (body.startsWith('#')) {
			const cp = Number.parseInt(body.slice(1), 10);
			return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
		}
		return NAMED_ENTITIES[body] ?? whole;
	});
}

/** The plain text of an HTML fragment (offidia's `htmlToText`, core-sanitize.js:73-77): `<br>` becomes `\n`,
 * tags go away, entities decode. */
export function htmlToText(html: string): string {
	return decodeEntities(
		html
			.replace(/<br\s*\/?>/gi, '\n')
			// a tag, its quoted attribute values skipped whole: a `>` inside an href does not end it
			.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, '')
	);
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;'
};

/** The HTML of a plain string, as offidia's `convertBlock` builds it going into a rich block
 * (edit-block-ops.js:10): `escapeHtml` (core-base.js:42) plus `\n` → `<br>`. */
export function textToHtml(text: string): string {
	return text
		.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c] ?? c)
		.replace(/\n/g, '<br>');
}
