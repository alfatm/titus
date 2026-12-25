// The calls that tell a member they were picked in the open page's text (D-036). The pick is the only moment that
// says who named whom, so it is told until the server answers: a lost call is tried again while the page is open, an
// ended session waits for the same tab's sign-in (a timer, or a last try at the close, could tell in the name of
// whoever signs in next), and what could not be told by the time the page closes is said to the writer by name, so they
// can pick the name again.

import { ZodError } from 'zod';
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import type { MentionPerson } from '#lib/editor/page-ops';
import * as m from '#lib/paraglide/messages.js';
import { whoamiOptions } from '#lib/session/session.svelte';
import { toast } from '#lib/ui/toast.svelte';

/** The first wait after a lost call; each next one is twice the last, up to `LAST_WAIT_MS`. */
const FIRST_WAIT_MS = 2_000;
const LAST_WAIT_MS = 30_000;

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

/** The name the writer reads for `person`: as the member list has it, else what a comment's field shows one without a
 * name by — the e-mail, else the id. */
function nameOf(person: MentionPerson): string {
	return person.name.replace(/\s+/g, ' ').trim() || person.email || person.id;
}

/** One member picked in one block, until the server answers. */
interface Pick {
	blockId: string;
	person: MentionPerson;
	/** The order of the first pick: the closing toast names in it. */
	seq: number;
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

/** What the open page still has to tell members picked in its text (D-036). A pick is told until the server answers,
 * since nothing in the page's text tells it later; what could not be told is said to the writer by name. */
export class MentionTells {
	private readonly call: (blockId: string, memberId: string) => Promise<unknown>;
	/** Each pick waiting or under way, by block and member. */
	private readonly picks = new Map<string, Pick>();
	/** The picks not told once the page closed, said together when the last of them is answered. */
	private readonly failed: Pick[] = [];
	private seq = 0;
	private closed = false;

	constructor(pageId: string, call?: (blockId: string, memberId: string) => Promise<unknown>) {
		this.call =
			call ??
			((blockId, memberId) =>
				api.inboxservice.tell.call({ page_id: pageId, block_id: blockId, member_id: memberId }));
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
				seq: this.seq++,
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
	 * by then may be another member. What fails is said in one toast. Idempotent. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const [key, pick] of this.picks) {
			if (pick.busy) continue;
			if (pick.signedOut) {
				this.failed.push(pick);
				this.done(key);
				continue;
			}
			this.send(key, pick);
		}
	}

	/** One call for `pick`, any wait for it dropped. */
	private send(key: string, pick: Pick): void {
		if (pick.timer !== null) clearTimeout(pick.timer);
		pick.timer = null;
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
		// A later pick owes its own call, whatever the first one's answer — once closed, only after a success: a
		// failure names the member anyway.
		const owed = pick.again && (!this.closed || outcome === 'told');
		if (owed) {
			this.send(key, pick);
			return;
		}
		if (outcome === 'told') {
			this.done(key);
			return;
		}
		if (this.closed) {
			this.failed.push(pick);
			this.done(key);
			return;
		}
		if (outcome === 'refused') {
			this.picks.delete(key);
			toast(m.mention_not_told({ names: nameOf(pick.person) }));
			return;
		}
		if (outcome === 'signed-out') {
			// `retry()` alone tries it again. The gate hears of no call but a query's: it is asked to look.
			pick.signedOut = true;
			void queryClient.invalidateQueries({ queryKey: whoamiOptions().queryKey });
			return;
		}
		pick.timer = setTimeout(() => this.send(key, pick), pick.wait);
		pick.wait = Math.min(pick.wait * 2, LAST_WAIT_MS);
	}

	/** `key` answered for good; once closed, the last answer says who was not told, in one toast. */
	private done(key: string): void {
		this.picks.delete(key);
		if (!this.closed || this.picks.size > 0 || this.failed.length === 0) return;
		const names = this.failed
			.sort((a, b) => a.seq - b.seq)
			.map((pick) => nameOf(pick.person))
			.join(', ');
		this.failed.length = 0;
		toast(m.mention_not_told({ names }));
	}
}
