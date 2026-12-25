/**
 * What a member typed in a comment field and did not send, kept in this browser so that it outlives leaving the page,
 * a reload and a closed tab. One key per field, `titus:comment-draft:<member>:<page>:<field>`, so two tabs of one page
 * overwrite each other only in the same field; the member in the key keeps a draft theirs, and another member signed
 * in on the same browser never reads it. Nothing on screen announces a kept draft: opening its field shows it.
 *
 * What is kept is the text as it is sent, each member it names by id (`toBody`), beside the names those ids went by:
 * a label (`@Ada`) lives only as long as the tab, and a label read back that this tab never made would be sent as plain
 * text and tell nobody, without a word. The names turn it back into labels (`toText`, as the *Edit* field reads a
 * comment) at once, without waiting for the member list.
 *
 * A reply's field and an edit's are named by their thread and their comment, which a moved block takes to another
 * page: such a draft kept under another page of the member's reads here too, and is kept here alone once it is typed
 * in, sent or cancelled.
 *
 * A `localStorage` that throws is one that holds nothing and will not write: the drafts live in the map, for the page
 * while it stands open.
 */

import { SvelteMap } from 'svelte/reactivity';

import { mentionedIn, toBody, toText } from '#lib/editor/comment-mentions';
import type { Labelled } from '#lib/editor/comment-mentions';

const STORAGE_PREFIX = 'titus:comment-draft:';

/** The fields named by an id of their own, which follow it to another page: a reply's and an edit's. */
const FOLLOWS = /^(?:thread|edit):/;

/** One draft as it is kept. */
interface Kept {
	body: string;
	mentions: Labelled[];
}

function isLabelled(value: unknown): value is Labelled {
	if (typeof value !== 'object' || value === null) return false;
	const one = value as Record<string, unknown>;
	return typeof one.id === 'string' && typeof one.name === 'string';
}

/** A kept draft as its field shows it; undefined for a value of no known shape. */
function readKept(raw: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (typeof parsed !== 'object' || parsed === null) return undefined;
	const kept = parsed as Record<string, unknown>;
	if (typeof kept.body !== 'string' || !Array.isArray(kept.mentions)) return undefined;
	return toText(kept.body, kept.mentions.filter(isLabelled));
}

/** Every key under `prefix` with its value; none when the storage throws. */
function keptUnder(prefix: string): [string, string][] {
	try {
		const found: [string, string][] = [];
		for (let at = 0; at < localStorage.length; at += 1) {
			const key = localStorage.key(at);
			if (key === null || !key.startsWith(prefix)) continue;
			const raw = localStorage.getItem(key);
			if (raw !== null) found.push([key, raw]);
		}
		return found;
	} catch {
		return [];
	}
}

function keep(key: string, text: string): void {
	const body = toBody(text);
	const kept: Kept = { body, mentions: mentionedIn(body) };
	try {
		localStorage.setItem(key, JSON.stringify(kept));
	} catch {
		/* A storage that will not take it leaves the draft to this page alone. */
	}
}

function unkeep(key: string): void {
	try {
		localStorage.removeItem(key);
	} catch {
		/* Nothing to take back from a storage that throws. */
	}
}

/** The drafts of one member on one page, written through to `localStorage` as they change. */
class CommentDrafts extends SvelteMap<string, string> {
	readonly #prefix: string;
	/** A following field's keys under the member's other pages, taken out once the field changes here. */
	readonly #elsewhere = new Map<string, string[]>();

	constructor(memberId: string, pageId: string) {
		super();
		const memberPrefix = `${STORAGE_PREFIX}${memberId}:`;
		this.#prefix = `${memberPrefix}${pageId}:`;
		const own = new Map<string, string>();
		const moved = new Map<string, string>();
		for (const [key, raw] of keptUnder(memberPrefix)) {
			const rest = key.slice(memberPrefix.length);
			const cut = rest.indexOf(':');
			if (cut < 0) continue;
			const page = rest.slice(0, cut);
			const field = rest.slice(cut + 1);
			const text = readKept(raw);
			if (text === undefined) continue;
			if (page === pageId) {
				own.set(field, text);
				continue;
			}
			if (!FOLLOWS.test(field)) continue;
			if (!moved.has(field)) moved.set(field, text);
			this.#elsewhere.set(field, [...(this.#elsewhere.get(field) ?? []), key]);
		}
		for (const [field, text] of moved) if (!own.has(field)) super.set(field, text);
		for (const [field, text] of own) super.set(field, text);
	}

	override set(field: string, text: string): this {
		super.set(field, text);
		keep(this.#prefix + field, text);
		this.#forgetElsewhere(field);
		return this;
	}

	override delete(field: string): boolean {
		const had = super.delete(field);
		unkeep(this.#prefix + field);
		this.#forgetElsewhere(field);
		return had;
	}

	override clear(): void {
		for (const field of [...this.keys()]) this.delete(field);
	}

	#forgetElsewhere(field: string): void {
		const keys = this.#elsewhere.get(field);
		if (keys === undefined) return;
		this.#elsewhere.delete(field);
		for (const key of keys) unkeep(key);
	}
}

/** Member `memberId`'s drafts on page `pageId`: read from this browser as it is made, written through on each `set`
 * and `delete`. Reactive as a `SvelteMap`. */
export function commentDrafts(memberId: string, pageId: string): Map<string, string> {
	return new CommentDrafts(memberId, pageId);
}

/**
 * A page's drafts as the signed-in member changes (`follow`). While no member is known they live in memory alone and
 * nothing is kept; the first member known takes them over into their own kept drafts, so nothing typed meanwhile is
 * lost, nor the draft kept in the same field before. Another
 * member's arrival starts from their own kept drafts and never sees the last one's.
 */
export class PageDrafts {
	/** The drafts the page's fields read and write now. */
	map = $state.raw<Map<string, string>>(new SvelteMap<string, string>());
	readonly #pageId: string;
	#member: string | null = null;
	/** The last member known, whose drafts the map held. */
	#last: string | null = null;

	constructor(pageId: string) {
		this.#pageId = pageId;
	}

	/** The member signed in now; null while none is known. */
	follow(member: string | null): void {
		if (member === this.#member) return;
		const before = this.#member;
		this.#member = member;
		if (member === null) {
			this.map = new SvelteMap<string, string>();
			return;
		}
		const kept = commentDrafts(member, this.#pageId);
		const typedMeanwhile = before === null && (this.#last === null || this.#last === member);
		if (typedMeanwhile) {
			for (const [field, text] of this.map) {
				// typed before the kept draft could show: both stay, the kept one first
				const old = kept.get(field);
				kept.set(field, old === undefined || old === text ? text : `${old}\n${text}`);
			}
		}
		this.#last = member;
		this.map = kept;
	}
}
