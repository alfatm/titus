// Mapping between an HTML string and the caret offsets the editor counts. offidia counts plain-text lengths
// inside the editable — `Range.toString()` in `caretOffset` (core-caret.js:13-24) concatenates text nodes, so a
// `<br>` counts 0 and an entity counts its decoded text (1 for `&amp;`). These two functions do the same walk on
// the HTML string itself, with no DOM.

/** Entities are decoded; anything else between `<` and `>` is a tag and counts 0. The set matches what
 * `sanitizeInline` can output. An entity with a name outside it (`&foo;`) decodes to nothing, so it is literal
 * text and counts its characters — the same reading `htmlToText` gives. */
const NAMED_ENTITY_LENGTHS: Readonly<Record<string, number>> = {
	amp: 1,
	lt: 1,
	gt: 1,
	quot: 1,
	apos: 1,
	nbsp: 1
};

/** Decoded length in UTF-16 units of the entity that starts at `i` (`&` … `;`), or 0 if there is none. */
function entityLengthAt(html: string, i: number): number {
	const end = html.indexOf(';', i);
	if (end < 0 || end - i > 32) return 0;
	const body = html.slice(i + 1, end);
	const named = NAMED_ENTITY_LENGTHS[body];
	if (/^#x[0-9a-fA-F]+$/.test(body) || /^#\d+$/.test(body)) {
		const cp = /^#x/i.test(body)
			? Number.parseInt(body.slice(2), 16)
			: Number.parseInt(body.slice(1), 10);
		return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp).length : 1;
	}
	// a known name counts its decoded character; an unknown one (`&foo;`) decodes to nothing and counts 0,
	// so both walks keep it as literal text — the reading `htmlToText` gives it
	return named ?? 0;
}

/**
 * The index into `html` where the plain-text `offset` sits. At a run boundary the caret rests where the browser
 * would put it: at the end of the text run, before the tag that follows (`pointAt`, core-caret.js:25-29, keeps
 * the caret in the text node while `left <= length`). An offset inside a multi-character entity, which a DOM
 * caret can never point at, yields the start of that entity; an offset past the end yields `html.length`.
 */
export function htmlIndexOfTextOffset(html: string, offset: number): number {
	let i = 0;
	let seen = 0;
	while (i < html.length) {
		const ch = html[i];
		if (ch === '<') {
			i = tagEnd(html, i);
			continue;
		}
		if (ch === '&') {
			const len = entityLengthAt(html, i);
			if (len > 0) {
				if (seen + len > offset) return i;
				seen += len;
				i = html.indexOf(';', i) + 1;
				continue;
			}
			// a bare `&`: one character of text, like a text node would hold it
		}
		// a text run up to the next tag or entity; a bare `&` opens it, so the walk always moves on
		let run = ch === '&' ? i + 1 : i;
		while (run < html.length && html[run] !== '<' && html[run] !== '&') run++;
		if (offset - seen <= run - i) return i + (offset - seen);
		seen += run - i;
		i = run;
	}
	return html.length;
}

/**
 * The plain-text offset the caret holds when it sits at `index` in `html` — the number of text characters before
 * it (tags 0, entities their decoded length). An index inside a tag counts the tag's neighbours as if before it;
 * one inside an entity counts the whole entity, so no offset is ever skipped.
 */
export function textOffsetOfHtmlIndex(html: string, index: number): number {
	const cut = Math.max(0, Math.min(index, html.length));
	let i = 0;
	let seen = 0;
	while (i < cut) {
		const ch = html[i];
		if (ch === '<') {
			i = tagEnd(html, i);
			continue;
		}
		if (ch === '&') {
			const len = entityLengthAt(html, i);
			if (len > 0) {
				seen += len;
				i = html.indexOf(';', i) + 1;
				continue;
			}
		}
		// a bare `&` opens the run, so the walk always moves on
		let run = ch === '&' ? i + 1 : i;
		while (run < cut && html[run] !== '<' && html[run] !== '&') run++;
		seen += run - i;
		i = run;
	}
	return seen;
}

/** The index after the tag that opens at `i`: quoted attribute values are skipped whole, so a `>` inside an
 * href does not end the tag. An unclosed tag runs to the end. */
export function tagEnd(html: string, i: number): number {
	let quote = '';
	for (let j = i + 1; j < html.length; j++) {
		const c = html[j];
		if (quote !== '') {
			if (c === quote) quote = '';
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === '>') {
			return j + 1;
		}
	}
	return html.length;
}
