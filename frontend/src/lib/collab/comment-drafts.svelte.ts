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
 * Two tabs of one page hear each other (the `storage` event): a draft sent or cancelled in one goes from the other, and
 * one typed there shows here, in a field opened later or one open without the focus. What a member is typing is never
 * lost to it: while a comment field holds the focus here, the other tab's change to that field's draft waits until it
 * lets the focus go, the page's other drafts following at once, and a field typed in here since the other tab's change
 * keeps its text, the storage then holding this tab's. The field holding the focus is the one last typed in while it
 * held it; one not typed in yet is told by its text, and every draft that reads the same waits with it.
 *
 * A draft is kept with the moment it was last typed in; one not typed in for `KEEP_DAYS` days is removed, whoever's it
 * is, the next time a page's drafts are read (a draft kept without a moment counts as new). A draft of a thread or a
 * comment no longer on the page stays: the page's answer cannot tell a thread deleted from one whose block moved to
 * another page, where the draft follows it.
 *
 * A `localStorage` that throws is one that holds nothing and will not write: the drafts live in the map, for the page
 * while it stands open.
 */

import { SvelteMap } from 'svelte/reactivity';

import { mentionedIn, toBody, toText } from '#lib/editor/comment-mentions';
import type { Labelled } from '#lib/editor/comment-mentions';

const STORAGE_PREFIX = 'titus:comment-draft:';

/** How long a draft not typed in is kept. */
export const KEEP_DAYS = 90;
const KEEP_MS = KEEP_DAYS * 24 * 60 * 60_000;

/** The fields named by an id of their own, which follow it to another page: a reply's and an edit's. */
const FOLLOWS = /^(?:thread|edit):/;

/** The comment field's text box, as `CommentInput` draws it: while one holds the focus, another tab's changes wait. */
const FIELD = '.cm-input';

/** One draft as it is kept. */
interface Kept {
	body: string;
	mentions: Labelled[];
	/** `Date.now()` when it was last typed in; absent in a draft kept before the moment was. */
	at?: number;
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

/** Whether the kept `raw` was last typed in more than `KEEP_MS` before `now`; one of no known shape or with no moment
 * is not. */
function tooOld(raw: string, now: number): boolean {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return false;
	}
	if (typeof parsed !== 'object' || parsed === null) return false;
	const at = (parsed as Record<string, unknown>).at;
	return typeof at === 'number' && now - at > KEEP_MS;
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
	const kept: Kept = { body, mentions: mentionedIn(body), at: Date.now() };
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

/** The value `key` holds now; undefined when the storage throws. */
function keptNow(key: string): string | null | undefined {
	try {
		return localStorage.getItem(key);
	} catch {
		return undefined;
	}
}

/** The comment field of this tab that holds the focus; null when none does. */
function fieldHere(): HTMLTextAreaElement | null {
	return document.activeElement?.closest<HTMLTextAreaElement>(FIELD) ?? null;
}

/** The drafts of one member on one page, written through to `localStorage` as they change. */
class CommentDrafts extends SvelteMap<string, string> {
	readonly #prefix: string;
	/** A following field's keys under the member's other pages, taken out once the field changes here. */
	readonly #elsewhere = new Map<string, string[]>();
	/** What another tab kept in a field, waiting while a field here holds the focus: the kept value, null once taken
	 * out there. */
	readonly #heard = new Map<string, string | null>();
	/** The field last typed in here, and the text box it was typed in. */
	#typed: { field: string; box: Element } | null = null;
	#closed = false;

	constructor(memberId: string, pageId: string) {
		super();
		const memberPrefix = `${STORAGE_PREFIX}${memberId}:`;
		this.#prefix = `${memberPrefix}${pageId}:`;
		const own = new Map<string, string>();
		const moved = new Map<string, string>();
		const now = Date.now();
		for (const [key, raw] of keptUnder(STORAGE_PREFIX)) if (tooOld(raw, now)) unkeep(key);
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
		window.addEventListener('storage', this.#hear);
		document.addEventListener('focusout', this.#letGo);
	}

	/** Stop hearing the other tabs: the map is no longer the page's. */
	close(): void {
		this.#closed = true;
		window.removeEventListener('storage', this.#hear);
		document.removeEventListener('focusout', this.#letGo);
	}

	/** Another tab kept or took out one of this page's drafts. A storage cleared there as a whole is not heard: nothing
	 * typed here goes for it. */
	readonly #hear = (event: StorageEvent): void => {
		const key = event.key;
		if (key === null || !key.startsWith(this.#prefix)) return;
		this.#heard.set(key.slice(this.#prefix.length), event.newValue);
		this.#take();
	};

	/** The focus left a field: what waited is taken once it has settled, unless it went to another field. */
	readonly #letGo = (): void => {
		if (this.#heard.size > 0) setTimeout(() => this.#take(), 0);
	};

	/** Whether `field` is the one holding the focus here: the one last typed in while its box held it, else any whose
	 * text reads as the focused box's. */
	#held(field: string): boolean {
		const box = fieldHere();
		if (box === null) return false;
		if (this.#typed !== null && this.#typed.box === box) return this.#typed.field === field;
		return (super.get(field) ?? '') === box.value;
	}

	/** What the other tabs kept, taken into the map, but for the field holding the focus here, which waits. A field
	 * whose kept value is no longer theirs was typed in here since: it keeps its text. */
	#take(): void {
		if (this.#closed) return;
		for (const [field, value] of this.#heard) {
			if (this.#held(field)) continue;
			this.#heard.delete(field);
			const now = keptNow(this.#prefix + field);
			if (now !== value) continue;
			if (value === null) {
				super.delete(field);
				continue;
			}
			const text = readKept(value);
			if (text !== undefined) super.set(field, text);
		}
	}

	override set(field: string, text: string): this {
		const box = fieldHere();
		if (box !== null) this.#typed = { field, box };
		super.set(field, text);
		keep(this.#prefix + field, text);
		this.#forgetElsewhere(field);
		return this;
	}

	override delete(field: string): boolean {
		const box = fieldHere();
		if (box !== null) this.#typed = { field, box };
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
 * and `delete`, and following the other tabs until `close`. Reactive as a `SvelteMap`. */
export function commentDrafts(memberId: string, pageId: string): Map<string, string> & { close(): void } {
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
	/** The kept drafts the map is now, which hear the other tabs; null while no member is known. */
	#kept: { close(): void } | null = null;

	constructor(pageId: string) {
		this.#pageId = pageId;
	}

	/** The member signed in now; null while none is known. */
	follow(member: string | null): void {
		if (member === this.#member) return;
		const before = this.#member;
		this.#member = member;
		this.#kept?.close();
		this.#kept = null;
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
		this.#kept = kept;
		this.map = kept;
	}

	/** The page's view is left: the other tabs are heard no more. */
	close(): void {
		this.#kept?.close();
		this.#kept = null;
	}
}
