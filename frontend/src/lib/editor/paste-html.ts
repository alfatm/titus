// A paste of HTML from another app read as blocks: offidia's `htmlToBlocks` (import-html-blocks.js:104-331)
// cut to the block types Titus has — headings, lists with nesting, to-dos, quotes, callouts, code with its
// language, dividers, images, tables (D-031), colours, Notion's and offidia's exported boxes — and `readClipboard`
// from its HTML step on (edit-paste.js:151-160). Titus's own blocks and files are read before this, by the callers
// (`block-clipboard.ts`, `media/paste.ts`). What Titus's model has no place for lands as plain blocks, its text kept: a
// table past the limits (each row one paragraph of tab-joined cells), a column list (its columns' blocks one after
// another), a code block's caption (a paragraph below it). A formula lands as an equation holding its TeX (D-040,
// `formulasAsEquations`); a displayed one as an equation block. A date lands as a date (D-044): Titus's own with its
// reminder, offidia's `<time data-date>` and another page's `<time datetime>` holding a day or a day and a time without.

import { CODE_LANGS } from './code-lang';
import { texOf, texSpanHtml } from './math-chip';
import { newName, validShare } from './model/columns';
import { dateHtml, readDate, validDate } from './model/date';
import type { InlineDate } from './model/date';
import { filterBlock, serverId } from './model/comment-marks';
import type { MarkFilter } from './model/comment-marks';
import { htmlToText, safeHref, sanitizeInline, textToHtml } from './model/sanitize';
import { TABLE_MAX_ROWS, validColor } from './model/schema';
import { tableFits } from './model/table';
import type { NewBlock, TableData } from './model/schema';

/** offidia's `BLOCK_TAGS` (import-html-blocks.js:2-4): what stands on its own line. */
const BLOCK_TAGS = new Set([
	'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'CENTER', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT',
	'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP',
	'HR', 'IMG', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PICTURE', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD',
	'TFOOT', 'TH', 'THEAD', 'TR', 'UL'
]);

/** The same set as a selector, for `querySelector` (offidia's `BLOCK_SEL`). */
const BLOCK_SEL = Array.from(BLOCK_TAGS).join(',').toLowerCase();

/** offidia's `SKIP_TAGS` (:5-7): these go away with their whole subtree. */
const SKIP_TAGS = new Set([
	'SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'META', 'LINK', 'TITLE', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED',
	'CANVAS', 'VIDEO', 'AUDIO', 'BUTTON', 'SELECT', 'TEXTAREA', 'INPUT', 'COLGROUP'
]);

/** offidia's `LANG_ALIAS` (:8-9): a fence name as editors write it onto the one Titus knows. */
const LANG_ALIAS: Readonly<Record<string, string>> = {
	js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'bash',
	shell: 'bash', zsh: 'bash', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', yml: 'yaml', md: 'markdown',
	ps1: 'powershell', plain: '', plaintext: '', text: '', 'plain text': ''
};

/** The walk's place: the depth a block lands at and the colour the whole block carries (offidia's `ctx`). */
interface Ctx {
	indent: number;
	color: string | null;
}

const isBlockEl = (n: Node): boolean =>
	n.nodeType === 1 && BLOCK_TAGS.has((n as Element).tagName) && !isInlineBox(n as Element);

/** A `style="display:inline"` `<div>` with no block inside is a box in the text, not a line (offidia :12). */
function isInlineBox(n: Element): boolean {
	return (
		n.tagName === 'DIV' &&
		/(^|;)\s*display\s*:\s*inline\s*(;|$)/i.test(n.getAttribute('style') ?? '') &&
		n.querySelector(BLOCK_SEL) === null
	);
}

/** Whether `n` holds a real block (an inline box alone does not count — offidia :13-16). */
function hasBlockInside(n: Node): boolean {
	if (n.nodeType !== 1) return false;
	const el = n as Element;
	const first = el.querySelector(BLOCK_SEL);
	return (
		first !== null && (!isInlineBox(first) || Array.from(el.querySelectorAll(BLOCK_SEL)).some((x) => !isInlineBox(x)))
	);
}

const classOf = (el: Element): string => (typeof el.className === 'string' ? el.className : '');

/** offidia's Notion palette, light and dark (import-html-blocks.js:19-24): only colours close to a swatch
 * get a name; black text and paper white are too far from every one of them and drop. */
const PALETTE: Readonly<Record<'t' | 'b', Readonly<Record<string, readonly string[]>>>> = {
	t: {
		gray: ['#787774', '#9b9b9b'], brown: ['#9f6b53', '#ba856f'], orange: ['#d9730d', '#c77d48'],
		yellow: ['#cb912f', '#ca9849'], green: ['#448361', '#529e72'], blue: ['#337ea9', '#5e87c9'],
		purple: ['#9065b0', '#9d68d3'], pink: ['#c14c8a', '#d15796'], red: ['#d44c47', '#df5452']
	},
	b: {
		gray: ['#f1f1ef', '#2f2f2f'], brown: ['#f4eeee', '#4a3228'], orange: ['#fbecdd', '#5c3b23'],
		yellow: ['#fbf3db', '#564328'], green: ['#edf3ec', '#243d30'], blue: ['#e7f3f8', '#143a4e'],
		purple: ['#f6f3f9', '#3c2d49'], pink: ['#faf1f5', '#4e2c3c'], red: ['#fdebec', '#522e2a']
	}
};

/** The rgb of a `#hex` or `rgb()`/`rgba()` colour, or null — a fully transparent one included (offidia :25-32). */
function rgbOf(v: string): [number, number, number] | null {
	const s = v.trim().toLowerCase();
	let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
	if (m !== null) {
		const x = (m[1] ?? '').length === 3 ? (m[1] ?? '').replace(/./g, '$&$&') : (m[1] ?? '');
		return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16)];
	}
	m = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/);
	if (m === null || (m[4] !== undefined && parseFloat(m[4]) === 0)) return null;
	return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The nearest palette colour within offidia's distance of 40, as a block colour name (offidia :33-42). */
