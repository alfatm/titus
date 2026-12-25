// The calls that tell a member they were picked in the open page's text (D-036). The pick is the only moment that
// says who named whom, so it is told until the server answers: a lost call is tried again while the page is open, an
// ended session waits for the same tab's sign-in (a timer, or a last try at the close, could tell in the name of
// whoever signs in next), and a refusal is said to the writer by name, so they can pick the name again.
//
// A pick not answered yet outlives the page, a reload, a closed tab and a crash: while it waits between tries it is
// kept in this browser under the member who made it, with its page, its block, the member picked and the moment
// (`titus:mention-pick:<writer>:<page>:<block>:<member>`). The next page this member opens sends what is left
// (`sendLeftPicks`); a pick of another member stays for them, and one older than `KEEP_MS` is dropped. A refusal of
// such a late call is quiet: the name may be gone by then. A pick is taken out of the store before each call and put
// back when the call is lost, so two tabs never both send it (a second `tell` makes a read entry unread again); a call
// under way when the tab is hidden for good is put back at once, since its answer will never come. Only a tab killed
// in the moment a call is under way loses the pick.

import { ZodError } from 'zod';
import { api } from '#lib/api';
import type { Member } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { nameOf } from '#lib/editor/comment-mentions';
import type { MentionPerson } from '#lib/editor/page-ops';
import * as m from '#lib/paraglide/messages.js';
import { whoamiOptions } from '#lib/session/session.svelte';
import { toast } from '#lib/ui/toast.svelte';

/** The first wait after a lost call; each next one is twice the last, up to `LAST_WAIT_MS`. */
const FIRST_WAIT_MS = 2_000;
const LAST_WAIT_MS = 30_000;

/** How long a kept pick waits for its writer's next page before it is dropped. */
export const KEEP_MS = 7 * 24 * 60 * 60_000;

/** How long a refusal's toast stands (the toast's own time): a refusal within it is said in the same toast. */
const SAID_MS = 2_800;

const STORE_PREFIX = 'titus:mention-pick:';

/** How a call ended: told; refused for good; the session ended; lost on the way (no network, a server fault). */
type Outcome = 'told' | 'refused' | 'signed-out' | 'lost';

/** What a failed call says: `unauthorized` is an ended session; a server fault, a timeout or a call that never got an
 * answer may go through next time; any other refusal, and an input the client's own check refused, would not. */
function outcomeOf(error: unknown): Outcome {
	if (error instanceof RpcError) {
		if (error.is('unauthorized')) return 'signed-out';
		const fault = error.status >= 500 || error.status === 408 || error.status === 429 || error.is('internal_error');
		return fault ? 'lost' : 'refused';
	}
	return error instanceof ZodError ? 'refused' : 'lost';
}

/** The call that tells `memberId` of a pick in block `blockId` of page `pageId`. */
export type TellCall = (pageId: string, blockId: string, memberId: string) => Promise<unknown>;

const tellOverWire: TellCall = (pageId, blockId, memberId) =>
	api.inboxservice.tell.call({ page_id: pageId, block_id: blockId, member_id: memberId });

/** A pick as the store keeps it. */
interface Kept {
	page: string;
	block: string;
	person: MentionPerson;
	/** `Date.now()` of the pick. */
	at: number;
}

function storeKey(writer: string, pageId: string, blockId: string, memberId: string): string {
	return `${STORE_PREFIX}${writer}:${pageId}:${blockId}:${memberId}`;
}

/** A kept value read back; null for one of no known shape. */
function readKept(raw: string): Kept | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	const kept = parsed as Record<string, unknown>;
	const person = kept.person as Record<string, unknown> | null | undefined;
	const shaped =
		typeof kept.page === 'string' &&
		typeof kept.block === 'string' &&
		typeof kept.at === 'number' &&
		typeof person === 'object' &&
		person !== null &&
		typeof person.id === 'string' &&
		typeof person.name === 'string';
	if (!shaped) return null;
	const email = typeof person.email === 'string' ? person.email : null;
	return {
		page: kept.page as string,
		block: kept.block as string,
		at: kept.at as number,
		person: { id: person.id as string, name: person.name as string, email }
	};
}

/** `kept` written under `key`; false when the storage will not take it. */
function keep(key: string, kept: Kept): boolean {
	try {
		localStorage.setItem(key, JSON.stringify(kept));
		return true;
	} catch {
		return false;
	}
}

/** The pick under `key` taken out of the store; null when it is not there (another tab took it) or the storage
 * throws. */
function take(key: string): Kept | null {
	try {
		const raw = localStorage.getItem(key);
		if (raw === null) return null;
		localStorage.removeItem(key);
		return readKept(raw);
	} catch {
		return null;
	}
}

