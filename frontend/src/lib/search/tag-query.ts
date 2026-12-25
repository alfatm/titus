/**
 * The tags in a search's query (offidia's `searchTagTokens`, search.js:17-25): `#name`, `#"two words"` and `-#name`
 * are taken out of the words and become the search's `tags` and `without_tags` (D-047). A `#` with no name yet, or one
 * whose name cleans to nothing, is taken out and narrows nothing. No DOM.
 */
import { tagClean, tagKey, tagToken } from '#lib/editor/model/tag';

/** One tag the query names: worn, or `not` worn. */
export interface TagCondition {
	name: string;
	not: boolean;
}

/** The query split: its tags, and the words left, one blank between two, trimmed. */
export interface TagQuery {
	tags: TagCondition[];
	rest: string;
}

/** A token at the start or after a blank: `-` for none, `#`, then a quoted name (its closing quote optional, as while
 * typing) or a run of non-blanks. */
const TOKEN = /(^|\s)(-?)#(?:"([^"]*)"?|(\S*))/gu;

/** The tags the query names and the words left. */
export function tagQuery(query: string): TagQuery {
	const tags: TagCondition[] = [];
	const rest = query.replace(TOKEN, (_whole, blank: string, not: string, quoted: string | undefined, plain: string | undefined) => {
		const name = tagClean(quoted ?? plain ?? '');
		if (name !== '') tags.push({ name, not: not === '-' });
		return blank;
	});
	// A token taken out of the middle leaves its blanks on both sides: one is enough between two words.
	return { tags, rest: rest.replace(/\s+/gu, ' ').trim() };
}

/** The names of one kind (worn, or not), each tag once whatever its case, in the order written. */
export function tagNames(tags: readonly TagCondition[], not: boolean): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const one of tags) {
		const key = tagKey(one.name);
		if (one.not !== not || seen.has(key)) continue;
		seen.add(key);
		out.push(one.name);
	}
	return out;
}

/** The keys of the tags the query asks a page to wear: the ones the *Tags* list ticks. */
export function wornKeys(query: string): Set<string> {
	return new Set(tagNames(tagQuery(query).tags, false).map(tagKey));
}

/**
 * The query after a pick of `name` in the *Tags* list (offidia's `openTagPick` pick): a tag the query already asks for
 * is taken out, any other put in front of the words; the tags left keep their places, and a blank ends the query, the
 * caret ready for a word.
 */
export function toggleTag(query: string, name: string): string {
	const key = tagKey(name);
	const { tags, rest } = tagQuery(query);
	const on = tags.some((one) => !one.not && tagKey(one.name) === key);
	const keep = tags
		.filter((one) => one.not || tagKey(one.name) !== key)
		.map((one) => (one.not ? '-' : '') + tagToken(one.name));
	return [...keep, ...(on ? [] : [tagToken(name)]), rest].filter((one) => one !== '').join(' ') + ' ';
}