function nearestColor(v: string, kind: 't' | 'b'): string | null {
	const c = rgbOf(v);
	if (c === null) return null;
	let best: string | null = null;
	let dist = 40;
	for (const [name, list] of Object.entries(PALETTE[kind])) {
		for (const hex of list) {
			const rgb = rgbOf(hex);
			if (rgb === null) continue;
			const d = Math.hypot(rgb[0] - c[0], rgb[1] - c[1], rgb[2] - c[2]);
			if (d < dist) {
				dist = d;
				best = name;
			}
		}
	}
	return best === null ? null : kind === 'b' ? best + '_bg' : best;
}

/** Notion's colour class names (`block-color-gray`, `highlight-red`, `highlight-red_background`) and offidia's
 * (`color-red`, `text-red_bg`): the name and whether it is a background (offidia :44). */
const CLASS_COLOR =
	/(?:highlight|block-color|color|text)-(gray|grey|brown|orange|yellow|green|teal|blue|purple|pink|red)(_background|-background|_bg)?\b/i;

/** A colour name as Notion writes it onto Titus's of the same name — `grey` is gray, Notion's inner `teal` is its
 * green — `_bg` for a background; one Titus has not is null. */
function namedColor(name: string, bg: boolean): string | null {
	const lower = name.toLowerCase();
	const base = lower === 'grey' ? 'gray' : lower === 'teal' ? 'green' : lower;
	return validColor(base + (bg ? '_bg' : '')) ?? null;
}

/** The block colour an element carries (offidia's `colorOf` :43-51): a colour class name first, then Notion's
 * `data-notion-highlight` (`red`, `teal_background`, as a part of a Notion page copied writes it), then the `style` —
 * a background first, then the text colour. A name Titus has not (`default`, `cyan`) is no colour. */
function colorOf(el: Element): string | null {
	const cls = classOf(el).match(CLASS_COLOR);
	if (cls !== null) return namedColor(cls[1] ?? '', cls[2] !== undefined);
	const nh = (el.getAttribute('data-notion-highlight') ?? '').trim().match(/^([a-z]+)(_background)?$/i);
	const fromNh = nh !== null ? namedColor(nh[1] ?? '', nh[2] !== undefined) : null;
	if (fromNh !== null) return fromNh;
	const st = el.getAttribute('style') ?? '';
	const bg = st.match(/background(?:-color)?\s*:\s*([^;]+)/i);
	const fg = st.match(/(?:^|[;\s])color\s*:\s*([^;]+)/i);
	const fromBg = bg !== null ? nearestColor(bg[1] ?? '', 'b') : null;
	if (fromBg !== null) return fromBg;
	return fg !== null ? nearestColor(fg[1] ?? '', 't') : null;
}

/** `& < > "` of a URL inside an attribute, as `paste-markdown.ts` writes it. */
function escAttr(s: string): string {
	return s
		.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c)
		.replace(/"/g, '&quot;');
}

/** The one inert document the parses happen in, made on first use — never the live page's (as in
 * `model/sanitize.ts`: a peer's `<img src=x onerror=…>` must not load or run while it is read). */
let inert: Document | undefined;
function inertDiv(): HTMLElement {
	if (inert === undefined) inert = document.implementation.createHTMLDocument('');
	return inert.createElement('div');
}

/** The characters that only lay a formula out: zero-width spaces and joiners, MathML's invisible operators. */
const LAYOUT_CHARS = /[\u200b-\u200d\u2060-\u2064\ufeff]/g;

/** The text an element holds outside its `<svg>`s and `<math>`s, trimmed. */
function textOutside(el: Element): string {
	let s = '';
	const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
		if (n.parentElement?.closest('svg, math') === null) s += (n as Text).data;
	}
	return s.trim();
}

/** A formula's source: its TeX annotation, else its `alttext` — either without a `{\displaystyle …}` around the
 * whole of it (Wikipedia's) — else its MathML written out as text (`mathText`), layout characters dropped. */
function mathSource(m: Element): string {
	const tex = m.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? '';
	const alt = m.getAttribute('alttext') ?? '';
	const pick = [tex, alt].find((x) => x.trim() !== '');
	const source = pick === undefined ? mathText(m) : withoutDisplayStyle(pick.trim());
	return source.replace(LAYOUT_CHARS, '').replace(/\s+/g, ' ').trim();
}

const DISPLAY_STYLE = '{\\displaystyle';

/** `tex` without a `{\displaystyle …}` that wraps the whole of it: only where the brace it opens closes at the very
 * end (`{\displaystyle a}+{b}` keeps it). An escaped brace (`\{`, `\}`) counts for nothing. */
function withoutDisplayStyle(tex: string): string {
	if (!tex.startsWith(DISPLAY_STYLE)) return tex;
	let depth = 0;
	for (let i = 0; i < tex.length; i++) {
		const c = tex[i];
		if (c === '\\') i++; // the escaped character after it
		else if (c === '{') depth++;
		else if (c === '}') {
			depth--;
			if (depth === 0) return i === tex.length - 1 ? tex.slice(DISPLAY_STYLE.length, -1).trim() : tex;
		}
	}
	return tex;
}

/** MathML's token elements: the ones that hold a formula's characters. */
const MATH_TOKENS = new Set(['mi', 'mn', 'mo', 'mtext', 'ms']);