/** Every key of the store; none when the storage throws. */
function storeKeys(): string[] {
	try {
		const keys: string[] = [];
		for (let at = 0; at < localStorage.length; at += 1) {
			const key = localStorage.key(at);
			if (key !== null && key.startsWith(STORE_PREFIX)) keys.push(key);
		}
		return keys;
	} catch {
		return [];
	}
}

/** One late call for the pick taken out under `key`: told or refused, it is done, quietly; lost, it is put back and
 * tried again after `wait`, if it is still there and its writer still signed in (`mine`): a call goes in the name of
 * whoever is. An ended session puts it back for the next sign-in. */
async function sendLate(key: string, kept: Kept, call: TellCall, wait: number, mine: () => boolean): Promise<void> {
	let outcome: Outcome = 'told';
	try {
		await call(kept.page, kept.block, kept.person.id);
	} catch (error) {
		outcome = outcomeOf(error);
	}
	if (outcome === 'told' || outcome === 'refused') return;
	keep(key, kept);
	if (outcome === 'signed-out') return;
	setTimeout(() => {
		if (!mine()) return;
		const again = take(key);
		if (again !== null) void sendLate(key, again, call, Math.min(wait * 2, LAST_WAIT_MS), mine);
	}, wait);
}

/** What the store holds for member `writer`, sent now: each pick taken out before its call. A pick older than
 * `KEEP_MS` is dropped, whoever made it; one of another member stays. `who`: the member signed in now. */
export function sendLeftPicks(writer: string, call: TellCall = tellOverWire, who: () => string | null = signedIn): void {
	const mine = (): boolean => who() === writer;
	const now = Date.now();
	const own = `${STORE_PREFIX}${writer}:`;
	for (const key of storeKeys()) {
		let raw: string | null = null;
		try {
			raw = localStorage.getItem(key);
		} catch {
			return;
		}
		const kept = raw === null ? null : readKept(raw);
		const stale = kept === null || now - kept.at > KEEP_MS;
		if (stale) {
			take(key);
			continue;
		}
		if (!key.startsWith(own)) continue;
		const taken = take(key);
		if (taken !== null) void sendLate(key, taken, call, FIRST_WAIT_MS, mine);
	}
}

/** One member picked in one block, until the server answers. */
interface Pick {
	blockId: string;
	person: MentionPerson;
	/** The member who picked, as signed in at the pick; null when none was known (nothing is kept then). */
	writer: string | null;
	/** `Date.now()` of the last pick. */
	at: number;
	/** Kept in the store while it waits; a call takes it out first. */
	stored: boolean;
	/** A call is under way. */
	busy: boolean;
	/** Picked again while the call was under way: one more call is owed once it answers. */
	again: boolean;
	/** Its session ended: kept for the sign-in, and never tried without one. */
	signedOut: boolean;
	/** The wait before the next try after a lost call. */
	wait: number;
	timer: ReturnType<typeof setTimeout> | null;
}

/** The signed-in member as the whoami cache knows them; null while it holds none. */
function signedIn(): string | null {
	return queryClient.getQueryData<Member>(whoamiOptions().queryKey)?.id ?? null;
}

/** What the open page still has to tell members picked in its text (D-036). A pick is told until the server answers,
 * since nothing in the page's text tells it later; a refusal is said to the writer by name. */
export class MentionTells {
	private readonly pageId: string;
	private readonly call: (blockId: string, memberId: string) => Promise<unknown>;
	private readonly who: () => string | null;
	/** Each pick waiting or under way, by block and member. */
	private readonly picks = new Map<string, Pick>();
	/** The names the refusal toast standing now says, and when it was last shown. */
	private said: { names: string[]; at: number } | null = null;
	private closed = false;
	private hearing = false;

	constructor(
		pageId: string,
		call?: (blockId: string, memberId: string) => Promise<unknown>,
		who: () => string | null = signedIn
	) {
		this.pageId = pageId;
		this.call = call ?? ((blockId, memberId) => tellOverWire(pageId, blockId, memberId));
		this.who = who;
		if (typeof window !== 'undefined') {
			window.addEventListener('pagehide', this.keepBusy);
			this.hearing = true;
		}
	}

	/** Tell `person` now. The same member in the same block still waiting: one call serves both picks. */
	tell(blockId: string, person: MentionPerson): void {
		if (this.closed) return;
		const key = `${blockId}\u0000${person.id}`;
		const pick = this.picks.get(key);
		if (pick === undefined) {
			const fresh: Pick = {
				blockId,
				person,
				writer: this.who(),
				at: Date.now(),
				stored: false,
				busy: false,
				again: false,
				signedOut: false,
				wait: FIRST_WAIT_MS,
				timer: null
			};
			this.picks.set(key, fresh);
			this.send(key, fresh);
			return;
		}
		pick.person = person;
		pick.at = Date.now();
		pick.wait = FIRST_WAIT_MS;
		if (pick.busy) {
			pick.again = true;
			return;
		}
		this.send(key, pick);
	}

	/** Whether a pick has no answer yet. */
	pending(): boolean {
		return this.picks.size > 0;
	}

