// Naming a member in a comment: the server keeps the member (`@[<id>]` in the body), the field shows the name, since
// nobody can write around an id. A label the field showed is remembered for the tab, as a draft outlives its field:
// the text is turned back into ids only as it is sent. A draft kept beyond the tab keeps the ids with the names they
// went by (`mentionedIn`). The `@` list of a page's text finds people by the same `peopleFor`.

import { linkParts } from './comments';
import type { MentionPerson } from './page-ops';

/** A member a comment names, by the name they have now. */
export interface Mentioned {
	id: string;
	name: string;
}

/** The most characters a query after `@` holds. */
const MAX_QUERY = 40;

/** What may stand right before an `@` that starts a name: whitespace, an opening bracket or quote. */
const BEFORE_AT = /[\s([{"'«“‘„]/;

/** The `@` under the caret: where it stands and what is typed after it; null when there is none. It stands at the start
 * or after whitespace or an opening bracket or quote; what follows has no line break, neither starts nor ends in
 * whitespace and is at most 40 characters. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
	if (caret <= 0 || caret > text.length) return null;
	const start = text.lastIndexOf('@', caret - 1);
	if (start < 0) return null;
	const query = text.slice(start + 1, caret);
	if (query.length > MAX_QUERY || /[\r\n]/.test(query) || /^\s|\s$/.test(query)) return null;
	if (start > 0 && !BEFORE_AT.test(text.charAt(start - 1))) return null;
	return { start, query };
}

/** How `person` matches the lower-cased `query`: 0 the name starts with it, 1 a later word of it does, 2 the name holds
 * it, 3 the e-mail starts with it; -1 no match. */
function rank(query: string, person: MentionPerson): number {
	const name = person.name.toLowerCase();
	if (name.startsWith(query)) return 0;
	if (name.split(/\s+/).slice(1).some((word) => word.startsWith(query))) return 1;
	if (name.includes(query)) return 2;
	return (person.email ?? '').toLowerCase().startsWith(query) ? 3 : -1;
}

/** At most `max` of `people`: the name starts with `query`, then a later word of it does, then it holds it, then the
 * e-mail starts with it; within one rank as they came. Case and the query's outer whitespace are ignored; an empty
 * query lists the first `max`. */
export function peopleFor(query: string, people: readonly MentionPerson[], max: number): MentionPerson[] {
	const q = query.trim().toLowerCase();
	if (q === '') return people.slice(0, max);
	return people
		.map((person, at) => ({ person, at, rank: rank(q, person) }))
		.filter((hit) => hit.rank >= 0)
		.sort((a, b) => a.rank - b.rank || a.at - b.at)
		.slice(0, max)
		.map((hit) => hit.person);
}

/** Every label a field showed in this tab, to the member it names. */
const labels = new Map<string, string>();

/** A member a label was made for, with what the label was made from. */
export type Labelled = Mentioned & { email?: string | null };

/** Every member a field showed a label for in this tab, by id, as they were then. */
const labelled = new Map<string, Labelled>();

/** The label `candidate` when it is free or already `id`'s, which it then is. */
function claim(candidate: string, id: string): boolean {
	const owner = labels.get(candidate);
	if (owner !== undefined && owner !== id) return false;
	labels.set(candidate, id);
	return true;
}

/** The name a member reads by wherever one is shown — a comment's field, the `@` list of a page's text, a chip: their
 * name, its line breaks and runs of spaces folded to one space. A member with no name goes by their e-mail, else their
 * id: an empty row, or a bare `@` that would name them wherever an `@` stands alone, tells nobody who it is. */
export function nameOf(person: Mentioned & { email?: string | null }): string {
	return person.name.replace(/\s+/g, ' ').trim() || person.email || person.id;
}

/** The text a field shows for a member, remembered for this tab: `@` and their `nameOf`; when another member has that
 * label already, `@Name (e-mail)`, or `@Name (2)` and on without an e-mail. */
export function labelFor(person: Mentioned & { email?: string | null }): string {
	labelled.set(person.id, { id: person.id, name: person.name, email: person.email ?? null });
	const base = `@${nameOf(person)}`;
	const plain = claim(base, person.id);
	if (plain) return base;
	const email = person.email ?? '';
	if (email !== '') {
		const withEmail = `${base} (${email})`;
		const named = claim(withEmail, person.id);
		if (named) return withEmail;
	}
	// Of one candidate more than there are labels, one is free: the loop always returns.
	const last = labels.size + 2;
	for (let n = 2; n <= last; n += 1) {
		const numbered = `${base} (${n})`;
		const mine = claim(numbered, person.id);
		if (mine) return numbered;
	}
	return base;
}

/** A regular expression's own characters in `text` escaped. */
function escaped(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A field's text as it is sent: each remembered label not followed by a letter or a digit becomes `@[<id>]`, the
 * longest label first. */
export function toBody(text: string): string {
	if (labels.size === 0) return text;
	const known = [...labels.keys()].sort((a, b) => b.length - a.length);
	const pattern = new RegExp(`(?:${known.map(escaped).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
	return text.replace(pattern, (label) => `@[${labels.get(label) ?? ''}]`);
}

/** A mention in a body: `@[` and the member's id. */
const MENTION = /@\[([^\]\s]+)\]/g;

/** The members `body`'s mentions name whose label a field of this tab showed, each once, as they were then: what a
 * body kept beyond the tab needs to be read back as labels (`toText`). */
export function mentionedIn(body: string): Labelled[] {
	const found = new Map<string, Labelled>();
	for (const match of body.matchAll(MENTION)) {
		const id = match[1] ?? '';
		const one = labelled.get(id);
		if (one !== undefined) found.set(id, one);
	}
	return [...found.values()];
}

/** A comment's body as its author edits it: each mention of `mentions` becomes its label. */
export function toText(body: string, mentions: readonly Mentioned[]): string {
	const byId = new Map(mentions.map((one) => [one.id, one]));
	return body.replace(MENTION, (whole, id: string) => {
		const one = byId.get(id);
		return one === undefined ? whole : labelFor(one);
	});
}

export interface BodyPart {
	text: string;
	href?: string;
	/** The member a mention names. */
	person?: string;
}

/** `body` cut into text, addresses (`linkParts`) and mentions, in order; a mention's text is `@` and the name now. An
 * id not in `mentions` stays as text. */
export function bodyParts(body: string, mentions: readonly Mentioned[]): BodyPart[] {
	const byId = new Map(mentions.map((one) => [one.id, one]));
	const parts: BodyPart[] = [];
	const text = (piece: string): void => {
		const last = parts[parts.length - 1];
		if (last !== undefined && last.href === undefined && last.person === undefined) last.text += piece;
		else parts.push({ text: piece });
	};
	for (const part of linkParts(body)) {
		if (part.href !== undefined) {
			parts.push(part);
			continue;
		}
		let at = 0;
		for (const match of part.text.matchAll(MENTION)) {
			const one = byId.get(match[1] ?? '');
			if (one === undefined) continue;
			if (match.index > at) text(part.text.slice(at, match.index));
			parts.push({ text: `@${one.name}`, person: one.id });
			at = match.index + match[0].length;
		}
		if (at < part.text.length) text(part.text.slice(at));
	}
	return parts;
}

/** How the list standing open under a field is closed; null while none stands. */
let held: (() => void) | null = null;

/** Closes the list that stands open under a field; false when there is none. */
export function closeMentionList(): boolean {
	const close = held;
	if (close === null) return false;
	held = null;
	close();
	return true;
}

/** `CommentInput`'s side of it: `close` while its list stands open, null once it does not. */
export function holdMentionList(close: (() => void) | null): void {
	held = close;
}