/** A formula's MathML as text, for one with no TeX and no `alttext` (MathJax 3's assistive MathML): a power, an
 * index and a fraction as `^`, `_` and `/` (`x^2`, `a_1`, `(a+b)/c`), a part of more than one token in brackets;
 * everything else as its characters. */
function mathText(el: Element): string {
	const op = el.localName === 'msup' ? '^' : el.localName === 'msub' ? '_' : el.localName === 'mfrac' ? '/' : null;
	const [first, second] = Array.from(el.children);
	if (op !== null && first !== undefined && second !== undefined) return mathPart(first) + op + mathPart(second);
	if (el.localName === 'annotation' || el.localName === 'annotation-xml') return '';
	if (MATH_TOKENS.has(el.localName) || el.children.length === 0) return el.textContent ?? '';
	return Array.from(el.children, mathText).join('');
}

/** A part of a power, an index or a fraction: in brackets when it holds more than one token with characters. */
function mathPart(el: Element): string {
	const text = mathText(el).trim();
	const tokens = [el, ...Array.from(el.querySelectorAll('*'))].filter(
		(one) => MATH_TOKENS.has(one.localName) && (one.textContent ?? '').replace(LAYOUT_CHARS, '').trim() !== ''
	);
	return tokens.length > 1 ? `(${text})` : text;
}

/**
 * Every `<math>` and `<svg>` of `doc` turned before the walk. A formula is an equation of its `mathSource`
 * (`<span data-tex="">`, D-040), once: KaTeX, MathJax and Wikipedia draw it a second time beside a hidden MathML, and
 * that drawn copy (an `aria-hidden` sibling of the `<math>`, or of the wrapper that holds nothing else) goes; a
 * displayed one (`display="block"`) is a `<div data-tex-block>` of its TeX, which the walk makes an equation block; one
 * with no source goes. A picture
 * keeps its `<title>` or `aria-label` as its text, unless it stands in a link or a button that has text of its own;
 * else it goes, as do both elements' subtrees.
 */
function formulasAsEquations(doc: Document): void {
	for (const m of Array.from(doc.querySelectorAll('math'))) {
		const wrapper = m.parentElement;
		const alone = wrapper !== null && wrapper.textContent?.trim() === m.textContent?.trim();
		for (const at of alone ? [m, wrapper] : [m]) {
			for (const sib of Array.from(at.parentElement?.children ?? [])) {
				if (sib !== at && sib.getAttribute('aria-hidden') === 'true') sib.remove();
			}
		}
	}
	for (const m of Array.from(doc.querySelectorAll('math'))) {
		const source = mathSource(m);
		if (source === '') {
			m.remove();
			continue;
		}
		const display = m.getAttribute('display') === 'block';
		const span = doc.createElement(display ? 'div' : 'span');
		span.setAttribute(display ? 'data-tex-block' : 'data-tex', '');
		span.textContent = source;
		m.replaceWith(span);
	}
	for (const svg of Array.from(doc.querySelectorAll('svg'))) {
		if (!svg.isConnected) continue; // inside an `<svg>` already replaced
		const title = Array.from(svg.children).find((x) => x.localName === 'title')?.textContent ?? '';
		const label = [title, svg.getAttribute('aria-label') ?? ''].find((x) => x.trim() !== '')?.trim() ?? '';
		const host = svg.parentElement?.closest('a, button, [role="button"], [role="link"]') ?? null;
		svg.replaceWith(label !== '' && (host === null || textOutside(host) === '') ? label : '');
	}
	doc.body.normalize(); // the text on either side of a dropped picture is one run, its spaces one space
}

/** The date a pasted element holds: Titus's span with its reminder; offidia's `<time data-date>`, or any `<time
 * datetime>` holding a day or a day and a time, without one. Undefined for anything else: a `<time>` of another shape
 * is its text. */
function pastedDate(el: Element, tag: string): InlineDate | undefined {
	if (tag === 'SPAN') return el.hasAttribute('data-date') ? readDate(el) : undefined;
	if (tag !== 'TIME') return undefined;
	const own = readDate(el);
	if (own !== undefined) return { date: own.date };
	const hit = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?$/.exec((el.getAttribute('datetime') ?? '').trim());
	const date = hit === null ? undefined : validDate(hit[2] === undefined ? hit[1] : `${hit[1]}T${hit[2]}`);
	return date === undefined ? undefined : { date };
}

/**
 * Inline nodes → HTML of allowed marks only (offidia's `inlineHtmlOf`, import-html-blocks.js:53-84): a date
 * (`pastedDate`, D-044) is its stored span; an equation (`span[data-tex]`, Titus's or offidia's form) is its TeX's equation; Notion's
 * inline-code container is a code span of its text, its painted ground no colour; sites that style with attributes
 * rather than tags (Google Docs) are read from the `style` — and a `font-weight: normal` on a `<b>`
 * (Google Docs' outer shell) un-bold it. Every link goes through `safeHref`; a refused one leaves text. A
 * comment's mark (D-035) is written back around its content, outside the other marks, its `style` unread; a person's
 * chip is written back as the person's span, its `style` unread.
 */