	/** The member is signed in again: try what waits, now. */
	retry(): void {
		if (this.closed) return;
		for (const [key, pick] of this.picks) {
			if (pick.busy) continue;
			pick.wait = FIRST_WAIT_MS;
			this.send(key, pick);
		}
	}

	/** The page is closed: what waits is tried one last time, now, but for what waits for a sign-in: whoever is signed in
	 * by then may be another member, so it stays kept for its writer's next page. What is lost on the last try is kept
	 * the same way. Idempotent. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const [key, pick] of this.picks) {
			if (pick.busy) continue;
			if (pick.signedOut) {
				this.drop(key, pick);
				continue;
			}
			this.send(key, pick);
		}
		this.settle();
	}

	/** The tab is hidden, maybe for good: each call under way is kept, as its answer may never come. */
	private readonly keepBusy = (): void => {
		for (const pick of this.picks.values()) if (pick.busy) this.store(pick);
	};

	/** One call for `pick`, any wait for it dropped. A pick kept in the store is taken out first; one that is no longer
	 * there was taken by another tab, which tells it: this one lets it go. */
	private send(key: string, pick: Pick): void {
		if (pick.timer !== null) clearTimeout(pick.timer);
		pick.timer = null;
		if (pick.stored) {
			pick.stored = false;
			const taken = pick.writer === null ? null : take(storeKey(pick.writer, this.pageId, pick.blockId, pick.person.id));
			if (taken === null) {
				this.picks.delete(key);
				this.settle();
				return;
			}
		}
		pick.busy = true;
		pick.again = false;
		pick.signedOut = false;
		void this.attempt(key, pick);
	}

	/** The call and its answer; never rejects. */
	private async attempt(key: string, pick: Pick): Promise<void> {
		let outcome: Outcome = 'told';
		try {
			await this.call(pick.blockId, pick.person.id);
		} catch (error) {
			outcome = outcomeOf(error);
		}
		this.answered(key, pick, outcome);
	}

	/** What follows `pick`'s answer: done, said, kept for the sign-in, or tried again after a wait. */
	private answered(key: string, pick: Pick, outcome: Outcome): void {
		pick.busy = false;
		// kept when the tab was hidden; the answer came after all
		if (pick.stored && pick.writer !== null) take(storeKey(pick.writer, this.pageId, pick.blockId, pick.person.id));
		pick.stored = false;
		// A later pick owes its own call, whatever the first one's answer, once closed too; but never with the session
		// ended once closed: whoever signs in next may be another member.
		const owed = pick.again && !(this.closed && outcome === 'signed-out');
		if (owed) {
			this.send(key, pick);
			return;
		}
		if (outcome === 'told') {
			this.picks.delete(key);
			this.settle();
			return;
		}
		if (outcome === 'refused') {
			this.picks.delete(key);
			this.say(pick.person);
			this.settle();
			return;
		}
		if (this.closed) {
			this.drop(key, pick);
			this.settle();
			return;
		}
		this.store(pick);
		if (outcome === 'signed-out') {
			// `retry()` alone tries it again. The gate hears of no call but a query's: it is asked to look.
			pick.signedOut = true;
			void queryClient.invalidateQueries({ queryKey: whoamiOptions().queryKey });
			return;
		}
		pick.timer = setTimeout(() => this.send(key, pick), pick.wait);
		pick.wait = Math.min(pick.wait * 2, LAST_WAIT_MS);
	}

	/** `pick` kept in the store, for a later try or the writer's next page. */
	private store(pick: Pick): boolean {
		if (pick.writer === null) return false;
		const key = storeKey(pick.writer, this.pageId, pick.blockId, pick.person.id);
		pick.stored = keep(key, { page: this.pageId, block: pick.blockId, person: pick.person, at: pick.at });
		return pick.stored;
	}

	/** The page is closed and `pick` was not told: it stays kept for its writer's next page; one that cannot be kept
	 * is said, so the writer can pick the name again. */
	private drop(key: string, pick: Pick): void {
		this.picks.delete(key);
		if (pick.stored) return;
		const kept = this.store(pick);
		if (!kept) this.say(pick.person);
	}

	/** Who was not told, said by name; a refusal while the last toast still stands joins it, in one toast. */
	private say(person: MentionPerson): void {
		const now = Date.now();
		if (this.said === null || now - this.said.at > SAID_MS) this.said = { names: [], at: now };
		const name = nameOf(person);
		if (!this.said.names.includes(name)) this.said.names.push(name);
		this.said.at = now;
		toast(m.mention_not_told({ names: this.said.names.join(', ') }));
	}

	/** Closed with nothing left: the tab's hiding is heard no more. */
	private settle(): void {
		if (!this.closed || this.picks.size > 0 || !this.hearing) return;
		this.hearing = false;
		window.removeEventListener('pagehide', this.keepBusy);
	}
}
