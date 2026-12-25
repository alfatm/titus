// A page's tags (D-047): words the page wears, kept in its own document. A tag is one key of the root map `page`,
// `KEY_PREFIX` and the tag's key, holding its name as a string: one key a tag, so two members tagging at once both keep
// theirs. A name and a key are made here exactly as the server makes them, so a name cleans alike on both sides (a
// clean name cleans to itself; at most 60 characters, counted as code points; the cut before the split into levels).
// The workspace's ranking, the colour of a tag and its token in a search are offidia's (`page-tags.js`). No DOM.

/** The most characters a tag's name holds. */
export const TAG_MAX_CHARS = 60;
/** The most tags a page wears. */
export const TAGS_PER_PAGE = 50;
/** What the key of a tag in the page's map starts with: `tag:projects/titus` holds `Projects/Titus`. */
export const KEY_PREFIX = 'tag:';

/** A blank: Unicode white space and the byte-order mark, as `\s` reads them. */
const BLANK = /^\s$/u;
/** A control character, Unicode `Cc`. */
const CONTROL = /^\p{Cc}$/u;

/** One tag a page wears. */
export interface Tag {
	/** `tagKey` of the name: what a search and the workspace's list compare. */
	key: string;
	/** The name as the page wears it, cleaned. */
	name: string;
}

/** One tag of the workspace's list, its key computed here. */
export interface WornTag extends Tag {
	/** How many pages wear this very tag. */
	count: number;
}

/**
 * The name a tag wears: control characters and runs of blanks become one space; leading `#`s, `/`s and blanks go; at
 * most `TAG_MAX_CHARS` characters are kept; `/` splits levels, and the blanks around each level and the empty levels go.
 * Empty: no tag. A clean name cleans to itself.
 */
export function tagClean(name: string): string {
	const spaced: string[] = [];
	let blankRun = false;
	for (const c of name) {
		if (CONTROL.test(c) || BLANK.test(c)) {
			if (!blankRun) spaced.push(' ');
			blankRun = true;
		} else {
			spaced.push(c);
			blankRun = false;
		}
	}
	let start = 0;
	while (start < spaced.length && (spaced[start] === '#' || spaced[start] === '/' || BLANK.test(spaced[start] ?? ''))) {
		start += 1;
	}
	const cut = spaced.slice(start, start + TAG_MAX_CHARS).join('');
	return cut
		.split('/')
		.map((level) => level.trim())
		.filter((level) => level !== '')
		.join('/');
}

/** The tag's key: its clean name in lower case by the full Unicode mapping, so two names differing only in case are one
 * tag. Empty: no tag. */
export function tagKey(name: string): string {
	return tagClean(name).toLowerCase();
}

/** `a` against `b` by code point, as the server orders strings (UTF-16 order would put an astral character before
 * U+E000). */
export function byCodePoint(a: string, b: string): number {
	const left = [...a];
	const right = [...b];
	const shared = Math.min(left.length, right.length);
	for (let i = 0; i < shared; i += 1) {
		const diff = (left[i]?.codePointAt(0) ?? 0) - (right[i]?.codePointAt(0) ?? 0);
		if (diff !== 0) return diff;
	}
	return left.length - right.length;
}

/**
 * The tags of a page's map, by key: every entry whose key starts with `KEY_PREFIX` and whose value is a string with a
 * clean name. The key is computed again from the value, whatever the entry's own key says; two entries giving one key
 * are one, the first in the order of their stored keys; at most `TAGS_PER_PAGE`, the first by key.
 */
export function tagsOf(entries: Iterable<[string, unknown]>): Tag[] {
	const stored: Array<[string, string]> = [];
	for (const [entry, value] of entries) {
		if (entry.startsWith(KEY_PREFIX) && typeof value === 'string') stored.push([entry, value]);
	}
	stored.sort((a, b) => byCodePoint(a[0], b[0]));
	const byKey = new Map<string, string>();
	for (const [, value] of stored) {
		const name = tagClean(value);
		const key = name.toLowerCase();
		if (key !== '' && !byKey.has(key)) byKey.set(key, name);
	}
	return [...byKey]
		.sort((a, b) => byCodePoint(a[0], b[0]))
		.slice(0, TAGS_PER_PAGE)
		.map(([key, name]) => ({ key, name }));
}

/** Whether `tag` is `ancestor` or stands within it: `a/b` within `a`, `ab` not (offidia's `tagWithin`). */
export function tagWithin(tag: string, ancestor: string): boolean {
	const t = tagKey(tag);
	const a = tagKey(ancestor);
	return a !== '' && (t === a || t.startsWith(a + '/'));
}

/** The colours a tag wears, in offidia's order: names of the page palette. */
export const TAG_COLORS = ['blue', 'green', 'purple', 'orange', 'pink', 'yellow', 'red', 'brown'] as const;
export type TagColor = (typeof TAG_COLORS)[number];

/** A tag's colour, by its key: the same tag wears the same colour everywhere (offidia's `tagColor`). */
export function tagColor(name: string): TagColor {
	let n = 0;
	for (const ch of tagKey(name)) n = (n * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
	return TAG_COLORS[n % TAG_COLORS.length] ?? 'blue';
}

/** A tag as a search's query writes it: `#name`, or `#"two words"` for a name holding a blank or a quote, its quotes
 * dropped (offidia's `tagToken`). */
export function tagToken(name: string): string {
	return /[\s"]/u.test(name) ? '#"' + name.replace(/"/g, '') + '"' : '#' + name;
}

/**
 * The workspace's tags as a picker offers them for `query` (offidia's `tagRank`): the key equal to the query's first,
 * then starting with it, then holding it at the start of a level or a word, then holding it anywhere; those holding it
 * nowhere left out. Among equals the shallower first, then the more worn, then by name. An empty query keeps every tag,
 * ranked by the same rules past the first.
 */
export function tagRank<T extends WornTag>(list: readonly T[], query: string): T[] {
	const k = tagKey(query);
	const depth = (one: T): number => one.key.split('/').length;
	const score = (one: T): number => {
		if (k === '' || one.key === k) return 0;
		if (one.key.startsWith(k)) return 1;
		if (one.key.includes('/' + k) || one.key.includes(' ' + k)) return 2;
		return one.key.includes(k) ? 3 : -1;
	};
	return list
		.map((one) => [score(one), one] as const)
		.filter(([s]) => s >= 0)
		.sort(
			([sa, a], [sb, b]) =>
				sa - sb || depth(a) - depth(b) || b.count - a.count || a.name.localeCompare(b.name)
		)
		.map(([, one]) => one);
}

/** The workspace's tags as the server lists them, each with its key. A name that cleans to nothing is left out. */
export function wornTags(list: ReadonlyArray<{ name: string; count: number }>): WornTag[] {
	const out: WornTag[] = [];
	for (const one of list) {
		const name = tagClean(one.name);
		const key = name.toLowerCase();
		if (key !== '') out.push({ key, name, count: one.count });
	}
	return out;
}