function inlineHtmlOf(nodes: readonly Node[], pre = false): string {
	let s = '';
	for (const n of nodes) {
		if (n.nodeType === 3) {
			s += textToHtml(pre ? (n as Text).data : (n as Text).data.replace(/[\t\n\r\f ]+/g, ' '));
			continue;
		}
		if (n.nodeType !== 1 || SKIP_TAGS.has((n as Element).tagName)) continue;
		const el = n as Element;
		const tag = el.tagName;
		if (tag === 'BR') {
			s += '<br>';
			continue;
		}
		if (/\bnotion-inline-code-container\b/.test(classOf(el))) {
			const text = (el.textContent ?? '').replace(/[\t\n\r\f ]+/g, ' ');
			if (text !== '') s += `<code>${textToHtml(text)}</code>`;
			continue;
		}
		if (tag === 'IMG') {
			// an image inside text is an emoji: only its short alt stands, as text (offidia :64)
			const alt = (el.getAttribute('alt') ?? '').trim();
			if (alt !== '' && [...alt].length <= 2) s += textToHtml(alt);
			continue;
		}
		// an equation: its TeX, offidia's attribute or the span's text, and nothing the browser drew around it
		if (tag === 'SPAN' && el.hasAttribute('data-tex')) {
			const tex = (el.getAttribute('data-tex') ?? '').trim() || texOf(el).trim();
			if (tex !== '') s += texSpanHtml(tex);
			continue;
		}
		const date = pastedDate(el, tag);
		if (date !== undefined) {
			s += dateHtml(date);
			continue;
		}
		// a person's chip: the browser writes its drawn ground and look into a copy, none of which is the text's
		const person = tag === 'SPAN' ? serverId(el.getAttribute('data-person')) : undefined;
		const st = person === undefined ? (el.getAttribute('style') ?? '') : '';
		let inner = inlineHtmlOf(Array.from(el.childNodes), pre || /white-space\s*:\s*pre/i.test(st));
		if (inner === '') continue;
		let bold = tag === 'B' || tag === 'STRONG';
		const fw = st.match(/font-weight\s*:\s*([a-z0-9]+)/i);
		if (fw !== null) bold = /^(bold|bolder|[6-9]00)$/i.test(fw[1] ?? ''); // offidia :70
		// a comment's mark (D-035): the browser writes its painted ground into a copy, which is no colour
		const mark = tag === 'SPAN' ? serverId(el.getAttribute('data-comment')) : undefined;
		const color = mark === undefined && person === undefined ? colorOf(el) : null;
		if (person !== undefined) inner = `<span data-person="${person}">${inner}</span>`;
		const href = tag === 'A' ? safeHref(el.getAttribute('href') ?? '') : undefined;
		if (/^(CODE|KBD|SAMP|TT)$/.test(tag)) inner = `<code>${inner}</code>`;
		if (/^(S|DEL|STRIKE)$/.test(tag) || /text-decoration[^;]*line-through/i.test(st)) inner = `<s>${inner}</s>`;
		if (tag === 'U' || tag === 'INS' || /text-decoration[^;]*underline/i.test(st)) inner = `<u>${inner}</u>`;
		if (/^(I|EM|CITE|DFN|VAR)$/.test(tag) || /font-style\s*:\s*italic/i.test(st)) inner = `<i>${inner}</i>`;
		if (bold) inner = `<b>${inner}</b>`;
		if (tag === 'MARK' && color === null) inner = `<mark>${inner}</mark>`;
		if (color !== null) inner = `<span data-color="${color}">${inner}</span>`;
		if (href !== undefined) inner = `<a href="${escAttr(href)}">${inner}</a>`;
		if (mark !== undefined) inner = `<span data-comment="${mark}">${inner}</span>`;
		s += inner;
	}
	return s;
}

/** Sanitised, then with leading and trailing whitespace and breaks stripped from inside the marks
 * (offidia's `tidyInline`, :86-103). */
function tidyInline(html: string): string {
	const first = sanitizeInline(html);
	if (first === '') return '';
	const d = inertDiv();
	d.innerHTML = first;
	for (const fromStart of [true, false]) {
		for (let guard = 0; guard < 500; guard++) {
			let n: ChildNode | null = fromStart ? d.firstChild : d.lastChild;
			while (n !== null && n.nodeType === 1 && (fromStart ? n.firstChild : n.lastChild) !== null) {
				n = fromStart ? n.firstChild : n.lastChild;
			}
			if (n === null) break;
			if (n.nodeType !== 3) {
				n.remove(); // a `<br>` or an empty shell at the edge
				continue;
			}
			const t = fromStart ? (n as Text).data.replace(/^\s+/, '') : (n as Text).data.replace(/\s+$/, '');
			if (t !== '') {
				(n as Text).data = t;
				break;
			}
			n.remove();
		}
	}
	return sanitizeInline(d.innerHTML);
}

/** A paragraph the whole of which one coloured span covers: the span unwraps and its colour becomes the
 * block's (offidia keeps it inline; Titus wears a whole-block colour on the block). The input is the
 * sanitised output of `tidyInline`, re-parsed inertly. Answers the html and the colour it lifted. */
function liftColor(inner: string): { html: string; color?: string } {
	const d = inertDiv();
	d.innerHTML = inner;
	const only = d.childNodes.length === 1 ? (d.firstChild as Node) : null;
	if (only === null || only.nodeType !== 1) return { html: inner };
	const el = only as Element;
	if (el.tagName !== 'SPAN') return { html: inner };
	const color = validColor(el.getAttribute('data-color'));
	if (color === undefined) return { html: inner };
	return { html: el.innerHTML, color };
}

/** A pasted column's share of the width: its `flex` grow (Titus's export), else its `width` in percent against an even
 * split of `count` columns (Notion's), else 1. */
function columnShare(el: Element, count: number): number {
	const style = el.getAttribute('style') ?? '';
	const flex = /(?:^|;)\s*flex\s*:\s*(\d+(?:\.\d+)?)/i.exec(style);
	if (flex !== null) return validShare(Number(flex[1])) ?? 1;
	const width = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)%/i.exec(style);
	if (width !== null) return validShare((Number(width[1]) * count) / 100) ?? 1;
	return 1;
}

