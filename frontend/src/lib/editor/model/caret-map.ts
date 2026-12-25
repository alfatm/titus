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

/** Whether `cp` is a code point the HTML spec decodes to itself: 0, a surrogate and anything past
 * U+10FFFF decode to U+FFFD, which counts 1 here exactly as `decodeEntities` in sanitize.ts turns it
 * into one character — the two walks always read a string the same way. */
const isCodePoint = (cp: number): boolean => cp >= 1 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);

/** Decoded length in UTF-16 units of the entity that starts at `i` (`&` … `;`), or 0 if there is none.
 * The `;` is looked for within the next 34 characters only, so a peer's page of bare `&` costs a fixed
 * window per character instead of a scan to the end of the string. */
function entityLengthAt(html: string, i: number): number {
	const win = html.slice(i, i + 34);
	const semi = win.indexOf(';');
	if (semi < 0 || semi > 32) return 0;
	const body = win.slice(1, semi);
	if (/^#[xX][0-9a-fA-F]+$/.test(body) || /^#\d+$/.test(body)) {
		const cp = /^#x/i.test(body)
			? Number.parseInt(body.slice(2), 16)
			: Number.parseInt(body.slice(1), 10);
		return isCodePoint(cp) ? String.fromCodePoint(cp).length : 1;
	}
	// a known name counts its decoded character; an unknown one (`&foo;`, and `&constructor;` — the
	// lookup never reaches the prototype) decodes to nothing and counts 0, so both walks keep it as
	// literal text — the reading `htmlToText` gives it
	return Object.hasOwn(NAMED_ENTITY_LENGTHS, body) ? NAMED_ENTITY_LENGTHS[body] : 0;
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

/** One change to a shared text as Yjs reports it (`Y.TextEvent.delta`): its offsets count the stored string's
 * UTF-16 units, an embed one. */
export type TextDelta = ReadonlyArray<{ insert?: unknown; retain?: number; delete?: number }>;

/** `before` with `delta` applied; undefined when the delta does not fit it — it reaches past its end, or inserts an
 * embed, which no string holds — so `before` was not the text the change was made to. */
export function applyDelta(before: string, delta: TextDelta): string | undefined {
	let out = '';
	let at = 0;
	for (const op of delta) {
		if (typeof op.insert === 'string') out += op.insert;
		else if (op.insert !== undefined) return undefined;
		else {
			const n = op.retain ?? op.delete ?? 0;
			if (at + n > before.length) return undefined;
			if (op.retain !== undefined) out += before.slice(at, at + n);
			at += n;
		}
	}
	return out + before.slice(at);
}

/** Where index `at` of the text before `delta` stands after it; text inserted exactly at `at` stands after it (a
 * caret stays after the character it was after), or before it with `start` (the words a selection begins with stay its
 * first). Undefined when the change deleted the character on either side of
 * `at`: the delta then cannot say where it belongs. */
export function mapIndex(delta: TextDelta, at: number, start = false): number | undefined {
	let old = 0;
	let now = 0;
	for (const op of delta) {
		if (op.insert !== undefined) {
			if (old > at || (old === at && !start)) return now;
			now += typeof op.insert === 'string' ? op.insert.length : 1;
		} else if (op.delete !== undefined) {
			if (old <= at && old + op.delete >= at) return undefined;
			old += op.delete;
		} else if (op.retain !== undefined) {
			if (old + op.retain > at) return now + (at - old);
			old += op.retain;
			now += op.retain;
		}
	}
	return now + (at - old);
}

/** The index after the piece of `html` that opens at `i`: a tag whole, an entity whole, else one UTF-16 unit. */
function pieceEnd(html: string, i: number): number {
	if (html[i] === '<') return tagEnd(html, i);
	return html[i] === '&' && entityLengthAt(html, i) > 0 ? html.indexOf(';', i) + 1 : i + 1;
}

/** `at`, or the ends of the tag or the entity of `html` it stands inside: a cut at `at` would split that one. */
export function pieceAround(html: string, at: number): [start: number, end: number] {
	let i = 0;
	while (i < at) {
		const end = pieceEnd(html, i);
		if (end > at) return [i, end];
		i = end;
	}
	return [at, at];
}

/** A stretch `[from, to)` of a stored string. */
interface Stretch {
	html: string;
	from: number;
	to: number;
}

/** The text pieces (no tags) lying whole inside `of`, as `[start, end)`. */
function textPieces(of: Stretch): Array<[number, number]> {
	const out: Array<[number, number]> = [];
	for (let i = 0; i < of.to; ) {
		const end = pieceEnd(of.html, i);
		if (i >= of.from && end <= of.to && of.html[i] !== '<') out.push([i, end]);
		i = end;
	}
	return out;
}

/**
 * For each index of the stretch `now`, the index of `was.html` whose character it repeats, or -1. A change that wraps
 * words in a tag, or takes one off, reaches the text as "these characters deleted, those put in": read so, the words
 * would seem gone. The two stretches' text is compared without its tags, from both ends.
 */
export function repeated(was: Stretch, now: Stretch): number[] {
	const out = new Array<number>(now.to - now.from).fill(-1);
	const a = textPieces(was);
	const b = textPieces(now);
	const same = (i: number, j: number): boolean =>
		was.html.slice(a[i][0], a[i][1]) === now.html.slice(b[j][0], b[j][1]);
	const keep = (i: number, j: number): void => {
		for (let k = 0; k < b[j][1] - b[j][0]; k++) out[b[j][0] + k - now.from] = a[i][0] + k;
	};
	const shorter = Math.min(a.length, b.length);
	let head = 0;
	while (head < shorter && same(head, head)) {
		keep(head, head);
		head++;
	}
	for (let k = 1; k <= shorter - head && same(a.length - k, b.length - k); k++) keep(a.length - k, b.length - k);
	return out;
}