/**
 * The HTML of another app as blocks (offidia's `htmlToBlocks`, import-html-blocks.js:104-331): parsed
 * with `DOMParser` into an inert document — a script in it never runs and an image never loads — then
 * walked: block elements start blocks, inline ones join the paragraph being collected, lists nest into
 * `indent`s, a checkbox in a list item turns it into a to-do, a `<pre>` into code, a colour the whole
 * block carries onto the nearest of Titus's colours. A table is one table block (one past the limits lands one
 * row per paragraph, cells joined by a tab), its caption a paragraph above it. A figure's caption is its one
 * picture's, or a paragraph below several; a `.callout` box is a callout with its icon and children; offidia's
 * `.kids` box right after a block holds that block's children. A formula is an equation, a picture drawn in the page
 * its text (`formulasAsEquations`). A `.column-list` of `.column`s at the top level, as Notion and Titus export them,
 * is a row of columns (D-049), each column's share read from its `flex` or its `width` in percent; one deeper, or
 * inside a column, stands one block after another.
 */
export function htmlToBlocks(html: string): NewBlock[] {
	const doc = new DOMParser().parseFromString(html, 'text/html');
	formulasAsEquations(doc);
	const out: NewBlock[] = [];
	let buf: Node[] = []; // inline nodes not yet a paragraph

	const emit = (b: NewBlock, ctx: Ctx): NewBlock => {
		b.indent = ctx.indent;
		if (ctx.color !== null && b.color === undefined) b.color = ctx.color;
		out.push(b);
		return b;
	};
	const flush = (ctx: Ctx, type: NewBlock['type'] = 'p'): NewBlock | null => {
		const nodes = buf;
		buf = [];
		const inner = nodes.length > 0 ? tidyInline(inlineHtmlOf(nodes)) : '';
		if (inner === '') return null; // an empty paragraph is dropped
		const lifted = liftColor(inner);
		const b: NewBlock = { type, indent: 0, html: lifted.html };
		if (lifted.color !== undefined) b.color = lifted.color;
		return emit(b, ctx);
	};
	const deeper = (ctx: Ctx): Ctx => ({ indent: ctx.indent + 1, color: null });
	const inlineOf = (el: Element): string => tidyInline(inlineHtmlOf(Array.from(el.childNodes)));
	const walkInto = (nodes: readonly Node[], ctx: Ctx): void => {
		const box = doc.createElement('div');
		box.append(...nodes);
		walk(box, ctx);
		flush(ctx);
	};

	function walk(parent: Node, ctx: Ctx): void {
		for (const n of Array.from(parent.childNodes)) {
			if (n.nodeType === 3) {
				buf.push(n);
				continue;
			}
			if (n.nodeType !== 1 || SKIP_TAGS.has((n as Element).tagName)) continue;
			if (isBlockEl(n)) {
				flush(ctx);
				block(n as Element, ctx);
			} else if (hasBlockInside(n)) {
				walk(n, ctx); // an inline holding blocks: Google Docs' `<b id="docs-internal-guid…">`, `<a><img></a>`
			} else {
				buf.push(n);
			}
		}
	}

	function block(el: Element, ctx: Ctx): void {
		const tag = el.tagName;
		const color = colorOf(el);
		const c: Ctx = color !== null ? { ...ctx, color } : ctx;
		if (/^H[1-6]$/.test(tag)) {
			walk(el, c);
			flush(c, ('h' + Math.min(3, Number(tag[1]))) as NewBlock['type']);
			return;
		}
		switch (tag) {
			case 'UL':
			case 'OL':
				return list(el, c);
			case 'LI':
				return item(el, c, 'bullet');
			case 'BLOCKQUOTE':
				return wrap(el, c, 'quote');
			case 'ASIDE':
				return callout(el, c);
			case 'PRE':
				return code(el, c);
			case 'HR':
				emit({ type: 'divider', indent: 0 }, c);
				return;
			case 'IMG':
				image(el, c);
				return;
			case 'PICTURE': {
				const i = el.querySelector('img');
				if (i !== null) image(i, c);
				return;
			}
			case 'DETAILS':
				return details(el, c);
			case 'SUMMARY':
				walk(el, c);
				flush(c, 'toggle');
				return;
			case 'TABLE':
				return tableBlock(el, c);
			case 'FIGURE': {
				if (/\bcallout\b/.test(classOf(el))) return callout(el, c); // Notion's exported callout
				// a figure of nothing but images: each one an image block (offidia :158-163); its figcaption is the
				// caption of its one picture (Titus's image caption is the block's own text), else a paragraph below
				const imgs = Array.from(el.querySelectorAll('img'));
				if (imgs.length > 0 && el.querySelector('p,ul,ol,table,pre,blockquote,h1,h2,h3,h4,h5,h6') === null) {
					const cap = el.querySelector('figcaption');
					const caption = cap !== null ? inlineOf(cap) : '';
					const placed = imgs.map((i) => image(i, c, imgs.length === 1 ? caption : ''));
					// a caption no picture took (several, or the one dropped) is never lost
					if (caption !== '' && !(imgs.length === 1 && placed[0] === true)) emit({ type: 'p', indent: 0, html: caption }, c);
					return;
				}
				break;
			}
			case 'DIV': {
				if (el.hasAttribute('data-tex-block')) {
					// a displayed formula (`formulasAsEquations`): an equation block of its TeX
					const tex = (el.textContent ?? '').trim();
					if (tex !== '') emit({ type: 'equation', indent: 0, text: tex }, c);
					return;
				}
				const cls = classOf(el);
				if (/(^|\s)column-list(\s|$)/.test(cls) && c.indent === 0) return columns(el, c);
				if (/\bcallout\b/.test(cls)) return callout(el, c); // offidia's exported callout
				// offidia's export: a `.kids` box right after a block holds its children (a toggle's are already one
				// level in, by `details`)
				if (/(^|\s)kids(\s|$)/.test(cls) && out.length > 0 && el.previousElementSibling !== null && el.parentElement?.tagName !== 'DETAILS') {
					walk(el, deeper(c));
					flush(deeper(c));
					return;
				}
				break;
			}
		}
		walk(el, c);
		flush(c);
	}

	/** A row of columns: each `.column` child's top-level blocks stand in a column of a fresh row; a row inside a column
	 * is read first and then taken into the outer column, one block after another. */
	function columns(el: Element, ctx: Ctx): void {
		const row = newName();
		const cols = Array.from(el.children).filter((child) => /(^|\s)column(\s|$)/.test(classOf(child)));
		for (const child of Array.from(el.childNodes)) {
			const start = out.length;
			walkInto([child], ctx);
			if (!cols.includes(child as Element)) continue;
			const col = `${row}/${newName()}`;
			const share = columnShare(child as Element, cols.length);
			for (const b of out.slice(start)) {
				if (b.indent !== 0) continue;
				b.col = col;
				if (share !== 1) b.colw = share;
				else delete b.colw;
			}
		}
	}

	function list(el: Element, ctx: Ctx): void {
		const type: NewBlock['type'] = el.tagName === 'OL' ? 'number' : 'bullet';
		for (const n of Array.from(el.childNodes)) {
			if (n.nodeType === 1 && (n as Element).tagName === 'LI') {
				flush(ctx, type);
				item(n as Element, ctx, type);
			} else if (n.nodeType === 1 && ['UL', 'OL'].includes((n as Element).tagName)) {
				flush(ctx, type);
				list(n as Element, deeper(ctx)); // a `<ul>` straight inside a `<ul>`
			} else if (n.nodeType === 3 || (n.nodeType === 1 && !isBlockEl(n) && !SKIP_TAGS.has((n as Element).tagName))) {
				buf.push(n);
			} else if (n.nodeType === 1) {
				flush(ctx, type);
				block(n as Element, ctx);
			}
		}
		flush(ctx, type);
	}

	function item(li: Element, ctx: Ctx, type: NewBlock['type']): void {
		const box = li.querySelector('input[type=checkbox], [role=checkbox], .checkbox');
		const mine = box !== null && box.closest('li') === li;
		let checked: boolean | null = null;
		if (mine && box !== null) {
			checked =
				(box as HTMLInputElement).checked === true ||
				box.hasAttribute('checked') ||
				box.getAttribute('aria-checked') === 'true' ||
				/\bcheckbox-on\b|(^|\s)checked(\s|$)/.test(classOf(box)); // Notion's export marks the box by class
		} else {
			// Notion's export with no box of its own: the item's text carries the mark (offidia :198)
			const mark = Array.from(li.querySelectorAll('.to-do-children-checked, .to-do-children-unchecked')).find(
				(x) => x.closest('li') === li
			);
			if (mark !== undefined) checked = mark.classList.contains('to-do-children-checked');
		}
		let kids: Node[] = Array.from(li.childNodes);
		const scan = (): { head: Node[]; i: number } => {
			const head: Node[] = [];
			let i = 0;
			for (; i < kids.length; i++) {
				const k = kids[i] as Node;
				if (
					k.nodeType === 1 &&
					(SKIP_TAGS.has((k as Element).tagName) ||
						(mine && box !== null && (k === box || (k.contains(box) && (k.textContent ?? '').trim() === ''))))
				) {
					continue;
				}
				if (k.nodeType === 1 && (isBlockEl(k) || hasBlockInside(k))) break;
				head.push(k);
			}
			return { head, i };
		};
		let { head, i } = scan();
		const hasText = (): boolean => head.some((n) => (n.textContent ?? '').trim() !== '');
		// `<li><p>text</p>…` (Google Docs): the first paragraph is the item's text (offidia :207)
		const at = kids[i];
		if (!hasText() && at !== undefined && at.nodeType === 1 && /^(P|DIV)$/.test((at as Element).tagName)) {
			kids = [...kids.slice(0, i), ...Array.from((at as Element).childNodes), ...kids.slice(i + 1)];
			({ head, i } = scan());
		}
		// an item with no text (a toggle's `<li><details>…`) puts the blocks inside in its place (offidia :209)
		if (!hasText() && kids[i] !== undefined && checked === null) {
			walkInto(kids.slice(i), ctx);
			return;
		}
		let inner = tidyInline(inlineHtmlOf(head));
		const m = htmlToText(inner).match(/^\[([ xX]?)\]\s*/); // a `[ ]` / `[x]` written in the text (offidia :211-212)
		if (m !== null && inner.startsWith(m[0])) {
			checked = (m[1] ?? '').trim() !== '';
			inner = inner.slice(m[0].length);
		}
		const b = emit({ type: checked !== null ? 'todo' : type, indent: 0, html: inner }, ctx);
		if (b.type === 'todo' && checked === true) b.checked = true;
		if (i < kids.length) walkInto(kids.slice(i), deeper(ctx));
	}

	/** The element's leading paragraphs joined with breaks into one `type` block, the rest of what it
	 * holds standing as its children, and so do the blocks of offidia's `.kids` box — its last child, or its last
	 * child's (offidia's `wrap`, :217-241). A callout with no `given` icon takes a leading emoji as its icon. */
	function wrap(el: Element, ctx: Ctx, type: 'quote' | 'callout', given = ''): void {
		const isKids = (x: Element | null): boolean => x !== null && x.tagName === 'DIV' && /(^|\s)kids(\s|$)/.test(classOf(x));
		let kidsBox = el.lastElementChild;
		if (kidsBox !== null && !isKids(kidsBox)) kidsBox = kidsBox.lastElementChild;
		if (!isKids(kidsBox)) kidsBox = null;
		kidsBox?.remove();
		const start = out.length;
		const inside: Ctx = { indent: ctx.indent, color: null };
		walk(el, inside);
		flush(inside);
		const inner = out.splice(start);
		const texts: (string | undefined)[] = [];
		let k = 0;
		while (k < inner.length && inner[k] !== undefined && inner[k].type === 'p' && (inner[k].indent ?? 0) === ctx.indent && inner[k].color === undefined) {
			texts.push(inner[k++].html);
		}
		let body = texts.join('<br>');
		let icon = given;
		if (type === 'callout' && icon === '') {
			// a leading emoji is the callout's icon (offidia :233-235)
			const m = body.match(/^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*/u);
			if (m !== null) {
				icon = m[1];
				body = body.slice(m[0].length).replace(/^(?:\s|<br>)+/, '');
			}
		}
		const b = emit({ type, indent: 0, html: body }, ctx);
		if (icon !== '') b.icon = icon;
		for (const o of inner.slice(k)) {
			o.indent = (o.indent ?? 0) + 1;
			out.push(o);
		}
		if (kidsBox !== null) walkInto(Array.from(kidsBox.childNodes), deeper(ctx));
	}

	/** A callout box — `<aside>`, Notion's `<figure class="callout">`, offidia's `<div class="callout">` — as a
	 * callout block (offidia's `callout`, :243-249): the text of its `.icon` element, when at most four characters, is
	 * the icon, and the element goes from the text either way; the rest is `wrap`'s. */
	function callout(el: Element, ctx: Ctx): void {
		const ic = el.querySelector('.icon');
		let icon = '';
		if (ic !== null) {
			const t = (ic.textContent ?? '').trim();
			if (t !== '' && [...t].length <= 4) icon = t;
			ic.remove();
		}
		wrap(el, ctx, 'callout', icon);
	}

	function details(el: Element, ctx: Ctx): void {
		const sum = Array.from(el.children).find((x) => x.tagName === 'SUMMARY');
		const hd = sum !== undefined ? sum.querySelector('h1,h2,h3,h4') : null;
		const b =
			hd !== null
				? emit(
						{
							type: ('h' + Math.min(3, Number(hd.tagName[1]))) as NewBlock['type'],
							indent: 0,
							html: inlineOf(hd),
							toggle: true
						},
						ctx
					)
				: emit({ type: 'toggle', indent: 0, html: sum !== undefined ? inlineOf(sum) : '' }, ctx);
		if (el.hasAttribute('open')) b.open = true;
		walkInto(
			Array.from(el.childNodes).filter((n) => n !== sum),
			deeper(ctx)
		);
	}

	function code(el: Element, ctx: Ctx): void {
		for (const br of el.querySelectorAll('br')) br.replaceWith('\n'); // offidia :258
		const c = el.querySelector('code');
		const m = `${c !== null ? classOf(c) : ''} ${classOf(el)}`.match(/(?:language|lang)-([\w#+.-]+)/i);
		let lang = (
			m !== null ? (m[1] ?? '') : ((c !== null ? c.getAttribute('data-language') : null) ?? el.getAttribute('data-language') ?? '')
		).toLowerCase();
		if (lang in LANG_ALIAS) lang = LANG_ALIAS[lang] ?? lang;
		if (lang !== '' && !CODE_LANGS.includes(lang)) lang = ''; // a language Titus has not is no language
		const b: NewBlock = { type: 'code', indent: 0, text: (el.textContent ?? '').replace(/\n$/, '') };
		if (lang !== '') b.lang = lang;
		if (/white-space\s*:\s*pre-wrap/i.test(el.getAttribute('style') ?? '')) b.wrap = true;
		emit(b, ctx);
	}

	/** An `<img>` as an image block, `caption` its text; false when its address is none Titus reads (nothing placed). */
	function image(el: Element, ctx: Ctx, caption = ''): boolean {
		let src = (
			el.getAttribute('src') ??
			el.getAttribute('data-src') ??
			(el.getAttribute('srcset') ?? '').trim().split(/\s+/)[0] ??
			''
		).trim();
		if (src.startsWith('//')) src = 'https:' + src;
		// Titus imports no local bytes: a `data:` or any other unreadable address drops the image whole
		if (!/^https?:/i.test(src)) return false;
		const b: NewBlock = { type: 'image', indent: 0, src };
		if (caption !== '') b.html = caption;
		emit(b, ctx);
		return true;
	}

	/** A table's cell as inline HTML: its text, nested paragraphs (a table nested in it too) joined with breaks. */
	function cellHtml(td: Element): string {
		if (!hasBlockInside(td)) return inlineOf(td);
		const parts: string[] = [];
		let run: Node[] = [];
		const push = (): void => {
			const s = run.length > 0 ? tidyInline(inlineHtmlOf(run)) : '';
			run = [];
			if (s !== '') parts.push(s);
		};
		for (const n of Array.from(td.childNodes)) {
			if (n.nodeType === 1 && (isBlockEl(n) || hasBlockInside(n))) {
				push();
				const s = cellHtml(n as Element);
				if (s !== '') parts.push(s);
			} else {
				run.push(n);
			}
		}
		push();
		return parts.join('<br>');
	}

	/** A table's own rows (`tr` whose nearest table is `el`, a nested table's rows left to its cell) that hold a
	 * `td` or `th`, each with its cells. */
	function ownRows(el: Element): Array<{ tr: Element; cells: Element[] }> {
		const rows: Array<{ tr: Element; cells: Element[] }> = [];
		for (const tr of Array.from(el.querySelectorAll('tr'))) {
			if (tr.closest('table') !== el) continue; // a row of a table nested in a cell
			const cells = Array.from(tr.children).filter((x) => x.tagName === 'TD' || x.tagName === 'TH');
			if (cells.length > 0) rows.push({ tr, cells });
		}
		return rows;
	}

	/** A cell's `colspan` or `rowspan` as a count from 1 to `max`; a missing, zero or unreadable one is 1. */
	function spanOf(cell: Element, attr: 'colspan' | 'rowspan', max: number): number {
		const n = parseInt(cell.getAttribute(attr) ?? '1', 10);
		return Number.isFinite(n) && n > 1 ? Math.min(n, max) : 1;
	}

	/** A `<table>` as one table block (offidia's `table()`, import-html-blocks.js:290-320): its own rows, each
	 * `td`/`th` a cell of `cellHtml`, a `colspan` of n adding min(n, 20) - 1 empty cells after it, a `rowspan` of n
	 * leaving the cells under it empty in the n - 1 rows below, so no column shifts; a cell's colour
	 * `colorOf(cell) ?? colorOf(tr)`; `hrow` when the first row is all `th` or sits in a `thead`; `hcol` when there
	 * are two rows or more and every row's first cell is a `th`. The grid is as wide as its widest row after the
	 * spread, short rows padded with empty cells. The table's own `<caption>` is a paragraph above it. A table whose
	 * cells hold no text emits nothing more; one past `tableFits` emits `tableRows`' paragraphs instead. Emitted with
	 * no block colour and no widths. */
	function tableBlock(el: Element, ctx: Ctx): void {
		const cap = Array.from(el.children).find((x) => x.tagName === 'CAPTION');
		const caption = cap !== undefined ? cellHtml(cap) : '';
		if (caption !== '') emit({ type: 'p', indent: 0, html: caption }, ctx);
		const rows = ownRows(el);
		// the rows still to come that a cell above covers, by column
		const below: number[] = [];
		const grid: TableData['rows'] = rows.map(({ tr, cells }) => {
			const out: Array<{ html: string; color?: string }> = [];
			const covered = (): boolean => (below[out.length] ?? 0) > 0;
			const skipCovered = (): void => {
				while (covered()) {
					below[out.length] = (below[out.length] ?? 0) - 1;
					out.push({ html: '' });
				}
			};
			for (const cell of cells) {
				skipCovered();
				const one: { html: string; color?: string } = { html: cellHtml(cell) };
				const color = colorOf(cell) ?? colorOf(tr);
				if (color !== null) one.color = color;
				const cols = spanOf(cell, 'colspan', 20);
				const down = spanOf(cell, 'rowspan', TABLE_MAX_ROWS) - 1;
				for (let k = 0; k < cols; k++) {
					if (down > 0) below[out.length] = down;
					out.push(k === 0 ? one : { html: '' });
				}
			}
			// a covered column past this row's last cell still stands empty
			while (below.slice(out.length).some((n) => n > 0)) {
				skipCovered();
				if (below.slice(out.length).some((n) => n > 0) && !covered()) out.push({ html: '' });
			}
			return { cells: out };
		});
		if (grid.every((row) => row.cells.every((cell) => htmlToText(cell.html).trim() === ''))) return;
		const width = grid.reduce((w, row) => Math.max(w, row.cells.length), 0);
		for (const row of grid) while (row.cells.length < width) row.cells.push({ html: '' });
		const table: TableData = { cols: Array.from({ length: width }, () => ({})), rows: grid };
		const first = rows[0] as { tr: Element; cells: Element[] };
		const thead = first.tr.closest('thead');
		if (first.cells.every((x) => x.tagName === 'TH') || (thead !== null && thead.closest('table') === el)) {
			table.hrow = true;
		}
		if (rows.length >= 2 && rows.every((row) => row.cells[0]?.tagName === 'TH')) table.hcol = true;
		if (!tableFits(table)) return tableRows(el, ctx);
		emit({ type: 'table', indent: 0, table }, { indent: ctx.indent, color: null });
	}

	/** A table past the limits (`tableFits`) as one paragraph per row, its cells joined by a tab: cell text, nested
	 * paragraphs joined with breaks; colspan, header rows and cell colours are out. */
	function tableRows(el: Element, ctx: Ctx): void {
		for (const { cells } of ownRows(el)) {
			const html = cells.map((cell) => cellHtml(cell)).join('\t');
			if (htmlToText(html).replace(/\t/g, '').trim() === '') continue;
			emit({ type: 'p', indent: 0, html }, ctx);
		}
	}

	walk(doc.body, { indent: 0, color: null });
	flush({ indent: 0, color: null });
	return out;
}

/** VS Code and friends hand over per-line coloured `<div>`s or spans: HTML like that reads better as its
 * plain text (offidia's `fromCodeEditor`, edit-paste.js:193-195). */
export function fromCodeEditor(html: string): boolean {
	return /white-space:\s*pre/i.test(html.slice(0, 2000)) && !/<(p|h[1-6]|li|table|img|blockquote|pre)[\s>]/i.test(html);
}

/**
 * What a foreign clipboard asks for (offidia's `readClipboard`, edit-paste.js:151-160, from its HTML step
 * on — Titus's own blocks and files are read before this, by the callers): HTML that is not a code
 * editor's becomes blocks, without the comment marks `keep` refuses (all of them by default: a mark stands for
 * a thread of the page it was copied from, D-035); failing that, the plain text stands; with neither, null.
 */
export function readPaste(
	dt: DataTransfer,
	keep?: MarkFilter
): { blocks: NewBlock[] } | { text: string } | null {
	const html = dt.getData('text/html');
	const text = dt.getData('text/plain');
	if (html !== '' && !fromCodeEditor(html)) {
		const blocks = htmlToBlocks(html);
		if (blocks.length > 0) return { blocks: blocks.map((b) => filterBlock(b, keep)) };
	}
	if (text.trim() !== '') return { text };
	return null;
}
